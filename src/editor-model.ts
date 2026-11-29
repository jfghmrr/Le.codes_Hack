/**
 * Pure editing model of the scene editor: placement rules, edit operations on rooms[0], history and the
 * Russian labels the editor shows. No SDK globals, so it runs the same in the app, on the server and in tests.
 * Collisions use the physical footprint (`footprint_xz`) through src/scene/geometry.ts; meshes never matter here.
 */
import type { Dimensions, GeometryStatus, SceneDocument, SceneObject, SceneRoom } from "./scene/types"
import { DEFAULT_MARGIN_M, geometryUsable, insideRoom, isConvexPolygon, overlaps, polygonSeparation, roomBounds, worldFootprint } from "./scene/geometry"
import { keepClearZones, normalizeYaw, wallSegments } from "./room"
import type { CatalogItem } from "./catalog"

export const NUDGE_M = 0.1
export const SIZE_STEP_M = 0.05
export const MIN_SIZE_M = 0.2
export const MAX_SIZE_M = 6
const MAX_OBJECTS = 40

export type IssueKind = "wall" | "object" | "zone" | "locked" | "check" | "full"
export type Issue = { object_id: string; kind: IssueKind; message: string; other_id?: string }
export type EditOutcome = { ok: true; room: SceneRoom; object: SceneObject; warning: Issue | null } | { ok: false; issue: Issue }

export const cloneScene = (doc: SceneDocument): SceneDocument => JSON.parse(JSON.stringify(doc))
export const sameScene = (a: SceneDocument, b: SceneDocument) => JSON.stringify(a) === JSON.stringify(b)
export const withRoom = (doc: SceneDocument, room: SceneRoom): SceneDocument => ({ ...doc, rooms: [room, ...doc.rooms.slice(1)] })
export const findObject = (room: SceneRoom, id: string | null) => room.objects.find(object => object.object_id === id) ?? null
const putObject = (room: SceneRoom, object: SceneObject): SceneRoom =>
  ({ ...room, objects: room.objects.map(other => other.object_id === object.object_id ? object : other) })

/** Rounds to `digits` decimals without float noise (1.6, not 1.5999999999999999). */
const round = (value: number, digits = 6) => Math.round(value * 10 ** digits) / 10 ** digits

// ---- Geometry status -------------------------------------------------------------------------------------------

export const statusLabels: Record<GeometryStatus, string> = {
  unknown: "Нет данных", prior: "Типовой размер", estimated: "Оценка по фото", partial: "Оценка: часть не видна",
  measured: "Измерено", user_confirmed: "Подтверждено",
}

/** Existing objects whose geometry is a draft: shown as estimates and kept out of the planner. */
export const estimatedObjects = (scene: SceneDocument) =>
  scene.rooms[0].objects.filter(object => object.physical_kind === "existing" && !geometryUsable(scene, object))

export function uncertaintyText(object: SceneObject): string {
  const u = object.uncertainty
  if (!u) return ""
  const parts: string[] = []
  if (u.position_m) parts.push(`место ±${formatCm(u.position_m)}`)
  if (u.width_m) parts.push(`ширина ±${formatCm(u.width_m)}`)
  if (u.depth_m) parts.push(`глубина ±${formatCm(u.depth_m)}`)
  if (u.height_m) parts.push(`высота ±${formatCm(u.height_m)}`)
  if (u.yaw_deg) parts.push(`поворот ±${Math.round(u.yaw_deg)}°`)
  return parts.join(", ")
}

export const kindLabel = (object: SceneObject) => object.physical_kind === "virtual" ? "Новый, из каталога" : "Есть в комнате"

export const sizeNames: Record<keyof Dimensions, string> = { width_m: "Ширина", depth_m: "Глубина", height_m: "Высота" }

// ---- Formatting ------------------------------------------------------------------------------------------------

export const formatNumber = (value: number, digits = 2) => value.toFixed(digits).replace(".", ",")
export const formatCm = (meters: number) => `${Math.round(meters * 100)} см`
export const formatSize = (d: Dimensions) => `${formatNumber(d.width_m)} × ${formatNumber(d.depth_m)} × ${formatNumber(d.height_m)} м`
export const formatPose = (object: SceneObject) =>
  `${formatNumber(object.position.x)} × ${formatNumber(object.position.z)} м · ${Math.round(object.yaw_deg)}°`

// ---- Placement rules -------------------------------------------------------------------------------------------

/** Why `candidate` cannot stand where it is (walls, other objects, keep-clear zones), or null when it fits. */
export function placementIssue(room: SceneRoom, candidate: SceneObject): Issue | null {
  const object_id = candidate.object_id
  try {
    if (!insideRoom(candidate, room, DEFAULT_MARGIN_M)) return { object_id, kind: "wall", message: "Не помещается: мешает стена" }
    for (const other of room.objects) {
      if (other.object_id !== object_id && overlaps(candidate, other, DEFAULT_MARGIN_M))
        return { object_id, kind: "object", other_id: other.object_id, message: `Не помещается: мешает «${other.name}»` }
    }
    for (const { opening, zone } of keepClearZones(room)) {
      if (overlaps(candidate, zone, DEFAULT_MARGIN_M)) return { object_id, kind: "zone",
        message: opening.kind === "door" ? "Не помещается: закрывает проход у двери" : "Не помещается: закрывает проём" }
    }
    return null
  } catch {
    // Fail closed: an object whose placement cannot be checked is not moved.
    return { object_id, kind: "check", message: "Не удалось проверить положение" }
  }
}

/** Every object that currently breaks a rule, e.g. overlaps already present in a scanned scene. */
export function scanIssues(room: SceneRoom): Map<string, Issue> {
  const issues = new Map<string, Issue>()
  for (const object of room.objects) {
    const issue = placementIssue(room, object)
    if (issue) issues.set(object.object_id, issue)
  }
  return issues
}

const lockIssue = (object: SceneObject): Issue | null => object.mobility === "fixed"
  ? { object_id: object.object_id, kind: "locked", message: "Предмет закреплён. Снимите закрепление, чтобы двигать его." }
  : null

/** A partial repair must reduce at least one clearance deficit without worsening any others. */
function improvesPlacement(room: SceneRoom, before: SceneObject, after: SceneObject): boolean {
  const previous = worldFootprint(before), next = worldFootprint(after)
  const tolerance = 1e-6
  let improved = false
  const improvesClearance = (oldGap: number, newGap: number) => {
    if (!Number.isFinite(oldGap) || !Number.isFinite(newGap)) return false
    const oldDeficit = Math.max(0, DEFAULT_MARGIN_M - oldGap)
    const newDeficit = Math.max(0, DEFAULT_MARGIN_M - newGap)
    if (newDeficit > oldDeficit + tolerance) return false
    if (newDeficit < oldDeficit - tolerance) improved = true
    return true
  }
  if (insideRoom(after, room)) {
    improved = !insideRoom(before, room)
  } else {
    // A wall's infinite supporting line is a valid clearance measure only for a convex room.
    if (!isConvexPolygon(room.floor_polygon_xz)) return false
    for (const { a, nx, nz } of wallSegments(room)) {
      const gap = (points: typeof previous) => Math.min(...points.map(point => nx * (point.x - a.x) + nz * (point.z - a.z)))
      if (!improvesClearance(gap(previous), gap(next))) return false
    }
  }
  const obstacles = [...room.objects.filter(object => object.object_id !== before.object_id), ...keepClearZones(room).map(item => item.zone)]
  for (const obstacle of obstacles) {
    const footprint = worldFootprint(obstacle)
    if (!improvesClearance(polygonSeparation(previous, footprint), polygonSeparation(next, footprint))) return false
  }
  return improved
}

function settle(room: SceneRoom, before: SceneObject, after: SceneObject): EditOutcome {
  const issue = placementIssue(room, after)
  if (!issue) return { ok: true, room: putObject(room, after), object: after, warning: null }
  if (issue.kind !== "check" && improvesPlacement(room, before, after))
    return { ok: true, room: putObject(room, after), object: after, warning: issue }
  return { ok: false, issue }
}

const missing = (id: string): EditOutcome => ({ ok: false, issue: { object_id: id, kind: "check", message: "Предмет не найден" } })

/** Moving an object with unknown mobility tells the editor it is movable. */
const moved = (object: SceneObject, x: number, z: number, yaw = object.yaw_deg): SceneObject => ({
  ...object, position: { ...object.position, x: round(x), z: round(z) }, yaw_deg: normalizeYaw(yaw),
  mobility: object.mobility === "unknown" ? "movable" : object.mobility,
})

export function moveTo(room: SceneRoom, id: string, x: number, z: number): EditOutcome {
  const object = findObject(room, id)
  if (!object) return missing(id)
  const locked = lockIssue(object)
  if (locked) return { ok: false, issue: locked }
  return settle(room, object, moved(object, x, z))
}

export function nudge(room: SceneRoom, id: string, dx: number, dz: number): EditOutcome {
  const object = findObject(room, id)
  return object ? moveTo(room, id, object.position.x + dx, object.position.z + dz) : missing(id)
}

export function rotateBy(room: SceneRoom, id: string, degrees: number): EditOutcome {
  const object = findObject(room, id)
  if (!object) return missing(id)
  const locked = lockIssue(object)
  if (locked) return { ok: false, issue: locked }
  return settle(room, object, moved(object, object.position.x, object.position.z, object.yaw_deg + degrees))
}

/**
 * New size. Catalog items change freely; an existing item changes only as a measurement correction the
 * person confirmed. Only changed dimensions replace their estimates. The footprint scales with the size.
 */
export function resize(room: SceneRoom, id: string, dimensions: Dimensions, correction: boolean): EditOutcome {
  const object = findObject(room, id)
  if (!object) return missing(id)
  if (object.physical_kind === "existing" && !correction)
    return { ok: false, issue: { object_id: id, kind: "check", message: "Подтвердите, что это исправление замера" } }
  const clamp = (value: number) => round(Math.min(MAX_SIZE_M, Math.max(MIN_SIZE_M, value)), 3)
  const next = { width_m: clamp(dimensions.width_m), depth_m: clamp(dimensions.depth_m), height_m: clamp(dimensions.height_m) }
  const sx = next.width_m / object.dimensions.width_m, sz = next.depth_m / object.dimensions.depth_m
  const after: SceneObject = {
    ...object, dimensions: next,
    footprint_xz: object.footprint_xz.map(point => ({ x: round(point.x * sx), z: round(point.z * sz) })),
  }
  if (object.physical_kind === "existing") {
    if (after.geometry_status === "measured") after.geometry_status = "user_confirmed"
    if (object.uncertainty) {
      const uncertainty = { ...object.uncertainty }
      for (const axis of ["width_m", "depth_m", "height_m"] as const)
        if (next[axis] !== object.dimensions[axis]) delete uncertainty[axis]
      if (Object.keys(uncertainty).length) after.uncertainty = uncertainty
      else delete after.uncertainty
    }
  }
  return settle(room, object, after)
}

export function setMobility(room: SceneRoom, id: string, mobility: SceneObject["mobility"]): SceneRoom {
  const object = findObject(room, id)
  return object ? putObject(room, { ...object, mobility }) : room
}

/** The person checked this one physical object, including its initial pose. Keep model uncertainty as history. */
export function confirmObjectGeometry(room: SceneRoom, id: string): SceneRoom {
  const object = findObject(room, id)
  return object?.physical_kind === "existing" && object.geometry_status !== "measured" && !object.geometry_reviewed
    ? putObject(room, { ...object, geometry_status: "user_confirmed", geometry_reviewed: true })
    : room
}

export const confirmRoomGeometry = (room: SceneRoom): SceneRoom =>
  room.geometry_status === "measured" || room.geometry_reviewed
    ? room
    : { ...room, geometry_status: "user_confirmed", geometry_reviewed: true }

export const removeObject = (room: SceneRoom, id: string): SceneRoom =>
  ({ ...room, objects: room.objects.filter(object => object.object_id !== id) })

// ---- Catalog items ---------------------------------------------------------------------------------------------

function uniqueId(room: SceneRoom, base: string): string {
  const ids = new Set(room.objects.map(object => object.object_id))
  for (let n = 1; ; n++) {
    const id = `${base}_${n}`.slice(0, 64)
    if (!ids.has(id)) return id
  }
}

function uniqueName(room: SceneRoom, base: string): string {
  const names = new Set(room.objects.map(object => object.name))
  if (!names.has(base)) return base
  for (let n = 2; ; n++) {
    const name = `${base} ${n}`.slice(0, 60)
    if (!names.has(name)) return name
  }
}

export function virtualObject(room: SceneRoom, item: CatalogItem): SceneObject {
  const { width_m, depth_m } = item.dimensions
  return {
    object_id: uniqueId(room, `new_${item.category}`), category: item.category, name: uniqueName(room, item.name),
    position: { x: 0, y: 0, z: 0 }, yaw_deg: 0, dimensions: { ...item.dimensions },
    footprint_xz: [{ x: -width_m / 2, z: -depth_m / 2 }, { x: width_m / 2, z: -depth_m / 2 },
      { x: width_m / 2, z: depth_m / 2 }, { x: -width_m / 2, z: depth_m / 2 }],
    mobility: "movable", physical_kind: "virtual", asset_id: item.asset_id, observation_ids: [],
    geometry_status: "user_confirmed",
  }
}

const inflate = (object: SceneObject, by: number): SceneObject => {
  const { width_m, depth_m } = object.dimensions
  const sx = (width_m + 2 * by) / width_m, sz = (depth_m + 2 * by) / depth_m
  return { ...object, dimensions: { ...object.dimensions, width_m: width_m + 2 * by, depth_m: depth_m + 2 * by },
    footprint_xz: object.footprint_xz.map(point => ({ x: point.x * sx, z: point.z * sz })) }
}

/**
 * The free place nearest to the room centre on a 10 cm grid (20 cm in large rooms). A place with 15 cm of
 * room around it is preferred, so the first nudge of a new item does not hit anything.
 */
export function findFreeSpot(room: SceneRoom, template: SceneObject): SceneObject | null {
  let bounds: { min_x: number; min_z: number; width: number; depth: number }
  try { bounds = roomBounds(room) } catch { return null }
  const step = Math.max(bounds.width, bounds.depth) > 8 ? 0.2 : 0.1
  const cx = bounds.min_x + bounds.width / 2, cz = bounds.min_z + bounds.depth / 2
  const spots: { x: number; z: number; d: number }[] = []
  for (let i = 0; i * step <= bounds.width; i++) {
    for (let j = 0; j * step <= bounds.depth; j++) {
      const x = round(bounds.min_x + i * step), z = round(bounds.min_z + j * step)
      spots.push({ x, z, d: (x - cx) ** 2 + (z - cz) ** 2 })
    }
  }
  spots.sort((a, b) => a.d - b.d || a.x - b.x || a.z - b.z)
  for (const clearance of [0.15, 0]) {
    for (const yaw of [template.yaw_deg, normalizeYaw(template.yaw_deg + 90)]) {
      for (const spot of spots) {
        const candidate = { ...template, position: { ...template.position, x: spot.x, z: spot.z }, yaw_deg: yaw }
        if (!placementIssue(room, clearance ? inflate(candidate, clearance) : candidate)) return candidate
      }
    }
  }
  return null
}

export function addFromCatalog(room: SceneRoom, item: CatalogItem): EditOutcome {
  if (room.objects.length >= MAX_OBJECTS)
    return { ok: false, issue: { object_id: "", kind: "full", message: `В комнате может быть до ${MAX_OBJECTS} предметов` } }
  const object = findFreeSpot(room, virtualObject(room, item))
  if (!object) return { ok: false, issue: { object_id: "", kind: "full", message: `Нет свободного места для «${item.name}»` } }
  return { ok: true, room: { ...room, objects: [...room.objects, object] }, object, warning: null }
}

/** A catalog item takes the place and direction of `id`; the replaced object leaves the variant. */
export function replaceWithCatalog(room: SceneRoom, id: string, item: CatalogItem): EditOutcome {
  const previous = findObject(room, id)
  if (!previous) return missing(id)
  const rest = removeObject(room, id)
  const object = { ...virtualObject(rest, item), position: { ...previous.position }, yaw_deg: previous.yaw_deg }
  const issue = placementIssue(rest, object)
  if (issue) return { ok: false, issue: { ...issue, object_id: id } }
  const index = room.objects.findIndex(other => other.object_id === id)
  const objects = [...rest.objects]
  objects.splice(index, 0, object)
  return { ok: true, room: { ...rest, objects }, object, warning: null }
}

// ---- Changes against the source --------------------------------------------------------------------------------

export const angularDifference = (from: number, to: number) => ((((to - from + 180) % 360) + 360) % 360) - 180

export const samePose = (a: SceneObject, b: SceneObject) =>
  Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z) < 0.0005 && Math.abs(angularDifference(a.yaw_deg, b.yaw_deg)) < 0.01

const sameSize = (a: Dimensions, b: Dimensions) =>
  Math.abs(a.width_m - b.width_m) < 0.0005 && Math.abs(a.depth_m - b.depth_m) < 0.0005 && Math.abs(a.height_m - b.height_m) < 0.0005

export type ChangeSummary = { moved: SceneObject[]; added: SceneObject[]; removed: SceneObject[]; resized: SceneObject[] }

export function summarizeChanges(source: SceneRoom, edited: SceneRoom): ChangeSummary {
  const summary: ChangeSummary = { moved: [], added: [], removed: [], resized: [] }
  for (const before of source.objects) {
    const after = findObject(edited, before.object_id)
    if (!after) { summary.removed.push(before); continue }
    if (!samePose(before, after)) summary.moved.push(after)
    if (!sameSize(before.dimensions, after.dimensions)) summary.resized.push(after)
  }
  for (const after of edited.objects) if (!findObject(source, after.object_id)) summary.added.push(after)
  return summary
}

// ---- History ---------------------------------------------------------------------------------------------------

export class History<T> {
  private past: T[] = []
  private future: T[] = []
  constructor(private readonly limit = 80) {}
  record(previous: T) {
    this.past.push(previous)
    if (this.past.length > this.limit) this.past.shift()
    this.future.length = 0
  }
  undo(current: T): T | null {
    const value = this.past.pop()
    if (value === undefined) return null
    this.future.push(current)
    return value
  }
  redo(current: T): T | null {
    const value = this.future.pop()
    if (value === undefined) return null
    this.past.push(current)
    return value
  }
  clear() { this.past.length = 0; this.future.length = 0 }
  get canUndo() { return this.past.length > 0 }
  get canRedo() { return this.future.length > 0 }
}
