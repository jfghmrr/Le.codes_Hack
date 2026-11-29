import { acceptWording, wordingField } from "./assistant-verify"
import { repeatsPlan } from "./assistant-intent"
import { addFromCatalog, angularDifference, formatNumber, moveTo, placementIssue, removeObject, rotateBy, sameScene, summarizeChanges, withRoom } from "./editor-model"
import { explainFacts, newDialogue, understand, type Dialogue, type Goal, type Intent, type PlanIntent } from "./assistant-intent"
import { answerFromScene, modelContext, modelFailure, validateModelIntent } from "./assistant-context"
import { prepareRoute, requestRoute, type RouteOutcome, type RoutePlan, type RouteRequest } from "./planner"
import { openingSpan, pointOnWall } from "./room"
import { roomAccessibility } from "./scene/accessibility"
import { geometryUsable, placeFootprint, polygonArea, roomBounds, signedDistance } from "./scene/geometry"
import type { PointXZ, SceneDocument } from "./scene/types"
import { assistantAvailable, classifyLayoutRequest, explainResult } from "./server/assistant.server"
import { openSceneEditor, type EditorInput } from "./editor"
import { roomOpeningsScreen } from "./room-openings"
import { findCatalogItem } from "./catalog"
import { Badge, CenteredScreenHeader, Content, DetailScreen, Dialog, ErrorState, FilterChip, HeaderIconButton, IconButton, InteriorPreview, PrimaryButton, ScreenHeader, SecondaryButton,
  TextField, caption, card, color, formatArea, icon, label, radius, space } from "./ui"

type LayoutDiagnostics = { placement?: string; route?: string; considered: number }
type Candidate = { key: string; doc: SceneDocument; name: string; distance: number; request: RouteRequest; score: number; location: string }
type Result = Omit<Candidate, "request" | "score"> & { plan: RoutePlan | null; note?: string; benefit?: number }
type Tool = NonNullable<EditorInput["assistantTool"]>
type ChatAction = { kind: "door" | "window" } | { kind: "editor"; title: string; tool?: Tool } | { kind: "retry"; query: string; title?: string; reload?: true }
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
  excluded: ReadonlySet<string> = new Set(), targetIds: string[] = [], otherWall = false, diagnostics?: LayoutDiagnostics): Candidate[] {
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
      if (diagnostics) diagnostics.considered++
      const result = moveTo(room, object.object_id, point.x, point.z)
      if (result.ok === false || result.warning) {
        if (diagnostics && !diagnostics.placement) diagnostics.placement = result.ok === false ? result.issue.message : result.warning?.message
        continue
      }
      const doc = withRoom(current, result.room)
      const prepared = prepareRoute(source, doc)
      if (prepared.ok === false) {
        if (diagnostics && !diagnostics.route) diagnostics.route = prepared.block.message
        continue
      }
      if (protectedIds.some(id => prepared.request.goals[id])) {
        if (diagnostics) diagnostics.route = "Маршрут от исходного плана затрагивает предмет, который нужно оставить на месте."
        continue
      }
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
  if (goal !== "shift" && goal !== "rotate" && goal !== "swap") {
    const diagnostics: LayoutDiagnostics = { considered: 0 }
    const candidates = layoutCandidates(source, current, goal, keep, shown, ids, intent.otherWall, diagnostics)
    const failure = diagnostics.route ?? diagnostics.placement
    return { candidates, failure: candidates.length || !failure ? undefined
      : diagnostics.considered > 1 && !diagnostics.route ? `У одного из предложенных мест нашлась помеха. ${failure}.` : failure }
  }

  const object = room.objects.find(item => item.object_id === ids[0])
  if (!object) return { candidates: [], failure: "Этого предмета нет на текущем плане комнаты: возможно, он удалён. Назовите предмет ещё раз." }
  let draft = room
  let location: string
  if (goal === "swap") {
    const other = room.objects.find(item => item.object_id === ids[1] && item.object_id !== object.object_id)
    if (!other) return { candidates: [], failure: `Для обмена с «${object.name}» не найден второй предмет на плане. Назовите два разных предмета.` }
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

export function plannerReply(issue: Extract<RouteOutcome, { ok: false }> | undefined) {
  if (!issue) return { text: "Маршрут не рассчитан. Уточните, куда передвинуть мебель.", retry: false }
  switch (issue.status) {
    case "error":
    case "invalid_response":
      return { text: "Не удалось получить проверенный маршрут. Попробуйте повторить расчёт.", retry: true }
    case "search_budget_exhausted":
      return { text: "За отведённое время маршрут найти не удалось. Попробуйте переставить один предмет или выбрать более близкое место.", retry: true }
    case "insufficient_data":
      return { text: "Для расчёта не хватило данных о комнате. Проверьте габариты и исходные положения мебели.", retry: false }
    case "invalid_goal":
    case "no_path_in_model":
      return { text: issue.problem ? issue.message
        : issue.status === "invalid_goal" ? "В новом месте мебель задевает препятствие на плане. Попробуйте сдвинуть её чуть меньше."
          : "Место подходит, но найти путь до него по плану комнаты не удалось. Попробуйте выбрать более близкое место.", retry: false }
  }
}

function preview(doc: SceneDocument, height = 150) {
  const room = doc.rooms[0]
  return InteriorPreview({ polygon: room.floor_polygon_xz, items: room.objects.map(({ position, yaw_deg, dimensions, category }) => ({
    x: position.x, z: position.z, yaw_deg, width_m: dimensions.width_m, depth_m: dimensions.depth_m, category,
  })) }, height)
}

export function recommendationsScreen(original: SceneDocument, initial: SceneDocument,
  apply: (before: SceneDocument, next: SceneDocument, plan: RoutePlan | null) => boolean | Promise<boolean>,
  context: { changeRoom?: () => void; variantTitle?: string; dialogue?: Dialogue; revision?: number;
    edit?: (tool: Tool | undefined, current: SceneDocument, update: (doc: SceneDocument) => void) => Promise<boolean>;
    update?: (before: SceneDocument, next: SceneDocument) => boolean;
    refresh?: () => Promise<{ source: SceneDocument; doc: SceneDocument }> } = {}) {
  let source = original
  let current = initial
  let room = current.rooms[0]
  const scene = signal(initial)
  const busy = signal(false)
  const hasModel = signal(false), useModel = signal(false)
  const memory = context.dialogue ?? newDialogue()
  const protectedIds = signal(memory.protectedIds.filter(id => room.objects.some(object => object.object_id === id)))
  const showProtected = signal(false)
  const messages = signal(memory.messages)
  const replies = new Map<Dialogue["messages"][number], ChatAction[]>()
  const proposals = signal<{ reply: Dialogue["messages"][number]; results: Result[] } | null>(null)
  const results = () => proposals.peek()?.results ?? []
  let lastQuery = ""
  let resultQuery = ""
  let pendingScroll: Dialogue["messages"][number] | null = null
  let revision = context.revision ?? 0
  let opening = false
  const retryModel = signal("")
  const phase = signal(""), input = signal("")
  const field = TextField("assistant-message", "Что изменить в комнате?", { maxLength: 600 })
  field.onChange(value => { input.value = value }).onSubmit(() => send())
  const movable = () => scene.value.rooms[0].objects.filter(object => object.physical_kind === "existing" && object.mobility !== "fixed")
  let lastSearch = ""
  let shown = new Set<string>()
  let generation = 0
  const cancel = () => { generation++; busy.value = false }
  const speak = (role: "user" | "assistant", text: string, actions: ChatAction[] = [], cards: Result[] = []) => {
    const message = { role, text }
    memory.messages = [...messages.peek().slice(-15), message]
    if (actions.length) replies.set(message, actions)
    for (const saved of replies.keys()) if (!memory.messages.includes(saved)) replies.delete(saved)
    if (cards.length) {
      proposals.value = { reply: message, results: cards }
      resultQuery = lastQuery
      pendingScroll = message
    } else {
      pendingScroll = null
      setTimeout(() => {
        const history = messages.peek()
        if (history[history.length - 1] === message) feed.scrollToEnd(true)
      }, 35)
    }
    messages.value = memory.messages
    return message
  }

  const updateScene = (next: SceneDocument, applied = false) => {
    if (sameScene(current, next)) return
    cancel()
    current = next
    room = next.rooms[0]
    scene.value = next
    revision++
    proposals.value = null
    shown = new Set()
    protectedIds.value = protectedIds.peek().filter(id => room.objects.some(item => item.object_id === id))
    memory.protectedIds = protectedIds.peek()
    if (applied) {
      speak("assistant", "Вариант применён к рабочему плану.", toolAction("Открыть редактор"))
      return
    }
    speak("assistant", "План комнаты обновлён. Можно повторить расчёт с новыми данными.",
      lastQuery ? [{ kind: "retry", query: lastQuery }] : [])
  }
  const toolAction = (title: string, tool?: Tool): ChatAction[] =>
    context.edit && Scene.supported ? [{ kind: "editor", title, tool }] : []

  const runAction = (action: ChatAction) => {
    if (busy.peek() || opening) return
    if (action.kind === "retry") {
      if (!action.reload || !context.refresh) { void seek(action.query, true); return }
      opening = true
      void context.refresh().then(latest => {
        opening = false
        source = latest.source
        updateScene(latest.doc)
        return seek(action.query, true)
      }, () => {
        opening = false
        speak("assistant", "Не удалось загрузить актуальный план. Попробуйте ещё раз.", [action])
      })
      return
    }
    if (action.kind === "editor") {
      opening = true
      void context.edit?.(action.tool, current, updateScene).then(opened => { if (!opened) opening = false }, () => {
        opening = false
        toast("Не удалось открыть редактор.")
      })
      return
    }
    if (room.openings.some(item => action.kind === "window" ? item.kind === "window" : item.kind !== "window")) {
      return
    }
    const before = current
    opening = true
    void Router.push(roomOpeningsScreen(before, next => {
      if (current !== before || (context.update && !context.update(before, next))) return false
      updateScene(next)
      return true
    }, action.kind))
  }

  /**
   * Optional natural wording of an already verified deterministic reply. Returns `draft` when the model is off,
   * unavailable, answers badly, or the scene/request changed meanwhile. Only verified facts are sent.
   */
  async function naturalText(id: number, question: string, draft: string, fresh: boolean, blocking = true): Promise<string> {
    if (!useModel.peek()) return draft
    const facts = memory.lastFacts
    const names = (ids: string[] = []) => room.objects.filter(item => ids.includes(item.object_id)).map(item => item.name)
    const payload = JSON.stringify({
      sceneRevision: revision,
      factsAreCurrent: fresh && !!facts && facts.revision === revision,
      lastResult: facts ? { goal: facts.goal, outcome: facts.outcome, reason: facts.reason, objects: names(facts.ids), canRetry: facts.retry } : null,
      protectedObjects: names(protectedIds.peek()),
      roomObjects: room.objects.slice(0, 24).map(item => item.name),
      shownVariants: results().length,
      recentMessages: messages.peek().slice(-6).map(item => ({ role: item.role, text: item.text.slice(0, 160) })),
    })
    const startedRevision = revision
    if (blocking) {
      busy.value = true
      phase.value = "Формулируем ответ…"
    }
    try {
      const answer = await explainResult(question, payload, draft)
      if (id !== generation) return draft
      const wording = acceptWording(wordingField(answer), {
        draft, routeFound: !!facts && facts.outcome === "found", names: room.objects.map(item => item.name),
        facts: facts?.reason ?? "", protectedNames: names(protectedIds.peek()), variantCount: results().length,
        startedRevision, currentRevision: revision,
      })
      if (!wording) return draft
      // The verified reason always stays in the reply as written by the planner code.
      const reason = facts?.reason
      return reason && !wording.includes(reason.replace(/\.$/, "")) && draft.includes(reason.replace(/\.$/, ""))
        ? `${wording}\n\nПричина по расчёту: ${reason}` : wording
    } catch {
      return draft
    } finally {
      if (blocking && id === generation) busy.value = false
    }
  }

  async function seek(text: string, repeat = false) {
    if (opening || busy.peek() || !text) return
    const id = ++generation
    const previousQuery = lastQuery
    // "Try again" repeats the earlier request; the retry button must carry that request, not the phrase itself.
    lastQuery = repeatsPlan(text) && memory.plan && previousQuery ? previousQuery : text
    let failureNote = ""
    retryModel.value = ""
    if (!repeat) speak("user", text)
    const parsed = understand(text, room, memory)
    let intent = parsed.intent
    if (parsed.keep.length) {
      memory.protectedIds = [...new Set([...protectedIds.peek(), ...parsed.keep])]
      protectedIds.value = memory.protectedIds
      proposals.value = null
      const names = room.objects.filter(object => parsed.keep.includes(object.object_id)).map(object => object.name)
      if (intent.kind !== "reply" || intent.topic !== "keep") speak("assistant", `Оставлю на месте: ${names.join(", ")}.`)
    }
    if (intent.kind === "reply" && intent.topic === "unknown") {
      if (useModel.peek()) {
        phase.value = "Уточняем цель…"
        busy.value = true
        try {
          const outcome = validateModelIntent(await classifyLayoutRequest(text, modelContext(source, current, memory, revision)), room, protectedIds.peek())
          if (id !== generation) return
          if (outcome === false) {
            retryModel.value = text
            failureNote = "Ответ языковой модели не прошёл проверку."
          } else if (outcome) intent = outcome
        } catch (error) {
          if (id !== generation) return
          retryModel.value = text
          failureNote = modelFailure(error)
        }
        if (id !== generation) return
        busy.value = false
      } else {
        intent = { kind: "reply", topic: "unknown",
          text: "Не совсем понятно, что нужно сделать. Например: «освободи центр комнаты» или «переставь стол к окну». Что выберете?" }
      }
    }
    if (intent.kind === "reply") {
      const base = intent.topic === "keep" && parsed.keep.length
        ? `Оставлю на месте: ${room.objects.filter(object => parsed.keep.includes(object.object_id)).map(object => object.name).join(", ")}.`
        : failureNote ? `${failureNote} ${intent.text}` : intent.text
      // A clarifying question the model could not classify is rephrased in context; failures keep the single deterministic reply.
      const rephrase = intent.topic === "unknown" && !failureNote && useModel.peek()
      const finalText = rephrase ? await naturalText(id, text, base, true) : base
      if (id !== generation) return
      speak("assistant", finalText, intent.topic === "unsupported" ? toolAction("Открыть редактор") : [])
      return
    }
    if (intent.kind === "explain") {
      lastQuery = previousQuery
      const facts = memory.lastFacts
      const sameProtection = !facts || JSON.stringify(facts.protectedIds ?? []) === JSON.stringify(protectedIds.peek())
      const answer = explainFacts(facts, sameProtection ? revision : -1, intent.topic, room)
      const actions: ChatAction[] = answer.retry && (facts?.query || previousQuery) ? [{ kind: "retry", query: facts?.query || previousQuery }] : []
      const worded = await naturalText(id, text, answer.text, sameProtection)
      if (id === generation) speak("assistant", worded, actions)
      return
    }
    if (intent.kind === "view") {
      lastQuery = previousQuery
      const shownResults = results()
      const picked = shownResults[intent.index - 1]
      if (!picked) {
        speak("assistant", shownResults.length
          ? `Сейчас показано вариантов: ${shownResults.length}. Варианта номер ${intent.index} нет.`
          : "Пока нет рассчитанных вариантов. Скажите, что переставить, и я их проверю.")
        return
      }
      speak("assistant", `Открываю вариант ${intent.index}.`)
      void openResult(picked, false)
      return
    }
    if (intent.kind === "question") {
      proposals.value = null
      if (intent.target) memory.target = intent.target
      memory.pendingAmount = intent.pendingAmount
      memory.clarification = intent.choices && intent.original ? { ids: intent.choices, original: intent.original } : undefined
      speak("assistant", intent.text)
      return
    }
    memory.clarification = undefined
    if (intent.kind === "edit") {
      const proposal = proposeEdit(source, current, intent, protectedIds.peek())
      proposals.value = null
      speak("assistant", typeof proposal === "string" ? proposal : "Подготовил черновик. Откройте его, чтобы проверить изменения в комнате.",
        typeof proposal === "string" ? toolAction("Открыть редактор") : [], typeof proposal !== "string" ? [proposal] : [])
      return
    }
    if (intent.ids.length === 1) memory.target = intent.ids[0]
    if (intent.kind === "info") {
      speak("assistant", answerFromScene(source, current, intent, protectedIds.peek()),
        intent.topic === "door" && !room.openings.some(item => item.kind !== "window") ? [{ kind: "door" }] : [])
      return
    }
    memory.pendingAmount = undefined
    const { goal, alternative } = intent
    const search = JSON.stringify([goal, intent.ids, intent.direction, intent.amount, protectedIds.peek()])
    if (!alternative || search !== lastSearch) shown = new Set()
    lastSearch = search
    memory.plan = intent
    proposals.value = null
    const planIds = intent.ids
    const note = (outcome: "found" | "refused" | "route_failed", reason?: string, retry = false, status?: string) => {
      memory.lastFacts = { revision, query: lastQuery, goal, ids: planIds, outcome, retry, protectedIds: [...protectedIds.peek()], ...(reason ? { reason } : {}), ...(status ? { status } : {}) }
    }
    const refuse = (message: string, actions: ChatAction[] = []) => { note("refused", message); speak("assistant", message, actions) }
    if (goal === "passage" && !room.openings.some(opening => opening.kind !== "window")) {
      refuse("На плане пока нет двери. Отметьте проём, чтобы я мог проверить, какая мебель сужает подход.", [{ kind: "door" }])
      return
    }
    if (goal === "window" && !intent.ids.length && !room.objects.some(object => object.category === "table" || object.category === "desk")) {
      refuse("Стола на плане пока нет. Хотите добавить новый? Выберите модель и размеры в каталоге.", toolAction("Выбрать стол", { kind: "catalog", group: "tables" }))
      return
    }
    if ((goal === "window" || goal === "free_window") && !room.openings.some(opening => opening.kind === "window")) {
      refuse(goal === "window"
        ? "Я могу проверить место у окна. Отметьте его на плане или укажите, к какой стене передвинуть стол."
        : "Отметьте окно, чтобы я мог проверить, свободен ли подход к нему.", [{ kind: "window" }])
      return
    }
    const unchecked = room.objects.filter(object => object.physical_kind === "existing" && !geometryUsable(source, object))
    if (!geometryUsable(source, room) || unchecked.length) {
      const object = unchecked[0]
      const roomIsEstimated = !geometryUsable(source, room)
      const needText = roomIsEstimated ? "Для маршрута нужны подтверждённые размеры и контур комнаты."
        : `Нужно сверить габариты и положение предмета «${object.name}». Без этого я не могу проверить, пройдёт ли мебель.`
      note("refused", needText)
      speak("assistant", needText,
        roomIsEstimated ? toolAction("Сверить комнату", { kind: "room" })
          : toolAction("Сверить предмет", { kind: "object", id: object.object_id }))
      return
    }
    const { candidates, failure: placementFailure } = candidatesFor(source, current, intent, protectedIds.peek(), shown)
    if (!candidates.length) {
      const message = placementFailure || (alternative && shown.size ? "Я уже показал найденные варианты. Хотите проверить другое место?"
        : goal === "window" ? "Из проверенных мест у окна ни одно не улучшило текущую позицию стола или не прошло проверку размещения. Хотите проверить место у стены?"
        : goal === "passage" || goal === "free_window" ? "Среди проверенных позиций нет перестановки, которая улучшила бы подход. Можно указать конкретный предмет или проверить проём."
          : "Ни одно из проверенных мест не дало полезного изменения для этой цели. Попробуйте выбрать конкретный предмет.")
      const fallback = goal === "window" && intent.ids.length === 1
        ? { kind: "retry" as const, query: "К стене", title: "Проверить место у стены" } : null
      const said = placementFailure && fallback ? `${placementFailure.replace(/\.$/, "")}. Хотите проверить место у стены?` : message
      note("refused", placementFailure || message)
      // Discussing alternatives: the model may rephrase the verified reply; buttons stay deterministic.
      const spoken = alternative || repeatsPlan(text) ? await naturalText(id, text, said, true) : said
      if (id !== generation) return
      speak("assistant", spoken,
        fallback ? [fallback, ...toolAction("Открыть редактор")] : toolAction("Открыть редактор"))
      return
    }
    phase.value = "Проверяем маршруты…"
    busy.value = true
    const failures: Extract<RouteOutcome, { ok: false }>[] = []
    const verified: Result[] = []
    const before = goal === "center" ? roomAccessibility(room)?.connectedAreaM2 : undefined
    for (const candidate of candidates) {
      const outcome = await requestRoute(candidate.request)
      if (id !== generation) return
      if (outcome.ok === true) {
        const after = before !== undefined ? roomAccessibility(candidate.doc.rooms[0])?.connectedAreaM2 : undefined
        verified.push({ ...candidate, plan: outcome.plan, benefit: before !== undefined && after !== undefined
          ? Math.round((after - before) * 10) / 10 : undefined })
      } else {
        failures.push(outcome)
        if (outcome.status === "error") break
      }
    }
    busy.value = false
    if (before !== undefined) verified.sort((a, b) => (b.benefit ?? 0) - (a.benefit ?? 0) || a.distance - b.distance)
    const cards = verified.slice(0, intent.limit ?? 3)
    for (const item of cards) shown.add(item.key)
    if (verified.length) {
      note("found")
      const reply = speak("assistant", goal === "center" && (verified[0].benefit ?? 0) <= 0
        ? "Эти перестановки освобождают центр, но по оценке не увеличивают связную зону для прохода."
        : goal === "center" ? "Первый вариант даёт наибольший прирост связной зоны для прохода среди проверенных."
          : "Нашёл, куда можно поставить мебель. Откройте карточку, чтобы посмотреть план и маршрут.", [], cards)
      if (useModel.peek() && cards.length) {
        void naturalText(id, text, reply.text, true, false).then(worded => {
          const visible = proposals.peek()
          if (id !== generation || visible?.reply !== reply || worded === reply.text) return
          const updated = { ...reply, text: worded }
          if (pendingScroll === reply) pendingScroll = updated
          proposals.value = { ...visible, reply: updated }
          memory.messages = messages.peek().map(message => message === reply ? updated : message)
          messages.value = memory.messages
        })
      }
    } else {
      const issue = failures.find(item => item.status === "error" || item.status === "invalid_response")
        ?? failures.find(item => item.status === "search_budget_exhausted") ?? failures.find(item => item.problem) ?? failures[0]
      const explanation = plannerReply(issue)
      note("route_failed", explanation.text, explanation.retry, issue?.status)
      speak("assistant", explanation.text, explanation.retry ? [{ kind: "retry", query: text }] : toolAction("Открыть редактор"))
    }
  }
  function send() {
    const text = field.value.trim()
    if (!text || busy.peek()) return
    field.value = ""
    input.value = ""
    field.blur()
    void seek(text)
  }

  const openResult = async (result: Result, fromComparison: boolean) => {
    if (opening || busy.peek() || !results().includes(result) || !Scene.supported) return
    opening = true
    const before = current
    const query = resultQuery
    const delta = summarizeChanges(before.rooms[0], result.doc.rooms[0])
    try {
      if (!await openSceneEditor({ space_id: null, source, title: room.name, variant: null, read_only: true,
        draft: { doc: result.doc, plan: result.plan },
        proposal: { before, fromComparison, changed: [...delta.moved, ...delta.added].map(item => item.object_id),
          accept: async () => {
            if (current !== before || !results().includes(result)) return false
            if (!await apply(before, result.doc, result.plan)) {
              proposals.value = null
              speak("assistant", "План изменился после расчёта. Нужно проверить маршрут заново.",
                context.refresh && query ? [{ kind: "retry", query, reload: true }] : [])
              return false
            }
            updateScene(result.doc, true)
            return true
          } },
      })) opening = false
    } catch { opening = false; toast("Не удалось открыть вариант.") }
  }
  const resultCard = (result: Result, index: number, comparison = false) => {
    const plan = result.plan
    const moved = plan ? new Set(plan.steps.map(step => step.object_id)).size : 0
    return card(label(`Вариант ${index + 1} · ${result.name}`, 18), preview(result.doc, 120),
      caption(result.location + (result.distance > 0 ? ` · смещение на ${Math.round(result.distance * 100)} см` : "")),
      plan ? Badge("Маршрут проверен по модели", "accent", "check") : Badge("Изменение плана", "neutral"),
      plan ? caption(`Предметов в маршруте: ${moved} · шагов: ${plan.instructions.length}`) : null,
      result.benefit !== undefined ? caption(`Связная зона для прохода 60 см: ${result.benefit > 0 ? "+" : ""}${formatNumber(result.benefit, 1)} м² по оценке`) : null,
      plan?.steps.some(step => step.temporary) ? caption("Один из шагов требует временно отставить мебель.") : null,
      result.note ? caption(result.note) : null,
      Scene.supported ? PrimaryButton("Посмотреть", comparison ? `assistant-compare-result-${index}` : `recommendation-${index}`,
        () => { void openResult(result, comparison) }, "right") : null)
  }
  const openComparison = () => {
    if (opening || busy.peek() || results().length < 2) return
    opening = true
    void Router.push(DetailScreen("assistant-compare", ScreenHeader("Сравнение вариантов", "assistant-compare-back", () => Router.pop()), Content(760,
      UIColumn(() => proposals.value?.results.map((result, index) => resultCard(result, index, true))
        ?? [caption("Эти варианты устарели. Вернитесь в чат, чтобы пересчитать расстановку.")]).style({ gap: space.sm }),
    ), true).onOpen(() => { opening = false }))
  }
  const actionButton = (action: ChatAction) => {
    const [title, id] = action.kind === "door" ? ["Отметить дверь", "assistant-mark-door"]
      : action.kind === "window" ? ["Отметить окно", "assistant-mark-window"]
      : action.kind === "retry" ? [action.title ?? "Повторить расчёт", action.title ? "assistant-alternative" : "assistant-recalculate"]
      : action.kind === "editor" ? [action.title, "assistant-open-editor"] : ["", ""]
    return SecondaryButton(title, id, () => runAction(action))
  }
  const feed = UIScrollable(Content(620,
    UIColumn(() => {
      const active = scene.value
      const area = formatArea(polygonArea(active.rooms[0].floor_polygon_xz))
      return [card(UIRow(preview(active, 48).style({ width: 58 }),
        UIColumn(label(active.rooms[0].name, 15).style({ fontWeight: "600" }),
          label(`${area}${context.variantTitle ? ` · ${context.variantTitle}` : ""}`, 11, color.textSecondary))
          .style({ gap: 2, flex: 1, minWidth: 0 }),
        context.changeRoom ? SecondaryButton("Сменить", "assistant-change-room", context.changeRoom).style({ minHeight: 44 }) : null,
      ).style({ alignItems: "center", gap: space.sm })).style({ padding: space.xs, borderRadius: 12 })]
    }),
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
      UIRow(() => movable().map(object => FilterChip(object.name, `assistant-keep-${object.object_id}`,
        () => protectedIds.value.includes(object.object_id), () => {
          const before = protectedIds.peek()
          protectedIds.value = before.includes(object.object_id) ? before.filter(id => id !== object.object_id) : [...before, object.object_id]
          memory.protectedIds = protectedIds.peek()
          cancel()
          proposals.value = null
        }))).style({ display: () => showProtected.value ? "flex" : "none", flexWrap: "wrap", gap: space.xs }),
    ).style({ gap: space.xs, display: () => movable().length && showProtected.value ? "flex" : "none" }),
    UIColumn(FilterChip("Языковая модель для свободных формулировок", "assistant-model", () => useModel.value,
      () => { useModel.value = !useModel.peek() }), caption("При включении модели LeCodes получит запрос, краткий контекст комнаты и последние сообщения. Фото не отправляются."))
      .style({ display: () => hasModel.value ? "flex" : "none", gap: space.xs }),
    UIColumn(() => messages.value.map(message => {
      const entry = UIColumn(
        chatBubble(message.role, message.text),
        ...(replies.get(message) ?? []).filter(action => action.kind !== "door" && action.kind !== "window"
          || !scene.value.rooms[0].openings.some(item => action.kind === "window" ? item.kind === "window" : item.kind !== "window")).map(actionButton),
        UIColumn(() => {
          const active = proposals.value
          if (active?.reply !== message) return []
          const compare = active.results.length > 1
            ? [SecondaryButton("Сравнить варианты", "assistant-compare-open", openComparison, "layers")] : []
          return [...compare, ...active.results.map((result, index) => resultCard(result, index))]
        }).style({ display: () => proposals.value?.reply === message ? "flex" : "none", gap: space.xs }),
      ).style({ gap: space.xs })
      return entry.onLayout(() => {
        if (pendingScroll === message && feed.scrollToElement(entry, { offset: 12, animated: false })) pendingScroll = null
      })
    })).style({ gap: space.sm }),
    UIColumn(SecondaryButton("Повторить запрос", "assistant-retry-model", () => { void seek(retryModel.peek(), true) }))
      .style({ display: () => retryModel.value && !busy.value ? "flex" : "none" }),
    UIColumn(label(() => phase.value, 15, color.accentPressed), SecondaryButton("Отменить", "recommendations-cancel", () => {
      cancel(); speak("assistant", "Поиск остановлен. Можно уточнить задачу или повторить запрос.")
    })).style({ display: () => busy.value ? "flex" : "none", gap: space.xs }),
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
    .onOpen(() => { opening = false; void assistantAvailable().then(value => { hasModel.value = value }, () => {}) }).onClose(cancel)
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
