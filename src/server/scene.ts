/**
 * Scene and text rules of the server functions: the size guard, the call of the shared domain validator,
 * summary metrics, the list preview, the sanitized copy for the gallery, similarity, text normalization.
 * Pure: no SDK globals, so the endpoints turn the results into ApiErrors themselves.
 */
import type { GeometryStatus, PointXZ, SceneDocument, SceneObject, SceneRoom } from "../scene/types"
import { validateSceneDocument, type Validated } from "../scene/validate"
import type { PlanPreview } from "./types"
import { utf8 } from "./crypto"

/** Largest stored scene, bytes of its JSON. */
export const SCENE_MAX_BYTES = 256 * 1024
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const positive = (v: unknown): v is number => finite(v) && v > 0
const round = (v: number, digits: number): number => { const f = 10 ** digits; return Math.round(v * f) / f }

/** Old clients use the original strict SceneDocument v2 field set. */
export const sceneView = (scene: SceneDocument, geometryReview = false): SceneDocument => geometryReview === true ? scene : ({
  ...scene,
  rooms: scene.rooms.map(({ geometry_reviewed, objects, ...room }) => ({
    ...room,
    objects: objects.map(({ geometry_reviewed, ...object }) => object),
  })),
})

/**
 * The server's own structural guard: size, version and the fields the metrics read. It runs before the
 * domain validator, so a hostile document never reaches the arithmetic below. Answers what is wrong, or null.
 */
export function guardScene(value: unknown): string | null {
  if (!isObject(value)) return "сцена должна быть объектом"
  if (utf8(JSON.stringify(value)).length > SCENE_MAX_BYTES) return "сцена больше 256 КБ"
  if (value.schema_version !== 2 || value.units !== "m" || value.coordinate_system !== "right_handed_y_up") return "неподдерживаемая версия сцены"
  const rooms = value.rooms
  if (!Array.isArray(rooms) || rooms.length < 1 || rooms.length > 8) return "в сцене должно быть от 1 до 8 комнат"
  for (const room of rooms) {
    if (!isObject(room) || typeof room.room_id !== "string" || !ID_PATTERN.test(room.room_id)) return "у комнаты нет идентификатора"
    const polygon = room.floor_polygon_xz
    if (!Array.isArray(polygon) || polygon.length < 3 || polygon.length > 32
      || !polygon.every((p) => isObject(p) && finite(p.x) && finite(p.z))) return "некорректный контур пола"
    if (!Array.isArray(room.openings) || room.openings.length > 32) return "некорректный список проёмов"
    if (!Array.isArray(room.objects) || room.objects.length > 40) return "в комнате может быть до 40 предметов"
    for (const item of room.objects) {
      if (!isObject(item) || typeof item.object_id !== "string" || !ID_PATTERN.test(item.object_id)) return "у предмета нет идентификатора"
      const p = item.position, d = item.dimensions
      if (!isObject(p) || !finite(p.x) || !finite(p.y) || !finite(p.z) || !finite(item.yaw_deg)) return "некорректное положение предмета"
      if (!isObject(d) || !positive(d.width_m) || !positive(d.depth_m) || !positive(d.height_m)) return "некорректные размеры предмета"
      if (!Array.isArray(item.footprint_xz) || !item.footprint_xz.every((q) => isObject(q) && finite(q.x) && finite(q.z))) return "некорректный контур предмета"
      if (typeof item.category !== "string" || typeof item.name !== "string" || !Array.isArray(item.observation_ids)) return "некорректный предмет"
    }
  }
  if (!isObject(value.calibration) || typeof value.calibration.scale_method !== "string") return "нет сведений о масштабе"
  if (!isObject(value.reconstruction) || typeof value.reconstruction.level !== "string") return "нет сведений о реконструкции"
  return null
}

let validatorPendingLogged = false

/**
 * The guard, then the shared domain validator of src/scene/validate.ts. That module is written in a parallel
 * branch: while its stub throws "not implemented", the guard is the only check and the server says so once
 * in its log. Any other failure of the validator propagates.
 */
export function checkScene(value: unknown): Validated<SceneDocument> {
  const problem = guardScene(value)
  if (problem) return { ok: false, errors: [problem] }
  try {
    return validateSceneDocument(value)
  } catch (e) {
    if (!(e instanceof Error) || e.message !== "not implemented") throw e
    if (!validatorPendingLogged) {
      validatorPendingLogged = true
      console.warn("[movelogic] validateSceneDocument is not implemented in this build: scenes pass the server guard only")
    }
    return { ok: true, value: value as SceneDocument }
  }
}

/** Shoelace area on (x, z); positive for contract polygons. */
function shoelace(points: PointXZ[]): number {
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length]
    sum += a.x * b.z - b.x * a.z
  }
  return sum / 2
}

/** Geometry that came from images or from the person: an area of it is shown (as approximate unless confirmed). */
const AREA_STATUSES: GeometryStatus[] = ["estimated", "partial", "measured", "user_confirmed"]

const largestRoom = (scene: SceneDocument): SceneRoom =>
  scene.rooms.reduce((best, room) => Math.abs(shoelace(room.floor_polygon_xz)) > Math.abs(shoelace(best.floor_polygon_xz)) ? room : best)

export type SceneMetrics = { area_m2: number | null; aspect: number | null; rooms: number; objects: number }

/**
 * `area_m2`: the floor area of the rooms whose outline was observed or confirmed (null when every outline is
 * `unknown` or a `prior` default), rounded to 0.01 m². `aspect`: long / short side of the largest room's
 * bounding rectangle. `objects`: every object of every room, catalog items included.
 */
export function sceneMetrics(scene: SceneDocument): SceneMetrics {
  const known = scene.rooms.filter((room) => AREA_STATUSES.includes(room.geometry_status))
  const area = known.reduce((sum, room) => sum + Math.abs(shoelace(room.floor_polygon_xz)), 0)
  const outline = largestRoom(scene).floor_polygon_xz
  const xs = outline.map((p) => p.x), zs = outline.map((p) => p.z)
  const width = Math.max(...xs) - Math.min(...xs), depth = Math.max(...zs) - Math.min(...zs)
  const short = Math.min(width, depth)
  return {
    area_m2: known.length && area > 0 ? round(area, 2) : null,
    aspect: short > 0 ? round(Math.max(width, depth) / short, 3) : null,
    rooms: scene.rooms.length,
    objects: scene.rooms.reduce((sum, room) => sum + room.objects.length, 0),
  }
}

/** The largest room's outline and its objects, rounded to millimetres for the list payload. */
export function planPreview(scene: SceneDocument): PlanPreview {
  const room = largestRoom(scene)
  return {
    polygon: room.floor_polygon_xz.map((p) => ({ x: round(p.x, 3), z: round(p.z, 3) })),
    room_height_m: round(room.height_m, 3),
    openings: room.openings,
    items: room.objects.map((o) => ({
      x: round(o.position.x, 3), y: round(o.position.y, 3), z: round(o.position.z, 3), width_m: round(o.dimensions.width_m, 3),
      depth_m: round(o.dimensions.depth_m, 3), height_m: round(o.dimensions.height_m, 3), yaw_deg: round(o.yaw_deg, 2), category: o.category,
    })),
  }
}

/**
 * The public copy of a scene: an allowlist of the contract's fields. Gone: the scan id and frame counts,
 * observation ids (an empty list, the field is required), detector confidences and geometry uncertainty.
 * Geometry statuses stay, so the gallery still tells estimated geometry from confirmed.
 */
export function sanitizeScene(scene: SceneDocument): SceneDocument {
  const object = (o: SceneObject): SceneObject => ({
    object_id: o.object_id, category: o.category, name: o.name,
    position: { x: o.position.x, y: o.position.y, z: o.position.z }, yaw_deg: o.yaw_deg,
    dimensions: { width_m: o.dimensions.width_m, depth_m: o.dimensions.depth_m, height_m: o.dimensions.height_m },
    footprint_xz: o.footprint_xz.map((p) => ({ x: p.x, z: p.z })),
    mobility: o.mobility, physical_kind: o.physical_kind,
    ...(o.asset_id !== undefined ? { asset_id: o.asset_id } : {}),
    observation_ids: [], geometry_status: o.geometry_status,
  })
  return {
    schema_version: 2, units: "m", coordinate_system: "right_handed_y_up",
    rooms: scene.rooms.map((room) => ({
      room_id: room.room_id, name: room.name, height_m: room.height_m,
      floor_polygon_xz: room.floor_polygon_xz.map((p) => ({ x: p.x, z: p.z })),
      geometry_status: room.geometry_status,
      openings: room.openings.map((w) => ({
        opening_id: w.opening_id, wall_index: w.wall_index, kind: w.kind, offset_m: w.offset_m,
        width_m: w.width_m, height_m: w.height_m, sill_m: w.sill_m, ...(w.keep_clear_m !== undefined ? { keep_clear_m: w.keep_clear_m } : {}),
      })),
      objects: room.objects.map(object),
    })),
    calibration: { scale_method: scene.calibration.scale_method, ...(scene.calibration.scale_factor !== undefined ? { scale_factor: scene.calibration.scale_factor } : {}) },
    reconstruction: { level: scene.reconstruction.level },
  }
}

export type LayoutShape = { area_m2: number; aspect: number | null; rooms: number }

/**
 * How much a published layout resembles a space, 0…1, with the weights in the open:
 *   area   0.5 × max(0, 1 − |ln(A_pub / A_space)| / ln 2)   (1 when equal, 0 at twice or half the area)
 *   aspect 0.3 × max(0, 1 − |r_pub − r_space| / r_space)    (long / short side of the bounding rectangle)
 *   rooms  0.2 × 1 / (1 + |n_pub − n_space|)
 * A missing aspect contributes 0. similarTo() keeps scores of 0.5 and more.
 */
export function similarity(space: LayoutShape, publication: LayoutShape): number {
  const area = Math.max(0, 1 - Math.abs(Math.log(publication.area_m2 / space.area_m2)) / Math.LN2)
  const aspect = space.aspect && publication.aspect ? Math.max(0, 1 - Math.abs(publication.aspect - space.aspect) / space.aspect) : 0
  const rooms = 1 / (1 + Math.abs(publication.rooms - space.rooms))
  return round(0.5 * area + 0.3 * aspect + 0.2 * rooms, 3)
}

/** JSON with sorted keys: the same document gives the same text, whatever order its keys came in. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (isObject(value)) {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

// ---- text ---------------------------------------------------------------------------------------------------

/** Code point ranges removed from text: C0 controls except tab and line breaks, DEL, zero-width and direction marks, BOM. */
const CONTROL: [number, number][] = [[0x00, 0x08], [0x0b, 0x0c], [0x0e, 0x1f], [0x7f, 0x7f], [0x200b, 0x200f], [0x2028, 0x202e], [0x2066, 0x2069], [0xfeff, 0xfeff]]

const stripControl = (text: string): string => {
  let out = ""
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (!CONTROL.some(([from, to]) => code >= from && code <= to)) out += ch
  }
  return out
}

/** One line: control and direction characters removed, whitespace runs collapsed, trimmed. */
export const cleanLine = (raw: string): string => stripControl(raw).replace(/\s+/g, " ").trim()

/** Several lines: as cleanLine within a line, at most one empty line in a row. */
export const cleanText = (raw: string): string =>
  stripControl(raw.replace(/\r\n?/g, "\n")).split("\n").map((line) => line.replace(/[^\S\n]+/g, " ").trim())
    .join("\n").replace(/\n{3,}/g, "\n\n").trim()

/** Length in characters as a person counts them (code points, not UTF-16 units). */
export const lengthOf = (text: string): number => [...text].length

/** What a title is searched and sorted by: lower case, ё as е, single spaces. */
export const searchKey = (text: string): string => cleanLine(text).toLowerCase().replace(/ё/g, "е")
