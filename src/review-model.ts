/** Edits of the draft scene during review. Pure functions over a v2 SceneDocument: every edit returns a new scene. */
import { rescale } from "./scene/convert"
import { fits, footprintFor, insideRoom, roomBounds } from "./scene/geometry"
import type { Category, Dimensions, SceneDocument, SceneObject, SceneRoom, Uncertainty } from "./scene/types"
import { categoryNames, metres, typicalSize } from "./review-copy"

/** The contract allows 40 objects per room. */
export const MAX_OBJECTS = 40
const MAX_OBSERVATIONS = 8

export const roomOf = (scene: SceneDocument): SceneRoom => scene.rooms[0]
export const objectsOf = (scene: SceneDocument): SceneObject[] => roomOf(scene).objects
export const findObject = (scene: SceneDocument, id: string | null): SceneObject | null =>
  id ? objectsOf(scene).find(object => object.object_id === id) ?? null : null

const cm = (value: number) => Math.round(value * 100) / 100
const turn = (deg: number) => ((Math.round(deg) % 360) + 360) % 360

const withRoom = (scene: SceneDocument, change: (room: SceneRoom) => SceneRoom): SceneDocument =>
  ({ ...scene, rooms: scene.rooms.map((room, index) => index === 0 ? change(room) : room) })
const withObjects = (scene: SceneDocument, change: (objects: SceneObject[]) => SceneObject[]) =>
  withRoom(scene, room => ({ ...room, objects: change(room.objects) }))
const withObject = (scene: SceneDocument, id: string, change: (object: SceneObject) => SceneObject) =>
  withObjects(scene, objects => objects.map(object => object.object_id === id ? change(object) : object))

/** A draft edit replaces only the associated estimate. Untouched values remain unreviewed. */
function edited(object: SceneObject, keys: (keyof Uncertainty)[]): SceneObject {
  const uncertainty: Uncertainty = { ...(object.uncertainty ?? {}) }
  for (const key of keys) delete uncertainty[key]
  const next: SceneObject = { ...object, geometry_status: object.geometry_status === "measured" ? "user_confirmed" : object.geometry_status }
  if (Object.keys(uncertainty).length) next.uncertainty = uncertainty
  else delete next.uncertainty
  return next
}

export const moveTo = (scene: SceneDocument, id: string, x: number, z: number) =>
  withObject(scene, id, object => edited({ ...object, position: { ...object.position, x: cm(x), z: cm(z) } }, ["position_m"]))

export function moveBy(scene: SceneDocument, id: string, dx: number, dz: number): SceneDocument {
  const object = findObject(scene, id)
  return object ? moveTo(scene, id, object.position.x + dx, object.position.z + dz) : scene
}

/** A quarter turn clockwise on the plan (+X right, +Z down), i.e. yaw −90° in the contract convention. */
export const rotateQuarter = (scene: SceneDocument, id: string) =>
  withObject(scene, id, object => edited({ ...object, yaw_deg: turn(object.yaw_deg - 90) }, ["yaw_deg"]))

export const sameSize = (a: Dimensions, b: Dimensions) =>
  Math.abs(a.width_m - b.width_m) < 0.005 && Math.abs(a.depth_m - b.depth_m) < 0.005 && Math.abs(a.height_m - b.height_m) < 0.005

export function resize(scene: SceneDocument, id: string, size: Dimensions): SceneDocument {
  const dimensions = { width_m: cm(size.width_m), depth_m: cm(size.depth_m), height_m: cm(size.height_m) }
  return withObject(scene, id, object => {
    const axes = (["width_m", "depth_m", "height_m"] as const).filter(axis => dimensions[axis] !== cm(object.dimensions[axis]))
    if (!axes.length) return object
    const next = { ...object.dimensions }
    for (const axis of axes) next[axis] = dimensions[axis]
    return edited({ ...object, dimensions: next, footprint_xz: footprintFor(next) }, axes)
  })
}

export const rename = (scene: SceneDocument, id: string, name: string) => withObject(scene, id, object => ({ ...object, name }))

/** A manual category keeps a custom name and clears the score for the previous model label. */
export const setCategory = (scene: SceneDocument, id: string, category: Category) =>
  withObject(scene, id, object => {
    if (object.category === category) return object
    const updated = { ...object, category, name: object.name === categoryNames[object.category] ? categoryNames[category] : object.name }
    delete updated.category_confidence
    return updated
  })

export const setMobility = (scene: SceneDocument, id: string, mobility: SceneObject["mobility"]) =>
  withObject(scene, id, object => ({ ...object, mobility }))

export const removeObject = (scene: SceneDocument, id: string) =>
  withObjects(scene, objects => objects.filter(object => object.object_id !== id))

function nextId(scene: SceneDocument): string {
  const taken = new Set(objectsOf(scene).map(object => object.object_id))
  let n = 1
  while (taken.has(`u${n}`)) n++
  return `u${n}`
}

/** The free spot nearest to the room centre on a 10 cm grid, or null when the object fits nowhere. */
function freeSpot(object: SceneObject, others: SceneObject[], room: SceneRoom): { x: number; z: number } | null {
  const bounds = roomBounds(room)
  const cx = bounds.min_x + bounds.width / 2, cz = bounds.min_z + bounds.depth / 2
  const spots: { x: number; z: number; d: number }[] = []
  for (let z = bounds.min_z + 0.1; z < bounds.min_z + bounds.depth; z += 0.1)
    for (let x = bounds.min_x + 0.1; x < bounds.min_x + bounds.width; x += 0.1)
      spots.push({ x: cm(x), z: cm(z), d: (x - cx) ** 2 + (z - cz) ** 2 })
  spots.sort((a, b) => a.d - b.d)
  for (const spot of spots) {
    if (fits({ ...object, position: { ...object.position, x: spot.x, z: spot.z } }, others, room)) return { x: spot.x, z: spot.z }
  }
  return null
}

/** A real item the CV missed, added by the person with a typical size (status "prior" until edited). */
export function addObject(scene: SceneDocument, category: Category,
  observation?: { id: string; confidence: number; point: SceneObject["position"] },
): { scene: SceneDocument; id: string; placed: boolean } {
  const room = roomOf(scene)
  const bounds = roomBounds(room)
  const dimensions = typicalSize[category]
  const id = nextId(scene)
  const object: SceneObject = {
    object_id: id, category, name: categoryNames[category],
    position: { x: cm(bounds.min_x + bounds.width / 2), y: 0, z: cm(bounds.min_z + bounds.depth / 2) }, yaw_deg: 0,
    dimensions, footprint_xz: footprintFor(dimensions), mobility: "movable", physical_kind: "existing",
    observation_ids: observation ? [observation.id] : [], geometry_status: "prior",
    ...(observation ? { category_confidence: observation.confidence } : {}),
  }
  if (observation) {
    const placed = { ...object, position: observation.point }
    return fits(placed, room.objects, room)
      ? { scene: withObjects(scene, objects => [...objects, placed]), id, placed: true }
      : { scene, id, placed: false }
  }
  const spot = freeSpot(object, room.objects, room)
  const placed = spot ? { ...object, position: { ...object.position, ...spot } } : object
  return { scene: withObjects(scene, objects => [...objects, placed]), id, placed: !!spot }
}

/** Two detections of one item: keep `keepId`, take the other's observations (the contract keeps at most 8). */
export function mergeObjects(scene: SceneDocument, keepId: string, dropId: string): SceneDocument {
  const keep = findObject(scene, keepId), drop = findObject(scene, dropId)
  if (!keep || !drop || keepId === dropId) return scene
  const observation_ids = [...keep.observation_ids, ...drop.observation_ids.filter(id => !keep.observation_ids.includes(id))]
    .slice(0, MAX_OBSERVATIONS)
  const confidence = keep.category_confidence === undefined ? undefined
    : Math.max(keep.category_confidence, drop.category === keep.category ? drop.category_confidence ?? 0 : 0)
  return withObjects(scene, objects => objects.filter(object => object.object_id !== dropId).map(object =>
    object.object_id === keepId ? { ...object, observation_ids, ...(confidence !== undefined ? { category_confidence: confidence } : {}) } : object))
}

/** Wall i joins vertex i and i + 1 of the floor polygon. */
export function wallLengths(scene: SceneDocument): number[] {
  const polygon = roomOf(scene).floor_polygon_xz
  return polygon.map((point, i) => {
    const next = polygon[(i + 1) % polygon.length]
    return Math.hypot(next.x - point.x, next.z - point.z)
  })
}

export type ScaleResult = { ok: true; scene: SceneDocument; factor: number } | { ok: false; error: string }

/**
 * The person measured wall `wall` with a tape: the whole scene is rescaled uniformly so that wall has that length.
 * `keepHeight`: the ceiling height did not come from the photos (a typical value or one the person typed), so the
 * photo scale correction does not apply to it and it is kept.
 */
export function scaleByWall(scene: SceneDocument, wall: number, length: number, keepHeight: boolean): ScaleResult {
  const current = wallLengths(scene)[wall]
  if (!(current > 0.2)) return { ok: false, error: "Эта стена слишком короткая для замера. Выберите другую." }
  if (!(length >= 0.5 && length <= 30)) return { ok: false, error: "Длина стены — от 0,5 до 30 м." }
  const factor = length / current
  if (factor < 0.4 || factor > 2.5) {
    return { ok: false, error: `По снимкам эта стена около ${metres(current)} м. Проверьте замер и номер стены.` }
  }
  const scaled = rescale(scene, factor, "user_reference")
  return { ok: true, scene: keepHeight ? setRoomHeight(scaled, roomOf(scene).height_m) : scaled, factor }
}

/** No floor was found (L0): the person types the room size, the room becomes a W × D rectangle at the origin. */
export function setRoomRectangle(scene: SceneDocument, width: number, depth: number): SceneDocument {
  const sized = withRoom(scene, room => ({ ...room, geometry_status: "user_confirmed", geometry_reviewed: true,
    floor_polygon_xz: [{ x: 0, z: 0 }, { x: cm(width), z: 0 }, { x: cm(width), z: cm(depth) }, { x: 0, z: cm(depth) }] }))
  return placeInside({ ...sized, calibration: { scale_method: "manual" } })
}

export const setRoomHeight = (scene: SceneDocument, height: number) => withRoom(scene, room => ({ ...room, height_m: cm(height) }))
export const setRoomName = (scene: SceneDocument, name: string) => withRoom(scene, room => ({ ...room, name }))

export function outsideObjects(scene: SceneDocument): SceneObject[] {
  const room = roomOf(scene)
  return room.objects.filter(object => !insideRoom(object, room))
}

/** Moves objects that ended up outside the room to free spots inside it; their geometry status stays as it was. */
export function placeInside(scene: SceneDocument): SceneDocument {
  const room = roomOf(scene)
  const kept = room.objects.filter(object => insideRoom(object, room))
  const moved = new Map<string, SceneObject>()
  for (const object of room.objects) {
    if (kept.includes(object)) continue
    const spot = freeSpot(object, kept, room)
    const next = spot ? { ...object, position: { ...object.position, ...spot } } : object
    kept.push(next)
    moved.set(object.object_id, next)
  }
  return moved.size ? withObjects(scene, objects => objects.map(object => moved.get(object.object_id) ?? object)) : scene
}
