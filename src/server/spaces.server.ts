/** Private spaces: the immutable source scene of a scan and its saved variants. Owner = account, else guest session. */
import type { CreateSpaceInput, SaveVariantInput, SpaceDetail, SpacePage, SpaceQuery, SpaceSummary, VariantSummary } from "./types"

const pending = (): never => { throw new Error("not implemented") }

/** Idempotent per owner + request_id. The scene is validated (src/scene/validate.ts) and stored as the immutable source. */
export async function createSpace(input: CreateSpaceInput): Promise<SpaceSummary> { return pending() }
export async function listSpaces(query: SpaceQuery): Promise<SpacePage> { return pending() }
export async function getSpace(space_id: string): Promise<SpaceDetail> { return pending() }
export async function renameSpace(space_id: string, title: string): Promise<SpaceSummary> { return pending() }
export async function deleteSpace(space_id: string): Promise<void> { pending() }
/** New variant when variant_id is null; otherwise optimistic update: a stale expected_revision is ApiError 409. */
export async function saveVariant(input: SaveVariantInput): Promise<VariantSummary> { return pending() }
export async function deleteVariant(variant_id: string): Promise<void> { pending() }
