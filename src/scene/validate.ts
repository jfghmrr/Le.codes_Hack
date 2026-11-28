/** Domain validation shared by the app and the server functions (beyond JSON Schema: finite numbers, ids, geometry). */
import type { Category, DetectedCategory, PlanResult, PointXZ, ScanStatus, SceneDocument, SceneProposal } from "./types"
import { Checker, DATE_TIME_PATTERN, FRAME_ID_PATTERN, ID_PATTERN, UUID_PATTERN, at, has, isObject, type JsonObject } from "./check"
import { insideRoom, isConvexPolygon, isSimplePolygon, polygonArea } from "./geometry"

export type Validated<T> = { ok: true; value: T } | { ok: false; errors: string[] }

/** Errors of a check, [] when it passed. The project compiles without strictNullChecks, where `!result.ok` does not narrow. */
export function problemsOf(result: Validated<unknown>): string[] {
  return result.ok ? [] : (result as { ok: false; errors: string[] }).errors
}

/**
 * Feature flag of the extended furniture categories (SceneProposal v3, contracts/README.md "Extended categories").
 * Off in the shipped app: it asks for and accepts only v2. Turn it on only after the Rust API that serves v3 is
 * deployed; turning it off again is the rollback. With it on, the app asks for v3 and still accepts v2, which an
 * older API answers.
 */
export const EXTENDED_PROPOSALS_ENABLED = false

/** `extended`: accept SceneProposal v3 as well as v2. Defaults to EXTENDED_PROPOSALS_ENABLED. */
export type ProposalOptions = { extended?: boolean }

/** How far (metres) an object's footprint may cross the floor outline of a stored scene. */
export const OBJECT_OUTSIDE_TOLERANCE_M = 0.05

const STATUSES = ["unknown", "prior", "estimated", "partial", "measured", "user_confirmed"] as const
const CATEGORIES = ["sofa", "armchair", "chair", "table", "desk", "bed", "wardrobe", "dresser", "nightstand", "shelf", "unknown"] as const
const DETECTED = ["chair", "sofa", "bed", "table"] as const
/** SceneProposal v3 subtype: an open vocabulary of snake_case words. */
export const SUBTYPE_PATTERN = /^[a-z][a-z0-9_]{0,31}$/
const STAGES = ["decode", "segmentation", "depth", "geometry", "registration", "fusion"] as const
const PLAN_STATUSES = ["found", "invalid_goal", "insufficient_data", "search_budget_exhausted", "no_path_in_model"] as const
const LENGTH = { exclusiveMin: 0, max: 30 }
const UNIT = { min: 0, max: 1 }
/** Slack for sums of lengths that went through float arithmetic (rescale). */
const LENGTH_SLACK = 1e-6

const result = <T>(c: Checker, value: unknown): Validated<T> =>
  c.ok ? { ok: true, value: value as T } : { ok: false, errors: [...c.errors] }

function each(c: Checker, value: unknown, path: string, minItems: number, maxItems: number, item: (value: unknown, path: string) => void) {
  if (c.array(value, path, minItems, maxItems)) value.forEach((entry, i) => item(entry, at(path, i)))
}

function idList(c: Checker, value: unknown, path: string, minItems: number, maxItems: number) {
  if (!c.array(value, path, minItems, maxItems)) return
  value.forEach((entry, i) => c.string(entry, at(path, i), { pattern: ID_PATTERN }))
  if (value.every(entry => typeof entry === "string")) c.unique(value as string[], path)
}

function enumList(c: Checker, value: unknown, path: string, maxItems: number, values: readonly string[]) {
  if (!c.array(value, path, 0, maxItems)) return
  value.forEach((entry, i) => c.oneOf(entry, at(path, i), values))
  if (value.every(entry => typeof entry === "string")) c.unique(value as string[], path)
}

function checkPoints(c: Checker, value: unknown, path: string) {
  each(c, value, path, 3, 32, (point, p) => {
    if (c.object(point, p, ["x", "z"])) { c.number(point.x, at(p, "x")); c.number(point.z, at(p, "z")) }
  })
}

function checkDimensions(c: Checker, value: unknown, path: string) {
  if (!c.object(value, path, ["width_m", "depth_m", "height_m"])) return
  for (const key of ["width_m", "depth_m", "height_m"]) c.number(value[key], at(path, key), LENGTH)
}

function checkUncertainty(c: Checker, value: unknown, path: string, allRequired: boolean) {
  const keys = ["position_m", "width_m", "depth_m", "height_m", "yaw_deg"]
  if (!c.object(value, path, allRequired ? keys : [], allRequired ? [] : keys)) return
  for (const key of keys) {
    if (has(value, key)) c.number(value[key], at(path, key), key === "yaw_deg" ? { min: 0, max: 180 } : { min: 0 })
  }
}

/** Simple polygon with positive shoelace area (and convex when asked). Reports and returns false otherwise. */
function polygonValid(c: Checker, points: PointXZ[], path: string, convex = false): boolean {
  if (!isSimplePolygon(points)) return c.fail(path, "контур вырожден, повторяет вершину или самопересекается")
  if (!(polygonArea(points) > 1e-12)) {
    return c.fail(path, "площадь по формуле шнурка должна быть положительной: вершины в порядке (0,0) (W,0) (W,D) (0,D)")
  }
  if (convex && !isConvexPolygon(points)) return c.fail(path, "контур основания должен быть выпуклым")
  return true
}

// ---- SceneDocument --------------------------------------------------------------------------------------------

function checkOpening(c: Checker, value: unknown, path: string) {
  if (!c.object(value, path, ["opening_id", "wall_index", "kind", "offset_m", "width_m", "height_m", "sill_m"], ["keep_clear_m"])) return
  c.id(value.opening_id, at(path, "opening_id"))
  c.integer(value.wall_index, at(path, "wall_index"), 0, 31)
  c.oneOf(value.kind, at(path, "kind"), ["door", "window", "passage"])
  c.number(value.offset_m, at(path, "offset_m"), { min: 0 })
  c.number(value.width_m, at(path, "width_m"), LENGTH)
  c.number(value.height_m, at(path, "height_m"), LENGTH)
  c.number(value.sill_m, at(path, "sill_m"), { min: 0, max: 3 })
  if (has(value, "keep_clear_m")) c.number(value.keep_clear_m, at(path, "keep_clear_m"), { min: 0, max: 3 })
}

function checkGeometryReview(c: Checker, value: JsonObject, path: string) {
  if (!has(value, "geometry_reviewed")) return
  const field = at(path, "geometry_reviewed")
  if (value.geometry_reviewed !== true) c.fail(field, "ожидается true")
  if (value.geometry_status !== "user_confirmed" || value.physical_kind === "virtual")
    c.fail(field, "ожидается подтверждённая геометрия реального предмета или комнаты")
}

function checkSceneObject(c: Checker, value: unknown, path: string) {
  if (!c.object(value, path, ["object_id", "category", "name", "position", "yaw_deg", "dimensions", "footprint_xz", "mobility",
    "physical_kind", "geometry_status", "observation_ids"], ["asset_id", "category_confidence", "uncertainty", "geometry_reviewed"])) return
  c.id(value.object_id, at(path, "object_id"))
  c.oneOf(value.category, at(path, "category"), CATEGORIES)
  c.string(value.name, at(path, "name"), { minLength: 1, maxLength: 60 })
  const position = value.position, p = at(path, "position")
  if (c.object(position, p, ["x", "y", "z"])) {
    c.number(position.x, at(p, "x"))
    c.number(position.y, at(p, "y"), { min: 0, max: 3 })
    c.number(position.z, at(p, "z"))
  }
  c.number(value.yaw_deg, at(path, "yaw_deg"), { min: 0, exclusiveMax: 360 })
  checkDimensions(c, value.dimensions, at(path, "dimensions"))
  checkPoints(c, value.footprint_xz, at(path, "footprint_xz"))
  c.oneOf(value.mobility, at(path, "mobility"), ["movable", "fixed", "unknown"])
  c.oneOf(value.physical_kind, at(path, "physical_kind"), ["existing", "virtual"])
  if (has(value, "asset_id")) c.id(value.asset_id, at(path, "asset_id"))
  idList(c, value.observation_ids, at(path, "observation_ids"), 0, 8)
  if (has(value, "category_confidence")) c.number(value.category_confidence, at(path, "category_confidence"), UNIT)
  c.oneOf(value.geometry_status, at(path, "geometry_status"), STATUSES)
  checkGeometryReview(c, value, path)
  if (has(value, "uncertainty")) checkUncertainty(c, value.uncertainty, at(path, "uncertainty"), false)
}

function checkRoom(c: Checker, value: unknown, path: string) {
  if (!c.object(value, path, ["room_id", "name", "height_m", "floor_polygon_xz", "geometry_status", "openings", "objects"], ["geometry_reviewed"])) return
  c.id(value.room_id, at(path, "room_id"))
  c.string(value.name, at(path, "name"), { minLength: 1, maxLength: 60 })
  c.number(value.height_m, at(path, "height_m"), { min: 1.8, max: 6 })
  checkPoints(c, value.floor_polygon_xz, at(path, "floor_polygon_xz"))
  c.oneOf(value.geometry_status, at(path, "geometry_status"), STATUSES)
  checkGeometryReview(c, value, path)
  each(c, value.openings, at(path, "openings"), 0, 32, (opening, p) => checkOpening(c, opening, p))
  each(c, value.objects, at(path, "objects"), 0, 40, (object, p) => checkSceneObject(c, object, p))
}

function sceneDomain(c: Checker, scene: SceneDocument) {
  const roomIds = new Set<string>(), objectIds = new Set<string>(), openingIds = new Set<string>()
  const unique = (seen: Set<string>, id: string, path: string) => {
    if (seen.has(id)) c.fail(path, `идентификатор «${id}» повторяется`)
    seen.add(id)
  }
  scene.rooms.forEach((room, r) => {
    const path = at("rooms", r), floor = room.floor_polygon_xz
    unique(roomIds, room.room_id, at(path, "room_id"))
    const floorValid = polygonValid(c, floor, at(path, "floor_polygon_xz"))
    room.openings.forEach((opening, i) => {
      const p = at(at(path, "openings"), i)
      unique(openingIds, opening.opening_id, at(p, "opening_id"))
      if (!floorValid) return
      if (opening.wall_index >= floor.length) {
        c.fail(at(p, "wall_index"), `стены ${opening.wall_index} нет: у пола ${floor.length} стен`)
        return
      }
      const a = floor[opening.wall_index], b = floor[(opening.wall_index + 1) % floor.length]
      const length = Math.hypot(b.x - a.x, b.z - a.z)
      if (opening.offset_m + opening.width_m > length + LENGTH_SLACK) {
        c.fail(p, `проём не помещается на стене длиной ${Math.round(length * 100) / 100} м`)
      }
      if (opening.sill_m + opening.height_m > room.height_m + LENGTH_SLACK) c.fail(p, "проём выше потолка")
    })
    const walls = new Map<number, typeof room.openings>()
    for (const opening of room.openings) walls.set(opening.wall_index, [...(walls.get(opening.wall_index) ?? []), opening])
    for (const [wall, openings] of walls) {
      const sorted = [...openings].sort((u, v) => u.offset_m - v.offset_m)
      for (let i = 1; i < sorted.length; i++) {
        const previous = sorted[i - 1], next = sorted[i]
        if (next.offset_m < previous.offset_m + previous.width_m - LENGTH_SLACK) {
          c.fail(at(path, "openings"), `проёмы «${previous.opening_id}» и «${next.opening_id}» на стене ${wall} пересекаются`)
        }
      }
    }
    room.objects.forEach((object, i) => {
      const p = at(at(path, "objects"), i)
      unique(objectIds, object.object_id, at(p, "object_id"))
      const footprintValid = polygonValid(c, object.footprint_xz, at(p, "footprint_xz"), true)
      if (floorValid && footprintValid && !insideRoom(object, room, -OBJECT_OUTSIDE_TOLERANCE_M)) {
        c.fail(p, `предмет «${object.name}» выходит за пределы комнаты`)
      }
    })
  })
  const { frames_total, frames_registered } = scene.reconstruction
  if (frames_total !== undefined && frames_registered !== undefined && frames_registered > frames_total) {
    c.fail("reconstruction.frames_registered", "больше, чем frames_total")
  }
}

/** Full check of a stored scene: schema rules, unique ids, positive-area polygon, opening on an existing wall, objects inside. */
export function validateSceneDocument(value: unknown): Validated<SceneDocument> {
  const c = new Checker()
  if (c.object(value, "", ["schema_version", "units", "coordinate_system", "rooms", "calibration", "reconstruction"])) {
    c.constant(value.schema_version, "schema_version", 2)
    c.constant(value.units, "units", "m")
    c.constant(value.coordinate_system, "coordinate_system", "right_handed_y_up")
    each(c, value.rooms, "rooms", 1, 8, (room, p) => checkRoom(c, room, p))
    const calibration = value.calibration
    if (c.object(calibration, "calibration", ["scale_method"], ["scale_factor"])) {
      c.oneOf(calibration.scale_method, "calibration.scale_method", ["monocular_metric_prior", "user_reference", "ar_session", "manual", "none"])
      if (has(calibration, "scale_factor")) c.number(calibration.scale_factor, "calibration.scale_factor", { exclusiveMin: 0, max: 10 })
    }
    const reconstruction = value.reconstruction
    if (c.object(reconstruction, "reconstruction", ["level"], ["scan_id", "frames_total", "frames_registered"])) {
      c.oneOf(reconstruction.level, "reconstruction.level", ["L0", "L1", "L2", "manual", "demo"])
      if (has(reconstruction, "scan_id")) c.string(reconstruction.scan_id, "reconstruction.scan_id", { pattern: UUID_PATTERN })
      if (has(reconstruction, "frames_total")) c.integer(reconstruction.frames_total, "reconstruction.frames_total", 0, 8)
      if (has(reconstruction, "frames_registered")) c.integer(reconstruction.frames_registered, "reconstruction.frames_registered", 0, 8)
    }
    if (c.ok) sceneDomain(c, value as unknown as SceneDocument)
  }
  return result<SceneDocument>(c, value)
}

// ---- SceneProposal --------------------------------------------------------------------------------------------

function checkPipeline(c: Checker, value: unknown, path: string) {
  if (!c.object(value, path, ["version", "device", "models", "timings_ms"])) return
  c.string(value.version, at(path, "version"), { maxLength: 64 })
  c.string(value.device, at(path, "device"), { maxLength: 32 })
  each(c, value.models, at(path, "models"), 0, 6, (model, p) => {
    if (!c.object(model, p, ["role", "name", "version", "license"], ["weights_sha256"])) return
    c.oneOf(model.role, at(p, "role"), ["segmentation", "depth", "features"])
    c.string(model.name, at(p, "name"), { maxLength: 96 })
    c.string(model.version, at(p, "version"), { maxLength: 64 })
    if (has(model, "weights_sha256")) c.string(model.weights_sha256, at(p, "weights_sha256"), { pattern: /^[0-9a-f]{64}$/ })
    c.string(model.license, at(p, "license"), { maxLength: 32 })
  })
  const timings = value.timings_ms, t = at(path, "timings_ms")
  if (!isObject(timings)) { c.fail(t, "ожидается объект"); return }
  const keys = Object.keys(timings)
  if (keys.length > 16) c.fail(t, "не больше 16 полей")
  for (const key of keys) c.number(timings[key], at(t, key), { min: 0 })
}

function checkFrame(c: Checker, value: unknown, path: string) {
  if (!c.object(value, path, ["frame_id", "index", "width", "height", "intrinsics", "quality", "floor", "pose"])) return
  c.string(value.frame_id, at(path, "frame_id"), { pattern: FRAME_ID_PATTERN })
  c.integer(value.index, at(path, "index"), 0, 7)
  c.integer(value.width, at(path, "width"), 16, 12000)
  c.integer(value.height, at(path, "height"), 16, 12000)
  const intrinsics = value.intrinsics, i = at(path, "intrinsics")
  if (c.object(intrinsics, i, ["fx", "fy", "cx", "cy", "source"])) {
    c.number(intrinsics.fx, at(i, "fx"), { exclusiveMin: 0 })
    c.number(intrinsics.fy, at(i, "fy"), { exclusiveMin: 0 })
    c.number(intrinsics.cx, at(i, "cx"))
    c.number(intrinsics.cy, at(i, "cy"))
    c.oneOf(intrinsics.source, at(i, "source"), ["exif", "assumed"])
  }
  const quality = value.quality, q = at(path, "quality")
  if (c.object(quality, q, ["sharpness", "brightness", "flags"])) {
    c.number(quality.sharpness, at(q, "sharpness"), { min: 0 })
    c.number(quality.brightness, at(q, "brightness"), UNIT)
    enumList(c, quality.flags, at(q, "flags"), 8, ["blurry", "dark", "overexposed", "duplicate", "low_texture", "no_floor"])
  }
  const floor = value.floor, f = at(path, "floor")
  if (c.object(floor, f, ["status"], ["inlier_ratio", "camera_height_m", "pitch_deg", "roll_deg"])) {
    c.oneOf(floor.status, at(f, "status"), ["found", "not_found"])
    if (has(floor, "inlier_ratio")) c.number(floor.inlier_ratio, at(f, "inlier_ratio"), UNIT)
    if (has(floor, "camera_height_m")) c.number(floor.camera_height_m, at(f, "camera_height_m"), { exclusiveMin: 0, max: 5 })
    if (has(floor, "pitch_deg")) c.number(floor.pitch_deg, at(f, "pitch_deg"), { min: -90, max: 90 })
    if (has(floor, "roll_deg")) c.number(floor.roll_deg, at(f, "roll_deg"), { min: -90, max: 90 })
  }
  const pose = value.pose, p = at(path, "pose")
  if (c.object(pose, p, ["status"], ["world_from_camera", "inliers", "inlier_ratio", "residual_m", "scale_to_reference"])) {
    c.oneOf(pose.status, at(p, "status"), ["reference", "registered", "unregistered"])
    if (has(pose, "world_from_camera")) {
      each(c, pose.world_from_camera, at(p, "world_from_camera"), 16, 16, (entry, e) => c.number(entry, e))
    }
    if (has(pose, "inliers")) c.integer(pose.inliers, at(p, "inliers"), 0)
    if (has(pose, "inlier_ratio")) c.number(pose.inlier_ratio, at(p, "inlier_ratio"), UNIT)
    if (has(pose, "residual_m")) c.number(pose.residual_m, at(p, "residual_m"), { min: 0 })
    if (has(pose, "scale_to_reference")) c.number(pose.scale_to_reference, at(p, "scale_to_reference"), { exclusiveMin: 0 })
  }
}

/** The category fields of a v2 or v3 observation or object (v3 adds v2_category, subtype and, on objects, visual_model). */
function checkLabels(c: Checker, value: Record<string, unknown>, path: string, version: number, object: boolean) {
  if (version !== 3) { c.oneOf(value.category, at(path, "category"), DETECTED); return }
  c.oneOf(value.category, at(path, "category"), CATEGORIES)
  if (value.v2_category !== null) c.oneOf(value.v2_category, at(path, "v2_category"), DETECTED)
  if (has(value, "subtype")) c.string(value.subtype, at(path, "subtype"), { pattern: SUBTYPE_PATTERN })
  if (object && has(value, "visual_model")) c.id(value.visual_model, at(path, "visual_model"))
}

const labelKeys = (version: number, object: boolean) => version === 3 ? { required: ["v2_category"], optional: object ? ["subtype", "visual_model"] : ["subtype"] }
  : { required: [], optional: [] }

function checkObservation(c: Checker, value: unknown, path: string, version: number) {
  const labels = labelKeys(version, false)
  if (!c.object(value, path, ["observation_id", "frame_id", "category", "category_confidence", "bbox", "mask", "flags", "object_id",
    ...labels.required], ["depth_median_m", ...labels.optional])) return
  c.id(value.observation_id, at(path, "observation_id"))
  c.string(value.frame_id, at(path, "frame_id"), { pattern: FRAME_ID_PATTERN })
  checkLabels(c, value, path, version, false)
  c.number(value.category_confidence, at(path, "category_confidence"), UNIT)
  each(c, value.bbox, at(path, "bbox"), 4, 4, (entry, e) => c.number(entry, e, UNIT))
  const mask = value.mask, m = at(path, "mask")
  if (mask !== null && c.object(mask, m, ["format", "points", "area_fraction"])) {
    c.constant(mask.format, at(m, "format"), "polygon")
    each(c, mask.points, at(m, "points"), 3, 96, (point, p) => each(c, point, p, 2, 2, (entry, e) => c.number(entry, e, UNIT)))
    c.number(mask.area_fraction, at(m, "area_fraction"), UNIT)
  }
  if (has(value, "depth_median_m")) c.number(value.depth_median_m, at(path, "depth_median_m"), LENGTH)
  enumList(c, value.flags, at(path, "flags"), 8, ["touches_border", "small", "elevated", "no_floor_contact", "no_depth", "unplaced"])
  if (value.object_id !== null) c.id(value.object_id, at(path, "object_id"))
}

function checkProposalRoom(c: Checker, value: unknown, path: string) {
  if (!c.object(value, path, ["floor_polygon_xz", "height_m", "height_source", "sides", "geometry_status"], ["uncertainty_m"])) return
  if (value.floor_polygon_xz !== null) checkPoints(c, value.floor_polygon_xz, at(path, "floor_polygon_xz"))
  c.number(value.height_m, at(path, "height_m"), { min: 1.8, max: 6 })
  c.oneOf(value.height_source, at(path, "height_source"), ["ceiling_plane", "room_hint", "assumed"])
  each(c, value.sides, at(path, "sides"), 0, 32, (side, p) => {
    if (!c.object(side, p, ["status"], ["support"])) return
    c.oneOf(side.status, at(p, "status"), ["observed", "bounded", "unknown"])
    if (has(side, "support")) c.number(side.support, at(p, "support"), UNIT)
  })
  c.oneOf(value.geometry_status, at(path, "geometry_status"), ["unknown", "estimated", "partial"])
  if (has(value, "uncertainty_m")) c.number(value.uncertainty_m, at(path, "uncertainty_m"), { min: 0 })
}

function checkProposalObject(c: Checker, value: unknown, path: string, version: number) {
  const labels = labelKeys(version, true)
  if (!c.object(value, path, ["object_id", "category", "position", "yaw_deg", "yaw_ambiguous", "dimensions", "geometry_status",
    "geometry_source", "observation_ids", "category_confidence", "uncertainty", "support", "frames_seen", ...labels.required],
    labels.optional)) return
  c.id(value.object_id, at(path, "object_id"))
  checkLabels(c, value, path, version, true)
  const position = value.position, p = at(path, "position")
  if (c.object(position, p, ["x", "y", "z"])) for (const key of ["x", "y", "z"]) c.number(position[key], at(p, key))
  c.number(value.yaw_deg, at(path, "yaw_deg"), { min: 0, exclusiveMax: 360 })
  c.boolean(value.yaw_ambiguous, at(path, "yaw_ambiguous"))
  checkDimensions(c, value.dimensions, at(path, "dimensions"))
  c.oneOf(value.geometry_status, at(path, "geometry_status"), ["prior", "estimated", "partial"])
  c.oneOf(value.geometry_source, at(path, "geometry_source"), ["monocular_depth", "multi_view", "category_prior"])
  idList(c, value.observation_ids, at(path, "observation_ids"), 1, 8)
  c.number(value.category_confidence, at(path, "category_confidence"), UNIT)
  checkUncertainty(c, value.uncertainty, at(path, "uncertainty"), true)
  c.oneOf(value.support, at(path, "support"), ["floor", "elevated", "unknown"])
  c.integer(value.frames_seen, at(path, "frames_seen"), 1, 8)
}

/** v3: a canonical v2 category keeps its own v2 label or none; it never becomes another v2 category. */
function v2LabelAllowed(category: Category, label: DetectedCategory | null | undefined): boolean {
  return label === null || label === undefined || !(DETECTED as readonly string[]).includes(category) || label === category
}

function proposalDomain(c: Checker, proposal: SceneProposal) {
  const frames = new Set<string>(), indices = new Set<number>()
  if (proposal.schema_version === 3) {
    const label = (item: { category: Category; v2_category?: DetectedCategory | null }, path: string) => {
      if (!v2LabelAllowed(item.category, item.v2_category)) c.fail(at(path, "v2_category"), "ожидается сама категория или null")
    }
    proposal.observations.forEach((observation, i) => label(observation, at("observations", i)))
    proposal.objects.forEach((object, i) => label(object, at("objects", i)))
  }
  proposal.frames.forEach((frame, i) => {
    if (frames.has(frame.frame_id)) c.fail(at(at("frames", i), "frame_id"), `кадр «${frame.frame_id}» повторяется`)
    if (indices.has(frame.index)) c.fail(at(at("frames", i), "index"), `номер ${frame.index} повторяется`)
    frames.add(frame.frame_id)
    indices.add(frame.index)
  })
  const observations = new Map<string, SceneProposal["observations"][number]>()
  proposal.observations.forEach((observation, i) => {
    if (observations.has(observation.observation_id)) {
      c.fail(at(at("observations", i), "observation_id"), `наблюдение «${observation.observation_id}» повторяется`)
    }
    observations.set(observation.observation_id, observation)
  })
  const objects = new Map<string, SceneProposal["objects"][number]>()
  proposal.objects.forEach((object, i) => {
    if (objects.has(object.object_id)) c.fail(at(at("objects", i), "object_id"), `объект «${object.object_id}» повторяется`)
    objects.set(object.object_id, object)
  })
  proposal.observations.forEach((observation, i) => {
    const path = at("observations", i), [x0, y0, x1, y1] = observation.bbox
    if (!frames.has(observation.frame_id)) c.fail(at(path, "frame_id"), `нет кадра «${observation.frame_id}»`)
    if (!(x0 < x1 && y0 < y1)) c.fail(at(path, "bbox"), "нужно x_min < x_max и y_min < y_max")
    if (observation.object_id !== null) {
      const object = objects.get(observation.object_id)
      if (!object) c.fail(at(path, "object_id"), `нет объекта «${observation.object_id}»`)
      else if (!object.observation_ids.includes(observation.observation_id)) {
        c.fail(at(path, "object_id"), `объект «${object.object_id}» не ссылается на это наблюдение`)
      }
    }
  })
  proposal.objects.forEach((object, i) => {
    const path = at("objects", i)
    if (object.frames_seen > proposal.frames.length) c.fail(at(path, "frames_seen"), "больше, чем кадров в скане")
    object.observation_ids.forEach((id, j) => {
      const observation = observations.get(id)
      if (!observation) c.fail(at(at(path, "observation_ids"), j), `нет наблюдения «${id}»`)
      else if (observation.object_id !== object.object_id) c.fail(at(at(path, "observation_ids"), j), `наблюдение «${id}» относится к другому объекту`)
    })
  })
  const polygon = proposal.room.floor_polygon_xz
  if (polygon !== null && polygonValid(c, polygon, "room.floor_polygon_xz") && proposal.room.sides.length !== polygon.length) {
    c.fail("room.sides", `нужно ${polygon.length} записей, по одной на стену`)
  }
  const reference = proposal.calibration.reference_frame_id
  if (reference !== null && !frames.has(reference)) c.fail("calibration.reference_frame_id", `нет кадра «${reference}»`)
  proposal.warnings.forEach((warning, i) => {
    if (warning.frame_id !== undefined && !frames.has(warning.frame_id)) c.fail(at(at("warnings", i), "frame_id"), `нет кадра «${warning.frame_id}»`)
    if (warning.object_id !== undefined && !objects.has(warning.object_id)) c.fail(at(at("warnings", i), "object_id"), `нет объекта «${warning.object_id}»`)
  })
}

/**
 * Client-side check of a proposal from the Rust API before it is shown (defence in depth; Rust validated it already).
 * v2 always; v3 only with `extended` (default EXTENDED_PROPOSALS_ENABLED), so an app that did not ask never takes v3.
 */
export function validateProposal(value: unknown, options: ProposalOptions = {}): Validated<SceneProposal> {
  const extended = options.extended ?? EXTENDED_PROPOSALS_ENABLED
  const c = new Checker()
  if (c.object(value, "", ["schema_version", "kind", "level", "quality", "pipeline", "frames", "observations", "room", "objects",
    "calibration", "warnings"])) {
    const version = extended && value.schema_version === 3 ? 3 : 2
    if (value.schema_version !== version) c.fail("schema_version", extended ? "ожидается 2 или 3" : "ожидается 2")
    c.constant(value.kind, "kind", "scene_proposal")
    c.oneOf(value.level, "level", ["L0", "L1", "L2"])
    c.oneOf(value.quality, "quality", ["complete", "partial"])
    checkPipeline(c, value.pipeline, "pipeline")
    each(c, value.frames, "frames", 1, 8, (frame, p) => checkFrame(c, frame, p))
    each(c, value.observations, "observations", 0, 160, (observation, p) => checkObservation(c, observation, p, version))
    checkProposalRoom(c, value.room, "room")
    each(c, value.objects, "objects", 0, 40, (object, p) => checkProposalObject(c, object, p, version))
    const calibration = value.calibration
    if (c.object(calibration, "calibration", ["scale_method", "intrinsics_source", "reference_frame_id"], ["scale_factor"])) {
      c.oneOf(calibration.scale_method, "calibration.scale_method", ["monocular_metric_prior", "user_reference", "ar_session", "none"])
      if (has(calibration, "scale_factor")) c.number(calibration.scale_factor, "calibration.scale_factor", { exclusiveMin: 0, max: 10 })
      c.oneOf(calibration.intrinsics_source, "calibration.intrinsics_source", ["exif", "assumed", "mixed"])
      if (calibration.reference_frame_id !== null) {
        c.string(calibration.reference_frame_id, "calibration.reference_frame_id", { pattern: FRAME_ID_PATTERN })
      }
    }
    each(c, value.warnings, "warnings", 0, 64, (warning, p) => {
      if (!c.object(warning, p, ["code"], ["frame_id", "object_id"])) return
      c.oneOf(warning.code, at(p, "code"), ["no_objects", "scale_unverified", "intrinsics_assumed", "frames_unregistered",
        "floor_not_found", "walls_not_found", "room_partial", "duplicate_frames", "low_quality_frame", "object_outside_room",
        "object_from_prior", "possible_duplicate"])
      if (has(warning, "frame_id")) c.string(warning.frame_id, at(p, "frame_id"), { pattern: FRAME_ID_PATTERN })
      if (has(warning, "object_id")) c.id(warning.object_id, at(p, "object_id"))
    })
    if (c.ok) proposalDomain(c, value as unknown as SceneProposal)
  }
  return result<SceneProposal>(c, value)
}

// ---- Rust API responses ---------------------------------------------------------------------------------------

/**
 * contracts/scan-status.schema.json, plus: a ready scan carries a valid proposal, other states none; a failed scan says
 * why. `options` apply to the proposal (validateProposal).
 */
export function validateScanStatus(value: unknown, options: ProposalOptions = {}): Validated<ScanStatus> {
  const c = new Checker()
  if (c.object(value, "", ["schema_version", "scan_id", "state", "stage", "frames_total", "created_at", "updated_at", "poll_after_ms",
    "error", "result", "previews"], ["queue_position"])) {
    c.constant(value.schema_version, "schema_version", 2)
    c.string(value.scan_id, "scan_id", { pattern: UUID_PATTERN })
    c.oneOf(value.state, "state", ["queued", "running", "ready", "failed", "cancelled"])
    if (value.stage !== null) c.oneOf(value.stage, "stage", STAGES)
    c.integer(value.frames_total, "frames_total", 1, 8)
    if (has(value, "queue_position")) c.integer(value.queue_position, "queue_position", 0)
    c.string(value.created_at, "created_at", { pattern: DATE_TIME_PATTERN })
    c.string(value.updated_at, "updated_at", { pattern: DATE_TIME_PATTERN })
    c.integer(value.poll_after_ms, "poll_after_ms", 0, 60000)
    const error = value.error
    if (error !== null && c.object(error, "error", ["code", "retryable"], ["message"])) {
      c.oneOf(error.code, "error.code", ["INVALID_INPUT", "UNSUPPORTED_MEDIA", "RECOGNITION_UNAVAILABLE", "TIMEOUT", "INTERNAL", "CANCELLED"])
      c.boolean(error.retryable, "error.retryable")
      if (has(error, "message")) c.string(error.message, "error.message", { maxLength: 200 })
    }
    if (value.result !== null && !isObject(value.result)) c.fail("result", "ожидается объект или null")
    each(c, value.previews, "previews", 0, 8, (preview, p) => {
      if (!c.object(preview, p, ["frame_id", "url", "expires_at"])) return
      c.string(preview.frame_id, at(p, "frame_id"), { pattern: FRAME_ID_PATTERN })
      c.string(preview.url, at(p, "url"), { maxLength: 512 })
      c.string(preview.expires_at, at(p, "expires_at"), { pattern: DATE_TIME_PATTERN })
    })
    if (c.ok) {
      if (value.state === "ready") {
        if (value.result === null) c.fail("result", "у готового скана нет результата")
        else {
          for (const error of problemsOf(validateProposal(value.result, options))) {
            c.fail("", error.includes(": ") ? `result.${error}` : `result: ${error}`)
          }
        }
      } else if (value.result !== null) c.fail("result", "результат бывает только у готового скана")
      if (value.state === "failed" && value.error === null) c.fail("error", "у неудачного скана нет описания ошибки")
    }
  }
  return result<ScanStatus>(c, value)
}

function checkPose(c: Checker, value: unknown, path: string) {
  if (!isObject(value)) { c.fail(path, "ожидается объект"); return }
  const pose: JsonObject = value
  c.number(pose.x, at(path, "x"))
  c.number(pose.z, at(path, "z"))
  c.number(pose.yaw_deg, at(path, "yaw_deg"), { min: 0, exclusiveMax: 360 })
}

/** Planner answer (backend/src/planner.rs PlanResult). No JSON Schema exists for it, so unknown extra fields are allowed. */
export function validatePlanResult(value: unknown): Validated<PlanResult> {
  const c = new Checker()
  if (!isObject(value)) c.fail("", "ожидается объект")
  else {
    c.oneOf(value.status, "status", PLAN_STATUSES)
    each(c, value.ordered_steps, "ordered_steps", 0, 12, (step, p) => {
      if (!isObject(step)) { c.fail(p, "ожидается объект"); return }
      c.id(step.object_id, at(p, "object_id"))
      each(c, step.waypoints, at(p, "waypoints"), 1, 5000, (pose, w) => checkPose(c, pose, w))
    })
    c.integer(value.expanded, "expanded", 0)
    if (c.ok && value.status === "found" && (value.ordered_steps as unknown[]).length === 0) c.fail("ordered_steps", "маршрут найден, но шагов нет")
  }
  return result<PlanResult>(c, value)
}
