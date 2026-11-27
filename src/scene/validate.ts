/** Domain validation shared by the app and the server functions (beyond JSON Schema: finite numbers, ids, geometry). */
import type { SceneDocument, SceneProposal } from "./types"

const pending = (): never => { throw new Error("not implemented") }

export type Validated<T> = { ok: true; value: T } | { ok: false; errors: string[] }

/** Full check of a stored scene: schema rules, unique ids, positive-area polygon, opening on an existing wall, objects inside. */
export function validateSceneDocument(value: unknown): Validated<SceneDocument> { return pending() }
/** Client-side check of a proposal from the Rust API before it is shown (defence in depth; Rust validated it already). */
export function validateProposal(value: unknown): Validated<SceneProposal> { return pending() }
