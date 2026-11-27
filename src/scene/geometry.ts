/** Floor geometry in the contract frame (see types.ts). Pure functions, no SDK globals. */
import type { Dimensions, PointXZ, SceneObject, SceneRoom } from "./types"

const pending = (): never => { throw new Error("not implemented") }

export const DEFAULT_MARGIN_M = 0.025

/** Rectangular local footprint around the base centre. */
export function footprintFor(dimensions: Dimensions): PointXZ[] { return pending() }
/** Footprint corners in world coordinates (LeCodes yaw convention). */
export function worldFootprint(object: SceneObject): PointXZ[] { return pending() }
/** Signed shoelace area on (x, z); positive for valid contract polygons. */
export function polygonArea(points: PointXZ[]): number { return pending() }
/** Axis-aligned bounds of the floor polygon. */
export function roomBounds(room: SceneRoom): { min_x: number; min_z: number; width: number; depth: number } { return pending() }
export function isAxisAlignedRectangle(room: SceneRoom): boolean { return pending() }
/** Separating-axis test with a clearance margin; touching within the margin counts as overlap. */
export function overlaps(a: SceneObject, b: SceneObject, margin?: number): boolean { return pending() }
export function insideRoom(object: SceneObject, room: SceneRoom, margin?: number): boolean { return pending() }
/** True when `object` stays inside the room and clear of every other object (same object_id is ignored). */
export function fits(object: SceneObject, others: SceneObject[], room: SceneRoom, margin?: number): boolean { return pending() }
