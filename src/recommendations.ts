import { addFromCatalog, angularDifference, formatNumber, moveTo, placementIssue, removeObject, rotateBy, withRoom } from "./editor-model"
import { newDialogue, understand, type Dialogue, type Goal, type Intent, type PlanIntent } from "./assistant-intent"
import { answerFromScene, modelContext, modelFailure, validateModelIntent } from "./assistant-context"
import { prepareRoute, requestRoute, type RoutePlan, type RouteRequest } from "./planner"
import { openingSpan, pointOnWall } from "./room"
import { roomAccessibility } from "./scene/accessibility"
import { geometryUsable, placeFootprint, polygonArea, roomBounds, signedDistance } from "./scene/geometry"
import type { PointXZ, SceneDocument } from "./scene/types"
import { assistantAvailable, classifyLayoutRequest } from "./server/assistant.server"
import { findCatalogItem } from "./catalog"
import { Badge, CenteredScreenHeader, Content, DetailScreen, Dialog, ErrorState, FilterChip, HeaderIconButton, IconButton, InteriorPreview, PrimaryButton, ScreenHeader, SecondaryButton,
  TextField, caption, card, color, formatArea, icon, label, radius, space } from "./ui"

type Candidate = { key: string; doc: SceneDocument; name: string; distance: number; request: RouteRequest; score: number; location: string }
type Result = Omit<Candidate, "request" | "score"> & { plan: RoutePlan | null; note?: string }
export function proposeEdit(source: SceneDocument, current: SceneDocument, intent: Extract<Intent, { kind: "edit" }>, keep: string[]): Result | string {
  const room = current.rooms[0]
  if (intent.action === "remove") {
    const object = room.objects.find(item => item.object_id === intent.id)
    if (!object) return "Предмет больше не найден на плане."
    if (keep.includes(object.object_id) || object.mobility === "fixed") return `«${object.name}» останется на месте.`
    return { key: `remove:${object.object_id}`, doc: withRoom(current, removeObject(room, object.object_id)), name: object.name,
      location: "убрать из варианта", distance: 0, plan: null, note: object.physical_kind === "existing" ? "Маршрут выноса мебели из комнаты не рассчитан." : undefined }
  }
  const item = findCatalogItem(intent.id)
  if (!item) return "Модель отсутствует в каталоге."
  if (!geometryUsable(source, room) || room.objects.some(object => !geometryUsable(source, object)))
    return "Подтвердите размеры комнаты и мебели в редакторе, чтобы проверить место для новой модели."
  if (item.dimensions.height_m > room.height_m) return "Модель из каталога выше потолка комнаты."
  const addition = addFromCatalog(room, item)
  if (addition.ok === false) return addition.issue.message
  return { key: `add:${item.asset_id}`, doc: withRoom(current, addition.room), name: item.name,
    location: "добавить в вариант", distance: 0, plan: null, note: "Место проверено для размеров модели из каталога. Перед покупкой сверьте размеры выбранной мебели." }
}
const quickQuestions = [
  ["passage", "Как освободить проход к двери?"],
  ["window", "Где лучше поставить рабочий стол?"],
  ["center", "Как сделать комнату просторнее?"],
] as const

export function layoutCandidates(source: SceneDocument, current: SceneDocument, goal: Goal, protectedIds: string[] = [],
  excluded: ReadonlySet<string> = new Set(), targetIds: string[] = [], otherWall = false): Candidate[] {
  const room = current.rooms[0]
  if (!geometryUsable(source, room)) return []
  const bounds = roomBounds(room)
  const center = { x: bounds.min_x + bounds.width / 2, z: bounds.min_z + bounds.depth / 2 }
  const windows = room.openings.flatMap(opening => {
    const span = opening.kind === "window" ? openingSpan(room, opening) : null
    return span ? [span] : []
  })
  const clearOpening = goal === "passage" || goal === "free_window"
  const passagePoints = clearOpening ? room.openings.flatMap(opening => {
    const isTarget = goal === "free_window" ? opening.kind === "window" : opening.kind !== "window"
    const span = isTarget ? openingSpan(room, opening) : null
    const reach = Math.min(1.2, opening.keep_clear_m ?? 1.2, bounds.width / 2, bounds.depth / 2)
    return span ? [0.25, 0.5, 0.75, 1].map(fraction =>
      pointOnWall(span.wall, (span.start + span.end) / 2, fraction * reach)) : []
  }) : []
  if (clearOpening && !passagePoints.length) return []
  const candidates: Candidate[] = []
  for (const object of room.objects) {
    if (object.physical_kind !== "existing" || object.mobility === "fixed" || !geometryUsable(source, object) ||
      protectedIds.includes(object.object_id) || (targetIds.length && !targetIds.includes(object.object_id))) continue
    if (goal === "window" && !targetIds.length && object.category !== "table" && object.category !== "desk") continue
    if (goal === "sofa_wall" && object.category !== "sofa") continue
    const { x, z } = object.position
    const shape = placeFootprint(object.footprint_xz, { x: 0, z: 0, yaw_deg: object.yaw_deg })
    const reachX = Math.max(...shape.map(point => Math.abs(point.x))) + 0.12
    const reachZ = Math.max(...shape.map(point => Math.abs(point.z))) + 0.12
    const scoreFromCenter = (p: PointXZ) => Math.hypot(p.x - center.x, p.z - center.z)
    const scoreFromPassage = (p: PointXZ) => Math.min(...passagePoints.map(sample =>
      -signedDistance(shape.map(vertex => ({ x: vertex.x + p.x, z: vertex.z + p.z })), sample)))
    if (clearOpening && scoreFromPassage({ x, z }) > 0.65) continue
    const wallTargets = [
      { point: { x: bounds.min_x + reachX, z }, location: "к левой стене" },
      { point: { x: bounds.min_x + bounds.width - reachX, z }, location: "к правой стене" },
      { point: { x, z: bounds.min_z + reachZ }, location: "к дальней стене" },
      { point: { x, z: bounds.min_z + bounds.depth - reachZ }, location: "к ближней стене" },
    ]
    const travel = (p: PointXZ) => Math.hypot(p.x - x, p.z - z)
    const closest = goal === "sofa_wall" || otherWall ? wallTargets.reduce((a, b) => travel(a.point) <= travel(b.point) ? a : b) : null
    const targets: { point: PointXZ; score: (p: PointXZ) => number; location: string }[] = goal === "window"
      ? windows.map(({ wall, start, end }) => {
        const along = (start + end) / 2
        const midpoint = pointOnWall(wall, along)
        return { point: pointOnWall(wall, along, Math.abs(wall.nx) > 0.5 ? reachX : reachZ),
          score: (p: PointXZ) => -Math.hypot(p.x - midpoint.x, p.z - midpoint.z), location: `к окну на стене ${wall.index + 1}` }
      }) : wallTargets.filter(target => target !== closest)
        .map(target => ({ ...target, score: (goal === "sofa_wall" || goal === "wall") ? travel : clearOpening ? scoreFromPassage : scoreFromCenter }))
    for (const { point, score, location } of targets) {
      const improvement = score(point) - score({ x, z })
      if (improvement < 0.2) continue
      const key = `${object.object_id}:${point.x.toFixed(2)}:${point.z.toFixed(2)}`
      if (excluded.has(key)) continue
      const result = moveTo(room, object.object_id, point.x, point.z)
      if (!result.ok || result.warning) continue
      const doc = withRoom(current, result.room)
      const prepared = prepareRoute(source, doc)
      if (!prepared.ok || protectedIds.some(id => prepared.request.goals[id])) continue
      candidates.push({ key, doc, name: object.name, distance: travel(point), request: prepared.request,
        score: (goal === "sofa_wall" || goal === "wall") ? 1 / (1 + improvement) : improvement, location })
    }
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 4)
}

export function candidatesFor(source: SceneDocument, current: SceneDocument, intent: PlanIntent, keep: string[], shown: ReadonlySet<string>): { candidates: Candidate[]; failure?: string } {
  const room = current.rooms[0]
  const { goal, ids } = intent
  const selected = room.objects.filter(object => ids.includes(object.object_id))
  const locked = selected.find(object => keep.includes(object.object_id) || object.mobility === "fixed")
  if (locked) return { candidates: [], failure: `«${locked.name}» останется на месте. Выберите другой предмет или измените ограничение.` }
  if (selected.some(object => object.physical_kind === "virtual")) return { candidates: [],
    failure: "Этот предмет пока только на плане. Положение можно изменить в редакторе." }
  if (goal !== "shift" && goal !== "rotate" && goal !== "swap")
    return { candidates: layoutCandidates(source, current, goal, keep, shown, ids, intent.otherWall) }

  const object = room.objects.find(item => item.object_id === ids[0])
  if (!object) return { candidates: [] }
  let draft = room
  let location: string
  if (goal === "swap") {
    const other = room.objects.find(item => item.object_id === ids[1] && item.object_id !== object.object_id)
    if (!other) return { candidates: [] }
    draft = { ...room, objects: room.objects.map(item => item === object ? { ...item, position: other.position }
      : item === other ? { ...item, position: object.position } : item) }
    for (const item of draft.objects.filter(item => ids.includes(item.object_id))) {
      const issue = placementIssue(draft, item)
      if (issue) return { candidates: [], failure: issue.message }
    }
    location = `и ${other.name} поменяются местами`
  } else {
    const amount = intent.amount ?? 0
    const dx = intent.direction === "left" ? -amount : intent.direction === "right" ? amount : 0
    const dz = intent.direction === "back" ? -amount : intent.direction === "front" ? amount : 0
    const result = goal === "rotate" ? rotateBy(room, object.object_id, amount)
      : moveTo(room, object.object_id, object.position.x + dx, object.position.z + dz)
    if (result.ok === false) return { candidates: [], failure: result.issue.message }
    if (result.warning) return { candidates: [], failure: result.warning.message }
    draft = result.room
    location = goal === "rotate" ? `повернётся на ${Math.abs(angularDifference(object.yaw_deg, result.object.yaw_deg))}°` : "сместится по плану"
  }
  const doc = withRoom(current, draft)
  const route = prepareRoute(source, doc)
  if (route.ok === false) return { candidates: [], failure: route.block.message }
  if (keep.some(id => route.request.goals[id])) return { candidates: [], failure: "Маршрут от исходной расстановки потребовал бы перемещения предмета, который нужно сохранить на месте." }
  const next = draft.objects.find(item => item.object_id === object.object_id)!
  const key = `${ids.join(",")}:${next.position.x}:${next.position.z}:${next.yaw_deg}`
  return { candidates: shown.has(key) ? [] : [{ key, doc, request: route.request, name: object.name, location,
    distance: Math.hypot(next.position.x - object.position.x, next.position.z - object.position.z), score: 0 }] }
}

function preview(doc: SceneDocument, height = 150) {
  const room = doc.rooms[0]
  return InteriorPreview({ polygon: room.floor_polygon_xz, items: room.objects.map(({ position, yaw_deg, dimensions, category }) => ({
    x: position.x, z: position.z, yaw_deg, width_m: dimensions.width_m, depth_m: dimensions.depth_m, category,
  })) }, height)
}

export function recommendationsScreen(source: SceneDocument, current: SceneDocument,
  apply: (doc: SceneDocument, plan: RoutePlan | null, memory: Dialogue) => boolean | (() => void) | Promise<boolean | (() => void)>,
  context: { changeRoom?: () => void; variantTitle?: string; dialogue?: Dialogue; revision?: number } = {}) {
  const busy = signal(false)
  const hasModel = signal(false), useModel = signal(false)
  const results = signal<Result[]>([])
  const memory = context.dialogue ?? newDialogue()
  const room = current.rooms[0]
  const protectedIds = signal(memory.protectedIds.filter(id => room.objects.some(object => object.object_id === id)))
  const showProtected = signal(false)
  const messages = signal(memory.messages)
  const retryModel = signal("")
  const phase = signal(""), input = signal("")
  const field = TextField("assistant-message", "Что изменить в комнате?", { maxLength: 600 })
  field.onChange(value => { input.value = value }).onSubmit(() => send())
  const movable = room.objects.filter(object => object.physical_kind === "existing" && object.mobility !== "fixed")
  let lastSearch = ""
  let shown = new Set<string>()
  let generation = 0
  const cancel = () => { generation++; busy.value = false }
  const speak = (role: "user" | "assistant", text: string) => {
    memory.messages = [...messages.peek().slice(-15), { role, text }]
    messages.value = memory.messages
    setTimeout(() => feed.scrollToEnd(true), 35)
  }

  async function seek(text: string, repeat = false) {
    if (busy.peek() || !text) return
    const id = ++generation
    retryModel.value = ""
    if (!repeat) speak("user", text)
    const parsed = understand(text, room, memory)
    let intent = parsed.intent
    if (parsed.keep.length) {
      memory.protectedIds = [...new Set([...protectedIds.peek(), ...parsed.keep])]
      protectedIds.value = memory.protectedIds
      results.value = []
      const names = room.objects.filter(object => parsed.keep.includes(object.object_id)).map(object => object.name)
      if (intent.kind !== "reply" || intent.topic !== "keep") speak("assistant", `Оставлю на месте: ${names.join(", ")}.`)
    }
    if (intent.kind === "reply" && intent.topic === "unknown") {
      if (useModel.peek()) {
        phase.value = "Уточняем цель…"
        busy.value = true
        try {
          const outcome = validateModelIntent(await classifyLayoutRequest(text, modelContext(source, current, memory, context.revision ?? 0)), room, protectedIds.peek())
          if (id !== generation) return
          if (outcome === false) {
            retryModel.value = text
            speak("assistant", "Ответ языковой модели не прошёл проверку. Работаю в ограниченном режиме.")
          } else if (outcome) intent = outcome
        } catch (error) {
          if (id !== generation) return
          retryModel.value = text
          speak("assistant", modelFailure(error))
        }
        if (id !== generation) return
        busy.value = false
      } else {
        speak("assistant", "Работаю в ограниченном режиме. Назовите предмет или укажите зону, которую хотите изменить.")
        return
      }
    }
    if (intent.kind === "reply") {
      speak("assistant", intent.topic === "keep" && parsed.keep.length
        ? `Оставлю на месте: ${room.objects.filter(object => parsed.keep.includes(object.object_id)).map(object => object.name).join(", ")}.`
        : intent.text)
      return
    }
    if (intent.kind === "question") {
      results.value = []
      if (intent.target) memory.target = intent.target
      memory.pendingAmount = intent.pendingAmount
      memory.clarification = intent.choices && intent.original ? { ids: intent.choices, original: intent.original } : undefined
      speak("assistant", intent.text)
      return
    }
    memory.clarification = undefined
    if (intent.kind === "edit") {
      const proposal = proposeEdit(source, current, intent, protectedIds.peek())
      results.value = typeof proposal === "string" ? [] : [proposal]
      speak("assistant", typeof proposal === "string" ? proposal : `Подготовил изменение плана: «${proposal.name}» — ${proposal.location}. Откройте вариант для сравнения.`)
      return
    }
    if (intent.ids.length === 1) memory.target = intent.ids[0]
    if (intent.kind === "info") {
      speak("assistant", answerFromScene(source, current, intent, protectedIds.peek()))
      return
    }
    memory.pendingAmount = undefined
    const { goal, alternative } = intent
    const search = JSON.stringify([goal, intent.ids, intent.direction, intent.amount, protectedIds.peek()])
    if (!alternative || search !== lastSearch) shown = new Set()
    lastSearch = search
    memory.plan = intent
    results.value = []
    const unchecked = room.objects.filter(object => object.physical_kind === "existing" && !geometryUsable(source, object))
    if (!geometryUsable(source, room) || unchecked.length) {
      speak("assistant", "Подтвердите размеры комнаты и мебели в редакторе, чтобы проверить маршрут.")
      void Router.push(DetailScreen("assistant-dimensions", ScreenHeader("Нужно уточнить размеры", "assistant-dimensions-back", () => Router.pop()), Content(600,
        preview(current),
        card(label("Что проверить", 20),
          geometryUsable(source, room) ? null : caption("Контур и размеры комнаты"),
          ...unchecked.map(object => caption(object.name))),
        caption("Проверьте отмеченные размеры в редакторе, затем повторите запрос. Для неподтверждённых размеров маршрут не рассчитывается."),
        PrimaryButton("Понятно", "assistant-dimensions-close", () => Router.pop(), "check"),
      ), true))
      return
    }
    if ((goal === "window" || goal === "free_window") && !room.openings.some(opening => opening.kind === "window")) {
      speak("assistant", "Отметьте окно на плане в разделе «Двери и окна» редактора.")
      return
    }
    if (goal === "passage" && !room.openings.some(opening => opening.kind !== "window")) {
      speak("assistant", "Отметьте дверь или открытый проём в редакторе, чтобы проверить проход.")
      return
    }
    if (goal === "window" && !intent.ids.length && !room.objects.some(object => object.category === "table" || object.category === "desk")) {
      speak("assistant", "В модели пока нет стола. Его можно добавить из каталога и проверить положение в редакторе.")
      return
    }
    const { candidates, failure: placementFailure } = candidatesFor(source, current, intent, protectedIds.peek(), shown)
    if (!candidates.length) {
      speak("assistant", placementFailure || (alternative && shown.size ? "Других вариантов для этой цели пока нет. Попробуйте изменить ограничения."
        : "На текущем плане не нашлось подходящего места для этой задачи."))
      return
    }
    phase.value = "Проверяем маршруты…"
    busy.value = true
    let failure = ""
    const verified: Result[] = []
    for (const candidate of candidates) {
      const outcome = await requestRoute(candidate.request)
      if (id !== generation) return
      if (outcome.ok === true) {
        verified.push({ ...candidate, plan: outcome.plan })
        if (verified.length === (intent.limit ?? 3)) break
      } else if (outcome.status === "error") { failure = outcome.message; break }
      else if (outcome.status === "search_budget_exhausted" || outcome.status === "invalid_response") failure = outcome.message
    }
    busy.value = false
    results.value = verified
    for (const item of verified) shown.add(item.key)
    speak("assistant", verified.length ? `Проверенные варианты: ${verified.map(item => `${item.name} ${item.location}`).join("; ")}. Откройте вариант для сравнения.`
      : failure || "Планировщик не подтвердил ни одного варианта для этой цели.")
  }
  function send() {
    const text = field.value.trim()
    if (!text || busy.peek()) return
    field.value = ""
    input.value = ""
    field.blur()
    void seek(text)
  }

  const openResult = (result: Result, index: number, fromComparison = false) => {
    const warning = signal("")
    const before = roomAccessibility(room), after = roomAccessibility(result.doc.rooms[0])
    let confirming = false
    let confirmation = 0
    const accept = async () => {
      if (confirming) return
      confirming = true
      warning.value = ""
      const beforeConfirm = confirmation
      let accepted: boolean | (() => void)
      try { accepted = await apply(result.doc, result.plan, memory) }
      catch { warning.value = "Не удалось проверить актуальность комнаты. Повторите попытку."; return }
      finally { confirming = false }
      if (beforeConfirm !== confirmation) return
      if (!accepted) { warning.value = "Сцена изменилась. Откройте актуальную комнату и сформируйте новый вариант."; return }
      Router.pop(undefined, { transition: "none" })
      Router.pop(undefined, { transition: "none" })
      if (fromComparison) Router.pop(undefined, { transition: "none" })
      Router.pop(undefined, { transition: "none" })
      if (typeof accepted === "function") accepted()
    }
    const confirm = () => {
      confirmation++
      warning.value = ""
      void Router.push(DetailScreen("assistant-apply", CenteredScreenHeader("Применить вариант", "assistant-apply-back", () => Router.pop()), Content(600,
        preview(result.doc),
        label(`${result.name} ${result.location}`, 22),
        caption(result.plan ? "Редактор откроет предложенную расстановку и проверенный маршрут. Исходный план сохранится."
          : "Изменение попадёт в рабочий вариант редактора. Исходный план сохранится."),
        ErrorState(() => warning.value),
        PrimaryButton("Подтвердить", "recommendation-confirm", () => { void accept() }, "check"),
      ), true).onClose(() => { confirmation++ }))
    }
    void Router.push(DetailScreen("assistant-result", CenteredScreenHeader("AI-ассистент", "assistant-result-back", () => Router.pop()), Content(640,
      label(`${result.name} ${result.location}`, 25),
      result.distance > 0 ? caption(`Смещение на ${Math.round(result.distance * 100)} см относительно текущей расстановки.`) : null,
      UIRow(
        UIColumn(caption("Сейчас"), preview(current)).style({ flex: 1, gap: space.xs }),
        UIColumn(caption("Предложение"), preview(result.doc)).style({ flex: 1, gap: space.xs }),
      ).style({ gap: space.sm }),
      result.plan ? card(Badge("Планировщик подтвердил маршрут", "accent", "check"),
        caption(`Перемещений по плану: ${result.plan.steps.length}.`),
        before && after ? caption(`Связная зона для прохода 60 см · ${formatNumber(before.connectedAreaM2, 1)} → ${formatNumber(after.connectedAreaM2, 1)} м²`) : null,
        ...result.plan.notes.map(note => caption(note))) : result.note ? card(caption(result.note)) : null,
      PrimaryButton("Применить к варианту", "recommendation-apply", confirm, "right"),
    ), true))
  }
  const openComparison = () => {
    void Router.push(DetailScreen("assistant-compare", ScreenHeader("Сравнение предложений", "assistant-compare-back", () => Router.pop()), Content(760,
      ...results.peek().map((result, index) => card(label(`Вариант ${index + 1}`, 20), preview(result.doc),
        caption(`${result.name} ${result.location} · ${Math.round(result.distance * 100)} см`),
        SecondaryButton("Открыть вариант", `assistant-compare-result-${index}`, () => openResult(result, index, true), "right"))),
    ), true))
  }
  const feed = UIScrollable(Content(620,
    card(UIRow(preview(current, 48).style({ width: 58 }), UIColumn(label(room.name, 15).style({ fontWeight: "600" }),
      label(`${formatArea(polygonArea(room.floor_polygon_xz))}${context.variantTitle ? ` · ${context.variantTitle}` : ""}`, 11, color.textSecondary))
      .style({ gap: 2, flex: 1, minWidth: 0 }),
      context.changeRoom ? SecondaryButton("Сменить", "assistant-change-room", context.changeRoom).style({ minHeight: 44 }) : null,
    ).style({ alignItems: "center", gap: space.sm })).style({ padding: space.xs, borderRadius: 12 }),
    chatBubble("assistant", "Помогу изменить вашу комнату. Расскажите, что хотите улучшить. Учту размеры комнаты и мебели."),
    UIColumn(
      label("Попробуйте спросить", 16).style({ fontWeight: "600" }),
      caption("Нажмите, чтобы вставить запрос."),
      ...quickQuestions.map(([goal, title]) => UIButton(UIRow(
        label(title, 13).style({ flex: 1, flexShrink: 1 }),
        icon("plus", color.accent, 16),
      ).style({ width: "100%", alignItems: "center", pointerEvents: "none" }))
        .named(`recommend-${goal}`).onClick(() => {
          if (busy.peek()) return
          field.value = title
          input.value = title
          field.focus()
        }).style({ minHeight: 44, px: 14, borderRadius: 12, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border,
          justifyContent: "center", $pressed: { opacity: 0.75 } })),
      label("Предложения можно проверить в редакторе.", 11, color.textSecondary).style({ mt: 6 }),
    ).style({ gap: 7 }),
    UIColumn(
      SecondaryButton(() => showProtected.value ? "Готово" : "Что оставить на месте", "assistant-protect", () => { showProtected.value = !showProtected.peek() }, "lock"),
      UIRow(movable.map(object => FilterChip(object.name, `assistant-keep-${object.object_id}`,
        () => protectedIds.value.includes(object.object_id), () => {
          const before = protectedIds.peek()
          protectedIds.value = before.includes(object.object_id) ? before.filter(id => id !== object.object_id) : [...before, object.object_id]
          memory.protectedIds = protectedIds.peek()
          cancel()
          results.value = []
        }))).style({ display: () => showProtected.value ? "flex" : "none", flexWrap: "wrap", gap: space.xs }),
    ).style({ gap: space.xs, display: () => movable.length && showProtected.value ? "flex" : "none" }),
    UIColumn(FilterChip("Языковая модель для свободных формулировок", "assistant-model", () => useModel.value,
      () => { useModel.value = !useModel.peek() }), caption("При включении модели LeCodes получит запрос, краткий контекст комнаты и последние сообщения. Фото не отправляются."))
      .style({ display: () => hasModel.value ? "flex" : "none", gap: space.xs }),
    UIColumn(() => messages.value.map(message => chatBubble(message.role, message.text))).style({ gap: space.sm }),
    UIColumn(SecondaryButton("Повторить запрос", "assistant-retry-model", () => { void seek(retryModel.peek(), true) }))
      .style({ display: () => retryModel.value && !busy.value ? "flex" : "none" }),
    UIColumn(label(() => phase.value, 15, color.accentPressed), SecondaryButton("Отменить", "recommendations-cancel", () => {
      cancel(); speak("assistant", "Поиск остановлен. Можно уточнить задачу или повторить запрос.")
    })).style({ display: () => busy.value ? "flex" : "none", gap: space.xs }),
    UIColumn(() => results.value.map((result, index) => index === 0 ? card(preview(result.doc),
      label(`${result.name} ${result.location}`, 20), caption(result.plan ? "Расстановка с проверенным маршрутом" : "Изменение плана"),
      PrimaryButton("Открыть вариант", "recommendation-0", () => openResult(result, 0), "right"))
      : SecondaryButton(`${index + 1}. ${result.name} ${result.location}`, `recommendation-${index}`,
        () => openResult(result, index), "right"))).style({ gap: space.xs }),
    UIColumn(SecondaryButton("Сравнить предложения", "assistant-compare-open", openComparison, "layers"))
      .style({ display: () => results.value.length > 1 ? "flex" : "none" }),
  )).style({ flex: 1, keyboardDismissMode: "interactive" })
  const composer = UIColumn(
    UIRow(field.style({ flex: 1, width: undefined, minWidth: 0, enterKey: "send", minHeight: 44, fontSize: 13, borderWidth: 0 }),
      IconButton("Отправить", "assistantSend", "assistant-send", send, color.surface).style({ width: 48, height: 48, flexShrink: 0,
        borderWidth: 0, backgroundColor: () => input.value.trim() && !busy.value ? color.primary : color.disabled,
        $pressed: { backgroundColor: color.primaryPressed } }))
      .style({ gap: 4, alignItems: "center", backgroundColor: color.surface, borderRadius: 12,
        borderWidth: 1, borderColor: color.border, padding: 3 }),
  ).style({ width: "100%", maxWidth: 620, alignSelf: "center", px: space.xl, py: space.sm, gap: 4,
    backgroundColor: color.background, borderTopWidth: 1, borderColor: color.border })
  const actions = () => {
    const menu = Dialog("assistant-actions", "Действия ассистента",
      SecondaryButton("Что оставить на месте", "assistant-actions-protect", () => { menu.hide(); showProtected.value = true }),
      SecondaryButton("Закрыть", "assistant-actions-close", () => menu.hide()))
    menu.show()
  }
  return UIScreen(CenteredScreenHeader("AI-ассистент", "recommendations-back", () => Router.pop(),
    HeaderIconButton("Действия ассистента", "more", "recommendations-more-actions", actions)), feed, composer)
    .named("recommendations").style({ backgroundColor: color.background, pt: "safe-top", pb: "safe-bottom" })
    .onOpen(() => { void assistantAvailable().then(value => { hasModel.value = value }, () => {}) }).onClose(cancel)
}

function chatBubble(role: "user" | "assistant", text: string) {
  const mine = role === "user"
  const bubble = UIColumn(label(text, 14, mine ? color.surface : color.textPrimary)).style({
    padding: space.sm, borderRadius: radius.control, backgroundColor: mine ? color.primary : color.surface,
    borderWidth: 1, borderColor: mine ? color.primary : color.border })
  return UIColumn(mine ? label("Вы", 11, color.textSecondary).style({ textAlign: "right" })
    : UIRow(icon("assistantSpark", color.accent, 14), label("MoveLogic AI", 12, color.textSecondary))
      .style({ gap: space.xxs, alignItems: "center" }), bubble)
    .style({ alignSelf: mine ? "flex-end" : "flex-start", maxWidth: "88%", flexShrink: 1, gap: space.xxs })
}
