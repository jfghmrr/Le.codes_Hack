/**
 * The editor's widgets over the 3D stage: top bar, view controls, the edit / compare / plan panel, the catalog
 * and dialogs. Everything reads the controller's signals and calls its actions; no editing logic lives here.
 */
import type { Dimensions, SceneDocument, SceneObject } from "./scene/types"
import type { RouteBlock, RouteInstruction } from "./planner"
import type { ViewMode } from "./editor-stage"
import { groupNames, searchCatalog, type CatalogGroup, type CatalogItem } from "./catalog"
import { furniturePreview } from "./furniture-preview"
import { estimatedObjects, findObject, formatNumber, formatPose, formatSize, kindLabel, sizeNames, statusLabels, summarizeChanges,
  uncertaintyText, type Issue } from "./editor-model"
import { ActionRow, Content, DetailScreen, Divider, InteriorPreview, Notice as UiNotice, PrimaryButton, ScreenHeader, caption, color, formatArea, radius, space } from "./ui"
import { planPreview } from "./server/scene"
import { geometryUsable, polygonArea, roomBounds } from "./scene/geometry"

export type Tone = "info" | "error" | "success"
export type Notice = { text: string; tone: Tone }
export type PlanView = {
  phase: "loading" | "ready" | "failed"
  title: string
  message: string
  instructions: RouteInstruction[]
  current: number
  playing: boolean
  done: boolean
  notes: string[]
}
export type SaveInfo = { variant_id: string; revision: number; title: string } | null
export type SizeAxis = keyof Dimensions

export type EditorController = {
  title: string
  readOnly: boolean
  local: boolean
  demo: boolean
  source: SceneDocument
  compareBase: SceneDocument
  wide: Signal<boolean>
  doc: Signal<SceneDocument>
  selected: Signal<string | null>
  notice: Signal<Notice>
  mode: Signal<"edit" | "compare" | "plan">
  compareSide: Signal<"before" | "after">
  view: Signal<ViewMode>
  tool: Signal<"none" | "size">
  sizeAxis: Signal<SizeAxis>
  catalog: Signal<"closed" | "add" | "replace">
  catalogQuery: Signal<string>
  catalogGroup: Signal<CatalogGroup | "all">
  block: Signal<RouteBlock | null>
  plan: Signal<PlanView | null>
  history: Signal<{ undo: boolean; redo: boolean }>
  saved: Signal<SaveInfo>
  dirty: Computed<boolean>
  issues: Computed<Map<string, Issue>>
  signedIn: Signal<boolean>
  saving: Signal<boolean>
  measureAsk: Signal<boolean>
  roomReview: Signal<boolean>
  objectReview: Signal<string | null>
  saveAsk: Signal<boolean>
  conflictAsk: Signal<boolean>
  leaveAsk: Signal<boolean>
  toggleSelection(id: string | null): void
  nudge(screenX: number, screenY: number): boolean
  rotate(degrees: number): boolean
  toggleLock(): void
  toggleTool(tool: "size"): void
  adjustSize(delta: number): void
  answerMeasure(confirmed: boolean): void
  askObjectReview(id: string): void
  answerObjectReview(confirmed: boolean): void
  askRoomReview(): void
  answerRoomReview(confirmed: boolean): void
  remove(): void
  openCatalog(mode: "add" | "replace"): void
  closeCatalog(): void
  pick(item: CatalogItem): void
  undo(): void
  redo(): void
  setView(view: ViewMode): void
  turn(): void
  zoom(factor: number): void
  toggleCompare(): void
  showSide(side: "before" | "after"): void
  requestPlan(): void
  openRecommendations(): void
  openOpenings(): void
  resolveBlock(): void
  closePlan(): void
  togglePlay(): void
  step(delta: number): void
  repeat(): void
  askSave(): void
  save(asNew: boolean, title: string): void
  resolveConflict(choice: "reload" | "new" | "cancel"): void
  back(): void
  leave(confirmed: boolean): void
  publish(): void
}

// ---- Primitives ------------------------------------------------------------------------------------------------

const icons = {
  back: assetIcon("lucide:arrow-left"), left: assetIcon("lucide:arrow-left"), right: assetIcon("lucide:arrow-right"),
  up: assetIcon("lucide:arrow-up"), down: assetIcon("lucide:arrow-down"), ccw: assetIcon("lucide:rotate-ccw"),
  cw: assetIcon("lucide:rotate-cw"),
  ruler: assetIcon("lucide:ruler"), replace: assetIcon("lucide:repeat-2"), trash: assetIcon("lucide:trash-2"),
  plus: assetIcon("lucide:plus"), minus: assetIcon("lucide:minus"), close: assetIcon("lucide:x"),
  undo: assetIcon("lucide:undo-2"), redo: assetIcon("lucide:redo-2"), route: assetIcon("lucide:route"),
  play: assetIcon("lucide:play"), pause: assetIcon("lucide:pause"), prev: assetIcon("lucide:skip-back"),
  next: assetIcon("lucide:skip-forward"), repeat: assetIcon("lucide:repeat"), turn: assetIcon("lucide:rotate-3d"),
  zoomIn: assetIcon("lucide:zoom-in"), zoomOut: assetIcon("lucide:zoom-out"),
  check: assetIcon("lucide:check"), alert: assetIcon("lucide:circle-alert"), info: assetIcon("lucide:info"),
  share: assetIcon("lucide:share-2"), save: assetIcon("lucide:bookmark"),
  ideas: assetIcon("lucide:wand-sparkles"), lock: assetIcon("lucide:lock"), clock: assetIcon("lucide:clock"),
} as const
type Glyph = keyof typeof icons

const glyph = (name: Glyph, tint: string | (() => string) = color.textPrimary, size = 20) =>
  UIImage(icons[name]).style({ width: size, height: size, tintColor: tint, flexShrink: 0 })

const text = (value: string | (() => string), size: number | (() => number) = 15, tint: string | (() => string) = color.textPrimary, weight: "400" | "600" = "400") =>
  UIText(value).style({ color: tint, fontSize: size, fontWeight: weight })

const shown = (condition: () => boolean) => () => condition() ? "flex" as const : "none" as const

/** Square 44 px tool; the long press says what it does. `alternate` swaps the icon while its condition holds. */
function tool(name: string, icon: Glyph, title: string, action: () => void, active: () => boolean = () => false,
  alternate: { icon: Glyph; when: () => boolean } | null = null, hold?: (event: LongPressEvent<UIButton>) => void) {
  const tint = () => active() ? color.accentPressed : color.textPrimary
  const iconNode = alternate
    ? UIRow(glyph(icon, tint).style({ display: shown(() => !alternate.when()) }), glyph(alternate.icon, tint).style({ display: shown(alternate.when) }))
    : UIRow(glyph(icon, tint))
  return UIButton(iconNode.style({ pointerEvents: "none" })).named(name).onClick(action).onLongPress(hold ?? (() => toast(title)))
    .style({ width: 44, height: 44, borderRadius: radius.control, borderWidth: 1, alignItems: "center", justifyContent: "center",
      borderColor: () => active() ? color.accent : color.border, backgroundColor: () => active() ? color.accentSoft : color.surface,
      $pressed: { backgroundColor: color.accentSoft }, $focused: { borderColor: color.accentPressed, borderWidth: 2 } })
}

/** A tap edits once; a long press repeats until the gesture ends or the placement is blocked. */
function movementTool(ctl: EditorController, name: string, icon: Glyph, title: string, step: () => boolean) {
  return tool(name, icon, title, step, undefined, null, event => {
    const selected = ctl.selected.peek()
    let timer: number | undefined
    const stop = () => { clearInterval(timer); timer = undefined }
    event.track({
      onEnd: stop, onCancel: stop,
      onMove: ({ deltaX, deltaY }) => { if (Math.hypot(deltaX, deltaY) > 16) stop() },
    })
    if (selected === null || !step()) return
    timer = setInterval(() => {
      if (ctl.selected.peek() !== selected || !step()) stop()
    }, 130)
  })
}

/** 44 px high button with an icon and a short label. */
function action(name: string, icon: Glyph | null, label: string | (() => string), run: () => void, kind: "primary" | "secondary" | "danger" = "secondary", compact = () => false) {
  const tint = kind === "primary" ? color.surface : kind === "danger" ? color.error : color.textPrimary
  return UIButton(UIRow(icon ? glyph(icon, tint, 18).style({ display: shown(() => !compact()) }) : null,
    text(label, () => compact() ? 12 : 14, tint, "600").style({ flexShrink: 1 }))
    .style({ gap: space.xs, alignItems: "center", justifyContent: "center", pointerEvents: "none" }))
    .named(name).onClick(run)
    .style({ minHeight: () => compact() ? 38 : 44, px: () => compact() ? space.xs : space.sm, borderRadius: radius.control, borderWidth: 1, alignItems: "center", justifyContent: "center",
      borderColor: kind === "primary" ? color.primary : color.border,
      backgroundColor: kind === "primary" ? color.primary : color.surface,
      $pressed: { backgroundColor: kind === "primary" ? color.primaryPressed : color.surfaceSecondary },
      $focused: { borderColor: color.accentPressed, borderWidth: 2 } })
}

function chip(name: string, label: () => string, selected: () => boolean, run: () => void, marker: () => string | null = () => null) {
  return UIButton(UIRow(
    UIColumn().style({ width: 8, height: 8, borderRadius: 4, backgroundColor: () => marker() ?? "transparent", display: () => marker() ? "flex" : "none" }),
    text(label, 14, () => selected() ? color.accentPressed : color.textPrimary, "600"),
  ).style({ gap: 6, alignItems: "center", pointerEvents: "none" }))
    .named(name).onClick(run)
    .style({ minHeight: 44, px: space.sm, borderRadius: radius.control, borderWidth: 1, justifyContent: "center",
      borderColor: () => selected() ? color.accent : color.border,
      backgroundColor: () => selected() ? color.accentSoft : color.surface,
      $pressed: { backgroundColor: color.accentSoft }, $focused: { borderColor: color.accentPressed, borderWidth: 2 } })
}

const strip = (...children: UINodeChild[]) =>
  UIScrollable(UIRow(children).style({ gap: space.xs, pr: space.xs, alignItems: "center" }))
    .style({ scrollDirection: "horizontal", height: 46, flexShrink: 0 })

const surfaceStyle = { backgroundColor: color.surface, borderColor: color.border, borderWidth: 1, borderRadius: radius.card,
  boxShadow: "0 8px 24px rgba(23, 23, 23, 0.08)" } as const

// ---- Top bar and view controls ---------------------------------------------------------------------------------

function subtitle(ctl: EditorController): string {
  if (ctl.demo) return "Демо · не сохраняется"
  if (ctl.local) return "Черновик · не сохраняется"
  if (ctl.readOnly) return "Просмотр"
  if (ctl.saving.value) return "Сохраняем…"
  const saved = ctl.saved.value
  if (ctl.dirty.value) return "Есть несохранённые изменения"
  return saved ? `Сохранено · ${saved.title}` : "Новый вариант"
}

export function topBar(ctl: EditorController) {
  const canPublish = () => !ctl.local && !ctl.readOnly && ctl.signedIn.value && !!ctl.saved.value && !ctl.dirty.value
  const canSave = () => !ctl.local && !ctl.readOnly && !canPublish()
  const segment = (view: ViewMode, label: string) =>
    UIButton(text(label, 14, () => ctl.view.value === view ? color.surface : color.textPrimary, "600")).named(`view-${view}`)
      .onClick(() => ctl.setView(view)).style({ width: 44, height: 44, borderRadius: 22, justifyContent: "center", alignItems: "center",
        borderWidth: 1, borderColor: () => ctl.view.value === view ? color.primary : "transparent",
        backgroundColor: () => ctl.view.value === view ? color.primary : "transparent",
        $focused: { borderColor: color.accentPressed, borderWidth: 2 } })
  const views = UIRow(segment("3d", "3D"), segment("2d", "2D"))
    .style({ borderRadius: radius.control, backgroundColor: color.surfaceSecondary, flexShrink: 0 })
  return UIColumn(UIColumn(
    UIRow(
      tool("editor-back", "back", "Назад", () => ctl.back()),
      UIColumn(
        text(ctl.title, () => ctl.wide.value ? 21 : 17).named("editor-title").style({ lineClamp: 1, fontWeight: "700" }),
        text(() => subtitle(ctl), () => ctl.wide.value ? 13 : 11, color.textSecondary).named("editor-subtitle").style({ lineClamp: 1 }),
      ).style({ flex: 1, flexShrink: 1, gap: 2 }),
      UIColumn(action("editor-save", "save", () => ctl.saving.value ? "Сохраняем…" : "Сохранить", () => ctl.askSave(), "primary", () => !ctl.wide.value))
        .style({ display: shown(canSave) }),
      UIColumn(action("editor-publish", "share", "Опубликовать", () => ctl.publish(), "secondary", () => !ctl.wide.value))
        .style({ display: shown(canPublish) }),
    ).style({ gap: space.xs, alignItems: "center", flex: () => ctl.wide.value ? 1 : undefined, minWidth: 0 }),
    UIRow(
      views,
      tool("view-turn", "turn", "Повернуть вид", () => ctl.turn()),
      tool("view-zoom-out", "zoomOut", "Отдалить", () => ctl.zoom(1.25)),
      tool("view-zoom-in", "zoomIn", "Приблизить", () => ctl.zoom(0.8)),
      UIColumn(action("view-compare", null, "До / После", () => ctl.toggleCompare(), "secondary", () => !ctl.wide.value).style({ minHeight: 44 }))
        .style({ display: shown(() => ctl.mode.value !== "plan") }),
    ).style({ width: () => ctl.wide.value ? 365 : "100%", gap: 4, flexWrap: "wrap", alignItems: "center", flexShrink: 0 }),
  ).style({ ...surfaceStyle, borderRadius: () => ctl.wide.value ? radius.card : 0, padding: space.xs, px: () => ctl.wide.value ? space.xl : space.sm, gap: space.xs,
    flexDirection: () => ctl.wide.value ? "row" : "column", alignItems: () => ctl.wide.value ? "center" : "stretch" }))
    .style({ backgroundColor: () => ctl.wide.value ? "transparent" : color.surface, pt: () => ctl.wide.value ? 0 : "safe-top" })
}

export function studioSidebar(ctl: EditorController, rooms: (() => void) | null, add: (() => void) | null, versions: (() => void) | null) {
  return UIScrollable(UIColumn(
    text("Комнаты", 16, color.textPrimary, "600"),
    UIColumn(text(() => `${ctl.doc.value.rooms[0].name} · ${formatArea(polygonArea(ctl.doc.value.rooms[0].floor_polygon_xz))}`,
      13, color.textPrimary, "600").style({ lineClamp: 2 })).style({ padding: space.sm,
      borderRadius: radius.control, backgroundColor: color.accentSoft }),
    rooms ? ActionRow("Комнаты и съёмки", "", "layers", "studio-rooms", rooms, true) : null,
    add ? ActionRow("Добавить комнату", "", "plus", "studio-add-room", add, true) : null,
    Divider(),
    text("Инструменты", 16, color.textPrimary, "600"),
    !ctl.readOnly ? ActionRow("Мебель", "", "plus", "studio-catalog", () => ctl.openCatalog("add"), true) : null,
    !ctl.readOnly ? ActionRow("AI-ассистент", "", "ideas", "studio-assistant", () => ctl.openRecommendations(), true) : null,
    versions ? ActionRow("Версии", "", "clock", "studio-versions", versions, true) : null,
    !ctl.readOnly ? ActionRow("Проёмы", "", "ruler", "studio-dimensions", () => ctl.openOpenings(), true) : null,
  ).style({ padding: space.sm, gap: space.sm })).named("studio-sidebar").style({ ...surfaceStyle, flex: 1 })
}

// ---- Edit panel ------------------------------------------------------------------------------------------------


function selectedCard(ctl: EditorController) {
  const object = () => findObject(ctl.doc.value.rooms[0], ctl.selected.value)
  const editable = () => !ctl.readOnly && ctl.mode.value === "edit"
  const estimate = () => {
    const o = object()
    return !!o && o.physical_kind === "existing" && !geometryUsable(ctl.source, o)
  }
  const statusTint = () => estimate() ? color.warning : color.textSecondary
  const status = (o: SceneObject | null) => !o ? "" :
    [estimate() && o.geometry_status === "user_confirmed" ? "Требуется проверка" : statusLabels[o.geometry_status], o.mobility === "fixed" ? "закреплён" : ""].filter(Boolean).join(" · ")
  return UIColumn(
    UIRow(
      text(() => object()?.name ?? "", 17, color.textPrimary, "600").named("selected-name").style({ flex: 1, flexShrink: 1, lineClamp: 1 }),
      text(() => status(object()), 13, statusTint, "600").named("selected-status"),
    ).style({ alignItems: "center", gap: space.xs }),
    text(() => { const o = object(); return o ? `${kindLabel(o)} · ${formatSize(o.dimensions)}` : "" }, 13, color.textSecondary).named("selected-size"),
    text(() => { const o = object(); return o ? formatPose(o) : "" }, 13, color.textSecondary).named("pose"),
    UIColumn(
      text(() => {
        const o = object(), u = o ? uncertaintyText(o) : ""
        return `Размер и место — оценка${u ? ` (${u})` : ""}. Проверьте в комнате и подтвердите.`
      }, 13, color.warning),
      action("confirm-geometry", "check", "Сверить исходные данные", () => { const o = object(); if (o) ctl.askObjectReview(o.object_id) }),
    ).style({ gap: space.xs, display: shown(() => estimate() && editable()) }),
    UIColumn(
      UIRow(
        movementTool(ctl, "nudge-left", "left", "Сдвинуть влево на 10 см", () => ctl.nudge(-1, 0)),
        movementTool(ctl, "nudge-up", "up", "Сдвинуть вверх на 10 см", () => ctl.nudge(0, -1)),
        movementTool(ctl, "nudge-down", "down", "Сдвинуть вниз на 10 см", () => ctl.nudge(0, 1)),
        movementTool(ctl, "nudge-right", "right", "Сдвинуть вправо на 10 см", () => ctl.nudge(1, 0)),
        movementTool(ctl, "rotate-ccw", "ccw", "Повернуть на 15° против часовой стрелки", () => ctl.rotate(15)),
        movementTool(ctl, "rotate-cw", "cw", "Повернуть на 15° по часовой стрелке", () => ctl.rotate(-15)),
      ).style({ gap: 6, flexWrap: "wrap" }),
      UIRow(
        action("rotate-90", "cw", "90°", () => ctl.rotate(-90)),
        action("toggle-lock", "lock", () => object()?.mobility === "fixed" ? "Открепить" : "Закрепить", () => ctl.toggleLock()),
        action("tool-size", "ruler", "Размер", () => ctl.toggleTool("size")),
        action("replace-object", "replace", "Заменить", () => ctl.openCatalog("replace")),
        action("remove-object", "trash", "Удалить", () => ctl.remove(), "danger"),
      ).style({ gap: space.xs, flexWrap: "wrap", alignItems: "center" }),
      UIColumn(
        UIRow((["width_m", "depth_m", "height_m"] as SizeAxis[]).map(axis =>
          chip(`size-${axis}`, () => sizeNames[axis], () => ctl.sizeAxis.value === axis, () => { ctl.sizeAxis.value = axis }))).style({ gap: 6 }),
        UIRow(
          tool("size-minus", "minus", "Меньше на 5 см", () => ctl.adjustSize(-0.05)),
          text(() => { const o = object(); return o ? `${formatNumber(o.dimensions[ctl.sizeAxis.value])} м` : "" }, 16, color.textPrimary, "600")
            .named("size-value").style({ minWidth: 72, textAlign: "center" }),
          tool("size-plus", "plus", "Больше на 5 см", () => ctl.adjustSize(0.05)),
        ).style({ gap: space.xs, alignItems: "center" }),
        text(() => object()?.physical_kind === "existing"
          ? "Предмет уже стоит в комнате: новый размер — это исправление замера." : "Размер нового предмета можно менять свободно.", 12, color.textSecondary),
      ).style({ gap: space.xs, display: shown(() => ctl.tool.value === "size") }),
    ).style({ gap: space.xs, display: shown(editable) }),
  ).style({ gap: 6, display: shown(() => !!object()) })
}

function noticeLine(ctl: EditorController) {
  const tint = () => ({ info: color.textSecondary, error: color.error, success: color.accentPressed })[ctl.notice.value.tone]
  const error = () => ctl.notice.value.tone === "error"
  return UIRow(
    UIRow(glyph("alert", tint, 16).style({ display: shown(error) }), glyph("info", tint, 16).style({ display: shown(() => !error()) }))
      .style({ display: shown(() => !!ctl.notice.value.text) }),
    text(() => ctl.notice.value.text, 13, tint).named("notice").style({ flex: 1, flexShrink: 1, lineClamp: 3 }),
  ).style({ gap: 6, alignItems: "flex-start", minHeight: 18 })
}

function blockBox(ctl: EditorController) {
  const actionLabel = () => {
    const code = ctl.block.value?.code
    return code === "unconfirmed" ? "Проверить предмет" : code === "room_unconfirmed" ? "Проверить комнату" : ""
  }
  return UIColumn(
    text(() => ctl.block.value?.message ?? "", 13, color.textPrimary).named("block-message"),
    UIColumn(action("block-action", "check", actionLabel, () => ctl.resolveBlock())).style({ display: shown(() => !!actionLabel()) }),
  ).style({ gap: space.xs, padding: space.sm, borderRadius: radius.control, backgroundColor: color.surfaceSecondary,
    display: shown(() => !!ctl.block.value) })
}

function editPanel(ctl: EditorController, openVersions: () => void) {
  const room = () => ctl.doc.value.rooms[0]
  const issues = () => ctl.issues.value
  const roomEstimate = () => !geometryUsable(ctl.source, room())
  const marker = (object: SceneObject) => issues().has(object.object_id) ? color.error
    : object.physical_kind === "existing" && !geometryUsable(ctl.source, object) ? color.warning
    : object.physical_kind === "virtual" ? color.accent : null
  const editable = () => !ctl.readOnly
  const estimates = () => estimatedObjects(ctl.doc.value).length
  const tile = (id: string, title: string, icon: Glyph, run: () => void) =>
    UIButton(UIColumn(glyph(icon, color.textPrimary), text(title, 11, color.textSecondary, "600"))
      .style({ gap: space.xs, justifyContent: "center", alignItems: "center", pointerEvents: "none" }))
      .named(id).onClick(run).style({ flex: 1, height: 70, borderRadius: 12, alignItems: "center", justifyContent: "center",
        backgroundColor: color.surfaceSecondary, $pressed: { opacity: 0.7 } })
  return UIColumn(
    UIColumn(UIColumn().style({ width: 44, height: 4, borderRadius: 2, backgroundColor: color.border, alignSelf: "center" }),
      text(() => ctl.saved.value?.title ?? "Вариант 01", 23).style({ fontWeight: "700" }),
      text("Выберите предмет на сцене.", 12, color.textSecondary),
    ).style({ gap: space.xs, pb: space.sm, borderBottomWidth: 1, borderColor: color.border }),
    editable() ? UIRow(
      tile("open-catalog", "Добавить", "plus", () => ctl.openCatalog("add")),
      tile("open-recommendations", "AI", "ideas", () => ctl.openRecommendations()),
      tile("open-editor-versions", "Версии", "clock", openVersions),
      tile("open-room-dimensions", "Размеры", "ruler", () => ctl.askRoomReview()),
    ).style({ gap: space.xs }) : null,
    text(() => `Оценённых предметов: ${estimates()}. Они отмечены жёлтой точкой.`, 13, color.warning)
      .style({ display: shown(() => estimates() > 0) }),
    UIRow(() => room().objects.map(object => chip(`object-${object.object_id}`, () => object.name,
      () => ctl.selected.value === object.object_id, () => ctl.toggleSelection(object.object_id), () => marker(object))))
      .style({ gap: space.xs, flexWrap: "wrap" }),
    editable() ? action("open-openings", null, "Двери и окна", () => ctl.openOpenings()).style({ alignSelf: "flex-start" }) : null,
    UIColumn(
      text("Размеры комнаты — оценка. Проверьте их и подтвердите.", 13, color.warning),
      action("confirm-room", "check", "Сверить контур и размеры", () => ctl.askRoomReview()),
    ).style({ gap: space.xs, display: shown(() => roomEstimate() && editable()) }),
    selectedCard(ctl),
  ).style({ gap: space.sm })
}

/** Feedback, the planner's reason and the main actions stay visible under the scrolling part of the panel. */
function editFooter(ctl: EditorController) {
  return UIColumn(
    UIColumn(noticeLine(ctl), blockBox(ctl)).style({ gap: space.xs, px: space.md, pt: space.xs }),
    UIColumn(
      UIRow(
        tool("undo", "undo", "Отменить", () => ctl.undo()).style({ opacity: () => ctl.history.value.undo ? 1 : 0.4 }),
        tool("redo", "redo", "Вернуть", () => ctl.redo()).style({ opacity: () => ctl.history.value.redo ? 1 : 0.4 }),
      ).style({ gap: space.xs, flexShrink: 0 }),
      UIColumn(action("plan", null, "Рассчитать перестановку", () => ctl.requestPlan(), "primary", () => !ctl.wide.value).style({ minHeight: 44 }))
        .style({ flex: () => ctl.wide.value ? undefined : 1, width: () => ctl.wide.value ? "100%" : undefined, minWidth: 0 }),
    ).style({ gap: space.xs, alignItems: () => ctl.wide.value ? "stretch" : "center",
      flexDirection: () => ctl.wide.value ? "column" : "row", px: space.md, pb: space.md, display: shown(() => !ctl.readOnly) }),
  ).style({ gap: space.xs, flexShrink: 0, borderTopWidth: 1, borderColor: color.border, display: shown(() => ctl.mode.value === "edit") })
}

// ---- Compare and plan panels -----------------------------------------------------------------------------------

function comparePanel(ctl: EditorController) {
  const summary = () => {
    const changes = summarizeChanges(ctl.compareBase.rooms[0], ctl.doc.value.rooms[0])
    return `Передвинуто: ${changes.moved.length} · новых: ${changes.added.length} · убрано: ${changes.removed.length}`
  }
  return UIColumn(
    text("До / После", 17, color.textPrimary, "600"),
    UIRow(
      chip("compare-before", () => "До", () => ctl.compareSide.value === "before", () => ctl.showSide("before")),
      chip("compare-after", () => "После", () => ctl.compareSide.value === "after", () => ctl.showSide("after")),
    ).style({ gap: space.xs }),
    text(() => ctl.compareSide.value === "before" ? "Исходная расстановка" : "Ваш вариант", 15, color.textPrimary).named("compare-caption"),
    text(summary, 13, color.textSecondary),
    action("compare-close", null, "Вернуться к правке", () => ctl.toggleCompare()),
  ).style({ gap: space.sm })
}

function planPanel(ctl: EditorController) {
  const plan = () => ctl.plan.value
  const ready = () => plan()?.phase === "ready"
  const current = () => { const p = plan(); return p && p.phase === "ready" ? p.instructions[p.current] ?? null : null }
  return UIColumn(
    UIRow(
      text(() => plan()?.title ?? "", 17, color.textPrimary, "600").named("plan-title").style({ flex: 1, minWidth: 0 }),
      tool("plan-close", "close", "К редактору", () => ctl.closePlan()),
    ).style({ alignItems: "center", gap: space.xs }),
    text(() => { const p = plan(); return p && p.phase !== "ready" ? p.message : "" }, 14, () => plan()?.phase === "failed" ? color.error : color.textSecondary)
      .named("plan-message").style({ display: shown(() => !ready()) }),
    UIColumn(
      text(() => {
        const p = plan(), step = current()
        if (!p || !step) return ""
        return p.done ? "Готово: предметы на новых местах" : `Шаг ${p.current + 1} из ${p.instructions.length} · ${step.name}${step.temporary ? ", временно в сторону" : ""}`
      }, 15, color.accentPressed, "600").named("plan-step"),
      text(() => plan()?.done ? "Повторите, чтобы посмотреть ещё раз." : current()?.text ?? "", 15, color.textPrimary).named("plan-text"),
      UIRow(
        tool("plan-prev", "prev", "Предыдущий шаг", () => ctl.step(-1)),
        tool("plan-play", "play", "Воспроизвести или пауза", () => ctl.togglePlay(), () => !!plan()?.playing,
          { icon: "pause", when: () => !!plan()?.playing }),
        tool("plan-next", "next", "Следующий шаг", () => ctl.step(1)),
        tool("plan-repeat", "repeat", "С начала", () => ctl.repeat()),
      ).style({ gap: space.xs }),
    ).style({ gap: space.xs, display: shown(ready) }),
    UIColumn(() => (plan()?.notes ?? []).map(note => text(note, 13, color.textSecondary))).style({ gap: 4 }),
  ).style({ gap: space.sm })
}

export function mainPanel(ctl: EditorController, openVersions: () => void, proposal?: UINode) {
  // one scroll area per mode, so switching modes never lands in the middle of another list
  const area = (content: UINode, mode: "edit" | "compare" | "plan") =>
    UIScrollable(UIColumn(content).style({ px: space.xl, py: space.sm })).style({ flex: 1, display: shown(() => ctl.mode.value === mode) })
  return UIColumn(
    area(proposal ?? editPanel(ctl, openVersions), "edit"),
    area(comparePanel(ctl), "compare"),
    area(planPanel(ctl), "plan"),
    proposal ? null : editFooter(ctl),
  ).named("editor-panel").style({ ...surfaceStyle, borderRadius: radius.sheet, flex: 1, overflow: "hidden",
    pb: () => ctl.wide.value ? 0 : "safe-bottom", borderBottomLeftRadius: () => ctl.wide.value ? radius.sheet : 0,
    borderBottomRightRadius: () => ctl.wide.value ? radius.sheet : 0 })
}

// ---- Catalog ---------------------------------------------------------------------------------------------------

export function catalogSheet(ctl: EditorController) {
  const items = () => searchCatalog(ctl.catalogQuery.value, ctl.catalogGroup.value)
  const search = UIInput().named("catalog-search").onChange(value => { ctl.catalogQuery.value = value })
    .style({ minHeight: 44, width: "100%", px: space.sm, borderWidth: 1, borderColor: color.border, borderRadius: radius.control,
      fontSize: 16, placeholder: "Поиск: диван, стол, шкаф", placeholderColor: color.textSecondary, color: color.textPrimary,
      backgroundColor: color.surface, $focused: { borderColor: color.accentPressed, borderWidth: 2 } })
  const groups: (CatalogGroup | "all")[] = ["all", "soft", "tables", "bedroom", "storage"]
  const openItem = (item: CatalogItem) => {
    const { width_m, depth_m, height_m } = item.dimensions
    const replace = ctl.catalog.peek() === "replace"
    const details = DetailScreen("catalog-details", ScreenHeader(item.name, "catalog-details-back", () => Router.pop()), Content(560,
      UIColumn(furniturePreview(item.category)).style({ backgroundColor: color.background, borderRadius: radius.control, alignItems: "center" }),
      text(groupNames[item.group], 16, color.textPrimary, "600"),
      caption(`Ширина ${formatNumber(width_m)} м · Глубина ${formatNumber(depth_m)} м · Высота ${formatNumber(height_m)} м`),
      UiNotice("Указаны типовые размеры. Виртуальный предмет не участвует в маршруте перестановки.", "ruler"),
      PrimaryButton(replace ? "Заменить предмет" : "Добавить на план", "catalog-place", () => {
        ctl.pick(item)
        Router.pop()
      }, "check"),
    ), true)
    void Router.push(details)
  }
  const card = (item: CatalogItem) => UIButton(UIColumn(
    UIColumn(furniturePreview(item.category)).style({ width: "100%", backgroundColor: color.background, borderRadius: 10 }),
    text(item.name, 14, color.textPrimary, "600").style({ lineClamp: 2 }),
    text(`${formatNumber(item.dimensions.width_m)} × ${formatNumber(item.dimensions.depth_m)} м`, 12, color.textSecondary),
  ).style({ gap: 4, width: "100%", pointerEvents: "none" }))
    .named(`add-${item.asset_id}`).onClick(() => openItem(item))
    .style({ width: "48%", padding: space.xs, borderRadius: radius.control, borderWidth: 1, borderColor: color.border,
      backgroundColor: color.surface, alignItems: "flex-start", $pressed: { backgroundColor: color.accentSoft },
      $focused: { borderColor: color.accentPressed, borderWidth: 2 } })
  return UIScrollable(UIColumn(
    UIRow(
      text(() => ctl.catalog.value === "replace" ? "Заменить на" : "Каталог", 20, color.textPrimary, "600").style({ flex: 1 }),
      tool("catalog-close", "close", "Закрыть каталог", () => ctl.closeCatalog()),
    ).style({ alignItems: "center" }),
    text("Размеры типовые, из каталога. Новый предмет в маршрут не входит.", 13, color.textSecondary),
    search,
    strip(...groups.map(group => chip(`catalog-group-${group}`, () => group === "all" ? "Всё" : groupNames[group],
      () => ctl.catalogGroup.value === group, () => { ctl.catalogGroup.value = group }))),
    text("Ничего не нашли. Измените запрос.", 14, color.textSecondary).style({ display: shown(() => items().length === 0) }),
    UIRow(() => items().map(card)).style({ gap: space.xs, flexWrap: "wrap", justifyContent: "space-between" }),
    noticeLine(ctl),
  ).style({ padding: space.md, gap: space.sm })).named("catalog").style({ ...surfaceStyle, borderRadius: radius.sheet, flex: 1,
    pb: () => ctl.wide.value ? 0 : "safe-bottom", borderBottomLeftRadius: () => ctl.wide.value ? radius.sheet : 0,
    borderBottomRightRadius: () => ctl.wide.value ? radius.sheet : 0 })
}

// ---- Dialogs ---------------------------------------------------------------------------------------------------

function dialog(wide: Signal<boolean>, ...children: UINodeChild[]) {
  return UIModal(UIColumn(children).style({ gap: space.sm })).style({
    left: () => wide.value ? undefined : space.lg, right: () => wide.value ? undefined : space.lg, width: () => wide.value ? 460 : undefined,
    padding: space.lg, backgroundColor: color.surface, borderRadius: radius.sheet })
}

export function dialogs(ctl: EditorController, defaultTitle: () => string) {
  const measure = dialog(ctl.wide,
    text("Это исправление замера?", 18, color.textPrimary, "600"),
    text("Предмет уже стоит в комнате. Новый размер заменит оценку во всех расчётах и станет подтверждённым.", 14, color.textSecondary),
    action("measure-confirm", "check", "Да, исправить", () => ctl.answerMeasure(true), "primary"),
    action("measure-cancel", null, "Отмена", () => ctl.answerMeasure(false)),
  ).bindShow(ctl.measureAsk).onDismiss(() => ctl.answerMeasure(false))

  const objectReview = dialog(ctl.wide,
    text(() => {
      const id = ctl.objectReview.value
      const object = id ? findObject(ctl.doc.value.rooms[0], id) : null
      return object ? `Проверьте: «${object.name}»` : "Проверьте предмет"
    }, 18, color.textPrimary, "600"),
    text(() => {
      const id = ctl.objectReview.value
      const start = id ? findObject(ctl.source.rooms[0], id) : null
      const current = id ? findObject(ctl.doc.value.rooms[0], id) : null
      return start && current ? `Размеры: ${formatSize(current.dimensions)}. Исходное положение: ${formatPose(start)}.` : ""
    }, 14, color.textPrimary),
    text("Сверьте размеры, положение и поворот предмета до перестановки. Если исходное положение неверно, не подтверждайте его. Исправьте положение при проверке скана.", 14, color.textSecondary),
    action("confirm-geometry-yes", "check", "Я сверил предмет", () => ctl.answerObjectReview(true), "primary"),
    action("confirm-geometry-no", null, "Отмена", () => ctl.answerObjectReview(false)),
  ).bindShow(() => ctl.objectReview.value !== null).onDismiss(() => ctl.answerObjectReview(false))

  const roomReview = dialog(ctl.wide,
    text("Проверьте комнату", 18, color.textPrimary, "600"),
    text(() => {
      const { width, depth } = roomBounds(ctl.doc.value.rooms[0])
      return `Ширина ${formatNumber(width)} м · длина ${formatNumber(depth)} м`
    }, 14, color.textPrimary),
    text("Сверьте контур и размеры с комнатой. Если стены видны частично, проверьте участки за пределами кадра. При расхождении уточните размер при проверке скана.", 14, color.textSecondary),
    action("confirm-room-yes", "check", "Я сверил комнату", () => ctl.answerRoomReview(true), "primary"),
    action("confirm-room-no", null, "Отмена", () => ctl.answerRoomReview(false)),
  ).bindShow(ctl.roomReview).onDismiss(() => ctl.answerRoomReview(false))

  const titleInput = UIInput().named("save-title").style({ minHeight: 44, width: "100%", px: space.sm, borderWidth: 1,
    borderColor: color.border, borderRadius: radius.control, fontSize: 16, color: color.textPrimary, maxLength: 60,
    placeholder: "Название варианта", placeholderColor: color.textSecondary, $focused: { borderColor: color.accentPressed, borderWidth: 2 } })
  const save = dialog(ctl.wide,
    text("Сохранить вариант", 18, color.textPrimary, "600"),
    UIColumn(() => ctl.saveAsk.value ? [InteriorPreview(planPreview(ctl.doc.value), 122)] : []),
    text("Исходная сцена не меняется: вариант сохраняется отдельно.", 14, color.textSecondary),
    titleInput,
    action("save-confirm", "check", () => ctl.saved.value ? "Сохранить изменения" : "Сохранить", () => ctl.save(false, titleInput.value), "primary"),
    UIColumn(action("save-as-new", null, "Сохранить как новый", () => ctl.save(true, titleInput.value)))
      .style({ display: shown(() => !!ctl.saved.value) }),
    action("save-cancel", null, "Отмена", () => { ctl.saveAsk.value = false }),
  ).bindShow(ctl.saveAsk).onOpen(() => { titleInput.value = defaultTitle() })

  const conflict = dialog(ctl.wide,
    text("Вариант изменили в другом месте", 18, color.textPrimary, "600"),
    text("Загрузите последнюю версию (ваши правки останутся в истории отмены) или сохраните свои изменения как новый вариант.", 14, color.textSecondary),
    action("conflict-reload", null, "Загрузить последнюю", () => ctl.resolveConflict("reload"), "primary"),
    action("conflict-new", null, "Сохранить как новый", () => ctl.resolveConflict("new")),
    action("conflict-cancel", null, "Отмена", () => ctl.resolveConflict("cancel")),
  ).bindShow(ctl.conflictAsk).onDismiss(() => ctl.resolveConflict("cancel"))

  const leave = dialog(ctl.wide,
    text("Выйти без сохранения?", 18, color.textPrimary, "600"),
    text("Несохранённые изменения пропадут.", 14, color.textSecondary),
    action("leave-confirm", null, "Выйти", () => ctl.leave(true), "danger"),
    action("leave-cancel", null, "Остаться", () => ctl.leave(false)),
  ).bindShow(ctl.leaveAsk).onDismiss(() => ctl.leave(false))

  return [measure, objectReview, roomReview, save, conflict, leave]
}
