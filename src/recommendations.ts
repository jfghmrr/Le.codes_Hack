import { moveTo, usableStatus, withRoom } from "./editor-model"
import { prepareRoute, requestRoute, type RoutePlan, type RouteRequest } from "./planner"
import { openingSpan, pointOnWall } from "./room"
import { placeFootprint, polygonArea, roomBounds } from "./scene/geometry"
import type { PointXZ, SceneDocument, SceneObject } from "./scene/types"
import { Badge, Content, DetailScreen, ErrorState, InlineLoading, PlanPreview, PrimaryButton, ScreenHeader, SecondaryButton,
  caption, card, formatArea, icon, label, space } from "./ui"

type Goal = "center" | "window"
type Candidate = { doc: SceneDocument; name: string; distance: number; request: RouteRequest; score: number }
type Result = Candidate & { plan: RoutePlan }

const goals: Record<Goal, string> = { center: "Освободить центр", window: "Стол ближе к окну" }

export function layoutCandidates(source: SceneDocument, current: SceneDocument, goal: Goal): Candidate[] {
  const room = current.rooms[0]
  if (!usableStatus(room.geometry_status)) return []
  const bounds = roomBounds(room)
  const center = { x: bounds.min_x + bounds.width / 2, z: bounds.min_z + bounds.depth / 2 }
  const windows = room.openings.flatMap(opening => {
    const span = opening.kind === "window" ? openingSpan(room, opening) : null
    return span ? [span] : []
  })
  const candidates: Candidate[] = []
  for (const object of room.objects) {
    if (object.physical_kind !== "existing" || object.mobility === "fixed" || !usableStatus(object.geometry_status)) continue
    if (goal === "window" && object.category !== "table" && object.category !== "desk") continue
    const { x, z } = object.position
    const shape = placeFootprint(object.footprint_xz, { x: 0, z: 0, yaw_deg: object.yaw_deg })
    const reachX = Math.max(...shape.map(point => Math.abs(point.x))) + 0.12
    const reachZ = Math.max(...shape.map(point => Math.abs(point.z))) + 0.12
    const targets: { point: PointXZ; score: (p: PointXZ) => number }[] = goal === "window"
      ? windows.map(({ wall, start, end }) => {
        const along = (start + end) / 2
        const midpoint = pointOnWall(wall, along)
        return { point: pointOnWall(wall, along, Math.abs(wall.nx) > 0.5 ? reachX : reachZ),
          score: (p: PointXZ) => -Math.hypot(p.x - midpoint.x, p.z - midpoint.z) }
      }) : [
        { x: bounds.min_x + reachX, z }, { x: bounds.min_x + bounds.width - reachX, z },
        { x, z: bounds.min_z + reachZ }, { x, z: bounds.min_z + bounds.depth - reachZ },
      ].map(point => ({ point, score: (p: PointXZ) => Math.hypot(p.x - center.x, p.z - center.z) }))
    for (const { point, score } of targets) {
      const improvement = score(point) - score({ x, z })
      if (improvement < 0.2) continue
      const result = moveTo(room, object.object_id, point.x, point.z)
      if (!result.ok || result.warning) continue
      const doc = withRoom(current, result.room)
      const prepared = prepareRoute(source, doc)
      if (!prepared.ok) continue
      candidates.push({ doc, name: object.name, distance: Math.hypot(point.x - x, point.z - z), request: prepared.request, score: improvement })
    }
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 4)
}

function preview(doc: SceneDocument) {
  const room = doc.rooms[0]
  return PlanPreview({ polygon: room.floor_polygon_xz, items: room.objects.map(({ position, yaw_deg, dimensions, category }) => ({
    x: position.x, z: position.z, yaw_deg, width_m: dimensions.width_m, depth_m: dimensions.depth_m, category,
  })) }, { height: 150 })
}

export function recommendationsScreen(source: SceneDocument, current: SceneDocument, apply: (doc: SceneDocument, plan: RoutePlan) => boolean) {
  const busy = signal(false)
  const status = signal("")
  const error = signal("")
  const results = signal<Result[]>([])
  const selected = signal<number | null>(null)
  const room = current.rooms[0]
  let generation = 0
  const cancel = () => { generation++; busy.value = false }
  async function seek(goal: Goal) {
    if (busy.value) return
    const id = ++generation
    error.value = ""
    results.value = []
    selected.value = null
    if (!usableStatus(room.geometry_status) || room.objects.some(unknownGeometry)) {
      error.value = "Подтвердите размеры комнаты и мебели в редакторе."
      return
    }
    if (goal === "window" && !room.openings.some(opening => opening.kind === "window")) {
      error.value = "Для этой рекомендации отметьте окно на плане."
      return
    }
    const candidates = layoutCandidates(source, current, goal)
    if (!candidates.length) { status.value = "Для этой цели подходящих мест на текущем плане не найдено."; return }
    status.value = "Проверяем варианты планировщиком…"
    busy.value = true
    let failure = ""
    const verified: Result[] = []
    for (const candidate of candidates) {
      const outcome = await requestRoute(candidate.request)
      if (id !== generation) return
      if (outcome.ok === true) {
        verified.push({ ...candidate, plan: outcome.plan })
        if (verified.length === 2) break
      } else if (outcome.status === "error") { failure = outcome.message; break }
      else if (outcome.status === "search_budget_exhausted" || outcome.status === "invalid_response") failure = outcome.message
    }
    busy.value = false
    results.value = verified
    status.value = verified.length ? "Выберите вариант, чтобы сравнить планировку." : ""
    if (!verified.length) error.value = failure || "Планировщик не подтвердил ни одного варианта для этой цели."
  }
  const close = () => Router.pop()
  const screen = DetailScreen("recommendations", ScreenHeader("Рекомендации", "recommendations-back", close), Content(580,
    card(UIRow(icon("layers"), UIColumn(label(room.name, 16), caption(formatArea(polygonArea(room.floor_polygon_xz))))
      .style({ gap: 2, flex: 1 })).style({ alignItems: "center", gap: space.sm })),
    label("Что хотите изменить?", 26),
    caption("Алгоритм подберёт новое место и проверит маршрут по плану комнаты. Для расчёта сервер получит размеры и положения мебели."),
    UIColumn(Object.entries(goals).map(([goal, title]) => SecondaryButton(title, `recommend-${goal}`,
      () => { void seek(goal as Goal) }, undefined, () => busy.value))).style({ gap: space.xs }),
    UIColumn(InlineLoading("Проверяем маршруты"), SecondaryButton("Отменить поиск", "recommendations-cancel", () => { cancel(); status.value = "Поиск остановлен." }))
      .style({ display: () => busy.value ? "flex" : "none", gap: space.xs }),
    caption(() => busy.value ? "" : status.value), ErrorState(() => error.value),
    UIColumn(() => results.value.map((result, index) => SecondaryButton(`${result.name} · ${Math.round(result.distance * 100)} см`,
      `recommendation-${index}`, () => { selected.value = index }))).style({ gap: space.xs }),
    UIColumn(() => {
      const index = selected.value, result = index === null ? null : results.value[index]
      if (!result) return []
      return [card(label(result.name, 17), UIRow(
        UIColumn(caption("Сейчас"), preview(current)).style({ flex: 1, gap: space.xs }),
        UIColumn(caption("Предложение"), preview(result.doc)).style({ flex: 1, gap: space.xs }),
      ).style({ gap: space.sm }),
        Badge("Планировщик подтвердил маршрут", "accent", "check"),
        caption(`Перемещений по плану: ${result.plan.steps.length}.`),
        PrimaryButton("Применить к варианту", "recommendation-apply", () => {
          if (apply(result.doc, result.plan)) close()
          else error.value = "Сцена изменилась. Откройте рекомендации заново."
        }))]
    }),
  ), true)
  return screen.onClose(cancel)
}

function unknownGeometry(object: SceneObject) {
  return object.physical_kind === "existing" && !usableStatus(object.geometry_status)
}
