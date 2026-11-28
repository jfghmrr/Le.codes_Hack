/**
 * Route planning for the editor. The start is the confirmed source scene, the goals are the edited places of
 * objects that already stand in the room. Catalog items are not in the room yet and stay out; fixed objects
 * are obstacles. The Rust planner (src/api/rust.ts) does the search; this module builds its input, checks the
 * answer against the request and turns the returned waypoints into playback segments without smoothing.
 */
import type { PlanResult, PlanStatus, PlannerRect, PointXZ, Pose, SceneDocument, SceneObject, SceneRoom } from "./scene/types"
import { errorMessage, planMove, planSequence, type PlanMoveInput, type PlanSequenceInput } from "./api/rust"
import { DEFAULT_MARGIN_M, footprintFor, isAxisAlignedRectangle, placeFootprint, polygonsOverlap, roomBounds } from "./scene/geometry"
import { angularDifference, findObject, formatCm, samePose, usableStatus } from "./editor-model"
import { normalizeYaw } from "./room"

const MAX_MOVES = 4
const MAX_SEQUENCE_OBJECTS = 12
const MAX_OBSTACLES = 30
const POSITION_TOLERANCE_M = 0.001
const YAW_TOLERANCE_DEG = 0.01
const MAX_CHECKED_POSES = 25000

export type RouteBlockCode = "not_rectangular" | "room_unconfirmed" | "unconfirmed" | "locked_moved" | "no_moves"
  | "too_many_moves" | "too_many_objects" | "check"
export type RouteBlock = { code: RouteBlockCode; message: string; object_ids: string[] }

export type RouteRequest = {
  kind: "move" | "sequence"
  move: PlanMoveInput | null
  sequence: PlanSequenceInput | null
  /** World = planner frame + offset (the planner's room starts at 0, 0). */
  offset: { x: number; z: number }
  width: number
  depth: number
  starts: Record<string, Pose>
  goals: Record<string, Pose>
  objects: { object_id: string; rect: PlannerRect }[]
  names: Record<string, string>
  notes: string[]
}

/** `temporary`: the planner parks the object aside here and moves it on in a later step. */
export type RouteStep = { object_id: string; waypoints: Pose[]; temporary: boolean }
export type RouteSegment = { object_id: string; step: number; temporary: boolean; from: Pose; to: Pose }
export type RouteInstruction = { object_id: string; name: string; first: number; last: number; text: string; temporary: boolean }
export type RoutePlan = {
  /** Planner order; waypoints in world coordinates, exactly as returned. */
  steps: RouteStep[]
  segments: RouteSegment[]
  instructions: RouteInstruction[]
  notes: string[]
  expanded: number
}
export type RouteProblem = {
  object_id: string; obstacle_id?: string; phase: "start" | "goal" | "direct"
  footprint: PointXZ[]; obstacle_footprint?: PointXZ[]
}
export type RouteOutcome = { ok: true; plan: RoutePlan } | {
  ok: false; status: PlanStatus | "invalid_response" | "error"; message: string; problem?: RouteProblem
}

const list = (objects: SceneObject[]) => objects.map(object => `«${object.name}»`).join(", ")

/** The planner works with rectangles centred on the pose: the footprint's local bounding box (conservative). */
function rect(object: SceneObject, pose: Pose): PlannerRect {
  const halfX = Math.max(...object.footprint_xz.map(point => Math.abs(point.x)))
  const halfZ = Math.max(...object.footprint_xz.map(point => Math.abs(point.z)))
  return { pose, width_m: 2 * halfX, depth_m: 2 * halfZ }
}

/** Checks what the planner needs and builds its request, or explains what is missing. */
export function prepareRoute(source: SceneDocument, edited: SceneDocument): { ok: true; request: RouteRequest } | { ok: false; block: RouteBlock } {
  const block = (code: RouteBlockCode, message: string, object_ids: string[] = []) => ({ ok: false as const, block: { code, message, object_ids } })
  const before: SceneRoom = source.rooms[0], after: SceneRoom = edited.rooms[0]
  let bounds: { min_x: number; min_z: number; width: number; depth: number }
  try {
    if (!isAxisAlignedRectangle(after)) return block("not_rectangular", "Маршрут пока считается только для прямоугольной комнаты.")
    bounds = roomBounds(after)
  } catch {
    return block("check", "Не удалось прочитать план комнаты.")
  }
  if (!usableStatus(after.geometry_status))
    return block("room_unconfirmed", "Размеры комнаты — оценка. Подтвердите их, чтобы рассчитать маршрут.")

  const virtual = after.objects.filter(object => object.physical_kind === "virtual")
  const existing = before.objects.filter(object => object.physical_kind === "existing")
  const kept = existing.flatMap(start => {
    const current = findObject(after, start.object_id)
    return current && current.physical_kind === "existing" ? [{ start, current }] : []
  })
  const removed = existing.filter(start => !kept.some(entry => entry.start.object_id === start.object_id))
  const drafts = kept.filter(({ current }) => !usableStatus(current.geometry_status)).map(({ current }) => current)
  if (drafts.length) return block("unconfirmed",
    `Размеры и место ${drafts.length === 1 ? "предмета" : "предметов"} ${list(drafts)} — оценка. Подтвердите их, чтобы рассчитать маршрут.`,
    drafts.map(object => object.object_id))

  const moves = kept.filter(({ start, current }) => !samePose(start, current))
  const lockedMoves = moves.filter(({ current }) => current.mobility === "fixed").map(({ current }) => current)
  if (lockedMoves.length) return block("locked_moved",
    `Закреплённый предмет стоит на новом месте: ${list(lockedMoves)}. Снимите закрепление или верните его.`,
    lockedMoves.map(object => object.object_id))
  if (!moves.length) return block("no_moves", virtual.length
    ? "Передвиньте предмет, который уже стоит в комнате. Новые предметы из каталога в маршрут не входят."
    : "Сначала передвиньте или поверните предмет.")
  if (moves.length > MAX_MOVES) return block("too_many_moves",
    `За один расчёт можно переставить до ${MAX_MOVES} предметов. Сейчас передвинуто: ${moves.length}.`,
    moves.map(({ current }) => current.object_id))
  const limit = moves.length === 1 ? MAX_OBSTACLES + 1 : MAX_SEQUENCE_OBJECTS
  if (kept.length > limit) return block("too_many_objects",
    `Для расчёта в комнате должно быть не больше ${limit} предметов. Сейчас: ${kept.length}.`)

  const local = (object: SceneObject): Pose => ({
    x: object.position.x - bounds.min_x, z: object.position.z - bounds.min_z, yaw_deg: normalizeYaw(object.yaw_deg),
  })
  const starts: Record<string, Pose> = Object.create(null), goals: Record<string, Pose> = Object.create(null)
  const names: Record<string, string> = Object.create(null)
  for (const { start, current } of kept) {
    starts[start.object_id] = local(start)
    names[start.object_id] = current.name
  }
  for (const { current } of moves) goals[current.object_id] = local(current)

  const notes: string[] = []
  if (source.reconstruction.scan_id) notes.push(
    "Маршрут рассчитан по модели. Перед перестановкой проверьте проход и препятствия, которые могли остаться за кадром.")
  if (virtual.length) notes.push(`Новые предметы в маршрут не входят: ${list(virtual)}.`)
  if (removed.length) notes.push(`Считаем, что сначала вы вынесете: ${list(removed)}.`)
  const room = { room_width_m: bounds.width, room_depth_m: bounds.depth }
  const objects = kept.map(({ current }) => ({ object_id: current.object_id, rect: rect(current, starts[current.object_id]) }))
  const base = { offset: { x: bounds.min_x, z: bounds.min_z }, width: bounds.width, depth: bounds.depth, starts, goals, objects, names, notes }
  if (moves.length === 1) {
    const { current } = moves[0]
    const move: PlanMoveInput = {
      ...room, object_id: current.object_id, object: rect(current, starts[current.object_id]), goal: goals[current.object_id],
      obstacles: objects.filter(item => item.object_id !== current.object_id).map(item => item.rect),
    }
    return { ok: true, request: { ...base, kind: "move", move, sequence: null } }
  }
  const sequence: PlanSequenceInput = {
    ...room,
    objects: objects.map(item => ({ ...item, goal: goals[item.object_id] ?? null })),
  }
  return { ok: true, request: { ...base, kind: "sequence", move: null, sequence } }
}

export const planStatusMessages: Record<Exclude<PlanStatus, "found">, string> = {
  invalid_goal: "Новое место не подходит: в модели предмет задевает стену или другой предмет.",
  insufficient_data: "Проверьте размеры комнаты и исходные положения мебели, затем повторите расчёт.",
  search_budget_exhausted: "Маршрут не нашли за отведённое время. Это не значит, что перестановка невозможна: "
    + "попробуйте переставлять по одному предмету или освободите проход.",
  no_path_in_model: "В модели комнаты не удалось найти маршрут. Попробуйте изменить цель или сначала освободить проход.",
}

const finitePose = (pose: Pose | undefined): pose is Pose => !!pose && [pose.x, pose.z, pose.yaw_deg].every(Number.isFinite)
const near = (a: Pose, b: Pose) => Math.hypot(a.x - b.x, a.z - b.z) <= POSITION_TOLERANCE_M &&
  Math.abs(angularDifference(a.yaw_deg, b.yaw_deg)) <= YAW_TOLERANCE_DEG

const rectFootprint = (shape: PlannerRect, pose: Pose) => placeFootprint(footprintFor({ ...shape, height_m: 0 }), pose)

/** Reports independently reproducible positions only. The direct movement is a diagnostic, not the route search. */
function diagnose(request: RouteRequest, status: PlanStatus): RouteProblem | undefined {
  const phase = status === "invalid_goal" ? "goal" : status === "insufficient_data" ? "start" :
    request.kind === "move" && status === "no_path_in_model" ? "direct" : null
  if (!phase) return
  const final = phase === "goal"
  const poses = (id: string) => (final ? request.goals[id] : undefined) ?? request.starts[id]
  const world = (footprint: PointXZ[]) => footprint.map(({ x, z }) => ({ x: x + request.offset.x, z: z + request.offset.z }))
  const shapes = request.objects.map(item => ({ ...item, polygon: rectFootprint(item.rect, poses(item.object_id)) }))
  for (const item of shapes) {
    const id = item.object_id
    if (request.kind === "move" && id !== request.move?.object_id) continue
    const others = shapes.filter(other => other.object_id !== id)
    const at = (pose: Pose): RouteProblem | undefined => {
      const polygon = rectFootprint(item.rect, pose)
      // Only report clear failures, leaving numerical ties and margin-only contact to the generic message.
      const wall = polygon.some(({ x, z }) => x < -POSITION_TOLERANCE_M || z < -POSITION_TOLERANCE_M ||
        x > request.width + POSITION_TOLERANCE_M || z > request.depth + POSITION_TOLERANCE_M)
      const obstacle = wall ? undefined : others.find(other => polygonsOverlap(polygon, other.polygon, 0))
      if (wall || obstacle) return { object_id: id, obstacle_id: obstacle?.object_id, phase, footprint: world(polygon),
        obstacle_footprint: obstacle ? world(obstacle.polygon) : undefined }
    }
    if (phase === "direct") {
      const from = poses(id), to = request.goals[id]
      const degrees = Math.abs(angularDifference(from.yaw_deg, to.yaw_deg))
      const travel = Math.hypot(to.x - from.x, to.z - from.z) +
        Math.hypot(item.rect.width_m, item.rect.depth_m) / 2 * degrees * Math.PI / 180
      const samples = Math.min(1024, Math.max(1, Math.ceil(travel / 0.035)))
      const segment = { object_id: id, step: 0, temporary: false, from, to }
      for (let i = 1; i < samples; i++) {
        const issue = at(poseAt(segment, i / samples))
        if (issue) return issue
      }
    } else {
      const issue = at(poses(id))
      if (issue) return issue
    }
  }
}

function problemMessage(request: RouteRequest, problem: RouteProblem): string {
  const subject = `«${request.names[problem.object_id]}»`
  const obstacle = problem.obstacle_id ? `с предметом «${request.names[problem.obstacle_id]}»` : "со стеной"
  const place = problem.phase === "goal" ? "На новом месте" : problem.phase === "start" ? "На исходном месте" : "При прямом перемещении"
  const action = problem.phase === "goal" ? "Измените цель или поверните предмет." : problem.phase === "start"
    ? "Уточните исходную расстановку и размеры." : "Обход в модели не найден. Измените цель или освободите проход."
  return `${place} ${subject} пересекается ${obstacle}. ${action}`
}

/** Recheck the moving footprint against the current positions of the other objects before showing playback. */
function clearPlayback(request: RouteRequest, steps: RouteStep[]): boolean {
  const rects = new Map(request.sequence?.objects.map(item => [item.object_id, item.rect]))
  if (request.move) rects.set(request.move.object_id, request.move.object)
  const positions = new Map(Object.entries(request.starts))
  const fixed = request.move?.obstacles ?? []
  const footprint = (rect: PlannerRect) => footprintFor({ ...rect, height_m: 0 })
  let remaining = MAX_CHECKED_POSES
  for (const step of steps) {
    const object = rects.get(step.object_id)
    if (!object) return false
    const shape = footprint(object)
    const obstacles = fixed.map(rect => placeFootprint(footprint(rect), rect.pose))
    for (const [id, rect] of rects) if (id !== step.object_id)
      obstacles.push(placeFootprint(footprint(rect), positions.get(id) ?? rect.pose))
    const local = (point: Pose) => ({ ...point, x: point.x - request.offset.x, z: point.z - request.offset.z })
    for (let i = 1; i < step.waypoints.length; i++) {
      const from = local(step.waypoints[i - 1]), to = local(step.waypoints[i])
      const dx = to.x - from.x, dz = to.z - from.z, angle = angularDifference(from.yaw_deg, to.yaw_deg)
      const travel = Math.hypot(dx, dz) + Math.hypot(object.width_m, object.depth_m) / 2 * Math.abs(angle) * Math.PI / 180
      const samples = Math.max(1, Math.ceil(travel / 0.035 - 1e-9))
      remaining -= samples + 1
      if (remaining < 0) return false
      // Any point on the footprint moves at most this extra allowance between a sample and its nearest neighbor.
      const margin = DEFAULT_MARGIN_M + travel / (2 * samples)
      for (let sample = 0; sample <= samples; sample++) {
        const t = sample / samples
        const placed = placeFootprint(shape, { x: from.x + dx * t, z: from.z + dz * t, yaw_deg: from.yaw_deg + angle * t })
        if (placed.some(({ x, z }) => x < margin - 1e-9 || z < margin - 1e-9 ||
          x > request.width - margin + 1e-9 || z > request.depth - margin + 1e-9) ||
          obstacles.some(other => polygonsOverlap(placed, other, margin))) return false
      }
    }
    positions.set(step.object_id, local(step.waypoints[step.waypoints.length - 1]))
  }
  return true
}

/** Interprets the planner's answer. A found route must start at the source places and end at the goals. */
export function interpretResult(request: RouteRequest, result: PlanResult): RouteOutcome {
  const invalid: RouteOutcome = { ok: false, status: "invalid_response", message: "Ответ планировщика не совпал с запросом. Маршрут не показан." }
  if (!result || typeof result !== "object") return invalid
  if (result.status !== "found") {
    if (!Object.prototype.hasOwnProperty.call(planStatusMessages, result.status)) return invalid
    const problem = diagnose(request, result.status)
    return { ok: false, status: result.status, problem, message: problem ? problemMessage(request, problem) : planStatusMessages[result.status] }
  }
  const goalIds = Object.keys(request.goals)
  // Each moving object ends at its goal once; before that it may be parked aside (`temporary`) to free the way.
  if (!Array.isArray(result.ordered_steps) || result.ordered_steps.length < goalIds.length || result.ordered_steps.length > goalIds.length * 3) return invalid
  const current: Record<string, Pose> = { ...request.starts }
  const finished = new Set<string>()
  const steps: RouteStep[] = []
  for (const step of result.ordered_steps) {
    const id = step?.object_id, points = step?.waypoints
    const temporary = (step as { temporary?: unknown })?.temporary === true
    if (typeof id !== "string" || !request.goals[id] || finished.has(id) || !Array.isArray(points) || points.length < 2 || points.length > 2000) return invalid
    const inside = points.every(point => finitePose(point) && point.yaw_deg >= 0 && point.yaw_deg < 360 &&
      point.x >= -POSITION_TOLERANCE_M && point.x <= request.width + POSITION_TOLERANCE_M &&
      point.z >= -POSITION_TOLERANCE_M && point.z <= request.depth + POSITION_TOLERANCE_M)
    const end = points[points.length - 1]
    if (!inside || !near(points[0], current[id]) || (!temporary && !near(end, request.goals[id]))) return invalid
    current[id] = end
    if (!temporary) finished.add(id)
    steps.push({ object_id: id, temporary,
      waypoints: points.map(point => ({ x: point.x + request.offset.x, z: point.z + request.offset.z, yaw_deg: point.yaw_deg })) })
  }
  if (finished.size !== goalIds.length || !clearPlayback(request, steps)) return invalid
  const segments: RouteSegment[] = []
  steps.forEach((step, index) => {
    for (let i = 1; i < step.waypoints.length; i++) {
      const from = step.waypoints[i - 1], to = step.waypoints[i]
      if (Math.hypot(to.x - from.x, to.z - from.z) < 1e-6 && Math.abs(angularDifference(from.yaw_deg, to.yaw_deg)) < 1e-6) continue
      segments.push({ object_id: step.object_id, step: index, temporary: step.temporary, from, to })
    }
  })
  const notes = steps.some(step => step.temporary)
    ? [...request.notes, "Чтобы освободить проход, один предмет придётся временно отставить в сторону."] : request.notes
  return { ok: true, plan: { steps, segments, instructions: instructionsFor(segments, request.names), notes,
    expanded: Number.isFinite(result.expanded) ? result.expanded : 0 } }
}

type Run = { object_id: string; step: number; temporary: boolean; first: number; last: number; distance: number; turn: number
  dx: number; dz: number; kind: "move" | "turn" | "both" }

const turnText = (degrees: number) =>
  `поверните на ${Math.round(Math.abs(degrees))}° ${degrees > 0 ? "против часовой стрелки" : "по часовой стрелке"}`

/**
 * Groups consecutive segments of one planner step that go the same way (a straight run, a turn in one direction)
 * into one instruction; a segment that moves and turns at once stays on its own. Turn direction is as seen from above.
 */
export function instructionsFor(segments: RouteSegment[], names: Record<string, string>): RouteInstruction[] {
  const runs: Run[] = []
  segments.forEach((segment, index) => {
    const dx = segment.to.x - segment.from.x, dz = segment.to.z - segment.from.z
    const distance = Math.hypot(dx, dz), turn = angularDifference(segment.from.yaw_deg, segment.to.yaw_deg)
    const kind: Run["kind"] = distance > 1e-4 && Math.abs(turn) > 0.01 ? "both" : distance > 1e-4 ? "move" : "turn"
    const last = runs[runs.length - 1]
    const continues = last && last.step === segment.step && last.kind === kind && kind !== "both" &&
      (kind === "move" ? (last.dx * dx + last.dz * dz) / (Math.hypot(last.dx, last.dz) * distance) > 0.999 : Math.sign(last.turn) === Math.sign(turn))
    if (continues) {
      last.last = index
      last.distance += distance
      last.turn += turn
      last.dx += dx
      last.dz += dz
    } else runs.push({ object_id: segment.object_id, step: segment.step, temporary: segment.temporary, first: index, last: index,
      distance, turn, dx, dz, kind })
  })
  return runs.map(run => {
    const move = `Сдвиньте на ${formatCm(run.distance)}`
    const text = run.kind === "move" ? move : run.kind === "turn"
      ? turnText(run.turn).replace(/^п/, "П") : `${move} и ${turnText(run.turn)}`
    return { object_id: run.object_id, name: names[run.object_id] ?? run.object_id, first: run.first, last: run.last, text,
      temporary: run.temporary }
  })
}

/** Calls the Rust planner; network and API failures come back as a message, never as an exception. */
export async function requestRoute(request: RouteRequest): Promise<RouteOutcome> {
  try {
    const result = request.kind === "move" ? await planMove(request.move!) : await planSequence(request.sequence!)
    return interpretResult(request, result)
  } catch (error) {
    let message = ""
    try { message = errorMessage(error) } catch { message = "" }
    return { ok: false, status: "error", message: message || "Планировщик недоступен. Проверьте соединение и попробуйте ещё раз." }
  }
}

/** Pose along a segment: straight line and the shorter turn, the same motion the planner checked. */
export function poseAt(segment: RouteSegment, t: number): Pose {
  const k = Math.min(1, Math.max(0, t))
  return {
    x: segment.from.x + (segment.to.x - segment.from.x) * k,
    z: segment.from.z + (segment.to.z - segment.from.z) * k,
    yaw_deg: normalizeYaw(segment.from.yaw_deg + angularDifference(segment.from.yaw_deg, segment.to.yaw_deg) * k),
  }
}

/** Playback length of a segment, ms: 0.45 m/s and 90°/s, whichever is slower, at least 0.2 s. */
export function segmentDuration(segment: RouteSegment): number {
  const distance = Math.hypot(segment.to.x - segment.from.x, segment.to.z - segment.from.z)
  const turn = Math.abs(angularDifference(segment.from.yaw_deg, segment.to.yaw_deg))
  return Math.max(200, distance / 0.45 * 1000, turn / 90 * 1000)
}
