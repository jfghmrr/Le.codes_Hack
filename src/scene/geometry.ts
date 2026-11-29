/** Floor geometry in the contract frame (see types.ts). Pure functions, no SDK globals. */
import type { Dimensions, PointXZ, SceneDocument, SceneObject, SceneRoom } from "./types"

export function isPhotoScene(scene: SceneDocument): boolean {
  const level = scene.reconstruction.level
  return level === "L0" || level === "L1" || level === "L2"
}

/** Old photo scenes could be marked confirmed merely by saving them. Require evidence of an explicit check. */
export function geometryUsable(scene: SceneDocument, item: Pick<SceneRoom, "geometry_status" | "geometry_reviewed">): boolean {
  return item.geometry_status === "measured" ||
    (item.geometry_status === "user_confirmed" && (!isPhotoScene(scene) || item.geometry_reviewed === true))
}

/** Default clearance, the same as CLEARANCE in backend/src/planner.rs. */
export const DEFAULT_MARGIN_M = 0.025

/** Length tolerance for float noise (metres). */
const EPS = 1e-9
/** Tolerance for cross products and areas (square metres). */
const AREA_EPS = 1e-12

type Pose2 = { x: number; z: number; yaw_deg: number }

/** Exact sine and cosine for multiples of 90°, so axis-aligned footprints stay exact. */
function turn(yaw_deg: number): { c: number; s: number } {
  const t = ((yaw_deg % 360) + 360) % 360
  if (t === 0) return { c: 1, s: 0 }
  if (t === 90) return { c: 0, s: 1 }
  if (t === 180) return { c: -1, s: 0 }
  if (t === 270) return { c: 0, s: -1 }
  const r = t * Math.PI / 180
  return { c: Math.cos(r), s: Math.sin(r) }
}

const cross = (a: PointXZ, b: PointXZ, c: PointXZ) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)
const distance = (a: PointXZ, b: PointXZ) => Math.hypot(b.x - a.x, b.z - a.z)

/** Rectangular local footprint around the base centre. */
export function footprintFor(dimensions: Dimensions): PointXZ[] {
  const x = dimensions.width_m / 2, z = dimensions.depth_m / 2
  return [{ x: -x, z: -z }, { x, z: -z }, { x, z }, { x: -x, z }]
}

/** Local points placed at a pose: local +X goes to (cos t, −sin t) and local +Z to (sin t, cos t) on (x, z). */
export function placeFootprint(points: PointXZ[], pose: Pose2): PointXZ[] {
  const { c, s } = turn(pose.yaw_deg)
  return points.map(p => ({ x: pose.x + p.x * c + p.z * s, z: pose.z - p.x * s + p.z * c }))
}

/** Footprint corners in world coordinates (LeCodes yaw convention). */
export function worldFootprint(object: SceneObject): PointXZ[] {
  return placeFootprint(object.footprint_xz, { x: object.position.x, z: object.position.z, yaw_deg: object.yaw_deg })
}

/** Signed shoelace area on (x, z); positive for valid contract polygons. */
export function polygonArea(points: PointXZ[]): number {
  let twice = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length]
    twice += a.x * b.z - b.x * a.z
  }
  return twice / 2
}

/** Axis-aligned bounds of the floor polygon. */
export function roomBounds(room: SceneRoom): { min_x: number; min_z: number; width: number; depth: number } {
  const xs = room.floor_polygon_xz.map(p => p.x), zs = room.floor_polygon_xz.map(p => p.z)
  const min_x = Math.min(...xs), min_z = Math.min(...zs)
  return { min_x, min_z, width: Math.max(...xs) - min_x, depth: Math.max(...zs) - min_z }
}

/** Four vertices, edges alternate between the X and Z axes, positive area. */
export function isAxisAlignedRectangle(room: SceneRoom): boolean {
  const p = room.floor_polygon_xz
  if (p.length !== 4 || !(polygonArea(p) > AREA_EPS)) return false
  const along = (a: PointXZ, b: PointXZ) => {
    const flatZ = Math.abs(a.z - b.z) <= EPS, flatX = Math.abs(a.x - b.x) <= EPS
    return flatZ && !flatX ? "x" : flatX && !flatZ ? "z" : null
  }
  for (let i = 0; i < 4; i++) {
    const edge = along(p[i], p[(i + 1) % 4]), next = along(p[(i + 1) % 4], p[(i + 2) % 4])
    if (!edge || !next || edge === next) return false
  }
  return true
}

function onSegment(a: PointXZ, b: PointXZ, p: PointXZ): boolean {
  return p.x >= Math.min(a.x, b.x) - EPS && p.x <= Math.max(a.x, b.x) + EPS &&
    p.z >= Math.min(a.z, b.z) - EPS && p.z <= Math.max(a.z, b.z) + EPS
}

/** Closed segments intersect; touching counts. */
export function segmentsIntersect(p1: PointXZ, p2: PointXZ, p3: PointXZ, p4: PointXZ): boolean {
  const d1 = cross(p3, p4, p1), d2 = cross(p3, p4, p2), d3 = cross(p1, p2, p3), d4 = cross(p1, p2, p4)
  const apart = (u: number, v: number) => (u > AREA_EPS && v < -AREA_EPS) || (u < -AREA_EPS && v > AREA_EPS)
  if (apart(d1, d2) && apart(d3, d4)) return true
  return (Math.abs(d1) <= AREA_EPS && onSegment(p3, p4, p1)) || (Math.abs(d2) <= AREA_EPS && onSegment(p3, p4, p2)) ||
    (Math.abs(d3) <= AREA_EPS && onSegment(p1, p2, p3)) || (Math.abs(d4) <= AREA_EPS && onSegment(p1, p2, p4))
}

/** At least three distinct vertices, no repeated closing vertex, no zero-length edge, no edge crossing or folding back. */
export function isSimplePolygon(points: PointXZ[]): boolean {
  const n = points.length
  if (n < 3) return false
  for (let i = 0; i < n; i++) if (distance(points[i], points[(i + 1) % n]) <= EPS) return false
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a1 = points[i], a2 = points[(i + 1) % n], b1 = points[j], b2 = points[(j + 1) % n]
      if (j === i + 1 || (i === 0 && j === n - 1)) {
        // Adjacent edges share one vertex; they may not run back over each other.
        const [p, q, r] = j === i + 1 ? [a1, a2, b2] : [b1, a1, a2]
        const sine = cross(p, q, r) / (distance(p, q) * distance(q, r))
        const dot = (q.x - p.x) * (r.x - q.x) + (q.z - p.z) * (r.z - q.z)
        if (Math.abs(sine) <= 1e-9 && dot < 0) return false
      } else if (segmentsIntersect(a1, a2, b1, b2)) return false
    }
  }
  return true
}

/** Simple polygon whose turns all go the same way (collinear vertices allowed). */
export function isConvexPolygon(points: PointXZ[]): boolean {
  if (!isSimplePolygon(points)) return false
  const sign = polygonArea(points) >= 0 ? 1 : -1
  for (let i = 0; i < points.length; i++) {
    const turnSign = cross(points[i], points[(i + 1) % points.length], points[(i + 2) % points.length]) * sign
    if (turnSign < -AREA_EPS) return false
  }
  return true
}

function segmentDistance(p: PointXZ, a: PointXZ, b: PointXZ): number {
  const dx = b.x - a.x, dz = b.z - a.z, length2 = dx * dx + dz * dz
  const t = length2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / length2)) : 0
  return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz))
}

/** Distance from a point to the polygon boundary. */
export function distanceToBoundary(polygon: PointXZ[], p: PointXZ): number {
  let best = Infinity
  for (let i = 0; i < polygon.length; i++) best = Math.min(best, segmentDistance(p, polygon[i], polygon[(i + 1) % polygon.length]))
  return best
}

/** Even-odd test for a simple polygon; points on the boundary count as inside. */
export function containsPoint(polygon: PointXZ[], p: PointXZ): boolean {
  if (distanceToBoundary(polygon, p) <= EPS) return true
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j]
    if ((a.z > p.z) !== (b.z > p.z) && p.x < (b.x - a.x) * (p.z - a.z) / (b.z - a.z) + a.x) inside = !inside
  }
  return inside
}

/** Signed distance to the boundary of a simple polygon: positive inside, negative outside. */
export function signedDistance(polygon: PointXZ[], p: PointXZ): number {
  const d = distanceToBoundary(polygon, p)
  return containsPoint(polygon, p) ? d : -d
}

/** Inward unit normals and offsets of a convex polygon's edges, whatever its orientation. */
function halfPlanes(convex: PointXZ[]): { nx: number; nz: number; a: PointXZ }[] {
  const sign = polygonArea(convex) >= 0 ? 1 : -1
  const planes: { nx: number; nz: number; a: PointXZ }[] = []
  for (let i = 0; i < convex.length; i++) {
    const a = convex[i], b = convex[(i + 1) % convex.length]
    const length = distance(a, b)
    if (length > EPS) planes.push({ nx: -(b.z - a.z) / length * sign, nz: (b.x - a.x) / length * sign, a })
  }
  return planes
}

function signedDistanceConvex(convex: PointXZ[], p: PointXZ): number {
  let inner = Infinity
  for (const { nx, nz, a } of halfPlanes(convex)) inner = Math.min(inner, nx * (p.x - a.x) + nz * (p.z - a.z))
  return inner >= 0 ? inner : -distanceToBoundary(convex, p)
}

/** True when segment a–b passes through the convex polygon shrunk by `inset` (Cyrus–Beck clipping). */
function segmentEntersConvex(a: PointXZ, b: PointXZ, convex: PointXZ[], inset: number): boolean {
  let enter = 0, exit = 1
  const dx = b.x - a.x, dz = b.z - a.z
  for (const plane of halfPlanes(convex)) {
    const start = plane.nx * (a.x - plane.a.x) + plane.nz * (a.z - plane.a.z) - inset
    const rate = plane.nx * dx + plane.nz * dz
    if (Math.abs(rate) <= AREA_EPS) {
      if (start <= EPS) return false
      continue
    }
    const t = -start / rate
    if (rate > 0) enter = Math.max(enter, t)
    else exit = Math.min(exit, t)
    if (enter >= exit) return false
  }
  return (exit - enter) * Math.hypot(dx, dz) > EPS
}

/**
 * Convex `inner` lies inside the simple polygon `outer` with a clearance of `margin` from its boundary.
 * A negative margin is a tolerance: inner may cross the boundary by up to −margin, but no wall may pass
 * through its middle (inner shrunk by −margin).
 */
export function polygonInside(inner: PointXZ[], outer: PointXZ[], margin = DEFAULT_MARGIN_M): boolean {
  for (const p of inner) if (signedDistance(outer, p) < margin - EPS) return false
  for (const q of outer) if (signedDistanceConvex(inner, q) > -margin + EPS) return false
  const inset = Math.max(0, -margin)
  for (let i = 0; i < outer.length; i++) if (segmentEntersConvex(outer[i], outer[(i + 1) % outer.length], inner, inset)) return false
  return true
}

function projection(points: PointXZ[], ax: number, az: number): [number, number] {
  let min = Infinity, max = -Infinity
  for (const p of points) {
    const value = p.x * ax + p.z * az
    if (value < min) min = value
    if (value > max) max = value
  }
  return [min, max]
}

function separatingGap(a: PointXZ[], b: PointXZ[], stopAt: number): number {
  const axes: [number, number][] = [[1, 0], [0, 1]]
  for (const polygon of [a, b]) for (const { nx, nz } of halfPlanes(polygon)) axes.push([nx, nz])
  let separation = -Infinity
  for (const [ax, az] of axes) {
    const [minA, maxA] = projection(a, ax, az), [minB, maxB] = projection(b, ax, az)
    separation = Math.max(separation, minB - maxA, minA - maxB)
    if (separation >= stopAt) break
  }
  return separation
}

/** Largest signed gap on the world axes and both convex polygons' edge normals. */
export function polygonSeparation(a: PointXZ[], b: PointXZ[]): number {
  return separatingGap(a, b, Infinity)
}

export function polygonsOverlap(a: PointXZ[], b: PointXZ[], margin = DEFAULT_MARGIN_M): boolean {
  return separatingGap(a, b, margin - EPS) < margin - EPS
}

/** Separating-axis test with a clearance margin; touching within the margin counts as overlap. */
export function overlaps(a: SceneObject, b: SceneObject, margin = DEFAULT_MARGIN_M): boolean {
  return polygonsOverlap(worldFootprint(a), worldFootprint(b), margin)
}

/** The footprint stays at least `margin` inside the floor polygon (a negative margin allows that much overhang). */
export function insideRoom(object: SceneObject, room: SceneRoom, margin = DEFAULT_MARGIN_M): boolean {
  return polygonInside(worldFootprint(object), room.floor_polygon_xz, margin)
}

/** True when `object` stays inside the room and clear of every other object (same object_id is ignored). */
export function fits(object: SceneObject, others: SceneObject[], room: SceneRoom, margin = DEFAULT_MARGIN_M): boolean {
  if (!insideRoom(object, room, margin)) return false
  const footprint = worldFootprint(object)
  return others.every(other => other.object_id === object.object_id || !polygonsOverlap(footprint, worldFootprint(other), margin))
}
