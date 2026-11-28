# Change history

Times are Moscow time. The LeCodes48 contest stage starts on 2026-11-27 at 20:00; everything before that line is pre-hackathon preparation of the team's own prototype (see [prep/provenance.md](../prep/provenance.md)).

## 2026-11-27 (pre-hackathon)

### Baseline and environment (17:20–17:50)

- Cloned `jfghmrr/Le.codes_Hack` at `f8d010e` (branch `pre-hackathon`), work branch `movelogic-v2`.
- Baseline checks: `lecodes compile --entry main.ts` (504 KB bundle) and `lecodes test --entry main.ts` (2 flows) pass; `cargo test --locked --manifest-path backend/Cargo.toml` 5/5 planner tests pass.
- Verified in SDK 2.14.5 types: `CameraView.takePhoto()` returns only a JPEG `File`; `ARScene` offers planes, hit tests and `captureFrame()`; the platform has server functions, a database and sign-in; server functions cannot read uploaded file bytes and stored-file URLs are public.
- Linked the folder to a new LeCodes project `MoveLogic` (`ixw8nzig`) at the user's request. Nothing pushed.

### Contracts v2 (`e60b12d`, 17:59)

- `contracts/`: conventions, API v2, token format, JSON Schemas for ScanCapture, SceneProposal, SceneDocument, ScanStatus, golden fixtures. All schemas pass the 2020-12 metaschema and the fixtures validate (`check-jsonschema 0.34.1`).

### CV worker v2 (`362859f` 18:18, `4805634` 18:27, `3fd3ae6` 18:30)

- Replaced the bbox-only worker with `ai-engine/movelogic_cv`: masks, metric depth estimate, floor/walls/ceiling, object boxes with honest prior completion, SIFT registration of photos through their floor frames, fusion, SceneProposal v2, internal HTTP API (`/v2/reconstruct`, `/v2/progress`, `/health`).
- Depth convention checked against the Depth Anything V2 training code: Hypersim distance is converted to planar depth (f = 886.81 px at 1024×768).
- Pinned weights in `ai-engine/models.json` with a resumable fetcher; added `opencv-python-headless`, dev deps `pytest`, `jsonschema`, `httpx`.
- Tests: `ai-engine/.venv/bin/python -m pytest tests/` → 14 passed. Synthetic ray-cast rooms with exact ground truth: floor height within 2 cm, walls within 5 cm, object boxes within 20 cm / 25 cm; a three-photo L2 run registers every photo, keeps the unseen wall `bounded`, fuses each object from ≥ 2 photos and validates against the schema.
- Not yet verified: real photos (weights still downloading over a slow link), runtime on the production CPU.

### Shared client interfaces (`ed3f016`, 18:33)

- `src/scene/types.ts`, `src/server/types.ts`, typed stubs for scene validation/geometry/conversion/demo, the Rust API client, LeCodes server functions, `openSceneEditor`, `publishScreen`. App compiles, 2 flows pass.

### Commit identity (19:03)

- Repository Git identity set to `coder-smookki <medved3loy@yandex.ru>` (worktrees share it). Earlier commits carry the unconfigured machine identity `smokkkkiiii@MacBook-Air-smokkkkiiii.local`; by the user's decision they are rewritten once, after the Rust and workflow branches are merged (author and committer only, dates kept), followed by one force-push of `movelogic-v2` and an update of the commit IDs quoted in these docs.

### First real-photo runs and CV fixes (19:00–19:15, `319d1c3`)

- RF-DETR Seg Nano on 4 real interior photos: sofa, chair and bed found with confidence 0.89–0.97, clean masks, about 0.17 s per photo on the M4 CPU (8 threads). Not an accuracy figure: there is no labelled test set yet.
- Full pipeline on one real living-room photo: floor found (70 % inliers), camera height 1.22 m, ceiling plane 2.99 m, two walls observed, 1.4 s total. The chair first came out 1.95 m long: monocular depth smeared the see-through chair along the line of sight. Fixes: floor-plane pixels are excluded from object points, each object keeps its largest connected floor-plan blob, and an extent along the view that exceeds the category maximum is treated as depth bleed (camera-side edge kept, the rest from the prior, status `partial`). The chair is now 0.92 × 0.56 m `partial`; synthetic benchmark unchanged.
- External research brief (ChatGPT, `prep/research/MoveLogic_CV_Research_chatgpt_2026-11-27.pdf`) reviewed. Adopted: one measured length as the scale anchor, depth-bleed handling, licence exclusions (UniDepth, DUSt3R/MASt3R, standard VGGT, SuperPoint, Mask2Former/SegFormer weights), the real-room protocol. Next: AR floor homography and AR-calibrated depth scale (needs a device), open-vocabulary keyframe pass (OWLv2 + SAM 2.1 Tiny) on the server, robust multi-cue scale fusion. Deferred until measured: the analytic FOV correction for Depth Anything V2.
- MoGe-2 ViT-S (MIT model card; repository MIT + Apache-2.0, verified) added as an optional `experiments` dependency and an `experimental` manifest entry for an A/B test against Depth Anything V2; the production image does not include it.

### Worker HTTP check and ceiling fix (19:20–19:25, `2c1ad32`)

- Ceiling detection now needs broad support (≥ 1.5 % of candidate points over ≥ 1 m² of floor plan); a rendered room without a visible ceiling no longer reports a 2.24 m ceiling from the undersides of a TV and frames.
- The worker served a real photo over HTTP with the real models: `/health` ready, no worker key → 401, with key → 200 in 0.81 s warm (segmentation 276 ms, depth 339 ms). This response and three single-photo proposals (living room, bedroom, armchair room) validate against `contracts/scene-proposal.schema.json`.
- MoGe-2 A/B deferred: the pinned MoGe release (v3.0.0) pulls Gradio, a CUDA GEMM library and three git-only packages; over the current link that is hours of downloads for a comparison that cannot be scored without measured rooms.

### Rust API v2 merged (`add247e`, 19:26) and backend end-to-end (19:27–19:28)

- Merged the subagent's branch: modules `auth`, `config`, `error`, `health`, `jobs`, `storage`, `schema/{capture,proposal}`, `scans/*`, `worker/{runner,vision,gc}`, `planner/{routes,search}`; durable PostgreSQL jobs with leases and bounded retries, mlt1 token auth, private frame storage with signed previews, contract validation of proposals, `/ready` with database, storage and worker checks; `compose.yaml` and `.env.example` updated. New crates: image 0.25.10, kamadak-exif 0.6.2, hmac 0.12.1, sha2 0.10.9, base64 0.22.1, hex 0.4.3, time 0.3.55, tracing 0.1.44, tracing-subscriber 0.3.23 (dev: tempfile).
- Verified here: `cargo fmt --check` clean; `MOVELOGIC_TEST_DATABASE_URL=postgres:///movelogic_test cargo test --locked` → 51 unit + 11 integration tests pass.
- Backend end-to-end on a real photo (`prep/labs/e2e/backend_e2e.py`): `/ready` 200 (database, storage, worker ready); upload 0.38 s, `ready` after 2.4 s; L1 proposal with sofa and chair; private preview served as JPEG; no token → 401, repeated `request_id` → same scan, another owner → 404, tampered preview signature → 404.
- Follow-ups from the Rust review: the CV worker now enforces reference consistency after filtering and size limits (`enforce_references`, 3 tests); Caddy body limit corrected to 66 MiB with 300 s proxy timeouts. Open: deleting a scan frees a slot in the 30-per-day quota; `docker build` and the `rust:1.100` image tag are unverified (no Docker daemon and a slow link here).

### Quota and planner (19:30–19:33, `811e36e`, `41796c3`)

- Daily scan quota counts an append-only `scan_uploads` log (migration 0003: owner ids and times only, pruned after two days), so deleting scans or signing in no longer frees slots. Regression test added.
- Planner: when every order of direct moves fails, one moving object may be parked at a free pose (grid 0.3 m, nearest 10 candidates that keep other goals clear), the others move, then it continues to its goal; parked steps carry `temporary: true`. `no_path_in_model` is reported only after both phases ran without hitting the time budget. Ten scenario tests (swap via parking, free order without parking, turning through a 0.8 m gap, start collision, goal on an item or through a wall, non-finite input, duplicate ids and too many moves, rotation sweep hitting a neighbour, deterministic output) with an independent replay check of every segment. Rust totals: 61 unit + 12 integration tests, clippy clean.
- Integration note: clients must allow a repeated object id in `ordered_steps` (a parked object appears twice).

### Handoff (19:55–20:10)

- Background work stopped: local API and worker servers, the OWLv2 download (resumable), the client workflow. The workflow's five builder branches and the integrator's merge are preserved as `wip/app-scene-core`, `wip/app-lecodes-backend`, `wip/app-capture-review`, `wip/app-editor-planner`, `wip/app-shell-social` and `wip/app-integration`.
- Verified `wip/app-integration` in an isolated export: compile 1020 KB with the new screens, 10/10 flows, 2/2 unit suites; LeCodes `apiToken()` vectors byte-identical to the Python reference minter accepted by the Rust API. Found that `lecodes` run inside nested worktrees builds the parent project; documented in HANDOFF.
- Added `AGENTS.md` and `docs/HANDOFF.md` (state, evidence, remaining work, commands, pitfalls, blockers); refreshed STATUS and README.
- The approved one-time author rewrite of this session's earlier commits to `coder-smookki <medved3loy@yandex.ru>` (dates kept) and the force-push of `movelogic-v2` happen with this handoff; commit IDs quoted above refer to the rewritten history.

## 2026-11-27 (contest)

- Integrated `5f8480b` with `ec1500f` in `76d7e1f` and confirmed that all five component refs were already included. The work branch is local. The user provided the official Product task and evaluation PDFs; the scope is one complete independent workflow using LeCodes.
- Reproduced the integration baseline on macOS arm64 with LeCodes CLI 2.14.3, Rust 1.100, PostgreSQL 17 and Python 3.12.13: compile, 10 app flows, 2 TypeScript suites, 61 Rust unit tests, 12 PostgreSQL integration tests, 17 Python tests and four schema meta-validations with the three golden fixtures. Clippy passed with `-D warnings`.
- Cleared obsolete v1 client paths, promoted guest entry and reduced the mobile editor panel when no object is selected. Added route geometry verification and algorithmic recommendations with before/after preview, explicit application and undo. Inspected the Figma editor and assistant references in read-only mode.
- The duplicate-frame optimization passed a regression check showing one set of inference calls per distinct upload while preserving overlays. Python suite: 18 passed. Synthetic geometry reproduced the handoff summary on 20 rooms, including 98.3% registered frames and a 7.9 cm median footprint error under synthetic conditions. There is no ground-truth accuracy claim for real photos.
- With both pinned models on CPU, the backend smoke script reached a signed preview on an open single-photo sample in 2.14 s, and in 2.25 s when sending the same photo twice. These are individual runs. Unauthenticated upload was 401, foreign access and a tampered preview were 404, and an identical request reused its scan ID. The separate live LeCodes flows exercise scan, route, save, restart, comparison and planner-verified recommendations.
- iPhone with Viewer selected for native QA. Local dev build available on the LAN; external HTTPS, a full native end-to-end run, release recording and publication are pending.

### Original screen coverage and assistant (21:45–22:00 MSK)

- Read all frame names in Figma and recorded the 46 mobile screens and tablet editor in [SCREENS.md](SCREENS.md). Added a separate assistant tab and chat, candidate comparison, application confirmation, dimension review, room and scan history, variant comparison, catalog details, gallery filters and discussion, publication preview, account settings and privacy, registration and recovery, capture guidance, camera permission recovery and an offline recovery screen.
- Local checks on LeCodes CLI 2.14.3 passed: TypeScript, compilation (1,094 KB), ten regular flows, two TypeScript suites and two live app flows. The live runs used the configured local Rust API and CV worker with an open photo. They checked repeated capture, the preserved source, text input, protected furniture, candidate comparison, application and playback. Hosted model use was disabled.
- Chromium WebGL preview at 390×844 and 1024×768 displayed the assistant and obtained a valid route from the running Rust planner. macOS reached the refreshed local device bundle over the iPhone hotspot. Successful opening in native Viewer, camera permissions, and a complete phone run are pending.

## 2026-11-28 (contest)

- Updated the LeCodes interface to the MoveLogic Studio V6.4 visual direction in Figma. The shared palette, Inter, spacing, SVG controls, isometric previews and three-tab navigation now apply across the app. Added the new-space chooser and manual room path, refreshed welcome, verification, gallery, profile and assistant, and added a tablet room and tools sidebar.
- Observed the Figma boards and design-system sheet in the browser. The connector's rate limit prevented exact source asset export. Illustrations are local SVGs and scene-derived previews. See [SCREENS.md](SCREENS.md) for design differences.
- TypeScript and LeCodes compilation succeeded (1,125 KB). Passed ten LeCodes app and server flows, two unit suites and two live flows with the local Rust planner and CV worker. The manual room flow creates a room with decimal dimensions through the real LeCodes server function. Visually checked the sign-in screen, home, object selection and the 2D/3D editor at 390×844 and 1024×768 in Chromium WebGL. Native iPhone QA is pending.
- Pushed Studio V6.4 to the team project as LeCodes development checkpoint #3, «Обновить дизайн». Retrieved the checkpoint and verified all 85 files byte for byte.
- Started the isolated PostgreSQL and API containers on the shared host, with the API bound to `127.0.0.1:7318`. Verified the planner with a synthetic layout and both authenticated and unauthenticated requests. The original worker export was stopped as requested. Changed the Linux x86-64 dependency lock to use CPU wheels and verified the selected dependencies contain no CUDA packages. The lock consistency check and all 18 local Python tests passed. Public TLS has yet to be applied.
- Fixed the vision image permissions for its unprivileged runtime user when built from a private source directory. Rebuilt and restarted only the MoveLogic vision container. The worker became healthy and the API readiness check returned HTTP 200. All 18 Python tests passed. A remote scan of the documented open photo through an SSH tunnel produced an L1 proposal and a signed JPEG in 5.96 seconds, with the expected 401 for unsigned upload, 404 for foreign access and tampered preview, and scan ID reuse on retry.
- Issued the MoveLogic certificate with DNS validation and installed the isolated Nginx route. The route verification now retries while Nginx reloads. External HTTPS certificate verification passed, `/ready` and the existing site both returned HTTP 200, and the same open photo completed in 5.68 seconds with a signed JPEG and the same access-control checks. The LeCodes API connection and native iPhone verification are pending.
- Cloned the team checkpoint and ran `live-photo-v2` and `ideas-live` headlessly against the public HTTPS API with local test settings. Both passed. The LeCodes CLI rejected the approved project key write for lack of rights, and a subsequent list confirmed that both keys remain missing.
- Tuned RF-DETR on 99 annotated COCO val2017 images and verified the selected 0.35 threshold on 99 disjoint images. In the second set, 117/200 labelled instances matched at 0.40, and 123/200 at 0.35. Precision changed from 117/138 to 123/149, with mask IoU ≥ 0.50 and the correct category required. The new default reproduced those counts when run directly. Tests on rooms with measured geometry remain pending.
- Added frame-specific retake advice, a low category confidence prompt that clears after manual correction, a comparison SVG accessibility map, exact available planner diagnostics, and propagation of search deadlines. The code compiles, ten LeCodes app flows, two unit suites, two live local app flows, 18 Python tests, 62 Rust unit tests and 12 PostgreSQL integration tests passed. Chromium passed the comparison toggle on both 390×844 and 1024×768. The Chromium editor test did not open the 3D scene. The native desktop renderer opened the editor and selected the sofa at 430×932. iPhone verification is pending. Uploaded the client as development checkpoint #4.
- Extended the assistant with a different-wall sofa goal, window access and follow-up alternatives. Added a real connected-area comparison on the verified proposal screen. Two unit suites and both live app flows passed after the change, including a typed sofa request with an explicit constraint to leave the cabinet in place. Uploaded development checkpoint #5 and prepared a six-slide PDF and a recording script.
- Matched parts of the approved V6.4 header and navigation using the actual exported SVG icons. Added the project action menu, photo preview, and three capture disclosure rows. LeCodes compiled and passed ten app flows and two unit suites. Rendered capture at 390×844 and 1024×768. Added a PostgreSQL-backed CORS regression check. The public API remained healthy but rejected the LeCodes browser preflight without CORS headers.

### CV on the RTX 4090 server: environment, device profiles, COCO benchmark, E00 (16:35–16:55, branch `feat/cv-gpu-quality`, `bf5e2bc`, `654685f`, `30ab99a`)

- Built a CUDA research venv on the dedicated RTX 4090 server (driver 615.71.09, CUDA UMD 13.4) without root or the system Python: uv 0.11.29 from the checksum-verified release tarball, Python 3.12.13, the locked closure from `uv.lock` with torch 2.15.0+cu134 / torchvision 0.29.2+cu134 (the same versions as the lock; cu134 and cu132 are the only CUDA indexes that serve torch 2.15.0). Script: `ai-engine/gpu/setup_server_env.sh`. Smoke test (`ai-engine/gpu/smoke_test.py`): CUDA available, compute capability 8.9, bf16 supported, both production models ran forward on the GPU (warm segmentation + depth 27.6 ms on a 640×480 image, 373 MiB allocated).
- Worker: `MOVELOGIC_DEVICE` (cpu default, cuda, auto), `MOVELOGIC_SEG_MODEL` (rf-detr-seg-nano default; small, medium, large registered from rfdetr 1.12.1 class names), `MOVELOGIC_SEG_THRESHOLD` (0.35 default). FP32 everywhere. `pipeline.device` now reports the real device instead of a fixed "cpu". Unset variables keep the previous production behaviour. Added experimental RF-DETR Seg Small/Medium/Large checkpoints to `models.json` (URL and md5 from rfdetr's own table, size, sha256 of the downloaded files; Apache-2.0 per the RF-DETR README licence table) and sha256 for Seg Nano.
- `ai-engine/bench/coco_bench.py`: reproducible replacement for the earlier 99+99 image COCO tuning, which had no committed script. 1048 COCO val2017 images with a chair, couch, bed or dining table, frozen manifest with image hashes and a salted-hash val/test split (523/525). COCOeval bbox/mask AP, per-class precision/recall/F1 at one-to-one mask IoU ≥ 0.5, FP/FN per image, threshold sweep, latency with CUDA synchronization, peak VRAM, CPU/GPU parity. `pycocotools` lives in a non-default `bench` group.
- E00 (exact production Seg Nano, 0.35, FP32, on the GPU), `ai-engine/bench/results/coco-indoor4-E00-2026-11-28.json`: val mask AP 0.392 (AP50 0.616), bbox AP 0.484; at 0.35 precision 0.683, recall 0.506, F1 0.582, 0.63 FP and 1.32 FN per image. Test (viewed once): mask AP 0.355 (AP50 0.592), bbox AP 0.455; at 0.35 precision 0.677, recall 0.511. Chair and table are the weak classes (val mask AP 0.265 and 0.253). The val sweep peaks at F1 0.582 between 0.30 and 0.35. GPU segmenter call at 0.35: p50 10.4 ms, p95 13.7 ms; CPU (8 threads, same server) p50 68 ms; peak VRAM 191 MiB allocated. CPU vs GPU on 20 val images: 19/20 equal detection counts, mean mask IoU 0.998, median score difference 0.0015 (max 0.19 on one detection). These are single-image COCO metrics, not room-level accuracy.
- The synthetic geometry bench on this Mac reproduces `synthetic-geometry-2026-11-27.json` exactly. On the server (Linux x86-64), one more frame registers and one more object is matched (registered 1.0 vs 0.983, recall 1.0 vs 0.982), with medians within 7 mm. No neural model is involved, so the difference comes from the platform builds of the numeric libraries.
- Tests: 33 Python tests pass locally (macOS, CPU venv with the `bench` group) and on the server in the GPU venv. `uv export --no-dev` contains no pycocotools. The production deployment on the other host was not touched.
