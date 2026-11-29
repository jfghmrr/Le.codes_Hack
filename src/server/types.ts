export const MAX_AVATAR_BYTES = 4 * 1024 * 1024

/** DTOs of the LeCodes server functions (src/server/*.server.ts). JSON only, explicit nulls, no generics. */
import type { Opening, PointXZ, SceneDocument } from "../scene/types"

export type RoomType = "living" | "bedroom" | "kitchen" | "office" | "kids" | "other"

export type Me = { user_id: string; email: string | null; nickname: string; bio: string; avatar_url?: string | null; created_at: number }
export type ApiTokenGrant = { token: string; expires_at: number; api_base: string }

/** Compact plan for list previews: floor outline and object footprints in world coordinates. */
export type PlanPreview = {
  polygon: PointXZ[]
  room_height_m?: number
  openings?: Opening[]
  items: { x: number; y?: number; z: number; width_m: number; depth_m: number; height_m?: number; yaw_deg: number; category: string }[]
}

export type SpaceSummary = {
  space_id: string
  title: string
  area_m2: number | null
  rooms: number
  objects: number
  variants: number
  created_at: number
  updated_at: number
  preview: PlanPreview
}
export type SpacePage = { items: SpaceSummary[]; next: string | null }
export type SpaceQuery = { search: string | null; sort: "updated" | "title" | "area"; after: string | null }
export type CreateSpaceInput = { request_id: string; title: string; scene: SceneDocument; scan_id: string | null }
export type VariantSummary = { variant_id: string; title: string; revision: number; created_at: number; updated_at: number; scene: SceneDocument; capture_id?: string }
export type SaveVariantInput = { space_id: string; variant_id: string | null; expected_revision: number | null; title: string; scene: SceneDocument; capture_id?: string }
export type SpaceDetail = { space: SpaceSummary; source: SceneDocument; scan_id: string | null; variants: VariantSummary[] }
export type ScanDestination = { space_id: string; room_key: string | null; title: string }
export type RoomScan = { capture_id: string; room_key: string; title: string; created_at: number; preview: PlanPreview }
export type RoomScanDetail = RoomScan & { scene: SceneDocument }
export type AppendRoomScanInput = { target: ScanDestination; scan_id: string; title: string; scene: SceneDocument }

export type Author = { user_id: string; nickname: string; avatar_url?: string | null }
export type PublicationSummary = {
  publication_id: string
  title: string
  room_type: RoomType
  area_m2: number | null
  rooms: number
  author: Author
  likes: number
  favorites: number
  comments: number
  liked: boolean
  favorited: boolean
  own: boolean
  created_at: number
  cover_url: string | null
  preview: PlanPreview
}
export type PublicationPage = { items: PublicationSummary[]; next: string | null }
export type GalleryBounds = { min_area?: number; max_area?: number; rooms?: number }
export type PublicationQuery = { search: string | null; room_type: RoomType | null; sort: "new" | "popular"; favorites_only: boolean;
  author_id: string | null; after: string | null; bounds?: GalleryBounds }
export type PublishInput = { space_id: string; variant_id: string | null; title: string; description: string; room_type: RoomType }
export type CommentItem = { comment_id: string; author: Author; text: string; created_at: number; own: boolean; reply_to_id?: string }
export type PublicationDetail = { publication: PublicationSummary; description: string; scene: SceneDocument; comments: CommentItem[] }
export type Profile = Author & { bio: string; publications: number; likes_received: number; own: boolean }
