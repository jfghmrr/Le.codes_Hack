import { formatNumber, moveTo, withRoom } from "./editor-model"
import { asksForAlternative, protectedCategories, readGoal, type Goal } from "./assistant-intent"
import { prepareRoute, requestRoute, type RoutePlan, type RouteRequest } from "./planner"
import { openingSpan, pointOnWall } from "./room"
import { roomAccessibility } from "./scene/accessibility"
import { geometryUsable, placeFootprint, polygonArea, roomBounds, signedDistance } from "./scene/geometry"
import type { PointXZ, SceneDocument, SceneObject } from "./scene/types"
import { assistantAvailable, classifyLayoutRequest } from "./server/assistant.server"
import { Badge, CenteredScreenHeader, Content, DetailScreen, Dialog, ErrorState, FilterChip, HeaderIconButton, IconButton, InteriorPreview, PrimaryButton, ScreenHeader, SecondaryButton,
  TextField, caption, card, color, formatArea, icon, label, radius, space } from "./ui"

type Candidate = { key: string; doc: SceneDocument; name: string; distance: number; request: RouteRequest; score: number; location: string }
type Result = Candidate & { plan: RoutePlan }
const quickQuestions = [
  ["passage", "Как освободить проход к двери?"],
  ["window", "Где лучше поставить рабочий стол?"],
  ["center", "Как сделать комнату просторнее?"],
] as const

export function layoutCandidates(source: SceneDocument, current: SceneDocument, goal: Goal, protectedIds: string[] = [],
  excluded: ReadonlySet<string> = new Set()): Candidate[] {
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
      protectedIds.includes(object.object_id)) continue
    if (goal === "window" && object.category !== "table" && object.category !== "desk") continue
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
    const closest = goal === "sofa_wall" ? wallTargets.reduce((a, b) => travel(a.point) <= travel(b.point) ? a : b) : null
    const targets: { point: PointXZ; score: (p: PointXZ) => number; location: string }[] = goal === "window"
      ? windows.map(({ wall, start, end }) => {
        const along = (start + end) / 2
        const midpoint = pointOnWall(wall, along)
        return { point: pointOnWall(wall, along, Math.abs(wall.nx) > 0.5 ? reachX : reachZ),
          score: (p: PointXZ) => -Math.hypot(p.x - midpoint.x, p.z - midpoint.z), location: `к окну на стене ${wall.index + 1}` }
      }) : wallTargets.filter(target => goal !== "sofa_wall" || target !== closest)
        .map(target => ({ ...target, score: goal === "sofa_wall" ? travel : clearOpening ? scoreFromPassage : scoreFromCenter }))
    for (const { point, score, location } of targets) {
      const improvement = score(point) - score({ x, z })
      if (improvement < 0.2) continue
      const key = `${object.object_id}:${point.x.toFixed(2)}:${point.z.toFixed(2)}`
      if (excluded.has(key)) continue
      const result = moveTo(room, object.object_id, point.x, point.z)
      if (!result.ok || result.warning) continue
      const doc = withRoom(current, result.room)
      const prepared = prepareRoute(source, doc)
      if (!prepared.ok) continue
      candidates.push({ key, doc, name: object.name, distance: travel(point), request: prepared.request,
        score: goal === "sofa_wall" ? 1 / (1 + improvement) : improvement, location })
    }
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 4)
}

function preview(doc: SceneDocument, height = 150) {
  const room = doc.rooms[0]
  return InteriorPreview({ polygon: room.floor_polygon_xz, items: room.objects.map(({ position, yaw_deg, dimensions, category }) => ({
    x: position.x, z: position.z, yaw_deg, width_m: dimensions.width_m, depth_m: dimensions.depth_m, category,
  })) }, height)
}

export function recommendationsScreen(source: SceneDocument, current: SceneDocument,
  apply: (doc: SceneDocument, plan: RoutePlan) => boolean | (() => void),
  context: { changeRoom?: () => void; variantTitle?: string } = {}) {
  const busy = signal(false)
  const hasModel = signal(false), useModel = signal(false)
  const results = signal<Result[]>([])
  const showProtected = signal(false), protectedIds = signal<string[]>([])
  const room = current.rooms[0]
  const messages = signal<{ role: "user" | "assistant"; text: string }[]>([])
  const phase = signal(""), input = signal("")
  const field = TextField("assistant-message", "Что изменить в комнате?", { maxLength: 240 })
  field.onChange(value => { input.value = value }).onSubmit(() => send())
  const movable = room.objects.filter(object => object.physical_kind === "existing" && object.mobility !== "fixed")
  let previousGoal: Goal | null = null
  let shown = new Set<string>()
  let generation = 0
  const cancel = () => { generation++; busy.value = false }
  const speak = (role: "user" | "assistant", text: string) => {
    messages.value = [...messages.peek().slice(-15), { role, text }]
    setTimeout(() => feed.scrollToEnd(true), 35)
  }

  async function seek(text: string) {
    if (busy.peek() || !text) return
    const id = ++generation
    results.value = []
    speak("user", text)
    const categories = protectedCategories(text)
    if (categories.length) {
      const matched = room.objects.filter(object => object.physical_kind === "existing" && categories.includes(object.category))
      protectedIds.value = [...new Set([...protectedIds.peek(), ...matched.map(object => object.object_id)])]
      if (matched.length) speak("assistant", `Оставлю на месте: ${matched.map(object => object.name).join(", ")}.`)
    }
    const alternative = asksForAlternative(text)
    let goal = readGoal(text) ?? (alternative ? previousGoal ?? "center" : categories.length ? previousGoal : null)
    if (!goal && useModel.peek()) {
      phase.value = "Уточняем цель…"
      busy.value = true
      try { goal = await classifyLayoutRequest(text) } catch {
        if (id !== generation) return
        speak("assistant", "Не удалось подключиться к языковой модели. Можно выбрать готовую задачу.")
      }
      if (id !== generation) return
      busy.value = false
    }
    if (!goal) {
      speak("assistant", "Что важнее: освободить центр, дверь или окно? Можно также попросить переставить диван или стол.")
      return
    }
    if (!alternative || previousGoal !== goal) shown = new Set()
    previousGoal = goal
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
    if (goal === "window" && !room.objects.some(object => object.category === "table" || object.category === "desk")) {
      speak("assistant", "В модели пока нет стола. Его можно добавить из каталога и проверить положение в редакторе.")
      return
    }
    const candidates = layoutCandidates(source, current, goal, protectedIds.peek(), shown)
    if (!candidates.length) {
      speak("assistant", alternative && shown.size ? "Других вариантов для этой цели пока нет. Попробуйте изменить ограничения."
        : "На текущем плане не нашлось места, которое улучшает эту расстановку.")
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
        if (verified.length === 3) break
      } else if (outcome.status === "error") { failure = outcome.message; break }
      else if (outcome.status === "search_budget_exhausted" || outcome.status === "invalid_response") failure = outcome.message
    }
    busy.value = false
    results.value = verified
    for (const item of verified) shown.add(item.key)
    speak("assistant", verified.length ? "Маршруты проверены. Откройте вариант, чтобы сравнить планировки."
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
    const accept = () => {
      const accepted = apply(result.doc, result.plan)
      if (!accepted) { warning.value = "Сцена изменилась. Сформируйте новый вариант."; return }
      Router.pop(undefined, { transition: "none" })
      Router.pop(undefined, { transition: "none" })
      if (fromComparison) Router.pop(undefined, { transition: "none" })
      Router.pop(undefined, { transition: "none" })
      if (typeof accepted === "function") accepted()
    }
    const confirm = () => {
      warning.value = ""
      void Router.push(DetailScreen("assistant-apply", CenteredScreenHeader("Применить вариант", "assistant-apply-back", () => Router.pop()), Content(600,
        preview(result.doc),
        label(`${result.name} ${result.location}`, 22),
        caption("Редактор откроет предложенную расстановку и проверенный маршрут. Исходный план сохранится."),
        ErrorState(() => warning.value),
        PrimaryButton("Подтвердить", "recommendation-confirm", accept, "check"),
      ), true))
    }
    void Router.push(DetailScreen("assistant-result", CenteredScreenHeader("AI-ассистент", "assistant-result-back", () => Router.pop()), Content(640,
      label(`${result.name} ${result.location}`, 25),
      caption(`Смещение на ${Math.round(result.distance * 100)} см относительно текущей расстановки.`),
      UIRow(
        UIColumn(caption("Сейчас"), preview(current)).style({ flex: 1, gap: space.xs }),
        UIColumn(caption("Предложение"), preview(result.doc)).style({ flex: 1, gap: space.xs }),
      ).style({ gap: space.sm }),
      card(Badge("Планировщик подтвердил маршрут", "accent", "check"),
        caption(`Перемещений по плану: ${result.plan.steps.length}.`),
        before && after ? caption(`Связная зона для прохода 60 см · ${formatNumber(before.connectedAreaM2, 1)} → ${formatNumber(after.connectedAreaM2, 1)} м²`) : null,
        ...result.plan.notes.map(note => caption(note))),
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
          results.value = []
        }))).style({ display: () => showProtected.value ? "flex" : "none", flexWrap: "wrap", gap: space.xs }),
    ).style({ gap: space.xs, display: () => movable.length && showProtected.value ? "flex" : "none" }),
    UIColumn(FilterChip("Языковая модель для свободных формулировок", "assistant-model", () => useModel.value,
      () => { useModel.value = !useModel.peek() }), caption("При включении модели LeCodes получит только текст запроса, который не распознали правила."))
      .style({ display: () => hasModel.value ? "flex" : "none", gap: space.xs }),
    UIColumn(() => messages.value.map(message => chatBubble(message.role, message.text))).style({ gap: space.sm }),
    UIColumn(label(() => phase.value, 15, color.accentPressed), SecondaryButton("Отменить", "recommendations-cancel", () => {
      cancel(); speak("assistant", "Поиск остановлен. Можно уточнить задачу или повторить запрос.")
    })).style({ display: () => busy.value ? "flex" : "none", gap: space.xs }),
    UIColumn(() => results.value.map((result, index) => index === 0 ? card(preview(result.doc),
      label(`${result.name} ${result.location}`, 20), caption("Расстановка с проверенным маршрутом"),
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
