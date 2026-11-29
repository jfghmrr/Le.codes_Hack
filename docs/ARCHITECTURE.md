# MoveLogic architecture

## Assistant and shared previews, 2026-11-29

The editor mesh builder and isometric thumbnail share the same procedural furniture parts and palette. Private space thumbnails use the latest saved variant. Gallery thumbnails use the immutable published scene, including for legacy thumbnails. The compact list DTO carries room height, openings and furniture transforms. Geometry and route computation keep using the original scene footprint.

## Scan stabilization, 2026-11-29

The scan client waits for the first scheduled poll after the upload response and coalesces repeated upload attempts for the same frames. Rust quotas still apply. The CPU worker selects a reference from the largest accepted registration component. Detections without reliable in-room placement cross the existing proposal boundary as observations with no object ID.

Contest integration, 2026-11-27. See [LOGIC.md](LOGIC.md) for rules and workflows, [CHANGES.md](CHANGES.md) for verification, [contracts/README.md](../contracts/README.md) for the data contracts.

## Components

```
LeCodes app (TypeScript, LeCodes SDK)            LeCodes platform backend (per project, managed by le.codes)
  screens, 3D editor, camera/AR, plan playback  ─ RPC ─►  *.server.ts functions, platform DB (marcidb), sign-in
        │                                                   accounts, guest sessions, spaces, variants, gallery
        │ HTTPS + Bearer token minted by apiToken()          mints mlt1 tokens (HMAC, env MOVELOGIC_API_SECRET)
        ▼
Rust API (Axum, Tokio, SQLx)  ── internal HTTP + worker key ──►  Python CV worker (FastAPI, PyTorch, OpenCV)
  scan jobs (PostgreSQL), private frame files,                    RF-DETR Seg masks (Nano on CPU, Medium on GPU), Depth Anything V2
  signed preview URLs, route planner                              metric indoor depth, floor/walls, registration, fusion
```

| Component | Location | Responsibility | State |
|---|---|---|---|
| App | `main.ts`, `src/**` | UI, capture, review, 3D/2D editor, collision preview, recommendations, plan playback, calls to both backends | v2 integrated; live local app flow passed |
| LeCodes backend | `src/server/*.server.ts` | identity, spaces with immutable sources and additional captures, variants with revisions, gallery, profiles, API tokens | guest and token flows verified locally; hosted sign-in delivery pending |
| Shared scene core | `src/scene/*` | v2 validation, footprint geometry and SAT, proposal conversion, demo scene | integrated and tested |
| Rust API | `backend/` | auth by token, scan upload and validation, durable jobs, previews, retention, proposal validation, planner | real local photo flow and PostgreSQL integration tests passed |
| CV worker | `ai-engine/movelogic_cv/` | decode and EXIF, masks, depth, per-photo geometry, registration, fusion, opt-in extended categories | profiles by environment: CPU + Seg Nano (production) and CUDA + Seg Medium (GPU image, staged on the RTX 4090 server, not in production); accuracy on measured rooms remains open |
| Contracts | `contracts/` | JSON Schemas, conventions, golden fixtures shared by TS, Rust and Python | v2 in production; SceneProposal v3 (extended categories) implemented in all three runtimes, off by default |

## Decisions

- **Studio V6.4 UI.** `src/ui.ts` centralizes the palette, Inter, spacing, shared SVG controls, and centered assistant header. The welcome, assistant and scan processing artwork comes from the approved V6.4 SVG export. `src/studio-plan.ts` derives isometric card thumbnails from the saved footprint geometry. The editor viewport accounts for both tablet side panels when fitting the live scene.
- **Capture layout.** The scan screen keeps its image selection and optional size inputs in the same screen state. Instructions, measurements and privacy use compact disclosure rows. The send action remains fixed below the scroll content after a photo is added.
- **Interface geometry.** The main tabs share a fixed header and a full-width divider. The gallery uses a featured publication and a two-column secondary grid built from live publication data. The editor's phone panel has separate tiles for adding furniture, the assistant, history and dimensions.
- **Identity and user data live on the LeCodes platform.** The platform provides guest sessions, email codes sent by its own mailer, password sign-in, a per-project database and server functions. This removes SMTP and password storage from our server and makes the product depend on LeCodes for more than UI. Yandex ID would need OAuth credentials that are not available; it is not shown.
- **Photos never pass through LeCodes.** Server functions cannot read uploaded file bytes, and LeCodes stored-file URLs are public. The app uploads photos straight to the Rust API over HTTPS with a short-lived token from `apiToken()`.
- **Rust owns scan jobs, Python owns pixels.** Jobs are durable in PostgreSQL (claim with `FOR UPDATE SKIP LOCKED`, leases, bounded retries) so a restart does not lose a scan. The worker is internal, authenticated by a shared key, and processes one job at a time.
- **CV without sensors.** The SDK camera returns only a JPEG (no intrinsics, pose or depth). Intrinsics come from EXIF `FocalLengthIn35mmFilm` or an assumed 26 mm equivalent; scale comes from a metric depth model and is reported as unverified until the person gives one real length. ARScene (planes, hit tests, `captureFrame`) is a later option that needs a device test.
- **One coordinate convention everywhere** (contracts/README.md), with golden fixtures checked by each runtime.
- **Extended categories are a negotiated contract version.** SceneProposal v3 adds canonical categories, v2 labels, subtypes and visual models. The Rust API is the gateway: it stores what the worker answered and down-converts v3 to v2 for every client that did not send `?proposal_version=3` (`backend/src/schema/proposal.rs` `serve`). A query parameter was chosen over a request header because a new header would also need the API's CORS allow-list (a browser preflight to an older API would fail), and an older API ignores an unknown query parameter. It is read at request time, so no capture field is needed (an older API's strict capture parser would reject one). The worker is asked with a header only when `MOVELOGIC_CV_PROPOSAL_VERSION=3`. `ai-engine/movelogic_cv/contract.py` mirrors the down-conversion. The app's flag `EXTENDED_PROPOSALS_ENABLED` is off.
- **Editor collision repair.** The editor compares signed clearance deficits for furniture, opening zones and convex room walls. The stage owns temporary gesture poses and invalidates them when selection or the model object changes.
- **Assistant and planner.** The TypeScript assistant resolves references against the live editor scene, holds bounded in-memory chat state, and uses the existing scene and planner adapters. The optional server endpoint uses the LeCodes project model behind an owner flag and in-chat opt-in. Its output is a typed goal and a call-local object reference. The client validates these against the scene and keeps all movement verification on the existing Rust planner and independent playback verifier. Chat actions are a local typed set. The 3D preview uses the existing editor in read-only mode with a separate working copy and a revision-checked confirmation callback.
- **Web planner transport.** When a direct planner request from the web player receives no response, the app repeats the read-only calculation through a LeCodes server function. It forwards the same guest/account token and unchanged planner JSON to one of two fixed Rust routes. Native clients and explicit local overrides keep the direct route. Photo uploads are separate and require the preview origin in the Rust API's CORS allowlist.
- **Pretrained models only for now.** RF-DETR Seg Nano (Apache-2.0) and Depth Anything V2 Metric Indoor Small (Apache-2.0). Weights are pinned in `ai-engine/models.json` (URL, size, checksum) and fetched before the worker starts (`fetch_models.py`), never during a scan. Production runs Seg Nano on CPU. Stage C measured RF-DETR Seg Small/Medium/Large on the RTX 4090 and picked Seg Medium at 0.35 as the GPU candidate (`ai-engine/bench/results/detector-stage-c-2026-11-28.md`); it is selectable with `MOVELOGIC_SEG_MODEL` and is the default of the GPU image (`ai-engine/Dockerfile.gpu`), which is not deployed; production still runs Seg Nano on CPU. Seg XLarge/2XLarge are not used: rf-detr's README and FAQ word their licence differently (`models.json` `excluded`).
- **CPU runtime on Linux x86-64.** The worker runs inference on the CPU, and the dependency lock selects CPU builds of PyTorch and torchvision on this deployment target. The Docker image skips the uv download cache. The GPU image installs the CUDA 13.4 builds of the same torch/torchvision versions from `ai-engine/gpu/requirements-cuda134.txt` (hashed) and everything else from `uv.lock`.
- **Layout accessibility stays in the app.** `src/scene/accessibility.ts` derives a bounded 2D grid and opening checks from the saved scene documents. The comparison screen renders both layouts with the same 60 cm test width. The map does not alter either scene or provide input to the physical route planner.

## Device and model profiles

| Profile | Where | Settings | State |
|---|---|---|---|
| CPU | `ai-engine/Dockerfile`, `compose.yaml` | `MOVELOGIC_DEVICE` unset (`cpu`), `MOVELOGIC_SEG_MODEL` unset (Seg Nano, 0.35), extended categories off | production on `lecodes.lumnex.ru` |
| GPU, single host | `ai-engine/Dockerfile.gpu` + `deploy/compose.gpu.yaml` | `cuda`, Seg Medium (0.35 from the registry), `MOVELOGIC_TORCH_THREADS=8`, weights mounted read-only and checked by sha256 | staged on the RTX 4090 server |
| GPU, worker only | `deploy/compose.worker-gpu.yaml` on the GPU host, `deploy/compose.remote-worker.yaml` on the API host | as above; the API reaches the worker through a restricted SSH local forward and keeps the CPU worker as `vision-cpu` fallback | staged on the RTX 4090 server, left running on 127.0.0.1; switching production needs the owner |
| Extended categories | any profile | `MOVELOGIC_EXTENDED_CATEGORIES=1` loads OWLv2 + SAM 2.1; used only for v3 requests (`MOVELOGIC_CV_PROPOSAL_VERSION=3` on the API) | off everywhere except a staging run |

The choice of Seg Medium and the measurements behind each profile are in `ai-engine/bench/README.md` (model card).

## CV worker modules

| Module | Role |
|---|---|
| `imageio.py` | sniff JPEG/PNG/WebP, decode with pixel limit, EXIF orientation, focal length → intrinsics, sharpness/brightness flags, near-duplicate hash |
| `models.py` | worker model settings from env (device, RF-DETR Seg variant, threshold with per-model registry defaults), RF-DETR adapter (masks, COCO name → category, duplicate suppression; benchmark-only options for precision, suppression IoU, antialias, input size and batched calls), depth adapter (planar Z in metres; benchmark-only precision option), mask → polygon; stage E experimental adapters: `Segmenter.detect` (v2 + extra RF-DETR classes in one pass), `OpenVocabDetector` (OWLv2 / Grounding DINO), `BoxMasker` (SAM 2.1), `ExtendedDetector` |
| `categories.py` | extended class map (detector label → canonical category → subtype → catalog asset, with evidence and thresholds), `MOVELOGIC_EXTENDED_CATEGORIES` flag, invariants checked at import |
| `geometry.py` | back-projection, normals, floor RANSAC (lowest supported horizontal plane), Manhattan walls, ceiling, object boxes with prior completion, floor contact fallback |
| `registration.py` | SIFT + mutual ratio matching, depth-lifted 3D points, 2-point RANSAC similarity between floor frames, essential-matrix yaw blended into each pair's rotation, spanning tree of photos |
| `fusion.py` | association across photos (Hungarian, one observation per photo per object), merging, wall votes |
| `pipeline.py` | stages, world frame (walls on axes, inner corner at the origin), optional room-size rescale, SceneProposal v2 assembly, and for v3 requests the extended items in the same frame (`_superset`) |
| `contract.py` | SceneProposal v3: `X-MoveLogic-Proposal-Version` parsing, version rules, v3 → v2 down-conversion (mirror of the Rust API) |
| `api.py` | `/health` (status, model profile, counters), `/v2/reconstruct` (version negotiation, warm-up before ready, inference mode, out-of-memory handling), `/v2/progress/{job_id}` |

## Storage and retention

- Platform DB (LeCodes): users with optional project-managed profile images, spaces (source scene JSON), variants, publications, likes, favorites, comments, reports.
- PostgreSQL (Rust): scan jobs and results. Original photos on a private volume are deleted when a job ends; previews and results expire after 7 days.
- Model weights: `MOVELOGIC_MODEL_DIR` (default `~/.cache/movelogic-models`), outside Git.
- Benchmarks: `ai-engine/bench/` (synthetic geometry, real rooms, COCO indoor-4 with the frozen manifest `bench/manifests/coco-indoor4-v1.jsonl`). Room-level scoring is shared: `room_eval.py` scores a SceneProposal against room ground truth in the format `bench/real-room.schema.json`; `synthetic_bench.py` uses it on ray-cast rooms and `real_bench.py` on measured rooms listed in a private manifest from `real_manifest.py` (split by building hash, kept outside Git). Datasets and photos stay outside Git; only aggregated JSON results are committed in `bench/results/`. The CUDA research environment is built by `ai-engine/gpu/setup_server_env.sh`; `pycocotools` is in the non-default `bench` dependency group, so the production image (`uv sync --no-dev`) does not install it.

The client probes the configured HTTP API at startup without sending credentials. If neither an override, a project address nor a token-grant address is available, authenticated API calls target the production MoveLogic origin.

## Deployment

`compose.yaml` describes PostgreSQL, the Rust API and the worker on one host. GPU variants (prepared, not deployed): `ai-engine/Dockerfile.gpu` (CUDA torch wheels pinned by hash, weights mounted read-only and checked by sha256 before start), `deploy/compose.gpu.yaml` (whole stack on one GPU host), `deploy/compose.worker-gpu.yaml` (worker only on the GPU host, port on 127.0.0.1) and `deploy/compose.remote-worker.yaml` (on the API host the `vision` service becomes an SSH tunnel with a key restricted to that port). Decision: an SSH local forward rather than a public TLS port or WireGuard, because it needs no new open port or kernel module on either host, pins the GPU host key, and the restricted key can reach nothing but the worker; the worker key stays as the application-level check. The API can keep a second worker (`MOVELOGIC_VISION_FALLBACK_ORIGIN`, the CPU one in the remote-worker overlay) and sends an attempt there when the fallback reports ready and either the primary does not or the attempt is a retry (the primary already failed the scan transiently while its `/health` stayed ready); `/ready` then also reports `fallback_worker` (deploy/README.md). Staging of both GPU modes on the RTX 4090 server uses `deploy/staging/` (prebuilt image tags, the API on a loopback port, and a stand-in for the GPU host's sshd so the shared host's SSH configuration stays untouched). Public deployment needs a host with HTTPS and a stable domain. The earlier handoff identifies the shared LeCodes project as `MoveLogic` (`ixw8nzig`); this checkout is configured for local tests.
