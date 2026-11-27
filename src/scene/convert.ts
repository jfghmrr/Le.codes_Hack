/** Conversions between CV proposals, stored scenes and the pre-v2 local data. */
import type { SceneDocument, SceneProposal } from "./types"

const pending = (): never => { throw new Error("not implemented") }

/**
 * Draft scene from a proposal: keeps every geometry_status and uncertainty, Russian names, existing physical objects,
 * footprints from dimensions. `needs_room` is true when the proposal has no floor polygon (L0) and the person must
 * enter the room size before confirming.
 */
export function proposalToDraft(proposal: SceneProposal, scan_id: string, room_name: string): { scene: SceneDocument; needs_room: boolean } { return pending() }
/** Uniform rescale around the origin (positions, polygon, openings, dimensions, heights); records the factor. */
export function rescale(scene: SceneDocument, factor: number, method: "user_reference" | "manual"): SceneDocument { return pending() }
/** The person accepted the scene: room and existing objects become user_confirmed. */
export function confirmScene(scene: SceneDocument): SceneDocument { return pending() }
/** Reads spaces saved by the pre-v2 prototype from localStorage (keys movelogic.prototype.*) as v2 scenes. */
export function legacyScenes(): { title: string; source: SceneDocument; variants: SceneDocument[] }[] { return pending() }
