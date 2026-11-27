/** SVG pictures of the review — mask outlines over a photo and the 2D plan — and their hit tests. No text inside the
 *  SVG: labels are UI nodes placed over the picture, so they use the app's fonts on every host. */
import { worldFootprint } from "./scene/geometry"
import type { PointXZ, ProposalFrame, ProposalObservation, SceneDocument, SceneObject } from "./scene/types"
import { isUncertain } from "./review-copy"
import { color } from "./ui"

type Pair = [number, number]

export function pointInPolygon(x: number, y: number, polygon: Pair[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i], [xj, yj] = polygon[j]
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

// ---- Photo with mask outlines ---------------------------------------------------------------------------------

/** The outline of a detection: its mask polygon, else its bounding box (normalized image coordinates). */
const outline = (observation: ProposalObservation): Pair[] => {
  if (observation.mask) return observation.mask.points
  const [x0, y0, x1, y1] = observation.bbox
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
}
const areaOf = (observation: ProposalObservation) => observation.mask ? observation.mask.area_fraction
  : (observation.bbox[2] - observation.bbox[0]) * (observation.bbox[3] - observation.bbox[1])

/** The detection under a normalized point of the photo; the smallest one wins where outlines overlap. */
export function hitObservation(observations: ProposalObservation[], x: number, y: number): ProposalObservation | null {
  let best: ProposalObservation | null = null
  for (const observation of observations) {
    if (pointInPolygon(x, y, outline(observation)) && (!best || areaOf(observation) < areaOf(best))) best = observation
  }
  return best
}

/** selected: the object picked in the inspector; linked: belongs to an object of the draft; removed: its object was deleted. */
export type MaskState = "selected" | "linked" | "removed"

/** Outlines over one photo. The viewBox is the photo in pixels, so the picture can be stretched over the photo's box. */
export function photoOverlay(frame: ProposalFrame, items: { observation: ProposalObservation; state: MaskState }[]): SvgSource {
  const w = frame.width, h = frame.height, u = Math.max(w, h) / 360
  const n = (value: number) => value.toFixed(1)
  const order = { removed: 0, linked: 1, selected: 2 }
  const shapes = [...items].sort((a, b) => order[a.state] - order[b.state]).map(({ observation, state }) => {
    const points = outline(observation).map(([x, y]) => `${n(x * w)},${n(y * h)}`).join(" ")
    const dash = observation.mask ? "" : ` stroke-dasharray="${n(5 * u)} ${n(3.5 * u)}"`
    const shape = (attrs: string) => `<polygon points="${points}" stroke-linejoin="round" ${attrs}/>`
    if (state === "selected") {
      return shape(`fill="${color.accent}" fill-opacity="0.28" stroke="${color.surface}" stroke-width="${n(6 * u)}"`)
        + shape(`fill="none" stroke="${color.accent}" stroke-width="${n(3.2 * u)}"${dash}`)
    }
    if (state === "removed") {
      return shape(`fill="none" stroke="${color.surface}" stroke-opacity="0.7" stroke-width="${n(1.6 * u)}" stroke-dasharray="${n(3 * u)} ${n(3 * u)}"`)
    }
    return shape(`fill="none" stroke="${color.cameraBackground}" stroke-opacity="0.45" stroke-width="${n(4.5 * u)}"`)
      + shape(`fill="none" stroke="${color.surface}" stroke-width="${n(2.2 * u)}"${dash}`)
  })
  return SvgSource(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${shapes.join("")}</svg>`)
}

// ---- Plan ------------------------------------------------------------------------------------------------------

/** The part of the floor the plan shows, in metres; its aspect ratio is the aspect ratio of the plan's box. */
export type PlanView = { x: number; z: number; width: number; depth: number }

const PAD_M = 0.35
const MIN_ASPECT = 0.8, MAX_ASPECT = 1.9

export function planView(scene: SceneDocument): PlanView {
  const room = scene.rooms[0]
  const points: PointXZ[] = [...room.floor_polygon_xz, ...room.objects.flatMap(object => worldFootprint(object))]
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
  for (const p of points) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x)
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z)
  }
  if (!Number.isFinite(minX)) { minX = 0; minZ = 0; maxX = 4; maxZ = 4 }
  let width = Math.max(1, maxX - minX) + 2 * PAD_M, depth = Math.max(1, maxZ - minZ) + 2 * PAD_M
  let x = minX - PAD_M, z = minZ - PAD_M
  if (width / depth > MAX_ASPECT) { const grow = width / MAX_ASPECT - depth; z -= grow / 2; depth += grow }
  if (width / depth < MIN_ASPECT) { const grow = depth * MIN_ASPECT - width; x -= grow / 2; width += grow }
  return { x, z, width, depth }
}

/** Where a floor point sits in the plan's box, in percent of its width and height. */
export const planPercent = (view: PlanView, p: PointXZ) => ({ left: (p.x - view.x) / view.width * 100, top: (p.z - view.z) / view.depth * 100 })

/** The floor point under a point of the plan's box (fractions of its width and height). */
export const planPoint = (view: PlanView, fx: number, fy: number): PointXZ => ({ x: view.x + fx * view.width, z: view.z + fy * view.depth })

/** The object under a floor point; a near miss within 25 cm of a small object still picks it. */
export function hitPlan(scene: SceneDocument, p: PointXZ): string | null {
  let best: SceneObject | null = null, bestArea = Infinity
  let near: SceneObject | null = null, nearDistance = 0.25
  for (const object of scene.rooms[0].objects) {
    const area = object.dimensions.width_m * object.dimensions.depth_m
    if (pointInPolygon(p.x, p.z, worldFootprint(object).map(q => [q.x, q.z] as Pair))) {
      if (area < bestArea) { best = object; bestArea = area }
      continue
    }
    const distance = Math.hypot(p.x - object.position.x, p.z - object.position.z) - Math.min(object.dimensions.width_m, object.dimensions.depth_m) / 2
    if (distance < nearDistance) { near = object; nearDistance = distance }
  }
  return (best ?? near)?.object_id ?? null
}

/** Local → world on the floor, the contract's yaw convention (+90° maps local +X to world −Z). */
const toWorld = (object: SceneObject, x: number, z: number): PointXZ => {
  const yaw = object.yaw_deg * Math.PI / 180, c = Math.cos(yaw), s = Math.sin(yaw)
  return { x: object.position.x + x * c + z * s, z: object.position.z - x * s + z * c }
}

/** The plan in centimetres: room, a 1 m grid, walls (the chosen one highlighted), footprints with their front side.
 *  Selected = accent; estimates (prior / estimated / partial) = dashed warning outline; confirmed = solid neutral.
 *  `roomKnown` false (no floor found, size not entered yet): the outline is a placeholder and is drawn as one. */
export function planSvg(scene: SceneDocument, view: PlanView, selected: string | null, wall: number | null, roomKnown = true): SvgSource {
  const room = scene.rooms[0]
  const k = 100
  const X = (x: number) => ((x - view.x) * k).toFixed(1), Z = (z: number) => ((z - view.z) * k).toFixed(1)
  const w = (view.width * k).toFixed(1), d = (view.depth * k).toFixed(1)
  const parts: string[] = [`<rect x="0" y="0" width="${w}" height="${d}" fill="${color.sceneBackground}"/>`]
  if (roomKnown) parts.push(`<polygon points="${room.floor_polygon_xz.map(p => `${X(p.x)},${Z(p.z)}`).join(" ")}" fill="${color.surface}"/>`)
  for (let x = Math.ceil(view.x); x < view.x + view.width; x++) {
    parts.push(`<line x1="${X(x)}" y1="0" x2="${X(x)}" y2="${d}" stroke="${color.border}" stroke-width="1.5"/>`)
  }
  for (let z = Math.ceil(view.z); z < view.z + view.depth; z++) {
    parts.push(`<line x1="0" y1="${Z(z)}" x2="${w}" y2="${Z(z)}" stroke="${color.border}" stroke-width="1.5"/>`)
  }
  const polygon = room.floor_polygon_xz
  polygon.forEach((p, i) => {
    const q = polygon[(i + 1) % polygon.length]
    const chosen = roomKnown && i === wall
    const look = !roomKnown ? `stroke="${color.textSecondary}" stroke-width="3" stroke-dasharray="12 10"`
      : `stroke="${chosen ? color.accent : color.textPrimary}" stroke-width="${chosen ? 11 : 5}"`
    parts.push(`<line x1="${X(p.x)}" y1="${Z(p.z)}" x2="${X(q.x)}" y2="${Z(q.z)}" ${look} stroke-linecap="round"/>`)
  })
  const objects = [...room.objects].sort((a, b) => Number(a.object_id === selected) - Number(b.object_id === selected))
  for (const object of objects) {
    const isSelected = object.object_id === selected
    const uncertain = isUncertain(object.geometry_status)
    const stroke = isSelected ? color.accent : uncertain ? color.warning : color.textSecondary
    const fill = isSelected ? `fill="${color.accentSoft}"` : uncertain ? `fill="${color.warning}" fill-opacity="0.12"` : `fill="${color.surfaceSecondary}"`
    const dash = uncertain && !isSelected ? ` stroke-dasharray="10 7"` : ""
    const points = worldFootprint(object).map(p => `${X(p.x)},${Z(p.z)}`).join(" ")
    parts.push(`<polygon points="${points}" ${fill} stroke="${stroke}" stroke-width="${isSelected ? 5 : 3.5}" stroke-linejoin="round"${dash}/>`)
    const { width_m, depth_m } = object.dimensions
    const inset = Math.min(0.06, depth_m / 4)
    const a = toWorld(object, -width_m * 0.3, depth_m / 2 - inset), b = toWorld(object, width_m * 0.3, depth_m / 2 - inset)
    parts.push(`<line x1="${X(a.x)}" y1="${Z(a.z)}" x2="${X(b.x)}" y2="${Z(b.z)}" stroke="${stroke}" stroke-width="5" stroke-linecap="round"/>`)
    const spread = object.uncertainty?.position_m
    if (isSelected && spread && spread > 0.02) {
      parts.push(`<circle cx="${X(object.position.x)}" cy="${Z(object.position.z)}" r="${(spread * k).toFixed(1)}" fill="none" stroke="${color.accent}" stroke-width="2.5" stroke-dasharray="6 6"/>`)
    }
  }
  return SvgSource(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${d}" viewBox="0 0 ${w} ${d}" preserveAspectRatio="none">${parts.join("")}</svg>`)
}
