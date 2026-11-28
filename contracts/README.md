# MoveLogic contracts v2

Single source of truth for data crossing a language boundary: LeCodes app (TypeScript), LeCodes server functions (TypeScript), Rust API, Python CV worker. JSON Schema files use draft 2020-12. Schemas check shape; each runtime also runs a domain validator (finite numbers, ranges, unique IDs, references, polygon validity). `fixtures/` holds golden documents that every implementation must accept (`*.valid.json`) or reject (`*.invalid.*.json`).

v1 drafts in `prep/contracts/` are kept as Phase 0 history. v2 replaces them.

## Conventions

- Units: metres, degrees, milliseconds.
- World frame: right-handed, `+Y` up, floor at `Y = 0`, `X/Z` on the floor. Origin is the inner corner of the room's bounding rectangle (minimum `x` and `z`). In a top-view plan `+X` points right and `+Z` points down the screen.
- Polygons: arrays of `{x, z}` without a repeated closing vertex, no self-intersections, positive shoelace area computed on `(x, z)`. A rectangle `W × D` is `(0,0) (W,0) (W,D) (0,D)`.
- Object pose: `position` is the centre of the footprint at its base. `yaw_deg` is in `[0, 360)`, a right-handed rotation about `+Y` that maps local `+X` to world `−Z` at `+90°`, the same as LeCodes `Node.eulerAngles[1]`. Local frame: width along local `+X`, depth along local `+Z`, the front (seat, foot of the bed) faces local `+Z`.
- `footprint_xz` is convex, in local coordinates around the base centre. It is the physical outline used by collision checks; a visual asset never changes it.
- Camera frame inside proposals: OpenCV (`x` right, `y` down, `z` forward). `world_from_camera` is a row-major 4×4 matrix taking camera coordinates to world coordinates.
- Image coordinates: normalized `[0, 1]` on the EXIF-oriented image, `(0, 0)` top-left.
- IDs match `^[A-Za-z0-9_-]{1,64}$`. Frame IDs match `^f[0-9]{1,2}$`.

## Geometry status

| Value | Meaning | Usable by the physical planner |
|---|---|---|
| `unknown` | no data | no |
| `prior` | category default size, not observed | no |
| `estimated` | computed from images, unverified | no |
| `partial` | computed from partial visibility, some extents from a prior | no |
| `measured` | from a metric sensor (AR planes) | yes |
| `user_confirmed` | confirmed or edited by the person | yes |

A detector score (`category_confidence`) is not a probability of correct geometry. Geometry uncertainty is reported separately in `uncertainty`.

## Scale

`calibration.scale_method`:

- `monocular_metric_prior` — scale comes from the metric depth model's training prior. Expect errors of tens of percent on an unknown camera.
- `user_reference` — a length measured by the person (room width or an object size) rescales the scene.
- `ar_session` — metric scale from AR world tracking.
- `none` — no scale; the scene is a sketch.

## Documents

| Schema | Producer → consumer |
|---|---|
| `scan-capture.schema.json` | app → Rust (`capture` part of `POST /api/v2/scans`) |
| `scene-proposal.schema.json` | Python → Rust → app (`result` of a ready scan) |
| `scene-proposal-v3.schema.json` | the same, opt-in: extended furniture categories (see [Extended categories](#extended-categories-sceneproposal-v3)) |
| `scene-document.schema.json` | app ↔ LeCodes server functions (stored scene and variants), app → Rust planner input source |
| `scan-status.schema.json` | Rust → app (`GET /api/v2/scans/{id}`) |

### Scene review evidence

Private v2 scene documents may store optional `geometry_reviewed: true` on a room or on a real object with `geometry_status: "user_confirmed"`. It records explicit review of the room contour or the object's initial pose and dimensions. Historical photos may contain `user_confirmed` from saving alone. They still open, but the new client requires the marker before treating their geometry as reviewed for a route. Manual, demo and sensor-measured scenes retain their preceding behaviour. Model uncertainty remains separate, and rescaling invalidates an existing explicit review.

Scan responses and Rust planner requests remain unchanged. Private LeCodes `getSpace` and `getRoomScan` responses return the marker only when the client opts in. The default responses and gallery payloads keep the original field set. An older client can still save without the marker. Keep the updated server during a client rollback so already stored review markers stay readable.

## API v2 (Rust)

All routes except `/health` and `/ready` require `Authorization: Bearer <token>`.

| Route | Behaviour |
|---|---|
| `POST /api/v2/scans` | multipart: part `capture` (JSON, first), then 1–8 parts `frame` with file name equal to `frame_id`, in `frames` order. JPEG, PNG or WebP, at most 12 MiB each and 64 MiB in total. Answers `202` with a `ScanStatus` (`queued`). A repeated `request_id` from the same owner returns the existing scan; a different payload under the same `request_id` is `409`. |
| `GET /api/v2/scans/{scan_id}` | `ScanStatus`. Another owner's scan is `404`. `?proposal_version=3` asks for SceneProposal v3 (also accepted by `POST /api/v2/scans` and `.../cancel`). |
| `POST /api/v2/scans/{scan_id}/cancel` | Queued: cancelled. Running: the result is discarded when the worker finishes. |
| `DELETE /api/v2/scans/{scan_id}` | Deletes frames, previews and the result. `204`. |
| `POST /api/v2/scans/claim` | Token with `uid`: scans of the same `sid` without a `uid` get this `uid`. Answers `{"claimed": n}`. |
| `GET /api/v2/scans/{scan_id}/frames/{frame_id}/preview?exp=&sig=` | Private JPEG preview (longest side ≤ 1280 px, no EXIF). Signed URL from `ScanStatus`, valid for one hour, no bearer token (image views cannot send headers). |
| `POST /api/v2/planner/plan` | One object, one goal. |
| `POST /api/v2/planner/sequence` | Up to four goals, ordered search. |

Scan states: `queued`, `running`, `ready`, `failed`, `cancelled`. Stages while running: `decode`, `segmentation`, `depth`, `geometry`, `registration`, `fusion`. A degraded but usable result is `ready` with `result.quality = "partial"` and warnings.

Errors: `{"error": {"code": "...", "retryable": bool, "message": "..."}}`. Codes: `INVALID_INPUT`, `UNSUPPORTED_MEDIA`, `PAYLOAD_TOO_LARGE`, `PHOTO_LIMIT`, `UNAUTHENTICATED`, `NOT_FOUND`, `CONFLICT`, `RATE_LIMIT`, `RECOGNITION_UNAVAILABLE`, `TIMEOUT`, `INTERNAL`. `message` is for logs; the app maps `code` to Russian copy.

## API token

LeCodes owns identity (guest sessions and accounts). The server function `apiToken()` mints a short-lived token for the Rust API:

```
mlt1.<payload>.<signature>
payload   = base64url(JSON {"v":1,"aud":"movelogic-api","sid":"<session id>","uid":"<user id>"|null,"iat":<unix s>,"exp":<unix s>})
signature = base64url(HMAC-SHA256(MOVELOGIC_API_SECRET, "mlt1." + payload))
```

Lifetime 15 minutes; the app refreshes it one minute before expiry. Rust rejects a bad signature, a wrong `aud`, `exp` in the past or `iat` more than 60 s in the future. A resource belongs to its creator's `uid` when present, otherwise to `sid`. A request may access it when `uid` matches, or `sid` matches and the resource has no `uid`. After sign-in the app calls `claim` so guest scans move to the account.

## Extended categories (SceneProposal v3)

SceneProposal v2 knows four detected categories (`chair`, `sofa`, `bed`, `table`) and its validators reject anything else, so a new class must never reach a client that did not ask for it. v3 (`scene-proposal-v3.schema.json`, fixture `fixtures/scene-proposal-v3.valid.json`) is v2 with these changes and no others:

| Field | On | Meaning |
|---|---|---|
| `schema_version` | proposal | `3` |
| `category` | observation, object | canonical category, the SceneDocument enum: `sofa`, `armchair`, `chair`, `table`, `desk`, `bed`, `wardrobe`, `dresser`, `nightstand`, `shelf`, `unknown`. `unknown` is a geometric obstacle whose class is not a SceneDocument category (a television, a refrigerator, an unrecognised item); it has a box and estimated dimensions like any other object |
| `v2_category` | observation, object | required, nullable: the v2 category the v2 detector gave the same item, `null` when v2 has no class for it |
| `subtype` | observation, object | optional, open vocabulary `^[a-z][a-z0-9_]{0,31}$`, for example `coffee_table`, `cabinet`, `bookshelf`, `television`, `refrigerator`, `other_furniture`, `obstacle`. A client names an unknown subtype by its category |
| `visual_model` | object | optional id: a suggested editor asset (`src/catalog.ts` `asset_id`) of the same category. Visual only, it never changes `dimensions` or the footprint |

Rule beyond the schema shape (also stated in the schema with `if`/`then`): a canonical v2 category keeps its own v2 label or none (`table` → `table` or `null`, never `chair`). Other categories may carry the v2 label of the same instance: an armchair that v2 saw as a chair or sofa, a desk seen as a table, a stool seen as a chair. Nothing in a proposal is measured or confirmed; geometry statuses stay `prior`, `estimated` or `partial`, and a detector score says nothing about geometry.

### Negotiation

- App → Rust: `?proposal_version=N` on `GET /api/v2/scans/{id}`, `POST /api/v2/scans` and `POST /api/v2/scans/{id}/cancel`. Absent or `2`: v2. `3` or higher: v3 (the highest version the server has, up to the request). Anything other than an integer of up to four digits ≥ 2 is `400 INVALID_INPUT`. A query parameter was chosen over a request header because a new header would also have to be allowed by the API's CORS configuration (a browser preflight to an older API would fail), while an API that predates v3 has no extractor for the parameter, ignores it and answers v2. The answer's `result.schema_version` says which version came back; a client that asked for v3 accepts v2 too.
- Rust → worker: header `X-MoveLogic-Proposal-Version: 3`, sent only when `MOVELOGIC_CV_PROPOSAL_VERSION=3` (default `2`: the worker is asked exactly as before). The worker may answer v3 only when asked; Rust fails a job whose worker answered v3 unasked (`INTERNAL`, "schema_version 3 was not asked for"), so with the default every stored result is v2.
- Rust stores what the worker answered (v2 or v3), after checking both the proposal and its v2 down-conversion. The down-conversion therefore cannot fail when a result is read.

### Down-conversion v3 → v2

One implementation in production: `backend/src/schema/proposal.rs` (`downgrade`, `serve`), run when a stored v3 result is read by a client that did not ask for v3. `ai-engine/movelogic_cv/contract.py` (`to_v2`, `for_version`) is the same algorithm for the worker and tests. The golden v3 fixture down-converts to exactly `fixtures/scene-proposal.valid.json` in both, and both run the shared cases of `fixtures/scene-proposal-v3.downgrade-cases.json` (patches of the v3 fixture with the expected v2 quality, objects, observations and warnings).

1. Objects with `v2_category: null` are dropped.
2. Observations are kept when they have a v2 label and do not belong to a dropped object.
3. A kept object lists only its kept observations and is dropped when none is left; `frames_seen` becomes the number of distinct frames of the kept observations when its list changed.
4. Warnings that point to a dropped object are removed. If the projection hides an object or an unassigned extended-only detection, the v2 result has `quality: partial`. It also includes the existing unscoped `room_partial` warning when the warning list has room. Add `no_objects` as before when no object remains and the warning fits (64 warnings maximum). Older clients can read both fields and still display the partial state if the list is full.
5. Each kept item takes its v2 label as `category` and loses `v2_category`, `subtype` and `visual_model`. Frames, room dimensions, calibration, pipeline and `level` are unchanged. A direct v2 run may never observe extended-only detections. Its geometry must still match the projection on equivalent inputs; coverage metadata can differ.

An item is never relabelled with another category: it keeps the label v2 gave it, or it is dropped.

### App

`src/scene/validate.ts` `EXTENDED_PROPOSALS_ENABLED` is `false` in the shipped app: it sends no `proposal_version` and rejects v3. With the flag on, `src/api/rust.ts` adds `?proposal_version=3`, the validators accept v2 and v3, and `proposalToDraft` keeps the canonical category, names an object by its subtype when the app knows it (else by its category), records a `visual_model` as `asset_id` only when it is a catalog asset of the same category, and maps `unknown` to mobility `unknown`, `physical_kind: "existing"`, with the proposal's `geometry_status` and uncertainty unchanged. A category string the app does not know becomes `unknown` and never stops the conversion. The current editor draws objects by category; `asset_id` on an existing object is stored but not drawn.

### Deploy order and rollback

1. Deploy the Rust API with v3 support; keep `MOVELOGIC_CV_PROPOSAL_VERSION=2`. Nothing changes for any client.
2. Deploy the worker that can build v3. It must answer v2 unless the request carries the header (`contract.for_version(proposal, contract.requested_version(header))`); the worker on this branch does this (`movelogic_cv/api.py`), and it builds v3 only when `MOVELOGIC_EXTENDED_CATEGORIES=1` as well; real worker answers in both versions are in `fixtures/worker/` (checked by Python, Rust and TypeScript).
3. With the owner's permission, set `MOVELOGIC_CV_PROPOSAL_VERSION=3`. v2 clients still get v2 (down-converted by Rust), with the partial-coverage warning where applicable.
4. Release the app with `EXTENDED_PROPOSALS_ENABLED = true`, after checking it against the deployed API.

Rollback: release the app with the flag off (it asks for v2 again; an app build with the flag on keeps working, because the API still serves v3 to it), then `MOVELOGIC_CV_PROPOSAL_VERSION=2` (new results are v2 again). Rolling the Rust binary back to a version without v3 support is safe only when no stored result is v3, because an old binary serves stored results unchanged: check `SELECT count(*) FROM scan_jobs WHERE result->>'schema_version' = '3';` (results expire with their scan after 7 days). Stored SceneDocuments are not affected: they stay SceneDocument v2, whose category enum already has every canonical category.
