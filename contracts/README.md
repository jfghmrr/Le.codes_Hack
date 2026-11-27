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
| `scene-document.schema.json` | app ↔ LeCodes server functions (stored scene and variants), app → Rust planner input source |
| `scan-status.schema.json` | Rust → app (`GET /api/v2/scans/{id}`) |

## API v2 (Rust)

All routes except `/health` and `/ready` require `Authorization: Bearer <token>`.

| Route | Behaviour |
|---|---|
| `POST /api/v2/scans` | multipart: part `capture` (JSON, first), then 1–8 parts `frame` with file name equal to `frame_id`, in `frames` order. JPEG, PNG or WebP, at most 12 MiB each and 64 MiB in total. Answers `202` with a `ScanStatus` (`queued`). A repeated `request_id` from the same owner returns the existing scan; a different payload under the same `request_id` is `409`. |
| `GET /api/v2/scans/{scan_id}` | `ScanStatus`. Another owner's scan is `404`. |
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
