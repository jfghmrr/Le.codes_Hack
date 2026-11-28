/**
 * TypeScript mirror of contracts/*.schema.json (v2, plus the opt-in SceneProposal v3). Shared by the app and the
 * *.server.ts functions.
 * Conventions (contracts/README.md): metres, +Y up, floor Y = 0, origin at the room's inner corner,
 * yaw_deg in [0, 360) with +90° mapping local +X to world −Z (LeCodes Node.eulerAngles[1]),
 * width along local X, depth along local Z, the front faces local +Z.
 */

export type GeometryStatus = "unknown" | "prior" | "estimated" | "partial" | "measured" | "user_confirmed"
export type Category = "sofa" | "armchair" | "chair" | "table" | "desk" | "bed" | "wardrobe" | "dresser" | "nightstand" | "shelf" | "unknown"
export type DetectedCategory = "chair" | "sofa" | "bed" | "table"
export type PointXZ = { x: number; z: number }
export type Dimensions = { width_m: number; depth_m: number; height_m: number }
export type Uncertainty = { position_m?: number; width_m?: number; depth_m?: number; height_m?: number; yaw_deg?: number }

export type SceneObject = {
  object_id: string
  category: Category
  name: string
  position: { x: number; y: number; z: number }
  yaw_deg: number
  dimensions: Dimensions
  footprint_xz: PointXZ[]
  mobility: "movable" | "fixed" | "unknown"
  physical_kind: "existing" | "virtual"
  asset_id?: string
  observation_ids: string[]
  category_confidence?: number
  geometry_status: GeometryStatus
  geometry_reviewed?: true
  uncertainty?: Uncertainty
}

export type Opening = {
  opening_id: string
  wall_index: number
  kind: "door" | "window" | "passage"
  offset_m: number
  width_m: number
  height_m: number
  sill_m: number
  keep_clear_m?: number
}

export type SceneRoom = {
  room_id: string
  name: string
  height_m: number
  floor_polygon_xz: PointXZ[]
  geometry_status: GeometryStatus
  geometry_reviewed?: true
  openings: Opening[]
  objects: SceneObject[]
}

export type ScaleMethod = "monocular_metric_prior" | "user_reference" | "ar_session" | "manual" | "none"

export type SceneDocument = {
  schema_version: 2
  units: "m"
  coordinate_system: "right_handed_y_up"
  rooms: SceneRoom[]
  calibration: { scale_method: ScaleMethod; scale_factor?: number }
  reconstruction: { level: "L0" | "L1" | "L2" | "manual" | "demo"; scan_id?: string; frames_total?: number; frames_registered?: number }
}

// ---- SceneProposal (CV output, contracts/scene-proposal.schema.json and scene-proposal-v3.schema.json) --------
//
// One type for both versions. v2: `category` is a DetectedCategory and the v3 fields are absent. v3 (only when the
// app asked for it, see validate.ts EXTENDED_PROPOSALS_ENABLED): `category` is the canonical SceneDocument category,
// `v2_category` is the v2 label of the same item or null, `subtype` is an open-vocabulary refinement and objects may
// suggest a catalog `visual_model`.

export type ProposalVersion = 2 | 3

export type ProposalWarningCode = "no_objects" | "scale_unverified" | "intrinsics_assumed" | "frames_unregistered" | "floor_not_found"
  | "walls_not_found" | "room_partial" | "duplicate_frames" | "low_quality_frame" | "object_outside_room" | "object_from_prior"
  | "possible_duplicate"

export type ProposalFrame = {
  frame_id: string
  index: number
  width: number
  height: number
  intrinsics: { fx: number; fy: number; cx: number; cy: number; source: "exif" | "assumed" }
  quality: { sharpness: number; brightness: number; flags: ("blurry" | "dark" | "overexposed" | "duplicate" | "low_texture" | "no_floor")[] }
  floor: { status: "found" | "not_found"; inlier_ratio?: number; camera_height_m?: number; pitch_deg?: number; roll_deg?: number }
  pose: { status: "reference" | "registered" | "unregistered"; world_from_camera?: number[]; inliers?: number; inlier_ratio?: number;
    residual_m?: number; scale_to_reference?: number }
}

export type ProposalObservation = {
  observation_id: string
  frame_id: string
  category: Category
  v2_category?: DetectedCategory | null
  subtype?: string
  category_confidence: number
  bbox: [number, number, number, number]
  mask: { format: "polygon"; points: [number, number][]; area_fraction: number } | null
  depth_median_m?: number
  flags: ("touches_border" | "small" | "elevated" | "no_floor_contact" | "no_depth" | "unplaced")[]
  object_id: string | null
}

export type ProposalObject = {
  object_id: string
  category: Category
  v2_category?: DetectedCategory | null
  subtype?: string
  visual_model?: string
  position: { x: number; y: number; z: number }
  yaw_deg: number
  yaw_ambiguous: boolean
  dimensions: Dimensions
  geometry_status: "prior" | "estimated" | "partial"
  geometry_source: "monocular_depth" | "multi_view" | "category_prior"
  observation_ids: string[]
  category_confidence: number
  uncertainty: Required<Uncertainty>
  support: "floor" | "elevated" | "unknown"
  frames_seen: number
}

export type SceneProposal = {
  schema_version: ProposalVersion
  kind: "scene_proposal"
  level: "L0" | "L1" | "L2"
  quality: "complete" | "partial"
  pipeline: { version: string; device: string; models: { role: string; name: string; version: string; license: string }[]; timings_ms: Record<string, number> }
  frames: ProposalFrame[]
  observations: ProposalObservation[]
  room: {
    floor_polygon_xz: PointXZ[] | null
    height_m: number
    height_source: "ceiling_plane" | "room_hint" | "assumed"
    sides: { status: "observed" | "bounded" | "unknown"; support?: number }[]
    geometry_status: "unknown" | "estimated" | "partial"
    uncertainty_m?: number
  }
  objects: ProposalObject[]
  calibration: { scale_method: "monocular_metric_prior" | "user_reference" | "ar_session" | "none"; scale_factor?: number;
    intrinsics_source: "exif" | "assumed" | "mixed"; reference_frame_id: string | null }
  warnings: { code: ProposalWarningCode; frame_id?: string; object_id?: string }[]
}

// ---- Scan API (contracts/scan-capture + scan-status) ---------------------------------------------------------

export type CaptureFrame = { frame_id: string; order: number; source: "camera" | "gallery" | "ar"; byte_size: number }
export type ScanCapture = { schema_version: 2; request_id: string; frames: CaptureFrame[]; room_hint?: { width_m?: number; depth_m?: number; height_m?: number } }
export type ScanState = "queued" | "running" | "ready" | "failed" | "cancelled"
export type ScanStage = "decode" | "segmentation" | "depth" | "geometry" | "registration" | "fusion"
export type ScanStatus = {
  schema_version: 2
  scan_id: string
  state: ScanState
  stage: ScanStage | null
  frames_total: number
  queue_position?: number
  created_at: string
  updated_at: string
  poll_after_ms: number
  error: { code: string; retryable: boolean; message?: string } | null
  result: SceneProposal | null
  previews: { frame_id: string; url: string; expires_at: string }[]
}

// ---- Planner API (backend/src/planner.rs bodies, served at /api/v2/planner/*) ---------------------------------

export type Pose = { x: number; z: number; yaw_deg: number }
export type PlannerRect = { pose: Pose; width_m: number; depth_m: number }
export type PlanStatus = "found" | "invalid_goal" | "insufficient_data" | "search_budget_exhausted" | "no_path_in_model"
export type PlanStep = { object_id: string; waypoints: Pose[] }
export type PlanResult = { status: PlanStatus; ordered_steps: PlanStep[]; expanded: number }
