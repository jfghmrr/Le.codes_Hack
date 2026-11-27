/** Publish-to-gallery screen: preview of the sanitized snapshot, title, room type, explicit confirmation. */
import type { SceneDocument } from "./scene/types"

const pending = (): never => { throw new Error("not implemented") }

export type PublishScreenInput = { space_id: string; variant_id: string | null; scene: SceneDocument; title: string }
export function publishScreen(input: PublishScreenInput): ReturnType<typeof UIScreen> { return pending() }
