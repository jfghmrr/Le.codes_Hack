/**
 * Scene editor v2. Edits rooms[0] of a SceneDocument on top of an immutable source scene: move, rotate, resize,
 * lock, add / replace / delete catalog items, undo / redo, 2D and 3D views, "До / После", the Rust route with
 * exact playback, saving variants with optimistic revisions and publishing. The source is never written.
 */
import type { SceneDocument, SceneObject, Pose } from "./scene/types"
import { geometryUsable, roomBounds } from "./scene/geometry"
import { getSpace, saveVariant } from "./server/spaces.server"
import { me } from "./server/auth.server"
import { publishScreen } from "./publish"
import { Stage, type ObjectState, type ViewMode } from "./editor-stage"
import { catalogSheet, dialogs, mainPanel, studioSidebar, topBar, type EditorController, type Notice, type PlanView, type SaveInfo, type SizeAxis } from "./editor-ui"
import { addFromCatalog, cloneScene, confirmObjectGeometry, confirmRoomGeometry, findObject, formatNumber, History, MAX_SIZE_M, MIN_SIZE_M, moveTo,
  nudge, NUDGE_M, placementIssue, removeObject, replaceWithCatalog, resize, rotateBy, sameScene, scanIssues, setMobility, sizeNames,
  withRoom, type EditOutcome, type Issue } from "./editor-model"
import { poseAt, prepareRoute, requestRoute, segmentDuration, type RoutePlan } from "./planner"
import type { CatalogGroup, CatalogItem } from "./catalog"
import { newDialogue, type Dialogue } from "./assistant-intent"
import { recommendationsScreen } from "./recommendations"
import { caption, ErrorState, PrimaryButton, SecondaryButton, space } from "./ui"
import { roomOpeningsScreen } from "./room-openings"
import { scanScreen } from "./scan"
import { spaceHistoryScreen } from "./space-history"
import { spaceComparisonScreen } from "./space-comparison"

/** v2 entry point used by review, spaces and gallery screens. `space_id` null = unsaved demo or read-only view. */
export type EditorInput = {
  space_id: string | null
  capture_id?: string
  title: string
  source: import("./scene/types").SceneDocument
  variant: import("./server/types").VariantSummary | null
  read_only: boolean
  assistantTool?: { kind: "room" } | { kind: "catalog"; group?: CatalogGroup } | { kind: "object"; id: string }
  onExit?: (doc: SceneDocument) => void
  proposal?: { before: SceneDocument; changed: string[]; fromComparison: boolean; accept: () => Promise<boolean> }
  draft?: { doc: SceneDocument; plan: RoutePlan | null; dialogue?: Dialogue }
}

export async function openSceneEditor(input: EditorInput): Promise<boolean> {
  if (!Scene.supported) { toast("3D-редактор недоступен на этом устройстве"); return false }
  if (!input.source?.rooms?.length) { toast("В сцене нет комнаты"); return false }
  let editor: Editor
  try {
    editor = new Editor(input)
  } catch (error) {
    console.log("editor: open failed", error instanceof Error ? error.message : String(error))
    toast("Не удалось открыть сцену")
    return false
  }
  await Router.push(editor.stage.scene)
  return true
}

type Route = {
  plan: RoutePlan
  base: SceneObject[]
  /** Segment index range of each planner step, in planner order (an object parked aside has two). */
  ranges: { object_id: string; first: number; last: number; start: Pose; end: Pose }[]
  segment: number
  t: number
  playing: boolean
  loop: number | null
}

const failureTitles: Record<string, string> = {
  invalid_goal: "Новое место не подходит", insufficient_data: "Не хватает данных", search_budget_exhausted: "Время расчёта вышло",
  no_path_in_model: "Маршрут в модели не найден", invalid_response: "Ответ не совпал с запросом", error: "Планировщик недоступен",
}


function today(): string {
  const date = new Date()
  return `${String(date.getDate()).padStart(2, "0")}.${String(date.getMonth() + 1).padStart(2, "0")}`
}

function saveErrorText(error: unknown): string {
  const status = error instanceof RpcError ? error.status : -1
  if (status === 0) return "Нет связи с сервером. Изменения не потеряны, попробуйте ещё раз."
  if (status === 401 || status === 403) return "Нет доступа к этому пространству."
  if (status === 404) return "Пространство не найдено: возможно, его удалили."
  if (status === 400 || status === 422) return "Сервер не принял сцену. Проверьте предметы и попробуйте ещё раз."
  if (status === 413) return "Сцена слишком большая для сохранения."
  if (status === 429) return "Слишком много запросов. Подождите немного."
  return "Не удалось сохранить. Попробуйте ещё раз."
}

class Editor implements EditorController {
  readonly title: string
  readonly readOnly: boolean
  /** Editable but not in the person's spaces (`space_id` null): nothing is saved remotely. */
  readonly local: boolean
  /** The labelled demo room, a local scene with reconstruction.level "demo". */
  readonly demo: boolean
  readonly source: SceneDocument
  readonly compareBase: SceneDocument
  readonly stage: Stage
  readonly wide = signal(device.width >= 768)
  private readonly studio = signal(device.width >= 960)
  readonly doc: Signal<SceneDocument>
  readonly selected = signal<string | null>(null)
  readonly notice = signal<Notice>({ text: "", tone: "info" })
  readonly mode = signal<"edit" | "compare" | "plan">("edit")
  readonly compareSide = signal<"before" | "after">("before")
  readonly view = signal<ViewMode>("3d")
  readonly tool = signal<"none" | "size">("none")
  readonly sizeAxis = signal<SizeAxis>("width_m")
  readonly catalog = signal<"closed" | "add" | "replace">("closed")
  readonly catalogQuery = signal("")
  readonly catalogGroup = signal<CatalogGroup | "all">("all")
  readonly block = signal<import("./planner").RouteBlock | null>(null)
  readonly plan = signal<PlanView | null>(null)
  readonly history = signal({ undo: false, redo: false })
  readonly saved: Signal<SaveInfo>
  readonly savedDoc: Signal<SceneDocument>
  readonly dirty: Computed<boolean>
  readonly issues: Computed<Map<string, Issue>>
  readonly signedIn = signal(false)
  readonly saving = signal(false)
  readonly measureAsk = signal(false)
  readonly roomReview = signal(false)
  readonly objectReview = signal<string | null>(null)
  readonly saveAsk = signal(false)
  readonly conflictAsk = signal(false)
  readonly leaveAsk = signal(false)
  private readonly refused = signal<string | null>(null)
  private readonly planActive = signal<string | null>(null)
  private readonly planVersion = signal(0)
  private readonly assistantDialogue: Dialogue
  private assistantRevision = 0
  private readonly proposalBusy = signal(false)
  private readonly undoStack = new History<SceneDocument>()
  private readonly approved = new Set<string>()
  private pendingSize: { id: string; dimensions: SceneObject["dimensions"] } | null = null
  private refuseTimer: number | null = null
  private route: Route | null = null
  private recommendation: { doc: SceneDocument; plan: RoutePlan } | null = null
  private planToken = 0
  private conflictTitle = ""

  constructor(private readonly input: EditorInput) {
    this.assistantDialogue = input.draft?.dialogue ?? newDialogue()
    this.title = input.title || "Комната"
    this.readOnly = input.read_only
    this.source = cloneScene(input.source)
    this.compareBase = input.proposal?.before ?? this.source
    this.local = input.space_id === null && !input.read_only
    this.demo = this.local && this.source.reconstruction.level === "demo"
    const start = cloneScene(input.draft?.doc ?? input.variant?.scene ?? input.source)
    this.doc = signal(start)
    if (input.draft?.plan) this.recommendation = { doc: start, plan: input.draft.plan }
    this.saved = signal<SaveInfo>(input.variant ? { variant_id: input.variant.variant_id, revision: input.variant.revision, title: input.variant.title } : null)
    this.savedDoc = signal(input.variant ? cloneScene(input.variant.scene) : this.source)
    this.dirty = computed(() => !sameScene(this.doc.value, this.savedDoc.value))
    this.issues = computed(() => scanIssues(this.doc.value.rooms[0]))

    const room = start.rooms[0]
    let shellRoom = room
    this.stage = new Stage({
      select: id => this.toggleSelection(id),
      canDrag: id => this.canMove(id),
      dragMove: (id, x, z) => this.dragMove(id, x, z),
      dragEnd: (id, x, z) => this.dragEnd(id, x, z),
      dragCancel: () => this.resync(),
    }, this.wide.value)
    this.stage.setRoom(room, roomBounds(room))
    this.notice.value = this.openingNotice(start)

    effect(() => {
      const visibleRoom = (this.mode.value === "compare" && this.compareSide.value === "before" ? this.compareBase : this.doc.value).rooms[0]
      if (visibleRoom.openings !== shellRoom.openings || visibleRoom.floor_polygon_xz !== shellRoom.floor_polygon_xz || visibleRoom.height_m !== shellRoom.height_m) {
        shellRoom = visibleRoom
        this.stage.setRoom(shellRoom, roomBounds(shellRoom))
      }
      this.stage.sync(this.displayStates())
      if (this.mode.value === "plan") this.applyPlayback()
    })
    this.buildWidgets()
    const resize = (width: number) => { this.wide.value = width >= 768; this.studio.value = width >= 960 }
    let toolOpened = false
    this.stage.scene.onOpen(() => {
      resize(device.width)
      device.addEventListener("resize", resize)
      const tool = input.assistantTool
      if (!tool || toolOpened) return
      toolOpened = true
      if (tool.kind === "room") this.askRoomReview()
      if (tool.kind === "catalog") {
        this.openCatalog("add")
        if (tool.group) this.catalogGroup.value = tool.group
      }
      if (tool.kind === "object") { this.select(tool.id); this.askObjectReview(tool.id) }
    })
    this.stage.scene.onClose(() => { this.pausePlayback(); device.removeEventListener("resize", resize) })
    this.stage.scene.onBack(() => this.back(true))
    if (input.space_id !== null && !input.read_only) {
      me().then(user => { this.signedIn.value = !!user }).catch(() => { this.signedIn.value = false })
    }
  }

  private openingNotice(doc: SceneDocument): Notice {
    const extra = doc.rooms.length > 1 ? ` Показана первая комната из ${doc.rooms.length}.` : ""
    if (this.readOnly) return { text: `Только просмотр.${extra}`, tone: "info" }
    if (this.issues.peek().size) return { text: `Некоторые предметы пересекаются или задевают стены. Поправьте их перед расчётом маршрута.${extra}`, tone: "error" }
    if (this.demo) return { text: `Демо-комната. Выберите предмет, чтобы двигать его.${extra}`, tone: "info" }
    return { text: `Выберите предмет, чтобы изменить его положение.${extra}`, tone: "info" }
  }

  // ---- Layout --------------------------------------------------------------------------------------------------

  private buildWidgets() {
    const panelHeight = () => {
      const compact = this.mode.value === "edit" && !this.selected.value && !this.block.value
      return Math.round(compact ? Math.min(300, Math.max(250, device.height * 0.36))
        : Math.min(430, Math.max(280, device.height * 0.42)))
    }
    const barBottom = signal(0)
    const side = (height: () => number) => ({
      left: () => this.wide.value ? undefined : 0, right: () => this.wide.value ? 16 : 0,
      bottom: () => this.wide.value ? "safe-bottom" as const : 0, pb: 0,
      top: () => this.wide.value ? Math.max(96, barBottom.value + 12) : undefined, width: () => this.wide.value ? 274 : undefined,
      height: () => this.wide.value ? undefined : height(),
    })
    const bar = UIWidget(topBar(this)).style({ top: () => this.wide.value ? "safe-top" as const : 0,
      left: () => this.wide.value ? 12 : 0, right: () => this.wide.value ? 12 : 0 })
    const panel = UIWidget(mainPanel(this, () => {
      if (!this.input.space_id) { this.toggleCompare(); return }
      void getSpace(this.input.space_id, true).then(detail => { void Router.push(spaceHistoryScreen(detail)) },
        () => toast("Не удалось открыть историю"))
    }, this.input.proposal ? this.proposalControls(this.input.proposal) : undefined)).style({ ...side(panelHeight), display: () => this.catalog.value === "closed" ? "flex" : "none" })
    const sheet = UIWidget(catalogSheet(this)).style({ ...side(() => Math.round(device.height * 0.62)),
      display: () => this.catalog.value === "closed" ? "none" : "flex" })
    const spaceId = this.input.space_id
    const projectAction = (action: (detail: Awaited<ReturnType<typeof getSpace>>) => void) => () => {
      if (spaceId) void getSpace(spaceId, true).then(action, () => toast("Не удалось открыть проект"))
    }
    const sidebar = UIWidget(studioSidebar(this,
      spaceId ? projectAction(detail => { void Router.push(spaceHistoryScreen(detail)) }) : null,
      spaceId ? () => { void Router.push(scanScreen({ space_id: spaceId, room_key: null, title: "Новая комната" })) } : null,
      spaceId ? projectAction(detail => { void Router.push(spaceComparisonScreen(detail, variant => {
        void openSceneEditor({ ...this.input, source: detail.source, variant, draft: undefined, capture_id: undefined })
      })) }) : null,
    )).style({ left: 16, top: () => Math.max(96, barBottom.value + 12), bottom: "safe-bottom", pb: 8, width: 192,
      display: () => this.studio.value && !this.readOnly ? "flex" : "none" })
    let panelTop = 0, panelLeft = 0
    const refit = () => {
      const [w, h] = this.stage.scene.camera.displaySize
      const width = w || device.width, height = h || device.height, top = barBottom.peek() + 8
      this.stage.setInsets(this.wide.value
        ? { top, bottom: 16, left: this.studio.value && !this.readOnly ? 220 : 0, right: panelLeft > 0 ? Math.max(0, width - panelLeft + 8) : 298 }
        : { top, bottom: panelTop > 0 ? Math.max(0, height - panelTop + 8) : panelHeight() + 24, left: 0, right: 0 })
    }
    bar.onLayout(box => {
      if (Math.abs(box.top + box.height - barBottom.peek()) > 2) { barBottom.value = box.top + box.height; refit() }
    })
    panel.onLayout(box => {
      if (Math.abs(box.top - panelTop) > 2 || Math.abs(box.left - panelLeft) > 2) { panelTop = box.top; panelLeft = box.left; refit() }
    })
    effect(() => { this.wide.value; this.studio.value; refit() })
    this.stage.scene.widgets(bar, sidebar, panel, sheet, ...dialogs(this, () => this.defaultTitle()))
  }

  private proposalControls(proposal: NonNullable<EditorInput["proposal"]>) {
    const busy = this.proposalBusy
    const confirming = signal(false), error = signal(""), stale = signal(false)
    const applyProposal = async () => {
      if (busy.peek() || stale.peek()) return
      if (!confirming.peek()) { confirming.value = true; return }
      busy.value = true
      error.value = ""
      try {
        if (await proposal.accept()) {
          Router.pop(undefined, { transition: "none" })
          if (proposal.fromComparison) Router.pop()
        }
        else {
          stale.value = true
          error.value = "Комната изменилась. Вернитесь в чат и пересчитайте вариант."
        }
      } catch { error.value = "Не удалось проверить актуальность комнаты. Попробуйте ещё раз." }
      finally { busy.value = false }
    }
    const plan = this.input.draft?.plan
    return UIColumn(
      caption(proposal.changed.length ? "Предпросмотр варианта. Изменённые предметы выделены." : "Предпросмотр варианта."),
      plan ? SecondaryButton("Показать маршрут", "assistant-preview-route", () => {
        if (busy.peek()) return
        this.mode.value = "plan"
        this.startRoute(plan)
      }, "play") : null,
      PrimaryButton(() => busy.value ? "Проверяем комнату…" : confirming.value ? "Подтвердить" : "Применить вариант",
        "assistant-preview-apply", () => { void applyProposal() }, "check").style({ display: () => stale.value ? "none" : "flex" }),
      ErrorState(() => error.value),
      SecondaryButton("Вернуться в чат", "assistant-preview-back", () => this.back()).style({ display: () => busy.value ? "none" : "flex" }),
    ).style({ gap: space.xs })
  }

  // ---- What the stage shows ------------------------------------------------------------------------------------

  private displayStates(): ObjectState[] {
    const mode = this.mode.value
    if (mode === "plan" && this.planVersion.value && this.route) {
      const active = this.planActive.value
      return this.route.base.map(object => ({ object, selected: object.object_id === active, blocked: false, estimate: false, visible: true }))
    }
    const estimate = (object: SceneObject) => object.physical_kind === "existing" && !geometryUsable(this.source, object)
    if (mode === "compare" && this.compareSide.value === "before") {
      return this.compareBase.rooms[0].objects.map(object => ({ object, selected: false, blocked: false, estimate: estimate(object), visible: true }))
    }
    const issues = this.issues.value, selected = this.selected.value, refused = this.refused.value
    return this.doc.value.rooms[0].objects.map(object => ({
      object, selected: mode === "edit" && (this.input.proposal ? this.input.proposal.changed.includes(object.object_id) : object.object_id === selected),
      blocked: issues.has(object.object_id) || refused === object.object_id, estimate: estimate(object), visible: true,
    }))
  }

  private resync() { this.stage.sync(this.displayStates()) }

  // ---- Editing -------------------------------------------------------------------------------------------------

  private get room() { return this.doc.value.rooms[0] }
  private get current() { return findObject(this.room, this.selected.value) }
  private editable() { return !this.readOnly && this.mode.value === "edit" }

  private canMove(id: string) {
    const object = findObject(this.room, id)
    return this.editable() && this.selected.value === id && !!object && object.mobility !== "fixed"
  }

  private afterChange() {
    this.recommendation = null
    this.closePlan(false)
    this.block.value = null
    this.history.value = { undo: this.undoStack.canUndo, redo: this.undoStack.canRedo }
  }

  private apply(room: SceneDocument["rooms"][number], notice: Notice) {
    this.undoStack.record(this.doc.value)
    this.doc.value = withRoom(this.doc.value, room)
    this.afterChange()
    this.notice.value = notice
  }

  private commit(outcome: EditOutcome, success: string): boolean {
    if (outcome.ok === false) { this.refuse(outcome.issue); return false }
    this.apply(outcome.room, outcome.warning ? { text: outcome.warning.message, tone: "error" } : { text: success, tone: "success" })
    return true
  }

  private refuse(issue: Issue) {
    this.notice.value = { text: issue.message, tone: "error" }
    if (!issue.object_id) return
    this.refused.value = issue.object_id
    if (this.refuseTimer !== null) clearTimeout(this.refuseTimer)
    this.refuseTimer = setTimeout(() => { this.refused.value = null; this.refuseTimer = null }, 1600)
    this.resync()
  }

  select(id: string | null) {
    if (id === null || this.mode.value !== "edit") return
    const object = findObject(this.room, id)
    if (!object) return
    if (this.selected.peek() !== id) this.stage.cancelDrag()
    this.selected.value = id
    this.block.value = null
    if (this.readOnly) { this.notice.value = { text: object.name, tone: "info" }; return }
    const hint = object.mobility === "fixed" ? "Предмет закреплён." :
      object.physical_kind === "existing" && !geometryUsable(this.source, object) ? "Размер и место — оценка." :
      "Двигайте пальцем или кнопками."
    this.notice.value = { text: `${object.name}. ${hint}`, tone: "info" }
  }

  toggleSelection(id: string | null) {
    if (id === null || this.mode.peek() !== "edit") return
    if (this.selected.peek() !== id) {
      this.select(id)
    } else {
      this.stage.cancelDrag()
      this.selected.value = null
      this.tool.value = "none"
      this.notice.value = { text: "Выберите предмет на сцене.", tone: "info" }
    }
  }

  /** `screenX` / `screenY` are -1, 0 or 1: the arrow's direction on screen, mapped to the nearest room axis. */
  nudge(screenX: number, screenY: number) {
    const object = this.current
    if (!object || !this.editable()) return false
    const axis = this.stage.floorAxis(screenX, screenY)
    return this.commit(nudge(this.room, object.object_id, axis.x * NUDGE_M, axis.z * NUDGE_M), "Сдвинуто на 10 см")
  }

  rotate(degrees: number) {
    const object = this.current
    if (!object || !this.editable()) return false
    return this.commit(rotateBy(this.room, object.object_id, degrees), `Повёрнуто на ${Math.abs(degrees)}°`)
  }

  toggleLock() {
    const object = this.current
    if (!object || !this.editable()) return
    const fixed = object.mobility !== "fixed"
    this.apply(setMobility(this.room, object.object_id, fixed ? "fixed" : "movable"),
      { text: fixed ? "Закреплено: предмет останется на месте" : "Закрепление снято", tone: "success" })
  }

  toggleTool(tool: "size") {
    this.tool.value = this.tool.value === tool ? "none" : tool
  }

  adjustSize(delta: number) {
    const object = this.current
    if (!object || !this.editable()) return
    const axis = this.sizeAxis.value
    const dimensions = { ...object.dimensions, [axis]: Math.round((object.dimensions[axis] + delta) * 1000) / 1000 }
    if (object.physical_kind === "existing" && !this.approved.has(object.object_id)) {
      this.pendingSize = { id: object.object_id, dimensions }
      this.measureAsk.value = true
      return
    }
    this.commit(resize(this.room, object.object_id, dimensions, object.physical_kind === "existing"),
      `${sizeNames[axis]}: ${formatNumber(Math.min(MAX_SIZE_M, Math.max(MIN_SIZE_M, dimensions[axis])))} м`)
  }

  answerMeasure(confirmed: boolean) {
    this.measureAsk.value = false
    const pending = this.pendingSize
    this.pendingSize = null
    if (!confirmed || !pending) { this.notice.value = { text: "Размер не изменён", tone: "info" }; return }
    this.approved.add(pending.id)
    if (this.commit(resize(this.room, pending.id, pending.dimensions, true), "Размер исправлен и подтверждён")) this.selected.value = pending.id
  }

  askObjectReview(id: string) {
    if (!this.editable()) return
    const object = findObject(this.room, id)
    if (object?.physical_kind === "existing" && findObject(this.source.rooms[0], id)) this.objectReview.value = id
  }

  answerObjectReview(confirmed: boolean) {
    const id = this.objectReview.peek()
    this.objectReview.value = null
    if (confirmed && id && this.editable()) {
      this.apply(confirmObjectGeometry(this.room, id), { text: "Исходное положение и размеры предмета проверены", tone: "success" })
    }
  }

  askRoomReview() {
    if (this.editable()) this.roomReview.value = true
  }

  answerRoomReview(confirmed: boolean) {
    this.roomReview.value = false
    if (confirmed && this.editable()) {
      this.apply(confirmRoomGeometry(this.room), { text: "Контур и размеры комнаты проверены", tone: "success" })
    }
  }

  remove() {
    const object = this.current
    if (!object || !this.editable()) return
    this.selected.value = null
    this.apply(removeObject(this.room, object.object_id), object.physical_kind === "existing"
      ? { text: `«${object.name}» убран из варианта. В маршруте считаем, что его вынесут.`, tone: "success" }
      : { text: `«${object.name}» удалён`, tone: "success" })
  }

  openCatalog(mode: "add" | "replace") {
    if (!this.editable() || (mode === "replace" && !this.current)) return
    this.catalogQuery.value = ""
    this.catalog.value = mode
  }

  closeCatalog() { this.catalog.value = "closed" }

  pick(item: CatalogItem) {
    if (!this.editable()) return
    const replacing = this.catalog.value === "replace" ? this.current : null
    const outcome = replacing ? replaceWithCatalog(this.room, replacing.object_id, item) : addFromCatalog(this.room, item)
    const name = outcome.ok ? outcome.object.name : item.name
    if (!this.commit(outcome, replacing ? `«${replacing.name}» заменён на «${name}»` : `Добавлено: «${name}». Сдвиньте его кнопками или пальцем.`)) return
    if (outcome.ok) this.selected.value = outcome.object.object_id
    this.catalog.value = "closed"
  }

  undo() {
    if (!this.editable()) return
    const previous = this.undoStack.undo(this.doc.value)
    if (!previous) { this.notice.value = { text: "Нечего отменять", tone: "info" }; return }
    this.restore(previous, "Отменено")
  }

  redo() {
    if (!this.editable()) return
    const next = this.undoStack.redo(this.doc.value)
    if (!next) { this.notice.value = { text: "Нечего возвращать", tone: "info" }; return }
    this.restore(next, "Возвращено")
  }

  private restore(doc: SceneDocument, text: string) {
    this.doc.value = doc
    if (!findObject(doc.rooms[0], this.selected.value)) this.selected.value = null
    this.afterChange()
    this.notice.value = { text, tone: "info" }
  }

  // ---- Dragging ------------------------------------------------------------------------------------------------

  private dragMove(id: string, x: number, z: number): boolean {
    const object = findObject(this.room, id)
    if (!object) return false
    const issue = placementIssue(this.room, { ...object, position: { ...object.position, x, z } })
    this.notice.value = issue ? { text: issue.message, tone: "error" } : { text: `${formatNumber(x)} × ${formatNumber(z)} м`, tone: "info" }
    return !issue
  }

  private dragEnd(id: string, x: number, z: number) {
    if (!this.commit(moveTo(this.room, id, x, z), "Перемещено")) this.resync()
  }

  // ---- Views ---------------------------------------------------------------------------------------------------

  setView(view: ViewMode) {
    this.view.value = view
    this.stage.setView(view)
  }

  turn() {
    this.stage.turn()
    this.view.value = "3d"
  }

  zoom(factor: number) { this.stage.zoomBy(factor) }

  toggleCompare() {
    if (this.mode.value === "plan") return
    if (this.mode.value === "compare") {
      this.mode.value = "edit"
      this.notice.value = { text: "Ваш вариант", tone: "info" }
      return
    }
    this.catalog.value = "closed"
    this.mode.value = "compare"
    this.compareSide.value = "before"
  }

  showSide(side: "before" | "after") { this.compareSide.value = side }

  // ---- Route ---------------------------------------------------------------------------------------------------

  openRecommendations() {
    if (!this.editable()) return
    const update = (before: SceneDocument, next: SceneDocument, message = "Проёмы обновлены") => {
      if (!sameScene(this.doc.peek(), before) || !this.editable()) return false
      if (!sameScene(before, next)) this.apply(next.rooms[0], { text: message, tone: "success" })
      return true
    }
    void Router.push(recommendationsScreen(this.source, this.doc.peek(), (before, next, plan) => {
      if (!update(before, next, "Рекомендация применена к варианту")) return false
      if (plan) this.recommendation = { doc: this.doc.peek(), plan }
      return true
    }, {
      dialogue: this.assistantDialogue, revision: ++this.assistantRevision, update,
      refresh: async () => ({ source: this.source, doc: this.doc.peek() }),
      edit: (tool, before, accept) => openSceneEditor({ ...this.input, onExit: next => {
        if (update(before, next, "План комнаты обновлён")) accept(this.doc.peek())
      }, assistantTool: tool, draft: { doc: before, plan: this.recommendation?.doc === before ? this.recommendation.plan : null, dialogue: this.assistantDialogue } }),
    }))
  }

  openOpenings() {
    if (!this.editable()) return
    const current = this.doc.value
    void Router.push(roomOpeningsScreen(current, next => {
      if (this.doc.value !== current || !this.editable()) return false
      if (!sameScene(current, next)) this.apply(next.rooms[0], { text: "Проёмы обновлены", tone: "success" })
      return true
    }))
  }

  requestPlan() {
    if (!this.editable()) return
    this.block.value = null
    if (this.recommendation?.doc === this.doc.value) {
      this.mode.value = "plan"
      this.startRoute(this.recommendation.plan)
      return
    }
    const prepared = prepareRoute(this.source, this.doc.value)
    if (prepared.ok === false) { this.block.value = prepared.block; this.notice.value = { text: "", tone: "info" }; return }
    const token = ++this.planToken
    const requested = this.doc.value
    this.mode.value = "plan"
    this.plan.value = { phase: "loading", title: "Считаем маршрут…", message: "Ищем путь без столкновений со стенами и мебелью.",
      instructions: [], current: 0, playing: false, done: false, notes: prepared.request.notes }
    void requestRoute(prepared.request).then(outcome => {
      if (token !== this.planToken || this.doc.value !== requested || this.mode.value !== "plan") return
      if (outcome.ok === false) {
        if (outcome.problem) this.stage.showRouteProblem(outcome.problem)
        this.plan.value = { phase: "failed", title: failureTitles[outcome.status] ?? "Расчёт не удался", message: outcome.message,
          instructions: [], current: 0, playing: false, done: false, notes: prepared.request.notes }
        return
      }
      this.startRoute(outcome.plan)
    })
  }

  /** Inspect one item or the room named by the block before asking for confirmation. */
  resolveBlock() {
    const block = this.block.value
    if (!block) return
    if (block.code === "unconfirmed" && block.object_ids.length) {
      this.select(block.object_ids[0])
      this.askObjectReview(block.object_ids[0])
    } else if (block.code === "room_unconfirmed") this.askRoomReview()
  }

  private startRoute(plan: RoutePlan) {
    const room = this.room
    const base = this.source.rooms[0].objects.flatMap(start => {
      const current = findObject(room, start.object_id)
      return current && current.physical_kind === "existing"
        ? [{ ...current, position: { ...start.position }, yaw_deg: start.yaw_deg }] : []
    })
    const ranges = plan.steps.map((step, index) => {
      const segments = plan.segments.map((segment, i) => segment.step === index ? i : -1).filter(i => i >= 0)
      return { object_id: step.object_id, first: segments[0] ?? Infinity, last: segments[segments.length - 1] ?? -1,
        start: step.waypoints[0], end: step.waypoints[step.waypoints.length - 1] }
    })
    this.route = { plan, base, ranges, segment: 0, t: 0, playing: false, loop: null }
    this.stage.showRoute(plan, new Map(base.map(object => [object.object_id, object])))
    this.planVersion.value++
    this.updatePlanView()
  }

  /**
   * Puts every moving object where the playback is. Steps run in planner order: an object stands at the start
   * of its first step, follows the step in progress and stays at the end of the last step it finished.
   */
  private applyPlayback() {
    const route = this.route
    if (!route) return
    const poses = new Map<string, Pose>()
    for (const range of route.ranges) {
      if (route.segment > range.last) poses.set(range.object_id, range.end)
      else if (route.segment >= range.first) poses.set(range.object_id, poseAt(route.plan.segments[route.segment], route.t))
      else if (!poses.has(range.object_id)) poses.set(range.object_id, range.start)
    }
    for (const [id, pose] of poses) this.stage.setPose(id, pose)
  }

  private currentInstruction(): number {
    const route = this.route
    if (!route) return 0
    const list = route.plan.instructions
    if (route.segment >= route.plan.segments.length) return Math.max(0, list.length - 1)
    const index = list.findIndex(item => route.segment >= item.first && route.segment <= item.last)
    return Math.max(0, index)
  }

  private updatePlanView() {
    const route = this.route
    if (!route) return
    const done = route.segment >= route.plan.segments.length
    const current = this.currentInstruction()
    const view = this.plan.peek()
    this.planActive.value = done ? null : route.plan.segments[route.segment]?.object_id ?? null
    if (view && view.phase === "ready" && view.current === current && view.playing === route.playing && view.done === done) return
    this.plan.value = { phase: "ready", title: "Как переставить", message: "", instructions: route.plan.instructions, current,
      playing: route.playing, done, notes: route.plan.notes }
  }

  private tick(seconds: number) {
    const route = this.route
    if (!route || !route.playing) return
    let budget = seconds * 1000
    const segments = route.plan.segments
    while (budget > 0 && route.segment < segments.length) {
      const duration = segmentDuration(segments[route.segment])
      const left = (1 - route.t) * duration
      if (budget < left) { route.t += budget / duration; budget = 0 }
      else { budget -= left; route.segment++; route.t = 0 }
    }
    if (route.segment >= segments.length) {
      route.segment = segments.length
      route.t = 0
      this.pausePlayback()
      this.notice.value = { text: "Перестановка завершена", tone: "success" }
    }
    this.applyPlayback()
    this.updatePlanView()
  }

  private pausePlayback() {
    const route = this.route
    if (!route) return
    route.playing = false
    if (route.loop !== null) { clearLoop(route.loop); route.loop = null }
    this.updatePlanView()
  }

  private jump(segment: number) {
    const route = this.route
    if (!route) return
    this.pausePlayback()
    route.segment = Math.max(0, Math.min(segment, route.plan.segments.length))
    route.t = 0
    this.applyPlayback()
    this.updatePlanView()
  }

  togglePlay() {
    const route = this.route
    if (!route) return
    if (route.playing) { this.pausePlayback(); return }
    if (route.segment >= route.plan.segments.length) this.jump(0)
    route.playing = true
    route.loop = setLoop(dt => this.tick(dt))
    this.updatePlanView()
  }

  step(delta: number) {
    const route = this.route
    if (!route || !route.plan.instructions.length) return
    const list = route.plan.instructions
    const done = route.segment >= route.plan.segments.length
    const index = this.currentInstruction()
    if (delta > 0) {
      if (done) return
      this.jump(index + 1 < list.length ? list[index + 1].first : route.plan.segments.length)
    } else {
      const atStart = !done && route.t === 0 && route.segment === list[index].first
      this.jump(list[done ? index : atStart ? Math.max(0, index - 1) : index].first)
    }
  }

  repeat() {
    if (!this.route) return
    this.jump(0)
    this.togglePlay()
  }

  closePlan(notify = true) {
    this.planToken++
    if (this.route) {
      this.pausePlayback()
      this.route = null
    }
    this.stage.clearRoute()
    this.stage.clearPoses()
    this.resync()
    if (this.mode.value === "plan") {
      this.mode.value = "edit"
      if (notify) this.notice.value = { text: "Можно продолжать правку", tone: "info" }
    }
    this.plan.value = null
    this.planActive.value = null
  }

  // ---- Saving and publishing -----------------------------------------------------------------------------------

  private defaultTitle() {
    return this.saved.value?.title ?? `Вариант от ${today()}`
  }

  askSave() {
    if (this.readOnly || this.saving.value) return
    if (this.local) {
      this.notice.value = { text: this.demo
        ? "Демо-комната не сохраняется. Отсканируйте свою комнату, чтобы сохранять варианты."
        : "Эта комната не сохранена в пространства, поэтому вариант сохранить нельзя.", tone: "info" }
      return
    }
    this.saveAsk.value = true
  }

  save(asNew: boolean, title: string) {
    this.saveAsk.value = false
    void this.persist(asNew, title.trim().slice(0, 60) || this.defaultTitle())
  }

  private async persist(asNew: boolean, title: string) {
    const space_id = this.input.space_id
    if (space_id === null || this.readOnly || this.saving.value) return
    const target = asNew ? null : this.saved.value
    const scene = this.doc.value
    this.saving.value = true
    this.notice.value = { text: "Сохраняем вариант…", tone: "info" }
    try {
      const result = await saveVariant({ space_id, variant_id: target?.variant_id ?? null,
        expected_revision: target ? target.revision : null, title, scene,
        ...(this.input.capture_id ? { capture_id: this.input.capture_id } : {}) })
      this.saved.value = { variant_id: result.variant_id, revision: result.revision, title: result.title }
      this.savedDoc.value = scene
      this.notice.value = { text: asNew || !target ? `Сохранено как «${result.title}»` : "Изменения сохранены", tone: "success" }
    } catch (error) {
      if (error instanceof RpcError && error.status === 409) {
        this.conflictTitle = title
        this.conflictAsk.value = true
        this.notice.value = { text: "Вариант изменили в другом месте", tone: "error" }
      } else this.notice.value = { text: saveErrorText(error), tone: "error" }
    } finally {
      this.saving.value = false
    }
  }

  resolveConflict(choice: "reload" | "new" | "cancel") {
    this.conflictAsk.value = false
    if (choice === "new") void this.persist(true, this.conflictTitle || this.defaultTitle())
    else if (choice === "reload") void this.reloadLatest()
  }

  private async reloadLatest() {
    const space_id = this.input.space_id, saved = this.saved.value
    if (space_id === null || !saved) return
    this.notice.value = { text: "Загружаем последнюю версию…", tone: "info" }
    try {
      const detail = await getSpace(space_id, true)
      const latest = detail.variants.find(variant => variant.variant_id === saved.variant_id)
      if (!latest) {
        this.saved.value = null
        this.savedDoc.value = this.source
        this.notice.value = { text: "Этот вариант удалили. Сохраните свои изменения как новый.", tone: "error" }
        return
      }
      this.undoStack.record(this.doc.value)
      this.doc.value = cloneScene(latest.scene)
      this.saved.value = { variant_id: latest.variant_id, revision: latest.revision, title: latest.title }
      this.savedDoc.value = this.doc.value
      if (!findObject(this.room, this.selected.value)) this.selected.value = null
      this.afterChange()
      this.notice.value = { text: "Загружена последняя версия. Ваши правки можно вернуть кнопкой «Отменить».", tone: "success" }
    } catch (error) {
      this.notice.value = { text: saveErrorText(error), tone: "error" }
    }
  }

  publish() {
    const saved = this.saved.value, space_id = this.input.space_id
    if (!saved || space_id === null || this.dirty.value || !this.signedIn.value) return
    try {
      void Router.push(publishScreen({ space_id, variant_id: saved.variant_id, scene: this.savedDoc.value, title: saved.title }))
    } catch {
      this.notice.value = { text: "Публикация сейчас недоступна", tone: "error" }
    }
  }

  // ---- Leaving -------------------------------------------------------------------------------------------------

  /** `system` = the hardware back: it closes what is open first. */
  back(system = false) {
    if (this.proposalBusy.peek()) return
    if (system && this.catalog.value !== "closed") { this.closeCatalog(); return }
    if (system && this.mode.value === "plan") { this.closePlan(); return }
    if (system && this.mode.value === "compare") { this.toggleCompare(); return }
    if (this.input.space_id !== null && !this.input.onExit && !this.readOnly && this.dirty.value) { this.leaveAsk.value = true; return }
    this.leave(true)
  }

  leave(confirmed: boolean) {
    this.leaveAsk.value = false
    if (!confirmed) return
    this.closePlan(false)
    this.input.onExit?.(this.doc.peek())
    Router.pop()
  }
}
