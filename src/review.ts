/** Review of a reconstructed room before it becomes a space: photos with mask outlines, the 2D plan, the object list
 *  and inspector, room size and scale, CV warnings with actions. Estimates stay labelled as estimates until the
 *  person saves; save → createSpace → openSceneEditor. */
import { apiBase, deleteScan } from "./api/rust"
import { openSceneEditor } from "./editor"
import { proposalToDraft } from "./scene/convert"
import { roomBounds } from "./scene/geometry"
import type { Category, ProposalFrame, ProposalObservation, ScanStatus, SceneDocument, SceneObject } from "./scene/types"
import { appendRoomScan, createSpace } from "./server/spaces.server"
import type { ScanDestination } from "./server/types"
import { FilterChip, IconButton, PrimaryButton, SecondaryButton, TextField, card, color, label, radius, space } from "./ui"
import {
  captureAdvice, categoryNames, describeError, heightSummary, metres, objectsSummary, parseMetres, pickableCategories, plural,
  reconstructionSummary, scaleSummary, sizeText, warningText,
} from "./review-copy"
import {
  MAX_OBJECTS, addObject, findObject, mergeObjects, moveBy, moveTo, objectsOf, outsideObjects, removeObject, rename, resize,
  roomOf, rotateQuarter, sameSize, scaleByWall, setCategory, setMobility, setRoomHeight, setRoomName, setRoomRectangle, wallLengths,
} from "./review-model"
import { hitObservation, hitPlan, photoOverlay, planPercent, planPoint, planSvg, planView, type MaskState, type PlanView } from "./review-svg"
import { badge, errorLine, field, glyph, keyed } from "./review-ui"

const categoryIcons: Record<Category, SvgSource> = {
  sofa: assetIcon("lucide:sofa"), armchair: assetIcon("lucide:armchair"), chair: assetIcon("lucide:armchair"),
  table: assetIcon("lucide:table-2"), desk: assetIcon("lucide:lamp-desk"), bed: assetIcon("lucide:bed-double"),
  wardrobe: assetIcon("lucide:panels-top-left"), dresser: assetIcon("lucide:archive"), nightstand: assetIcon("lucide:lamp"),
  shelf: assetIcon("lucide:library"), unknown: assetIcon("lucide:box"),
}
const alertIcon = assetIcon("lucide:triangle-alert")
const mergeIcon = assetIcon("lucide:merge")

const blank = SvgSource('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3" viewBox="0 0 4 3"></svg>')

const uuid = () => "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
  const r = Math.floor(Math.random() * 16)
  return (c === "x" ? r : (r & 3) | 8).toString(16)
})

function spreadText(object: SceneObject): string {
  const u = object.uncertainty
  if (!u) return ""
  const parts: string[] = []
  if (u.position_m) parts.push(`положение ±${metres(u.position_m)} м`)
  if (u.width_m) parts.push(`ширина ±${metres(u.width_m)} м`)
  if (u.depth_m) parts.push(`глубина ±${metres(u.depth_m)} м`)
  if (u.height_m) parts.push(`высота ±${metres(u.height_m)} м`)
  if (u.yaw_deg) parts.push(`поворот ±${Math.round(u.yaw_deg)}°`)
  return parts.length ? `Погрешность: ${parts.join(", ")}` : ""
}

const poseNames = { reference: "опорный снимок", registered: "совмещён с остальными", unregistered: "не удалось определить положение относительно остальных, некоторые предметы могут отсутствовать на плане" }
const flagNames: Record<string, string> = {
  blurry: "размыт", dark: "тёмный", overexposed: "пересвечен", duplicate: "повторяет другой", low_texture: "мало деталей", no_floor: "пол не виден",
}
const frameText = (frame: ProposalFrame) =>
  [poseNames[frame.pose.status], ...frame.quality.flags.map(flag => flagNames[flag] ?? flag)].join(" · ")
const frameHasIssue = (frame: ProposalFrame) => frame.pose.status === "unregistered" || frame.quality.flags.length > 0

/** What the review screen gets from processing. `files` are the local photos by frame_id while they are on the device. */
export type ReviewInput = { status: ScanStatus; files: Record<string, File>; finish: () => void; target?: ScanDestination }

export function reviewScreen(input: ReviewInput) {
  const proposal = input.status.result
  if (!proposal) throw new Error("the scan has no result")
  const scanId = input.status.scan_id
  const draft = proposalToDraft(proposal, scanId, "Моя комната")
  const frames = [...proposal.frames].sort((a, b) => a.index - b.index)
  const requestId = uuid()

  const scene = signal<SceneDocument>(draft.scene)
  const history: SceneDocument[] = []
  const canUndo = signal(false)
  const selected = signal<string | null>(null)
  const mode = signal<"idle" | "add" | "merge">("idle")
  const wall = signal<number | null>(null)
  const frameAt = signal(0)
  const placement = signal<ProposalObservation | null>(null)
  const placementError = signal("")
  const note = signal("")
  const inspectorError = signal("")
  const roomError = signal("")
  const problem = signal("")
  const busy = signal(false)
  const askDelete = signal(false)
  const heightEdited = signal(false)
  const wide = signal(device.width >= 768)

  const roomKnown = (s = scene.value) => !draft.needs_room || roomOf(s).geometry_status === "user_confirmed"
  const ownScale = (s = scene.value) => s.calibration.scale_method === "user_reference" || s.calibration.scale_method === "manual"
  const current = () => findObject(scene.value, selected.value)
  const ownerOf = (s: SceneDocument, observationId: string) =>
    objectsOf(s).find(object => object.observation_ids.includes(observationId))?.object_id ?? null
  const observationsIn = (frame: ProposalFrame) => proposal.observations.filter(o => o.frame_id === frame.frame_id)

  const commit = (next: SceneDocument, message = "") => {
    if (next === scene.peek()) return
    history.push(scene.peek())
    if (history.length > 60) history.shift()
    scene.value = next
    canUndo.value = true
    note.value = message
  }

  // ---- inspector fields (created once: re-rendering must not drop what the person is typing) -----------------
  const nameField = TextField("obj-name", "Название")
  const widthField = TextField("obj-width", "0,00").style({ type: "decimal" })
  const depthField = TextField("obj-depth", "0,00").style({ type: "decimal" })
  const heightField = TextField("obj-height", "0,00").style({ type: "decimal" })
  const fillInspector = () => {
    const object = findObject(scene.peek(), selected.peek())
    if (!object) return
    nameField.value = object.name
    widthField.value = metres(object.dimensions.width_m)
    depthField.value = metres(object.dimensions.depth_m)
    heightField.value = metres(object.dimensions.height_m)
  }

  const undo = () => {
    const previous = history.pop()
    if (!previous) return
    scene.value = previous
    canUndo.value = history.length > 0
    if (!findObject(previous, selected.peek())) selected.value = null
    fillInspector()
    note.value = "Последнее изменение отменено"
  }

  // ---- photos with mask outlines ------------------------------------------------------------------------------
  const local = (frame: ProposalFrame) => input.files[frame.frame_id] ?? null
  const preview = (frame: ProposalFrame): string | null => {
    const entry = input.status.previews.find(p => p.frame_id === frame.frame_id)
    if (!entry) return null
    if (/^https?:\/\//i.test(entry.url)) return entry.url
    try { return `${apiBase().replace(/\/+$/, "")}/${entry.url.replace(/^\/+/, "")}` } catch { return null }
  }
  const usePreview = new Set<string>()
  const sourceOf = (frame: ProposalFrame) => (!usePreview.has(frame.frame_id) && local(frame)) || preview(frame)
  const photoState = signal<"loading" | "ready" | "missing" | "mismatch">(sourceOf(frames[0]) ? "loading" : "missing")
  const photo = UIImage(sourceOf(frames[0]) ?? blank)
    .style({ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", objectFit: "fill" })
  // The outlines are in the server's EXIF-oriented frame. A local file shown in another orientation gives way to the
  // server preview; without one the outlines are hidden rather than drawn in the wrong place.
  const fallBack = (frame: ProposalFrame) => {
    const url = preview(frame)
    if (usePreview.has(frame.frame_id) || !local(frame) || !url) return false
    usePreview.add(frame.frame_id)
    photo.src = url
    return true
  }
  photo.onLoad(({ width, height }) => {
    const frame = frames[frameAt.peek()]
    if (!sourceOf(frame)) return
    const expected = frame.width / frame.height
    const off = width > 0 && height > 0 && Math.abs(width / height - expected) / expected > 0.04
    if (off && fallBack(frame)) return
    photoState.value = off ? "mismatch" : "ready"
  })
  photo.onError(() => { if (!fallBack(frames[frameAt.peek()])) photoState.value = "missing" })
  const showFrame = (index: number) => {
    if (index < 0 || index >= frames.length || index === frameAt.peek()) return
    frameAt.value = index
    revealThumb(index)
    const source = sourceOf(frames[index])
    photoState.value = source ? "loading" : "missing"
    photo.src = source ?? blank
  }

  // One image whose picture an effect redraws (see onOpen): the outlines change with every edit, the element stays.
  // The SVG has the photo's aspect ratio, so "fill" lays it exactly over the photo.
  const overlay: UIImage = UIImage(blank).named("review-photo").style({
    position: "absolute", top: 0, left: 0, width: "100%", height: "100%", objectFit: "fill",
    display: () => photoState.value === "mismatch" ? "none" : "flex",
  })
  const drawOverlay = () => {
    const frame = frames[frameAt.value]
    const s = scene.value, chosen = selected.value
    const items = observationsIn(frame).map(observation => {
      const owner = ownerOf(s, observation.observation_id)
      const state: MaskState = owner === null && observation.object_id !== null ? "removed"
        : (owner !== null && owner === chosen) || placement.value?.observation_id === observation.observation_id ? "selected" : "linked"
      return { observation, state }
    })
    overlay.src = photoOverlay(frame, items)
  }
  overlay.onClick(event => {
    const frame = frames[frameAt.peek()]
    const rect = overlay.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return
    const hit = hitObservation(observationsIn(frame), (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height)
    const owner = hit ? ownerOf(scene.peek(), hit.observation_id) : null
    if (owner) select(owner)
    else if (hit?.object_id === null) startPlacement(hit)
    else if (hit) note.value = "Этот предмет удалён из списка"
    else select(null)
  })

  const photoCaption = () => photoState.value === "missing" ? "Снимок недоступен на устройстве — показаны только контуры"
    : photoState.value === "mismatch" ? "Снимок повёрнут иначе, чем при обработке, — контуры скрыты" : frameText(frames[frameAt.value])

  // Equal 68×52 tiles with a fixed 2px frame (transparent when idle) so nothing shifts; the active one is
  // outlined in the accent colour and slightly raised in opacity contrast against dimmed neighbours.
  const thumbs = frames.map((frame, i) => UIButton(
    UIImage(sourceOf(frame) ?? blank).style({ width: 64, height: 48, borderRadius: 6, objectFit: "cover", backgroundColor: color.sceneBackground }),
    label(`${i + 1}`, 12, color.surface).style({ position: "absolute", left: 6, bottom: 6, fontWeight: "700",
      backgroundColor: frameHasIssue(frame) ? color.warning : color.cameraBackground, px: 5, borderRadius: 4 }),
  ).named(`frame-${i}`).onClick(() => showFrame(i)).style({ position: "relative", width: 72, height: 56, flexShrink: 0,
    borderRadius: radius.control, borderWidth: 2, borderColor: () => frameAt.value === i ? color.accent : "transparent",
    opacity: () => frameAt.value === i ? 1 : 0.7, $pressed: { opacity: 0.85 } }))
  const thumbStrip = UIScrollable(UIRow(thumbs).style({ gap: space.xs, alignItems: "center" }))
    .style({ scrollDirection: "horizontal", flex: 1, showScrollbar: false, height: 60 })
  const revealThumb = (index: number) => { thumbStrip.scrollToElement(thumbs[index], { align: "center" }) }

  const photoCard = card(
    UIRow(label("Снимки", 20).style({ flex: 1 }),
      label(() => `${frameAt.value + 1} из ${frames.length}`, 14, color.textSecondary).named("frame-counter")).style({ alignItems: "center" }),
    // A stable stage (45% of the screen height); the photo box inside keeps its aspect and fits it, so the photo,
    // the outlines and the tap area always share one rectangle.
    UIColumn(
      UIColumn(photo, overlay).style({
        position: "relative", overflow: "hidden", alignSelf: "center",
        aspectRatio: () => frames[frameAt.value].width / frames[frameAt.value].height,
        width: () => frames[frameAt.value].width >= frames[frameAt.value].height ? "100%" : undefined,
        height: () => frames[frameAt.value].width >= frames[frameAt.value].height ? undefined : "100%",
        maxWidth: "100%",
      }),
    ).style({
      width: "100%", height: "45vh", maxHeight: 460, justifyContent: "center", overflow: "hidden",
      borderRadius: radius.control, backgroundColor: color.sceneBackground,
    }),
    label(photoCaption, 13, () => photoState.value === "ready" || photoState.value === "loading" ? color.textSecondary : color.warning)
      .named("frame-caption"),
    UIRow(
      UIColumn(IconButton("Предыдущий снимок", "left", "frame-prev", () => showFrame(frameAt.peek() - 1)))
        .style({ opacity: () => frameAt.value > 0 ? 1 : 0.3 }),
      thumbStrip,
      UIColumn(IconButton("Следующий снимок", "right", "frame-next", () => showFrame(frameAt.peek() + 1)))
        .style({ opacity: () => frameAt.value < frames.length - 1 ? 1 : 0.3 }),
    ).style({ gap: space.xs, alignItems: "center", display: frames.length > 1 ? "flex" : "none" }),
    label("Нажмите на контур, чтобы выбрать предмет.", 13, color.textSecondary),
  )

  // ---- plan ---------------------------------------------------------------------------------------------------
  const frozen = signal<PlanView | null>(null)
  const view = computed(() => frozen.value ?? planView(scene.value))
  // The picture is redrawn by an effect (see onOpen); "fill" is exact because the plan's box has the view's aspect ratio.
  const planImage: UIImage = UIImage(blank).style({ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", objectFit: "fill" })
  const drawPlan = () => { planImage.src = planSvg(scene.value, view.value, selected.value, wall.value, roomKnown()) }
  const wallLabels = UIColumn(keyed(
    () => roomKnown() ? JSON.stringify([roomOf(scene.value).floor_polygon_xz, view.value]) : "",
    () => {
      const labels: UINode[] = []
      if (!roomKnown(scene.peek())) return labels
      const polygon = roomOf(scene.peek()).floor_polygon_xz, v = view.peek()
      polygon.forEach((p, i) => {
        const q = polygon[(i + 1) % polygon.length]
        const at = planPercent(v, { x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 })
        labels.push(label(`${i + 1}`, 12, () => wall.value === i ? color.surface : color.textPrimary).named(`plan-wall-${i}`).style({
          position: "absolute", left: `${at.left}%`, top: `${at.top}%`, transform: "translate(-50%, -50%)", fontWeight: "700",
          px: 6, py: 1, borderRadius: 6, borderWidth: 1,
          backgroundColor: () => wall.value === i ? color.accent : color.surface,
          borderColor: () => wall.value === i ? color.accent : color.border,
        }))
      })
      return labels
    })).style({ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" })
  // Icons keep their nodes while the set of objects is the same; a drag only moves their bound positions.
  const objectIcons = UIColumn(keyed(
    () => objectsOf(scene.value).map(o => `${o.object_id}:${o.category}`).join(","),
    () => objectsOf(scene.peek()).map(({ object_id, category }) => {
      const at = () => {
        const object = findObject(scene.value, object_id)
        return object ? planPercent(view.value, object.position) : { left: -100, top: -100 }
      }
      return glyph(categoryIcons[category], color.textSecondary, 16).style({
        position: "absolute", left: () => `${at().left}%`, top: () => `${at().top}%`, transform: "translate(-50%, -50%)",
        tintColor: () => selected.value === object_id ? color.accentPressed : color.textSecondary,
      })
    }))).style({ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" })

  const plan: UIButton = UIButton(planImage, wallLabels, objectIcons).named("review-plan").style({
    width: "100%", position: "relative", padding: 0, overflow: "hidden", borderRadius: radius.control,
    borderWidth: 1, borderColor: color.border, backgroundColor: color.sceneBackground,
    aspectRatio: () => view.value.width / view.value.depth,
  })
  const pointOnPlan = (clientX: number, clientY: number) => {
    const rect = plan.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return null
    return planPoint(view.peek(), (clientX - rect.left) / rect.width, (clientY - rect.top) / rect.height)
  }
  // Only the selected object drags, so a swipe that starts on another object still scrolls the page.
  plan.onTouchStart(event => {
    if (placement.peek()) return
    const id = selected.peek()
    const point = pointOnPlan(event.clientX, event.clientY)
    const rect = plan.getBoundingClientRect()
    if (!id || !point || !rect || hitPlan(scene.peek(), point) !== id) return
    const object = findObject(scene.peek(), id)
    if (!object) return
    const before = scene.peek(), v = view.peek()
    const snap = (value: number) => Math.round(value / 0.05) * 0.05
    let moved = false
    frozen.value = v
    event.track({
      claim: true,
      onMove: ({ clientX, clientY }) => {
        if (!moved && Math.hypot(clientX - event.clientX, clientY - event.clientY) < 6) return
        moved = true
        const dx = (clientX - event.clientX) / rect.width * v.width, dz = (clientY - event.clientY) / rect.height * v.depth
        scene.value = moveTo(before, id, snap(object.position.x + dx), snap(object.position.z + dz))
      },
      onEnd: () => {
        frozen.value = null
        if (!moved) return
        history.push(before)
        canUndo.value = true
        note.value = "Предмет передвинут"
      },
      onCancel: () => { frozen.value = null; if (moved) scene.value = before },
    })
  })
  plan.onClick(event => {
    const point = pointOnPlan(event.clientX, event.clientY)
    if (!point) return
    const observation = placement.peek()
    if (!observation) { select(hitPlan(scene.peek(), point)); return }
    if (objectsOf(scene.peek()).length >= MAX_OBJECTS) { placementError.value = "В комнате уже 40 предметов."; return }
    const result = addObject(scene.peek(), observation.category, { id: observation.observation_id,
      confidence: observation.category_confidence, point: { ...point, y: 0 } })
    if (!result.placed) { placementError.value = "Здесь предмет не помещается. Выберите свободное место на плане."; return }
    placement.value = null
    placementError.value = ""
    commit(result.scene, "Предмет добавлен по снимку. Сверьте категорию и размеры.")
    select(result.id, true)
  })

  const swatch = (fill: string, stroke: string, text: string) => UIRow(
    UIColumn().style({ width: 14, height: 14, borderRadius: 3, borderWidth: 2, borderColor: stroke, backgroundColor: fill }),
    label(text, 12, color.textSecondary),
  ).style({ gap: space.xxs, alignItems: "center" })

  const planCard = card(
    label("План", 20),
    plan,
    UIColumn(label(() => placement.value ? `Нажмите на плане, где стоит предмет. Предполагаемая категория — ${categoryNames[placement.value.category].toLowerCase()}.` : "", 14),
      errorLine(() => placementError.value, "unplaced-error"),
      SecondaryButton("Отмена", "unplaced-cancel", () => { placement.value = null; placementError.value = "" }),
    ).style({ display: () => placement.value ? "flex" : "none", gap: space.xs }),
    UIRow(swatch(color.accentSoft, color.accent, "выбран"), swatch(color.surface, color.warning, "оценка"),
      swatch(color.surfaceSecondary, color.textSecondary, "подтверждено")).style({ gap: space.md, flexWrap: "wrap" }),
    label(() => roomKnown() ? "Нажмите на предмет, чтобы выбрать его. Выбранный можно перетащить или двигать стрелками."
      : "Пол не найден: контур комнаты условный, пока вы не зададите её размер.", 13, color.textSecondary),
  )

  // ---- selection and inspector --------------------------------------------------------------------------------
  let body: UIScrollable | null = null
  const reveal = (target: UIColumn) => { body?.scrollToElement(target, { align: "start", offset: space.sm }) }

  function select(id: string | null, scroll = false) {
    placement.value = null
    placementError.value = ""
    selected.value = id
    mode.value = "idle"
    inspectorError.value = ""
    if (!id) return
    fillInspector()
    const object = findObject(scene.peek(), id)
    const seen = (frame: ProposalFrame) => observationsIn(frame).some(o => object?.observation_ids.includes(o.observation_id))
    if (!seen(frames[frameAt.peek()])) {
      const index = frames.findIndex(seen)
      if (index >= 0) showFrame(index)
    }
    if (scroll) reveal(wide.peek() ? inspector : planCard)
  }

  const saveObject = () => {
    const id = selected.peek()
    const object = findObject(scene.peek(), id)
    if (!id || !object) return
    const name = nameField.value.trim()
    if (!name || name.length > 60) { inspectorError.value = "Название — от 1 до 60 символов."; return }
    const width = parseMetres(widthField.value), depth = parseMetres(depthField.value), height = parseMetres(heightField.value)
    if ([width, depth, height].some(v => v === null || v < 0.1 || v > 8)) {
      inspectorError.value = "Ширина, глубина и высота — от 0,1 до 8 м."
      return
    }
    inspectorError.value = ""
    const size = { width_m: width!, depth_m: depth!, height_m: height! }
    let next = scene.peek()
    if (name !== object.name) next = rename(next, id, name)
    if (!sameSize(object.dimensions, size)) next = resize(next, id, size)
    if (next === scene.peek()) { note.value = "Изменений нет"; return }
    commit(next, "Изменения сохранены")
    fillInspector()
  }
  const step = (dx: number, dz: number) => { const id = selected.peek(); if (id) commit(moveBy(scene.peek(), id, dx, dz), "Предмет передвинут") }
  const rotate = () => { const id = selected.peek(); if (id) commit(rotateQuarter(scene.peek(), id), "Предмет повёрнут на 90°") }
  const changeCategory = (category: Category) => {
    const id = selected.peek()
    if (!id || current()?.category === category) return
    commit(setCategory(scene.peek(), id, category), `Категория: ${categoryNames[category].toLowerCase()}`)
    fillInspector()
  }
  const toggleFixed = () => {
    const object = current()
    if (!object) return
    const fixed = object.mobility !== "fixed"
    commit(setMobility(scene.peek(), object.object_id, fixed ? "fixed" : "movable"), fixed ? "Предмет закреплён: планировщик его не сдвинет" : "Предмет можно переставлять")
  }
  const remove = () => {
    const object = current()
    if (!object) return
    commit(removeObject(scene.peek(), object.object_id), `«${object.name}» удалён из комнаты`)
    select(null)
  }
  const checkCategory = () => (current()?.category_confidence ?? 1) < 0.5
  const merge = (dropId: string) => {
    const keep = current(), drop = findObject(scene.peek(), dropId)
    if (!keep || !drop) return
    commit(mergeObjects(scene.peek(), keep.object_id, dropId), `Дубликат объединён с «${keep.name}»`)
    mode.value = "idle"
  }

  const inspector = card(
    UIRow(
      UIColumn(keyed(() => current()?.category ?? "unknown",
        () => [glyph(categoryIcons[current()?.category ?? "unknown"], color.accent, 26)])),
      UIColumn(
        label(() => current()?.name ?? "", 20).named("inspector-name"),
        label(() => {
          const o = current()
          if (!o) return ""
          const n = o.observation_ids.length
          return `${categoryNames[o.category]} · ${n ? `${n} ${plural(n, ["контур", "контура", "контуров"])} на снимках` : "добавлен вручную"}`
        }, 13, color.textSecondary).named("inspector-kind"),
      ).style({ flex: 1, gap: 2 }),
      UIColumn(keyed(() => current()?.geometry_status ?? "",
        () => { const o = current(); return o ? [badge(o.geometry_status)] : [] })).named("inspector-status"),
      IconButton("Закрыть", "x", "inspector-close", () => select(null)),
    ).style({ gap: space.sm, alignItems: "center" }),
    label(() => { const o = current(); return o ? spreadText(o) : "" }, 13, color.warning)
      .style({ display: () => current() && spreadText(current()!) ? "flex" : "none" }),
    label(() => current()?.category_confidence !== undefined ? "Предполагаемая категория" : "Категория", 13, color.textSecondary),
    label("Модель не уверена в категории. Сверьте предмет со снимком.", 13, color.warning)
      .style({ display: () => checkCategory() ? "flex" : "none" }),
    UIRow(pickableCategories.map(category => FilterChip(categoryNames[category], `cat-${category}`,
      () => current()?.category === category, () => changeCategory(category)))).style({ gap: space.xs, flexWrap: "wrap" }),
    field("Название", nameField),
    UIRow(field("Ширина, м", widthField, true), field("Глубина, м", depthField, true), field("Высота, м", heightField, true))
      .style({ gap: space.xs }),
    PrimaryButton("Сохранить изменения", "obj-save", saveObject, "check"),
    errorLine(() => inspectorError.value, "inspector-error"),
    label("Положение на плане", 13, color.textSecondary),
    UIRow(
      IconButton("Влево", "left", "obj-left", () => step(-0.1, 0)),
      IconButton("Вверх", "up", "obj-up", () => step(0, -0.1)),
      IconButton("Вниз", "down", "obj-down", () => step(0, 0.1)),
      IconButton("Вправо", "right", "obj-right", () => step(0.1, 0)),
      IconButton("Повернуть на 90°", "rotate", "obj-rotate", rotate),
    ).style({ gap: space.xs, flexWrap: "wrap" }),
    label(() => { const o = current(); return o ? `x ${metres(o.position.x)} м · z ${metres(o.position.z)} м · поворот ${Math.round(o.yaw_deg)}°` : "" },
      13, color.textSecondary).named("inspector-pose"),
    FilterChip("Закреплён — планировщик не двигает", "obj-fixed", () => current()?.mobility === "fixed", toggleFixed),
    UIRow(
      UIColumn(SecondaryButton("Объединить с дубликатом", "obj-merge", () => { mode.value = mode.peek() === "merge" ? "idle" : "merge" }))
        .style({ flex: 1, display: () => objectsOf(scene.value).length > 1 ? "flex" : "none" }),
      SecondaryButton("Удалить", "obj-delete", remove, "trash"),
    ).style({ gap: space.xs, flexWrap: "wrap" }),
    UIColumn(() => {
      const object = current()
      if (mode.value !== "merge" || !object) return []
      const others = objectsOf(scene.value).filter(o => o.object_id !== object.object_id)
        .sort((a, b) => Number(b.category === object.category) - Number(a.category === object.category))
      return [
        UIRow(glyph(mergeIcon, color.accent, 18), label(`Какой предмет — тот же, что «${object.name}»? Останется «${object.name}», контуры объединятся.`, 14)
          .style({ flex: 1 })).style({ gap: space.xs }),
        ...others.map(o => SecondaryButton(`${o.name} · ${metres(o.dimensions.width_m)} × ${metres(o.dimensions.depth_m)} м`, `merge-with-${o.object_id}`,
          () => merge(o.object_id))),
        SecondaryButton("Отмена", "merge-cancel", () => { mode.value = "idle" }),
      ]
    }).style({ gap: space.xs }),
  ).named("inspector").style({ display: () => current() ? "flex" : "none", borderColor: color.accent })

  // ---- object list --------------------------------------------------------------------------------------------
  const add = (category: Category) => {
    if (objectsOf(scene.peek()).length >= MAX_OBJECTS) { note.value = "В комнате уже 40 предметов — больше добавить нельзя."; return }
    const result = addObject(scene.peek(), category)
    commit(result.scene, result.placed ? `Добавлено: ${categoryNames[category].toLowerCase()}. Уточните размер и положение.`
      : `${categoryNames[category]} не нашёл свободного места — передвиньте его.`)
    select(result.id, true)
  }
  function startPlacement(observation: ProposalObservation) {
    if (!roomKnown(scene.peek())) {
      problem.value = "Укажите размер комнаты, чтобы поставить предмет на план."
      reveal(roomCard)
      return
    }
    if (objectsOf(scene.peek()).length >= MAX_OBJECTS) { note.value = "В комнате уже 40 предметов — больше добавить нельзя."; return }
    select(null)
    placementError.value = ""
    placement.value = observation
    reveal(planCard)
  }
  const unplaced = proposal.observations.filter(observation => observation.object_id === null)
  const listCard = card(
    UIRow(label("Предметы", 20).style({ flex: 1 }), label(() => objectsSummary(objectsOf(scene.value).length), 14, color.textSecondary)
      .named("objects-count")).style({ alignItems: "center", gap: space.xs }),
    UIColumn(() => {
      const objects = objectsOf(scene.value)
      if (!objects.length) return [label("Список пуст. Добавьте предметы, которые стоят в комнате.", 14, color.textSecondary)]
      return objects.map(object => UIButton(UIRow(
        glyph(categoryIcons[object.category], color.textPrimary, 22),
        UIColumn(
          label(object.name, 16).style({ fontWeight: "600" }),
          label(`${sizeText(object.dimensions)}${object.mobility === "fixed" ? " · закреплён" : ""}`, 13, color.textSecondary),
        ).style({ flex: 1, gap: 2 }),
        badge(object.geometry_status),
      ).style({ gap: space.sm, alignItems: "center", flex: 1, pointerEvents: "none" }))
        .named(`select-${object.object_id}`).onClick(() => select(object.object_id, true))
        // Bound, not computed here: the mapped binding keeps this node while the object itself is unchanged.
        .style({ minHeight: 56, padding: space.sm, borderRadius: radius.control, borderWidth: 1, justifyContent: "flex-start",
          borderColor: () => selected.value === object.object_id ? color.accent : color.border,
          backgroundColor: () => selected.value === object.object_id ? color.accentSoft : color.surface }))
    }).style({ gap: space.xs }),
    UIColumn(keyed(
      () => unplaced.filter(observation => !ownerOf(scene.value, observation.observation_id)).map(observation => observation.observation_id).join(","),
      () => {
        const pending = unplaced.filter(observation => !ownerOf(scene.peek(), observation.observation_id))
        if (!pending.length) return []
        return [label("Требуют ручного позиционирования", 16),
          label("Сверьте находки со снимками. Один предмет может быть виден на нескольких кадрах.", 13, color.textSecondary),
          ...pending.map(observation => {
            const index = frames.findIndex(frame => frame.frame_id === observation.frame_id)
            return UIRow(
              label(`${categoryNames[observation.category]}? · Снимок ${index + 1}`, 14).style({ flex: 1, minWidth: 0 }),
              SecondaryButton("К снимку", `unplaced-photo-${observation.observation_id}`, () => { showFrame(index); reveal(photoCard) }),
              SecondaryButton("На план", `unplaced-place-${observation.observation_id}`, () => startPlacement(observation)),
            ).style({ gap: space.xs, flexWrap: "wrap", alignItems: "center" })
          })]
      },
    )).style({ gap: space.xs }),
    label("Двери и окна добавляются вручную в редакторе, в разделе «Двери и окна».", 13, color.textSecondary),
    UIColumn(SecondaryButton("Добавить предмет", "add-object", () => { mode.value = "add" }, "plus"))
      .style({ display: () => mode.value === "add" ? "none" : "flex" }),
    UIColumn(
      label("Что стоит в комнате, но не найдено?", 14),
      UIRow(pickableCategories.map(category => SecondaryButton(categoryNames[category], `add-${category}`, () => add(category))))
        .style({ gap: space.xs, flexWrap: "wrap" }),
      SecondaryButton("Отмена", "add-cancel", () => { mode.value = "idle" }),
    ).style({ gap: space.xs, display: () => mode.value === "add" ? "flex" : "none" }),
  )

  // ---- room size and scale ------------------------------------------------------------------------------------
  const roomWidthField = TextField("room-width", "Например, 4,6").style({ type: "decimal" })
  const roomDepthField = TextField("room-depth", "Например, 3,8").style({ type: "decimal" })
  const wallField = TextField("wall-length", "Например, 4,6").style({ type: "decimal" })
  const roomHeightField = TextField("room-height", "Например, 2,7").style({ type: "decimal" })
  roomHeightField.value = metres(roomOf(draft.scene).height_m)

  const setRoom = () => {
    const width = parseMetres(roomWidthField.value), depth = parseMetres(roomDepthField.value)
    if (width === null || depth === null || width < 1 || width > 30 || depth < 1 || depth > 30) {
      roomError.value = "Ширина и длина — от 1 до 30 м."
      return
    }
    roomError.value = ""
    wall.value = null
    commit(setRoomRectangle(scene.peek(), width, depth), "Размер комнаты задан")
  }
  const applyWall = () => {
    const index = wall.peek()
    if (index === null) { roomError.value = "Выберите стену, которую измерили."; return }
    const length = parseMetres(wallField.value)
    if (length === null) { roomError.value = "Введите длину стены в метрах, например 4,6."; return }
    const result = scaleByWall(scene.peek(), index, length, heightEdited.peek() || proposal.room.height_source !== "ceiling_plane")
    if ("error" in result) { roomError.value = result.error; return }
    roomError.value = ""
    commit(result.scene, `Масштаб уточнён: стена ${index + 1} — ${metres(length)} м`)
    roomHeightField.value = metres(roomOf(result.scene).height_m)
    fillInspector()
  }
  const applyHeight = () => {
    const height = parseMetres(roomHeightField.value)
    if (height === null || height < 1.8 || height > 6) { roomError.value = "Высота потолка — от 1,8 до 6 м."; return }
    roomError.value = ""
    heightEdited.value = true
    commit(setRoomHeight(scene.peek(), height), "Высота комнаты обновлена")
  }
  const roomLine = () => {
    const s = scene.value, room = roomOf(s)
    const bounds = roomBounds(room)
    const exact = room.geometry_status === "user_confirmed" || room.geometry_status === "measured"
    const about = exact ? "" : "≈ "
    const spread = !exact && !ownScale(s) && proposal.room.uncertainty_m ? ` (±${metres(proposal.room.uncertainty_m)} м)` : ""
    return `Ширина ${about}${metres(bounds.width)} м · длина ${about}${metres(bounds.depth)} м${spread}`
  }

  const roomCard = card(
    label("Размер комнаты", 20),
    UIColumn(
      label("Пол и стены на снимках не найдены. Измерьте комнату и введите размер — без него план не построить.", 14, color.textSecondary),
      UIRow(field("Ширина, м", roomWidthField, true), field("Длина, м", roomDepthField, true)).style({ gap: space.xs }),
      PrimaryButton("Задать размер комнаты", "room-apply", setRoom, "ruler"),
    ).style({ gap: space.sm, display: () => roomKnown() ? "none" : "flex" }),
    UIColumn(
      label(roomLine, 16).named("room-size"),
      label(() => scaleSummary(scene.value.calibration.scale_method), 14, () => ownScale() ? color.textSecondary : color.warning).named("room-scale"),
      label("Измерьте одну стену рулеткой: выберите её номер на плане и введите длину. Комната и мебель пересчитаются в этом масштабе.",
        14, color.textSecondary),
      UIRow(keyed(
        () => wallLengths(scene.value).map(length => metres(length)).join("|"),
        () => {
          // A loop, not .map: a mapped binding would key the chips by length, and two walls often share one.
          const chips: UINode[] = []
          wallLengths(scene.peek()).forEach((length, i) => {
            chips.push(FilterChip(`Стена ${i + 1} · ${metres(length)} м`, `wall-${i}`, () => wall.value === i,
              () => { wall.value = wall.peek() === i ? null : i }))
          })
          return chips
        })).style({ gap: space.xs, flexWrap: "wrap" }),
      field("Длина выбранной стены, м", wallField),
      PrimaryButton("Применить замер", "scale-apply", applyWall, "ruler"),
      field("Высота потолка, м", roomHeightField),
      label(() => heightEdited.value ? "Высота указана вами" : heightSummary(proposal.room.height_source, roomOf(scene.value).height_m),
        13, color.textSecondary),
      SecondaryButton("Изменить высоту", "height-apply", applyHeight),
    ).style({ gap: space.sm, display: () => roomKnown() ? "flex" : "none" }),
    errorLine(() => roomError.value, "room-error"),
  )

  // ---- warnings -----------------------------------------------------------------------------------------------
  type Action = { title: string; id: string; run: () => void }
  const returnToPhotos = () => Router.pop()
  const warningViews = computed(() => {
    const s = scene.value
    const views: { text: string; actions: Action[] }[] = []
    const measure = (i: number): Action => ({ title: "Указать длину", id: `warn-measure-${i}`, run: () => {
      if (wall.peek() === null) wall.value = 0
      reveal(roomCard)
    } })
    proposal.warnings.forEach((warning, i) => {
      const frameIndex = warning.frame_id ? frames.findIndex(f => f.frame_id === warning.frame_id) : -1
      const object = findObject(s, warning.object_id ?? null)
      const showFrameAction: Action[] = frameIndex >= 0
        ? [{ title: "Показать снимок", id: `warn-frame-${i}`, run: () => { showFrame(frameIndex); reveal(photoCard) } }] : []
      const advice = captureAdvice(warning.code, frames[frameIndex])
      const text = [
        warningText(warning.code, frameIndex >= 0 ? frameIndex + 1 : null, object?.name ?? null), advice,
      ].filter(Boolean).join(" ")
      const editPhotos = { title: "К снимкам", id: `warn-retake-${i}`, run: returnToPhotos }
      const scaleWarned = proposal.warnings.some(w => w.code === "scale_unverified")
      switch (warning.code) {
        case "scale_unverified":
          if (!ownScale(s) && roomKnown(s)) {
            const camera = proposal.warnings.some(w => w.code === "intrinsics_assumed") ? " Параметры камеры тоже неизвестны." : ""
            views.push({ text: text + camera, actions: [measure(i)] })
          }
          break
        case "intrinsics_assumed":
          // Both say "the size is approximate, measure one wall": one card is enough.
          if (!scaleWarned && !ownScale(s) && roomKnown(s)) views.push({ text, actions: [measure(i)] })
          break
        case "floor_not_found":
        case "walls_not_found":
          if (!roomKnown(s)) views.push({ text, actions: [{ title: "Указать размер", id: `warn-size-${i}`, run: () => reveal(roomCard) }] })
          break
        case "no_objects":
          if (!objectsOf(s).length) views.push({ text, actions: [
            { title: "Добавить предмет", id: `warn-add-${i}`, run: () => { mode.value = "add"; reveal(listCard) } },
            editPhotos] })
          break
        case "room_partial":
          views.push({ text, actions: [editPhotos] })
          break
        case "frames_unregistered":
        case "duplicate_frames":
        case "low_quality_frame":
          views.push({ text, actions: [...showFrameAction, editPhotos] })
          break
        case "object_from_prior":
          if (object && object.geometry_status !== "user_confirmed") {
            views.push({ text, actions: [{ title: "Уточнить", id: `warn-object-${i}`, run: () => select(object.object_id, true) }] })
          }
          break
        case "possible_duplicate":
          if (object && objectsOf(s).length > 1) views.push({ text, actions: [{ title: "Объединить", id: `warn-merge-${i}`,
            run: () => { select(object.object_id, true); mode.value = "merge" } }] })
          break
        case "object_outside_room":
          break // checked live below: the person may have moved it already
      }
    })
    if (roomKnown(s)) {
      for (const object of outsideObjects(s)) {
        views.push({ text: warningText("object_outside_room", null, object.name),
          actions: [{ title: "Выбрать", id: `warn-outside-${object.object_id}`, run: () => select(object.object_id, true) }] })
      }
    }
    return views
  })
  // Most edits leave the warnings as they are: their cards are built again only when the texts or actions change.
  const warningCards = UIColumn(keyed(
    () => JSON.stringify(warningViews.value.map(view => [view.text, view.actions.map(action => action.id)])),
    () => {
      const cards: UINode[] = []
      for (const { text, actions } of warningViews.peek()) {
        const buttons: UINode[] = []
        for (const action of actions) buttons.push(SecondaryButton(action.title, action.id, action.run))
        cards.push(UIRow(
          glyph(alertIcon, color.warning, 20),
          UIColumn(label(text, 14), UIRow(buttons).style({ gap: space.xs, flexWrap: "wrap" })).style({ flex: 1, gap: space.xs }),
        ).style({ gap: space.sm, padding: space.sm, borderRadius: radius.control, borderWidth: 1, borderColor: color.warning,
          backgroundColor: color.surface, width: () => wide.value ? "49%" : "100%" }))
      }
      return cards
    })).named("review-warnings").style({ gap: space.xs, flexWrap: "wrap", justifyContent: "space-between",
    flexDirection: () => wide.value ? "row" : "column" })

  // ---- summary, finish ----------------------------------------------------------------------------------------
  const summary = card(
    label(reconstructionSummary(proposal), 18).named("review-summary"),
    label(() => objectsSummary(objectsOf(scene.value).length), 15),
    label(() => scaleSummary(scene.value.calibration.scale_method), 15, () => ownScale() ? color.textPrimary : color.warning).named("review-scale"),
    proposal.quality === "partial" ? label("Часть комнаты не попала в кадр или распознана неуверенно.", 14, color.textSecondary) : null,
    label("Это оценка по фото, а не измерение. Сверьте размеры и добавьте пропущенные препятствия.", 14, color.textSecondary),
  )

  const titleField = TextField("space-title", "Например, Гостиная")
  titleField.value = input.target?.title || "Моя комната"

  const confirm = async () => {
    if (busy.peek()) return
    problem.value = ""
    const title = titleField.value.trim()
    if (!title || title.length > 60) { problem.value = "Введите название — до 60 символов."; reveal(finishCard); return }
    if (!roomKnown(scene.peek())) { problem.value = "Сначала укажите размер комнаты."; reveal(roomCard); return }
    const outside = outsideObjects(scene.peek())
    if (outside.length) {
      problem.value = `«${outside[0].name}» за пределами комнаты. Передвиньте или удалите его.`
      select(outside[0].object_id, true)
      return
    }
    const source = setRoomName(scene.peek(), title)
    busy.value = true
    let spaceId: string, captureId: string | undefined
    try {
      if (input.target) {
        const saved = await appendRoomScan({ target: input.target, scan_id: scanId, title, scene: source })
        spaceId = input.target.space_id
        captureId = saved.capture_id
      } else {
        spaceId = (await createSpace({ request_id: requestId, title, scene: source, scan_id: scanId })).space_id
      }
    } catch (error) {
      problem.value = describeError(error, "Не удалось сохранить комнату. Проверьте интернет и попробуйте ещё раз.")
      busy.value = false
      return
    }
    input.finish()
    busy.value = false
    Router.pop(0, { transition: "none" })
    try {
      await openSceneEditor({ space_id: spaceId, capture_id: captureId, title, source, variant: null, read_only: false })
    } catch (error) {
      console.warn("the editor did not open", String(error))
      toast("Комната сохранена. Откройте её в списке пространств.")
    }
  }

  const removeScan = async () => {
    if (busy.peek()) return
    busy.value = true
    try {
      await deleteScan(scanId)
      input.finish()
      toast("Снимки и результат удалены с сервера")
      Router.pop()
    } catch (error) {
      problem.value = describeError(error, "Не удалось удалить снимки. Попробуйте ещё раз.")
    } finally {
      busy.value = false
      askDelete.value = false
    }
  }

  const finishCard = card(
    label("Сохранение", 20),
    field("Название комнаты", titleField),
    label("Сохранение оставляет оценки. Перед расчётом отдельно проверьте комнату и каждый предмет в редакторе.", 13, color.textSecondary),
    UIColumn(SecondaryButton("Удалить снимки с сервера", "review-delete-scan", () => { askDelete.value = true }, "trash"))
      .style({ display: () => askDelete.value ? "none" : "flex" }),
    UIColumn(
      label("Удалить снимки и результат обработки с сервера? Проверку придётся начать заново.", 14),
      UIRow(
        PrimaryButton("Удалить", "review-delete-yes", () => { void removeScan() }).style({ flex: 1 }),
        SecondaryButton("Отмена", "review-delete-no", () => { askDelete.value = false }).style({ flex: 1 }),
      ).style({ gap: space.xs }),
    ).style({ gap: space.xs, display: () => askDelete.value ? "flex" : "none" }),
  )

  // ---- layout: one column on a phone, photos and plan beside the editing tools on a tablet -------------------
  const onResize = (width: number) => { wide.value = width >= 768 }
  const leftColumn = UIColumn(photoCard, planCard).style({ gap: space.md, width: () => wide.value ? "56%" : "100%" })
  const rightColumn = UIColumn(inspector, listCard, roomCard, finishCard).style({ gap: space.md, width: () => wide.value ? "42%" : "100%" })
  body = UIScrollable(UIColumn(
    summary,
    warningCards,
    UIColumn(leftColumn, rightColumn).style({ gap: space.md, alignItems: "flex-start", justifyContent: "space-between",
      flexDirection: () => wide.value ? "row" : "column" }),
  ).style({ width: "100%", maxWidth: 1120, alignSelf: "center", padding: space.md, gap: space.md, pb: space.md })).style({ flex: 1, flexGrow: 1, flexShrink: 1, minHeight: 0 })

  const header = UIColumn(UIRow(
    IconButton("Назад", "left", "review-back", () => Router.pop()),
    UIColumn(label("Проверьте комнату", 20), label("Оценка по фото — исправьте, что не так", 13, color.textSecondary)).style({ flex: 1, gap: 2 }),
    UIColumn(IconButton("Отменить изменение", "undo", "review-undo", undo)).style({ display: () => canUndo.value ? "flex" : "none" }),
  ).style({ width: "100%", maxWidth: 1120, alignSelf: "center", alignItems: "center", gap: space.sm }))
    .style({ px: space.md, py: space.xs, pt: "safe-top", backgroundColor: color.surface, borderBottomWidth: 1, borderColor: color.border })

  const footer = UIColumn(UIColumn(
    label(() => note.value, 14, color.accentPressed).named("review-note").style({ display: () => note.value && !problem.value ? "flex" : "none" }),
    errorLine(() => problem.value, "review-problem"),
    label("Сохраняем комнату…", 14, color.textSecondary).style({ display: () => busy.value ? "flex" : "none" }),
    PrimaryButton("Сохранить и открыть редактор", "review-confirm", () => { void confirm() }, "check"),
  ).style({ width: "100%", maxWidth: 1120, alignSelf: "center", gap: space.xs, pb: space.sm }))
    .style({ px: space.md, pt: space.sm, pb: "safe-bottom", backgroundColor: color.surface, borderTopWidth: 1, borderColor: color.border })

  let drawing: (() => void)[] = []
  return UIScreen(header, body, footer).named("review").style({ backgroundColor: color.background })
    .onOpen(() => {
      onResize(device.width)
      device.addEventListener("resize", onResize)
      if (!drawing.length) drawing = [effect(drawOverlay), effect(drawPlan)]
    })
    .onClose(() => {
      device.removeEventListener("resize", onResize)
      drawing.forEach(stop => stop())
      drawing = []
    })
}
