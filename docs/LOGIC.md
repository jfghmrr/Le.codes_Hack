# MoveLogic logic, rules and invariants

Companion to [ARCHITECTURE.md](ARCHITECTURE.md). Data shapes and conventions are defined in [contracts/README.md](../contracts/README.md).

## Main scenario

Welcome → guest or sign-in → My spaces → new scan → 1–8 photos → upload → processing with real stages → review of the proposal → confirm → space with an immutable source scene → editor → move/rotate/add/remove → collision check → "Как переставить" → Rust route → step-by-step playback → save as a variant → compare with the source → optional publication.

The Home tab also opens the assistant and the new-space chooser. A new space can begin with the camera, a photo picker, or manually entered dimensions. The manual path writes an empty rectangular room with `reconstruction.level = manual`, with no scan ID or photos. The private profile opens favorites and own publications as separate screens.

## Scan lifecycle

The capture screen preserves selected photos and entered dimensions when information rows are collapsed or when a photo preview is opened. Non-empty dimensions are validated and included in the upload even when the size row is collapsed.

1. The app uploads `capture` JSON and frames to `POST /api/v2/scans` with a bearer token. Limits: 1–8 frames, 12 MiB each, 64 MiB in total, JPEG/PNG/WebP by magic bytes.
2. The Rust API stores originals privately, makes previews, creates a `queued` job. A repeated `request_id` returns the same job; a different payload under it is a conflict.
3. A worker task claims the job, calls the CV worker, polls its stage (`decode → segmentation → depth → geometry → registration → fusion`), validates the SceneProposal and stores it (`ready`) or fails with a code. Only transient errors are retried, at most three attempts.
4. Originals are deleted when the job ends. Previews and the result expire after 7 days. Leaving the screen does not cancel the job; the app can resume waiting.
5. A project keeps the initial scene and each confirmed additional capture as immutable snapshots. A new room gets a new key. Rescanning keeps the room key and saves another snapshot. A variant refers to the snapshot it was edited from.

## CV pipeline rules

- Detected categories: chair, sofa (COCO couch), bed, table (COCO dining table). Other furniture is added by the person; the detector is not used for doors or windows.
- Extended categories in the response: only SceneProposal v3, which a client must ask for (`?proposal_version=3`) and the API asks of the worker only with `MOVELOGIC_CV_PROPOSAL_VERSION=3`. Every v3 item carries its canonical category and its v2 label (`v2_category`, null when v2 has none). Everyone else gets the v2 down-conversion: items without a v2 label and everything pointing at them are dropped, kept items keep exactly their v2 label, `frames_seen` is recounted when observations were dropped, and `no_objects` is added when nothing is left. An item is never relabelled with another category. Rules and deploy order: contracts/README.md, Extended categories.
- Extended categories (`movelogic_cv/categories.py`, stage E) are off by default (`MOVELOGIC_EXTENDED_CATEGORIES=0`) and never enter the v2 response. A detector label maps to a SceneDocument canonical category, a semantic subtype and a suggested catalog asset. A class lands on a v2 category only as a subtype of that same category (coffee_table → table), and a class without a SceneDocument category becomes canonical `unknown` with a subtype (television, refrigerator, stool, ottoman, cupboard), which the editor draws as a generic box. An extended detection that overlaps a v2 instance (mask IoU ≥ 0.6) is not a new object. If its rule allows it, it refines that instance instead (armchair over chair/sofa, desk/coffee/dining table over table); the v2 instance itself is not changed. Cabinet, bookcase, dresser, wardrobe and nightstand are not emitted: they failed the val rule or have no evaluation data. Classification scores are not evidence of geometric accuracy, and extended sizes from `EXTENDED_PRIORS` are typical values (`prior`/`partial`).
- RF-DETR uses a score threshold of 0.35 (`MOVELOGIC_SEG_THRESHOLD`; the model with `MOVELOGIC_SEG_MODEL`, default Seg Nano). Without `MOVELOGIC_SEG_THRESHOLD` each model uses its registry threshold, chosen on the COCO indoor-4 val split: Nano 0.35, Small 0.36, Medium 0.35, Large 0.33. Detections whose masks overlap at mask IoU ≥ 0.6 are one object, whatever their classes, and the higher score wins; stage C measured that switching this off adds same-class duplicates (9 → 48 false positives on val) and that 0.5 or 0.8 is no clear gain, so it stays at 0.6. Inference is fp32; on CUDA the matmuls run in TF32 because importing rfdetr sets float32 matmul precision "high". Detector classes map to categories by the class name the model reports, never by index. Inference runs where `MOVELOGIC_DEVICE` says (`cpu` default, `cuda`, `auto`); an explicit `cuda` without a GPU fails model loading instead of silently running on CPU, and `pipeline.device` reports the actual device (for example `cuda:NVIDIA GeForce RTX 4090`). Review flags low category confidence separately from uncertain dimensions, and changing the label manually clears its previous model score. Frame guidance uses the worker's actual darkness, sharpness, exposure, repetition and registration flags.
- Depth is a model estimate in metres (planar Z). It is never labelled as a measurement. `calibration.scale_method` stays `monocular_metric_prior` until the person enters a known length (`user_reference`). Typed room lengths count only for an axis whose two opposite walls were observed; lengths are assigned to such axes one-to-one (most pairs, then consistent ratios, then the ratio closest to 1), and a length without an observed axis is ignored.
- Decoding: EXIF orientation first, then intrinsics on the oriented image; at most 50 Mpx (checked from the header); the analysis image keeps the aspect ratio with the longest side ≤ 1280 px and the shorter side ≥ 64 px; 16-bit grayscale is scaled to 8 bits, not clipped.
- Floor: the lowest well-supported horizontal plane below the camera (normals within 60° of the camera's up axis, table tops rejected by height). No floor → the photo cannot place objects.
- Walls: dominant horizontal-normal directions folded to 90°; per direction the outermost tall plane in front of the camera. A side nobody saw is `bounded` by cameras and furniture, not invented. With several photos the room's wall direction is the support-weighted mean over the registered photos, and each photo's wall votes with the median of its points projected on that direction, weighted by its point count over the squared distance from that photo's camera.
- Objects: robust extents of the visible surface. A hidden extent is completed from the category size prior only when the camera could not see over the object; such objects are `partial`. Without enough depth points the object is placed from its floor contact with typical size (`prior`).
- Registration: photos are related by rotation about the vertical, floor translation and scale; accepted with ≥ 15 inliers, ≥ 20 % inlier ratio, ≥ 0.25 m spread and < 0.2 m residual. The rotation of a pair is the 3D-3D fit blended with the essential-matrix yaw (image geometry, independent of the depth model's smooth errors) by inverse variance, unless they disagree by more than 25°; scale and translation are then refitted. Turning on the spot registers with zero translation. Unregistered photos keep their observations but do not move objects.
- Fusion: one observation per photo per object; chair and sofa labels may merge (armchairs); observed extents are lower bounds across photos. After fusion a sofa or table has width ≥ depth and a bed depth ≥ width when the footprint is at least 1.15:1 (the labels and yaw turn, the footprint does not; yaw is then marked ambiguous).
- Walls constrain furniture: a fused footprint that crosses an observed wall by at most 0.35 m is moved back inside; a larger crossing is left as it is and is reported (`object_outside_room` when the centre is outside).
- Uncertainty: `uncertainty.position_m` is the uncertainty of the world position, i.e. measured from the room's inner corner. It combines the object's own term with the room-frame term `0.1 + 0.08 · longest side` (the room's `uncertainty_m`) in quadrature; sizes and yaw keep their own terms. Calibrated on synthetic rooms only (85–96 % of errors inside the declared values).
- Levels: L0 detections only, L1 one photo with geometry, L2 two or more registered photos.
- Byte-identical frames share segmentation and depth inference within a job. Each frame keeps its own ID, quality flags and overlays. Duplicate frames remain excluded from registration.

## Geometry status and planning

`unknown`, `prior`, `estimated`, `partial` are drafts; `measured` (sensor) and `user_confirmed` (the person) are usable by the physical planner. Confirming the review marks the room and existing objects `user_confirmed`. Virtual (catalog) objects are excluded from physical moves. Planner statuses are distinct: `search_budget_exhausted` is a time limit, not proof that a move is impossible.

Before playback, the client independently checks the swept rectangles against walls and the current pose of each obstacle, following the order of the plan, including temporary parking. The check uses a conservative clearance margin between samples and has a bounded sample count. A failed verification suppresses playback.

Sequence searches pass the remaining phase deadline to child moves. Failed endpoint placements show the blocking wall or object when the client can reproduce the collision. For a single-object failed route, the editor can mark the blocked straight-line attempt. A budget failure does not identify the layout as impossible.

Comparison estimates the largest connected area for a 60 cm circular passage probe. A 10 cm grid grows coarser for large rooms to bound work. Cells must be inside the floor and at least 30 cm from walls and furniture. Four-neighbour connectivity avoids linking diagonal cells by a corner. The view also counts intersecting furniture pairs and blocked door or passage clearance zones when those zones were marked. These are layout metrics, not a claim about total free floor area or verified accessibility.

The assistant opens the room center, moves an existing table toward a known window, improves approach to a marked passage or window, and seeks a different wall for a sofa. The person can name furniture to leave in place or select it before searching. A follow-up request skips previously shown candidates for the same goal. Candidates use confirmed dimensions and require a route accepted by Rust and the playback validator. The result includes a before/after connected-area estimate. The user compares the plans and explicitly applies a proposal. The editor keeps undo and reuses the verified route until the next edit.

## Identity, ownership and tokens

- Guests have a platform session; signing in moves the session's spaces to the account.
- The Rust API trusts only `mlt1` tokens signed with `MOVELOGIC_API_SECRET` (15 minutes). A resource belongs to the token's `uid` when present, otherwise to its `sid`; foreign resources answer 404.
- Preview images use signed URLs (one hour) because image views cannot send headers.

## Privacy

Photos go only to the MoveLogic server, are processed, and the originals are deleted. Logs carry no image data, tokens or EXIF. The public gallery receives a sanitized copy of a scene (no scan ids, observation ids, confidences or uncertainty) and only after an explicit publish action.

The optional hosted model receives only the typed search phrase. It classifies goals that the built-in rules did not recognise. It receives no scene, account profile or capture.

## Error handling

Every API error is `{"error": {"code", "retryable", "message"}}`. The app maps codes to Russian text and retries only on a user action. Worker overload is `429` and retried by the Rust job loop, not by the person.
