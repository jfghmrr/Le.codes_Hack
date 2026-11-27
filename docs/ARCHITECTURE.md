# MoveLogic architecture

Status as of 2026-11-27. Parts marked *in progress* exist as interfaces or branches but are not merged and verified yet. See [LOGIC.md](LOGIC.md) for rules and workflows, [CHANGES.md](CHANGES.md) for history, [contracts/README.md](../contracts/README.md) for the data contracts.

## Components

```
LeCodes app (TypeScript, LeCodes SDK)            LeCodes platform backend (per project, managed by le.codes)
  screens, 3D editor, camera/AR, plan playback  ─ RPC ─►  *.server.ts functions, platform DB (marcidb), sign-in
        │                                                   accounts, guest sessions, spaces, variants, gallery
        │ HTTPS + Bearer token minted by apiToken()          mints mlt1 tokens (HMAC, env MOVELOGIC_API_SECRET)
        ▼
Rust API (Axum, Tokio, SQLx)  ── internal HTTP + worker key ──►  Python CV worker (FastAPI, PyTorch, OpenCV)
  scan jobs (PostgreSQL), private frame files,                    RF-DETR Seg Nano masks, Depth Anything V2
  signed preview URLs, route planner                              metric indoor depth, floor/walls, registration, fusion
```

| Component | Location | Responsibility | State |
|---|---|---|---|
| App | `main.ts`, `src/**` | UI, capture, review, 3D/2D editor, local transforms and collision preview, plan playback, calls to both backends | v1 prototype in place; v2 screens *in progress* |
| LeCodes backend | `src/server/*.server.ts`, `src/server/db.ts` | identity (guest session, email code, password), spaces with immutable source scene, variants with revisions, gallery, profiles, API tokens | signatures fixed; implementation *in progress* |
| Shared scene core | `src/scene/*` | v2 types, domain validation, footprint geometry and SAT, proposal → scene conversion, demo scene | types fixed; implementation *in progress* |
| Rust API | `backend/` | auth by token, scan upload/validation, durable jobs, previews, retention, proposal validation, planner | v1 planner verified; v2 *in progress* |
| CV worker | `ai-engine/movelogic_cv/` | decode + EXIF intrinsics, quality flags, masks, depth, per-photo geometry, multi-photo registration and fusion, SceneProposal | implemented, synthetic tests pass, real-photo check pending model download |
| Contracts | `contracts/` | JSON Schemas, conventions, golden fixtures shared by TS, Rust and Python | v2 committed |

## Decisions

- **Identity and user data live on the LeCodes platform.** The platform provides guest sessions, email codes sent by its own mailer, password sign-in, a per-project database and server functions. This removes SMTP and password storage from our server and makes the product depend on LeCodes for more than UI. Yandex ID would need OAuth credentials that are not available; it is not shown.
- **Photos never pass through LeCodes.** Server functions cannot read uploaded file bytes, and LeCodes stored-file URLs are public. The app uploads photos straight to the Rust API over HTTPS with a short-lived token from `apiToken()`.
- **Rust owns scan jobs, Python owns pixels.** Jobs are durable in PostgreSQL (claim with `FOR UPDATE SKIP LOCKED`, leases, bounded retries) so a restart does not lose a scan. The worker is internal, authenticated by a shared key, and processes one job at a time.
- **CV without sensors.** The SDK camera returns only a JPEG (no intrinsics, pose or depth). Intrinsics come from EXIF `FocalLengthIn35mmFilm` or an assumed 26 mm equivalent; scale comes from a metric depth model and is reported as unverified until the person gives one real length. ARScene (planes, hit tests, `captureFrame`) is a later option that needs a device test.
- **One coordinate convention everywhere** (contracts/README.md), with golden fixtures checked by each runtime.
- **Pretrained models only for now.** RF-DETR Seg Nano (Apache-2.0) and Depth Anything V2 Metric Indoor Small (Apache-2.0). Weights are pinned in `ai-engine/models.json` (URL, size, checksum) and fetched before the worker starts (`fetch_models.py`), never during a scan.

## CV worker modules

| Module | Role |
|---|---|
| `imageio.py` | sniff JPEG/PNG/WebP, decode with pixel limit, EXIF orientation, focal length → intrinsics, sharpness/brightness flags, near-duplicate hash |
| `models.py` | RF-DETR adapter (masks, COCO → category, duplicate suppression), depth adapter (planar Z in metres), mask → polygon |
| `geometry.py` | back-projection, normals, floor RANSAC (lowest supported horizontal plane), Manhattan walls, ceiling, object boxes with prior completion, floor contact fallback |
| `registration.py` | SIFT + mutual ratio matching, depth-lifted 3D points, 2-point RANSAC similarity between floor frames, spanning tree of photos |
| `fusion.py` | association across photos (Hungarian, one observation per photo per object), merging, wall votes |
| `pipeline.py` | stages, world frame (walls on axes, inner corner at the origin), optional room-size rescale, SceneProposal assembly |
| `api.py` | `/health`, `/v2/reconstruct`, `/v2/progress/{job_id}` |

## Storage and retention

- Platform DB (LeCodes): users, spaces (source scene JSON), variants, publications, likes, favorites, comments, reports. *in progress*
- PostgreSQL (Rust): scan jobs and results. Original photos on a private volume are deleted when a job ends; previews and results expire after 7 days. *in progress*
- Model weights: `MOVELOGIC_MODEL_DIR` (default `~/.cache/movelogic-models`), outside Git.

## Deployment

`compose.yaml` describes PostgreSQL, the Rust API and the worker on one host. A public deployment needs a host with HTTPS and a stable domain, which has not been provided yet; the LeCodes project is linked as `MoveLogic` (`ixw8nzig`) but nothing has been pushed or published.
