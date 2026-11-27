/**
 * Room structure in the contract frame (contracts/README.md): walls are the edges of the floor polygon,
 * edge i joins vertex i and i + 1; openings sit on walls; doors and passages may carry a keep-clear zone.
 * The bottom half keeps the pre-v2 prototype types that home.ts, spaces.ts and review.ts still import.
 */
import type { Category, Opening, PointXZ, SceneDocument, SceneObject, SceneRoom } from "./scene/types"
import { footprintFor } from "./scene/geometry"

export type WallSegment = {
  index: number
  a: PointXZ
  b: PointXZ
  length: number
  /** Unit direction a → b. */
  ux: number
  uz: number
  /** Unit normal into the room: contract polygons have positive area, so the interior is left of a → b. */
  nx: number
  nz: number
}

export function wallSegments(room: SceneRoom): WallSegment[] {
  const points = room.floor_polygon_xz
  return points.map((a, index) => {
    const b = points[(index + 1) % points.length]
    const length = Math.hypot(b.x - a.x, b.z - a.z)
    const ux = length > 0 ? (b.x - a.x) / length : 1
    const uz = length > 0 ? (b.z - a.z) / length : 0
    return { index, a, b, length, ux, uz, nx: -uz, nz: ux }
  })
}

/** Yaw in [0, 360) with float noise removed. */
export function normalizeYaw(degrees: number): number {
  const value = Math.round((((degrees % 360) + 360) % 360) * 1e6) / 1e6
  return value >= 360 ? 0 : value
}

/** Yaw whose local +X runs along the wall and local +Z points into the room. */
export const wallYaw = (wall: WallSegment) => normalizeYaw(Math.atan2(-wall.uz, wall.ux) * 180 / Math.PI)

export const pointOnWall = (wall: WallSegment, along: number, inward = 0): PointXZ =>
  ({ x: wall.a.x + wall.ux * along + wall.nx * inward, z: wall.a.z + wall.uz * along + wall.nz * inward })

export type OpeningSpan = { opening: Opening; wall: WallSegment; start: number; end: number }

/** The part of the wall an opening takes, clamped to the wall; null for a wall that does not exist. */
export function openingSpan(room: SceneRoom, opening: Opening, walls = wallSegments(room)): OpeningSpan | null {
  const wall = walls[opening.wall_index]
  if (!wall) return null
  const start = Math.max(0, Math.min(opening.offset_m, wall.length))
  const end = Math.max(start, Math.min(opening.offset_m + opening.width_m, wall.length))
  return end - start > 0.01 ? { opening, wall, start, end } : null
}

export const openingNames: Record<Opening["kind"], string> = { door: "Дверь", window: "Окно", passage: "Проём" }

/**
 * The keep-clear zone in front of a door or a passage as a fixed pseudo-object, so the shared SAT
 * (src/scene/geometry.ts `overlaps`) checks furniture against it. Windows and openings without
 * `keep_clear_m` have none.
 */
export function keepClearZone(room: SceneRoom, opening: Opening, walls = wallSegments(room)): SceneObject | null {
  if (opening.kind === "window" || !opening.keep_clear_m || opening.keep_clear_m <= 0) return null
  const span = openingSpan(room, opening, walls)
  if (!span) return null
  const width = span.end - span.start, depth = opening.keep_clear_m
  const center = pointOnWall(span.wall, (span.start + span.end) / 2, depth / 2)
  const dimensions = { width_m: width, depth_m: depth, height_m: Math.min(opening.height_m, room.height_m) }
  return {
    object_id: `zone_${opening.opening_id}`.slice(0, 64), category: "unknown", name: `Проход: ${openingNames[opening.kind].toLowerCase()}`,
    position: { x: center.x, y: 0, z: center.z }, yaw_deg: wallYaw(span.wall), dimensions,
    footprint_xz: footprintFor(dimensions), mobility: "fixed", physical_kind: "existing",
    observation_ids: [], geometry_status: room.geometry_status,
  }
}

export function keepClearZones(room: SceneRoom): { opening: Opening; zone: SceneObject }[] {
  const walls = wallSegments(room)
  return room.openings.flatMap(opening => {
    const zone = keepClearZone(room, opening, walls)
    return zone ? [{ opening, zone }] : []
  })
}

/** True for a strictly convex polygon (either orientation). Walls of any convex room can be drawn. */
export function isConvexPolygon(points: PointXZ[]): boolean {
  if (points.length < 3) return false
  let sign = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length], c = points[(i + 2) % points.length]
    const cross = (b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x)
    if (Math.abs(cross) < 1e-9) continue
    if (sign === 0) sign = Math.sign(cross)
    else if (Math.sign(cross) !== sign) return false
  }
  return sign !== 0
}

// ---- Pre-v2 prototype data (localStorage keys movelogic.prototype.*) -----------------------------------------
// Still imported by home.ts, spaces.ts and review.ts; `legacyScene` lets the editor open these rooms as v2 scenes.

export type Pose = { x: number; z: number; yaw_deg: number }
export type Furniture = Pose & {
  object_id: string; name: string; category: "sofa" | "table" | "chair" | "wardrobe" | "bed"
  width_m: number; height_m: number; depth_m: number; fixed: boolean
}
export const width = 5.4, depth = 4.2, height = 2.7
export const original: Furniture[] = [
  { object_id: "sofa", name: "Диван", category: "sofa", x: 1.5, z: 0.75, yaw_deg: 0, width_m: 2, depth_m: 0.88, height_m: 0.83, fixed: false },
  { object_id: "table", name: "Стол", category: "table", x: 2.63, z: 2, yaw_deg: 0, width_m: 1.1, depth_m: 0.68, height_m: 0.42, fixed: false },
  { object_id: "chair", name: "Кресло", category: "chair", x: 4.1, z: 2.85, yaw_deg: 0, width_m: 0.84, depth_m: 0.85, height_m: 0.87, fixed: false },
  { object_id: "cabinet", name: "Шкаф", category: "wardrobe", x: 4.62, z: 0.5, yaw_deg: 0, width_m: 1.05, depth_m: 0.65, height_m: 1.85, fixed: true },
]
export const copy = (objects: Furniture[]) => objects.map(object => ({ ...object }))
export type Room = { title: string; width: number; depth: number; height: number; objects: Furniture[]; demo: boolean }
export const demo: Room = { title: "Гостиная", width, depth, height, objects: original, demo: true }

/** Быстрая проверка нового положения для прямоугольных оснований. */
export function fits(candidate: Furniture, objects: Furniture[], roomWidth = width, roomDepth = depth): boolean {
  const axes = (item: Furniture) => {
    const angle = item.yaw_deg * Math.PI / 180
    return [[Math.cos(angle), -Math.sin(angle)], [Math.sin(angle), Math.cos(angle)]]
  }
  const reach = (item: Furniture, [x, z]: number[]) => {
    const [[ux, uz], [vx, vz]] = axes(item)
    return (Math.abs(x * ux + z * uz) * item.width_m + Math.abs(x * vx + z * vz) * item.depth_m) / 2
  }
  const dx = reach(candidate, [1, 0]), dz = reach(candidate, [0, 1])
  const margin = 0.025
  if (candidate.x - dx < margin || candidate.x + dx > roomWidth - margin ||
      candidate.z - dz < margin || candidate.z + dz > roomDepth - margin) return false
  return objects.every(other => other.object_id === candidate.object_id ||
    [...axes(candidate), ...axes(other)].some(axis => {
      const distance = Math.abs((other.x - candidate.x) * axis[0] + (other.z - candidate.z) * axis[1])
      return distance >= reach(candidate, axis) + reach(other, axis) + margin
    }))
}

const key = "movelogic.prototype.demo.v1"

export function loadVariant(): Furniture[] | null {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(key) ?? "null")
    if (!Array.isArray(values) || values.length < 1 || values.length > 12) return null
    const ids = new Set<string>()
    for (const item of values) {
      if (!item || typeof item.object_id !== "string" || ids.has(item.object_id)) return null
      ids.add(item.object_id)
      const base = original.find(object => object.object_id === item.object_id)
      if (!base && !/^extra_[0-9]+$/.test(item.object_id)) return null
      if (!original.some(object => object.category === item.category) && item.category !== "bed") return null
      if (typeof item.name !== "string" ||
          typeof item.fixed !== "boolean" || ![item.x, item.z, item.yaw_deg].every(Number.isFinite) ||
          item.yaw_deg < 0 || item.yaw_deg >= 360 ||
          ![item.width_m, item.depth_m, item.height_m].every(n => Number.isFinite(n) && n >= 0.25 && n <= 3)) return null
      if (base?.fixed && Object.keys(base).some(field => base[field as keyof Furniture] !== item[field])) return null
    }
    if (original.some(item => item.fixed && !ids.has(item.object_id))) return null
    return values.every(item => fits(item, values)) ? values : null
  } catch { return null }
}

export const saveVariant = (objects: Furniture[]) => localStorage.setItem(key, JSON.stringify(objects))

const legacyCategory = (item: Furniture): Category =>
  item.category === "chair" ? (item.name === "Кресло" ? "armchair" : "chair") : item.category

/**
 * A pre-v2 room as a v2 scene. The built-in living room becomes the labelled demo (its window and door
 * are the ones the prototype drew). Rooms typed in by hand keep honest statuses: the person entered the
 * room size, while furniture sizes and places were typical values, so objects stay `prior`.
 */
export function legacyScene(room: Room, objects: Furniture[] = room.objects): SceneDocument {
  const toObject = (item: Furniture): SceneObject => {
    const dimensions = { width_m: item.width_m, depth_m: item.depth_m, height_m: item.height_m }
    return {
      object_id: item.object_id, category: legacyCategory(item), name: item.name,
      position: { x: item.x, y: 0, z: item.z }, yaw_deg: normalizeYaw(item.yaw_deg), dimensions,
      footprint_xz: footprintFor(dimensions), mobility: item.fixed ? "fixed" : "movable", physical_kind: "existing",
      observation_ids: [], geometry_status: room.demo ? "user_confirmed" : "prior",
    }
  }
  const openings: Opening[] = room.demo ? [
    { opening_id: "window_0", wall_index: 0, kind: "window", offset_m: 1.4, width_m: 2.0, height_m: 1.25, sill_m: 0.9 },
    { opening_id: "door_0", wall_index: 1, kind: "door", offset_m: 1.0, width_m: 0.95, height_m: 2.05, sill_m: 0, keep_clear_m: 0.8 },
  ] : []
  return {
    schema_version: 2, units: "m", coordinate_system: "right_handed_y_up",
    rooms: [{
      room_id: "room_0", name: room.title.slice(0, 60) || "Комната", height_m: Math.min(6, Math.max(1.8, room.height)),
      floor_polygon_xz: [{ x: 0, z: 0 }, { x: room.width, z: 0 }, { x: room.width, z: room.depth }, { x: 0, z: room.depth }],
      geometry_status: "user_confirmed", openings, objects: objects.map(toObject),
    }],
    calibration: { scale_method: "manual" },
    reconstruction: { level: room.demo ? "demo" : "manual" },
  }
}
