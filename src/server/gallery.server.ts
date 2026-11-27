/** Public gallery: sanitized snapshots only (no photos, EXIF, scan ids or observation ids). */
import type { CommentItem, Profile, PublicationDetail, PublicationPage, PublicationQuery, PublicationSummary, PublishInput } from "./types"

const pending = (): never => { throw new Error("not implemented") }

/** Signed-in only. Copies a sanitized scene of the space (or of one variant) after the person confirmed the preview. */
export async function publish(input: PublishInput): Promise<PublicationSummary> { return pending() }
export async function unpublish(publication_id: string): Promise<void> { pending() }
export async function listPublications(query: PublicationQuery): Promise<PublicationPage> { return pending() }
export async function getPublication(publication_id: string): Promise<PublicationDetail> { return pending() }
export async function toggleLike(publication_id: string): Promise<{ liked: boolean; likes: number }> { return pending() }
export async function toggleFavorite(publication_id: string): Promise<{ favorited: boolean; favorites: number }> { return pending() }
export async function addComment(publication_id: string, text: string): Promise<CommentItem> { return pending() }
export async function deleteComment(comment_id: string): Promise<void> { pending() }
export async function report(publication_id: string, reason: string): Promise<void> { pending() }
/** Publications whose confirmed layout resembles the space: area, aspect ratio and room count, transparent scoring. */
export async function similarTo(space_id: string): Promise<PublicationSummary[]> { return pending() }
/** Public profile; null user_id = own profile (signed-in only). Never exposes the email. */
export async function getProfile(user_id: string | null): Promise<Profile> { return pending() }
export async function updateProfile(input: { nickname: string; bio: string }): Promise<Profile> { return pending() }
