/** Conversions between CV proposals, stored scenes and the pre-v2 local data. */
import type { Category, PointXZ, ProposalObject, SceneDocument, SceneObject, SceneProposal, SceneRoom, Uncertainty } from "./types"
import { DEFAULT_MARGIN_M, footprintFor, worldFootprint } from "./geometry"
import { ID_PATTERN, has, isObject } from "./check"
import { findCatalogItem } from "../catalog"
import { validateSceneDocument } from "./validate"
import { demoScene } from "./demo"

/** Russian names by category. */
export const CATEGORY_NAMES: Record<Category, string> = {
  sofa: "Диван", armchair: "Кресло", chair: "Стул", table: "Стол", desk: "Письменный стол", bed: "Кровать",
  wardrobe: "Шкаф", dresser: "Комод", nightstand: "Тумбочка", shelf: "Стеллаж", unknown: "Предмет",
}

/**
 * Russian names of SceneProposal v3 subtypes. A subtype missing here (the vocabulary is open) is named by its
 * category. A Map, so that a subtype such as "constructor" never reaches Object.prototype.
 */
export const SUBTYPE_NAMES: ReadonlyMap<string, string> = new Map([
  ["coffee_table", "Журнальный стол"], ["dining_table", "Обеденный стол"], ["television", "Телевизор"],
  ["refrigerator", "Холодильник"], ["cupboard", "Шкаф"], ["cabinet", "Шкафчик"], ["bookshelf", "Книжный шкаф"],
  ["bookcase", "Книжный шкаф"], ["stool", "Табурет"], ["ottoman", "Пуф"], ["other_furniture", "Мебель"],
  ["obstacle", "Препятствие"],
])

/** Detected categories a person usually moves: the v2 four and their v3 refinements (armchair, desk). */
const MOVABLE = new Set<Category>(["sofa", "armchair", "chair", "table", "desk", "bed"])
const DEFAULT_ROOM_NAME = "Комната"
/** The provisional L0 floor: detected objects plus this padding, at least this long per side. */
const PROVISIONAL_PADDING_M = 0.5, PROVISIONAL_MIN_SIDE_M = 2
/** Placeholder floor of an L0 proposal without objects; the person enters the real size (`needs_room`). */
const EMPTY_ROOM_M = { width: 4, depth: 3 }

const LEGACY_SPACES_KEY = "movelogic.prototype.spaces.v1"
const LEGACY_DEMO_KEY = "movelogic.prototype.demo.v1"

const normalizeYaw = (value: number) => ((value % 360) + 360) % 360
const clampText = (value: string, fallback: string) => {
  const text = value.trim()
  return text ? Array.from(text).slice(0, 60).join("") : fallback
}
const rectangle = (width: number, depth: number): PointXZ[] =>
  [{ x: 0, z: 0 }, { x: width, z: 0 }, { x: width, z: depth }, { x: 0, z: depth }]

function bounds(points: PointXZ[]) {
  let min_x = Infinity, min_z = Infinity, max_x = -Infinity, max_z = -Infinity
  for (const p of points) {
    min_x = Math.min(min_x, p.x); max_x = Math.max(max_x, p.x)
    min_z = Math.min(min_z, p.z); max_z = Math.max(max_z, p.z)
  }
  return { min_x, min_z, max_x, max_z }
}

const copyObject = (object: SceneObject): SceneObject => ({
  ...object,
  position: { ...object.position },
  dimensions: { ...object.dimensions },
  footprint_xz: object.footprint_xz.map(p => ({ x: p.x, z: p.z })),
  observation_ids: [...object.observation_ids],
  ...(object.uncertainty ? { uncertainty: { ...object.uncertainty } } : {}),
})

const copyRoom = (room: SceneRoom): SceneRoom => ({
  ...room,
  floor_polygon_xz: room.floor_polygon_xz.map(p => ({ x: p.x, z: p.z })),
  openings: room.openings.map(opening => ({ ...opening })),
  objects: room.objects.map(copyObject),
})

const moved = (object: SceneObject, dx: number, dz: number): SceneObject =>
  ({ ...copyObject(object), position: { x: object.position.x + dx, y: object.position.y, z: object.position.z + dz } })

function provisionalFloor(objects: SceneObject[]): PointXZ[] {
  const corners = objects.flatMap(worldFootprint)
  if (!corners.length) return rectangle(EMPTY_ROOM_M.width, EMPTY_ROOM_M.depth)
  const b = bounds(corners)
  const width = Math.max(PROVISIONAL_MIN_SIDE_M, b.max_x - b.min_x + 2 * PROVISIONAL_PADDING_M)
  const depth = Math.max(PROVISIONAL_MIN_SIDE_M, b.max_z - b.min_z + 2 * PROVISIONAL_PADDING_M)
  const x0 = (b.min_x + b.max_x - width) / 2, z0 = (b.min_z + b.max_z - depth) / 2
  return [{ x: x0, z: z0 }, { x: x0 + width, z: z0 }, { x: x0 + width, z: z0 + depth }, { x: x0, z: z0 + depth }]
}

/** A category the app knows; anything else (a newer server's class) is `unknown`, an obstacle. */
const categoryOf = (value: unknown): Category =>
  typeof value === "string" && has(CATEGORY_NAMES, value) ? value as Category : "unknown"

/** Subtype name when the subtype is known, else the category name. */
const nameOf = (object: ProposalObject, category: Category) =>
  (typeof object.subtype === "string" ? SUBTYPE_NAMES.get(object.subtype) : undefined) ?? CATEGORY_NAMES[category]

/** A suggested catalog model, kept only when it is a catalog asset of the same category (never a table for a wardrobe). */
const assetOf = (object: ProposalObject, category: Category): { asset_id?: string } => {
  const item = typeof object.visual_model === "string" ? findCatalogItem(object.visual_model) : null
  return item && item.category === category ? { asset_id: item.asset_id } : {}
}

/**
 * Draft scene from a proposal (v2, or v3 when the app asked for it): keeps every geometry_status and uncertainty,
 * Russian names, existing physical objects, footprints from dimensions. v3 objects keep their canonical category, are
 * named by subtype when it is known and keep a matching catalog visual model as asset_id (visual only); an unknown
 * obstacle becomes category unknown with mobility unknown. `needs_room` is true when the proposal has no floor polygon
 * (L0) and the person must enter the room size before confirming.
 */
export function proposalToDraft(proposal: SceneProposal, scan_id: string, room_name: string): { scene: SceneDocument; needs_room: boolean } {
  const totals = new Map<string, number>(), numbers = new Map<string, number>()
  const named = proposal.objects.map(object => {
    const category = categoryOf(object.category)
    return { object, category, base: nameOf(object, category) }
  })
  for (const { base } of named) totals.set(base, (totals.get(base) ?? 0) + 1)
  let objects = named.map(({ object, category, base }): SceneObject => {
    const number = (numbers.get(base) ?? 0) + 1
    numbers.set(base, number)
    const dimensions = { width_m: object.dimensions.width_m, depth_m: object.dimensions.depth_m, height_m: object.dimensions.height_m }
    return {
      object_id: object.object_id,
      category,
      name: (totals.get(base) ?? 0) > 1 ? `${base} ${number}` : base,
      // The base of a floor-standing object is the floor; a stored base height must lie in [0, 3].
      position: { x: object.position.x, y: object.support === "floor" ? 0 : Math.min(3, Math.max(0, object.position.y)), z: object.position.z },
      yaw_deg: normalizeYaw(object.yaw_deg),
      dimensions,
      footprint_xz: footprintFor(dimensions),
      mobility: MOVABLE.has(category) ? "movable" : "unknown",
      physical_kind: "existing",
      ...assetOf(object, category),
      observation_ids: [...object.observation_ids],
      category_confidence: object.category_confidence,
      geometry_status: object.geometry_status,
      uncertainty: { ...object.uncertainty },
    }
  })
  const observed = proposal.room.floor_polygon_xz
  let floor = observed ? observed.map(p => ({ x: p.x, z: p.z })) : provisionalFloor(objects)
  // Contract origin: the inner corner of the room's bounding rectangle.
  const b = bounds(floor)
  if (b.min_x !== 0 || b.min_z !== 0) {
    floor = floor.map(p => ({ x: p.x - b.min_x, z: p.z - b.min_z }))
    objects = objects.map(object => moved(object, -b.min_x, -b.min_z))
  }
  const { scale_method, scale_factor } = proposal.calibration
  const scene: SceneDocument = {
    schema_version: 2,
    units: "m",
    coordinate_system: "right_handed_y_up",
    rooms: [{
      room_id: "room_0",
      name: clampText(room_name, DEFAULT_ROOM_NAME),
      height_m: proposal.room.height_m,
      floor_polygon_xz: floor,
      geometry_status: observed ? proposal.room.geometry_status : "unknown",
      openings: [],
      objects,
    }],
    calibration: scale_factor === undefined ? { scale_method } : { scale_method, scale_factor },
    reconstruction: {
      level: proposal.level,
      scan_id,
      frames_total: proposal.frames.length,
      frames_registered: proposal.frames.filter(frame => frame.pose.status !== "unregistered").length,
    },
  }
  return { scene, needs_room: observed === null }
}

/**
 * The person entered the room size (an L0 draft, `needs_room`): the floor of one room becomes a W × D rectangle at
 * the origin, user_confirmed. Openings stay only when the old floor was a rectangle too and they still fit their
 * wall. Objects that stick out are moved back inside with the default clearance; their geometry status is kept.
 */
export function setRoomRectangle(scene: SceneDocument, width_m: number, depth_m: number, room_index = 0): SceneDocument {
  const valid = (value: number) => Number.isFinite(value) && value > 0 && value <= 30
  if (!valid(width_m) || !valid(depth_m)) throw new RangeError("room size must be within (0, 30] m")
  if (!scene.rooms[room_index]) throw new RangeError(`no room at index ${room_index}`)
  const floor = rectangle(width_m, depth_m)
  const wall = (index: number) => index % 2 === 0 ? width_m : depth_m
  const inside = (low: number, high: number, size: number) => {
    if (high - low > size - 2 * DEFAULT_MARGIN_M) return size / 2 - (low + high) / 2
    if (low < DEFAULT_MARGIN_M) return DEFAULT_MARGIN_M - low
    if (high > size - DEFAULT_MARGIN_M) return size - DEFAULT_MARGIN_M - high
    return 0
  }
  return {
    ...scene,
    rooms: scene.rooms.map((room, index) => {
      if (index !== room_index) return copyRoom(room)
      const keepOpenings = room.floor_polygon_xz.length === 4
      return {
        ...room,
        floor_polygon_xz: floor,
        geometry_status: "user_confirmed",
        openings: keepOpenings ? room.openings.filter(o => o.wall_index < 4 && o.offset_m + o.width_m <= wall(o.wall_index)).map(o => ({ ...o })) : [],
        objects: room.objects.map(object => {
          const b = bounds(worldFootprint(object))
          return moved(object, inside(b.min_x, b.max_x, width_m), inside(b.min_z, b.max_z, depth_m))
        }),
      }
    }),
    calibration: { ...scene.calibration },
    reconstruction: { ...scene.reconstruction },
  }
}

function scaleUncertainty(uncertainty: Uncertainty, factor: number): Uncertainty {
  const scaled: Uncertainty = { ...uncertainty }
  for (const key of ["position_m", "width_m", "depth_m", "height_m"] as const) {
    if (scaled[key] !== undefined) scaled[key] = (scaled[key] as number) * factor
  }
  return scaled
}

/**
 * Uniform rescale around the origin (positions, polygon, openings, dimensions, heights); records the factor.
 * `calibration.scale_factor` becomes the accumulated factor. Virtual catalog objects keep their product dimensions;
 * only their positions scale. Throws RangeError for a factor that is not positive or would push the accumulated
 * factor outside (0, 10].
 */
export function rescale(scene: SceneDocument, factor: number, method: "user_reference" | "manual"): SceneDocument {
  if (!Number.isFinite(factor) || factor <= 0) throw new RangeError("rescale factor must be a positive finite number")
  const scale_factor = (scene.calibration.scale_factor ?? 1) * factor
  if (!(scale_factor > 0 && scale_factor <= 10)) throw new RangeError("accumulated scale_factor must stay within (0, 10]")
  const s = (value: number) => value * factor
  const point = (p: PointXZ) => ({ x: s(p.x), z: s(p.z) })
  return {
    ...scene,
    rooms: scene.rooms.map(room => ({
      ...room,
      height_m: s(room.height_m),
      floor_polygon_xz: room.floor_polygon_xz.map(point),
      openings: room.openings.map(opening => ({
        ...opening,
        offset_m: s(opening.offset_m), width_m: s(opening.width_m), height_m: s(opening.height_m), sill_m: s(opening.sill_m),
        ...(opening.keep_clear_m === undefined ? {} : { keep_clear_m: s(opening.keep_clear_m) }),
      })),
      objects: room.objects.map(object => {
        const copy = copyObject(object)
        copy.position = { x: s(object.position.x), y: s(object.position.y), z: s(object.position.z) }
        if (object.physical_kind === "existing") {
          copy.dimensions = { width_m: s(object.dimensions.width_m), depth_m: s(object.dimensions.depth_m), height_m: s(object.dimensions.height_m) }
          copy.footprint_xz = object.footprint_xz.map(point)
          if (object.uncertainty) copy.uncertainty = scaleUncertainty(object.uncertainty, factor)
        }
        return copy
      }),
    })),
    calibration: { scale_method: method, scale_factor },
    reconstruction: { ...scene.reconstruction },
  }
}

/**
 * The person accepted the scene: room and existing objects become user_confirmed. A `measured` status (AR sensor)
 * stays as it is; uncertainty is kept as the record of the estimate; virtual objects are unchanged.
 */
export function confirmScene(scene: SceneDocument): SceneDocument {
  const confirmed = <T extends string>(status: T) => status === "measured" ? status : "user_confirmed" as const
  return {
    ...scene,
    rooms: scene.rooms.map(room => {
      const copy = copyRoom(room)
      return {
        ...copy,
        geometry_status: confirmed(room.geometry_status),
        objects: copy.objects.map(object => object.physical_kind === "existing" ? { ...object, geometry_status: confirmed(object.geometry_status) } : object),
      }
    }),
    calibration: { ...scene.calibration },
    reconstruction: { ...scene.reconstruction },
  }
}

// ---- Pre-v2 local data (src/spaces.ts, src/room.ts) -----------------------------------------------------------

function readLegacy(key: string): unknown {
  try {
    const text = localStorage.getItem(key)
    return text ? JSON.parse(text) : null
  } catch { return null }
}

const LEGACY_CATEGORIES = new Set(["sofa", "table", "chair", "wardrobe", "bed"])

/**
 * Old Furniture {object_id, name, category, x, z, yaw_deg, width_m, depth_m, height_m, fixed} as v2 objects.
 * An object that is not in `source_ids` was added from the catalog in that variant, so it is virtual.
 * Returns null for a layout the old code would have rejected as well.
 */
function legacyObjects(layout: unknown, source_ids: Set<string> | null): SceneObject[] | null {
  if (!Array.isArray(layout) || layout.length < 1 || layout.length > 40) return null
  const ids = new Set<string>(), objects: SceneObject[] = []
  for (const item of layout) {
    if (!isObject(item)) return null
    const { object_id, name, category, x, z, yaw_deg, width_m, depth_m, height_m, fixed } = item
    if (typeof object_id !== "string" || !ID_PATTERN.test(object_id) || ids.has(object_id)) return null
    if (typeof category !== "string" || !LEGACY_CATEGORIES.has(category)) return null
    if (![x, z, yaw_deg].every(n => typeof n === "number" && Number.isFinite(n))) return null
    if (![width_m, depth_m, height_m].every(n => typeof n === "number" && Number.isFinite(n) && n > 0 && n <= 30)) return null
    ids.add(object_id)
    const title = typeof name === "string" ? name.trim() : ""
    // v1 had no armchair category: its catalog "Кресло" was a chair.
    const kind = (category === "chair" && title === "Кресло" ? "armchair" : category) as Category
    const dimensions = { width_m: width_m as number, depth_m: depth_m as number, height_m: height_m as number }
    objects.push({
      object_id,
      category: kind,
      name: clampText(title, CATEGORY_NAMES[kind]),
      position: { x: x as number, y: 0, z: z as number },
      yaw_deg: normalizeYaw(yaw_deg as number),
      dimensions,
      footprint_xz: footprintFor(dimensions),
      mobility: fixed === true ? "fixed" : "movable",
      physical_kind: source_ids === null || source_ids.has(object_id) ? "existing" : "virtual",
      observation_ids: [],
      geometry_status: "user_confirmed",
    })
  }
  return objects
}

function manualScene(title: string, width: number, depth: number, height: number, objects: SceneObject[]): SceneDocument {
  return {
    schema_version: 2,
    units: "m",
    coordinate_system: "right_handed_y_up",
    rooms: [{
      room_id: "room_0", name: title, height_m: height, floor_polygon_xz: rectangle(width, depth),
      geometry_status: "user_confirmed", openings: [], objects,
    }],
    calibration: { scale_method: "manual" },
    reconstruction: { level: "manual" },
  }
}

const validScene = (scene: SceneDocument) => validateSceneDocument(scene).ok

/** Reads spaces saved by the pre-v2 prototype from localStorage (keys movelogic.prototype.*) as v2 scenes. */
export function legacyScenes(): { title: string; source: SceneDocument; variants: SceneDocument[] }[] {
  const spaces: { title: string; source: SceneDocument; variants: SceneDocument[] }[] = []
  const records = readLegacy(LEGACY_SPACES_KEY)
  if (Array.isArray(records)) {
    for (const record of records.slice(0, 20)) {
      if (!isObject(record) || !isObject(record.room) || record.room.demo !== false) continue
      const { title, width, depth, height, objects } = record.room
      if (![width, depth].every(n => typeof n === "number" && Number.isFinite(n) && n >= 1 && n <= 30)) continue
      const roomHeight = typeof height === "number" && Number.isFinite(height) ? Math.min(6, Math.max(1.8, height)) : 2.6
      const name = clampText(typeof title === "string" ? title : "", DEFAULT_ROOM_NAME)
      const base = legacyObjects(objects, null)
      if (!base) continue
      const source = manualScene(name, width as number, depth as number, roomHeight, base)
      if (!validScene(source)) continue
      const ids = new Set(base.map(object => object.object_id))
      const variants: SceneDocument[] = []
      for (const layout of Array.isArray(record.variants) ? record.variants.slice(0, 8) : []) {
        const items = legacyObjects(layout, ids)
        const variant = items && manualScene(name, width as number, depth as number, roomHeight, items)
        if (variant && validScene(variant)) variants.push(variant)
      }
      spaces.push({ title: name, source, variants })
    }
  }
  const source = demoScene()
  const items = legacyObjects(readLegacy(LEGACY_DEMO_KEY), new Set(source.rooms[0].objects.map(object => object.object_id)))
  if (items) {
    const base = demoScene()
    const variant: SceneDocument = { ...base, rooms: [{ ...base.rooms[0], objects: items }] }
    if (validScene(variant)) spaces.push({ title: source.rooms[0].name, source, variants: [variant] })
  }
  return spaces
}
