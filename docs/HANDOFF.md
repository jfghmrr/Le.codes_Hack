# MoveLogic handoff

The [README](../README.md) links to the public submission materials.

## Assistant and shared previews, 2026-11-29

The Git and LeCodes changes are integrated. Both assistant entry points select the most recently edited variant. Optional model wording leaves route cards immediately actionable. Isometric gallery and space thumbnails use the editor furniture parts and stored transforms. The saved variant refreshes the private thumbnail, and old publications continue using their immutable published snapshots. Thumbnail and assistant checks used LeCodes headless and a local database. Production model identity, permanent CPU host, the hosted test account and the physical iPhone remain unverified.

## Scan stabilization, 2026-11-29

The scan review now retains unplaced detections for manual positioning. Processing has one cancel entry point with separate server-cancel and background choices. Verified the LeCodes build, five targeted scan/review flows, two unit suites, and 31 Python tests. A local CPU run completed all stages on five MuSHRoom iPhone RGB frames, with one reference and four registered frames. It returned an uncalibrated partial proposal. The production readiness endpoint answered, while its current model configuration and the reported iPhone capture remain unverified.

## Editor collision repair and drag selection, 2026-11-29

Reproduced permissive partial collision edits and an old drag committing after selection changed. Partial repairs now require improved clearance with no worsening, and a selection change invalidates the gesture. A focused headless controller check verified node restoration, unchanged history after a refused or cancelled drag, route replay, final waypoints, and loop cleanup. Native 3D and touch remain unverified.

## Scan dimensions validation, 2026-11-29

Correcting a rejected dimension revalidates the active dimension error. Editing and collapsing the section preserve unrelated scan errors. Compilation, the 22-step regression, a fixture-driven scan deletion error check, and all 13 app flows (577 steps) passed. Native camera errors were inspected in code; the native camera was not exercised.

## Assistant actions and preview, 2026-11-29

The client previously turned deterministic planner results into a list of names and offered editor instructions as plain text. The chat now opens the door and window forms directly, offers relevant editor tools and places verified proposals in comparable cards. A card opens the existing editor as a read-only preview. The working variant changes only after confirmation. Stale proposals are removed and can be recalculated against current geometry.

TypeScript, the build, 12 app flows, 2 unit suites and 16 Rust planner tests passed. A local planning-response harness verified multiple cards, comparison and confirmation at 390×844 and 1024×768. Separate scenarios verified stale-scene rejection and recalculation, no route, and HTTP 503. Tests used controlled responses for the app integration. Native iPhone 3D and production services were not exercised.

## Contextual assistant, 2026-11-29

The repeated response came from a single fallback after five supported layout goals. The app now distinguishes object names, unclear input, room questions and rearrangement requests. It retains the selected object and constraints in the editor session. Confirmed movement uses the existing planner and playback verifier. Catalog additions and removals open a preview before editing the working variant. Optional LeCodes semantic classification sends bounded room and chat context only after opt-in. The installed SDK exposes the project model through `ai.send` without its provider SKU. Hosted key names were present, but the flag value and live model call were not verified.

TypeScript and the LeCodes build passed. Twelve app flows, two unit suites and the assistant flow at 1024×768 passed. The assistant flow uses canned planner and model responses and verifies route playback availability, explicit confirmation, retained constraints and safe retry after an invalid model response. Physical iPhone testing and a live model and planner round trip remain open.

## Defect table D1–D7, 2026-11-29

The three root tabs share an identical safe-area header and divider, and the gallery shows the requested tabs, filters and search. Scan disclosures unmount their closed bodies and retain entered measurements. Added an asynchronous startup health probe, production API fallback and separate messages for offline devices and unreachable services. Public health and readiness both returned HTTP 200, and the le.codes planner preflight was allowed. TypeScript, the build, 11 app flows, 2 unit suites and browser sign-in at phone and tablet sizes passed. The 22-step headless scan and header scenario passed at 320×640, 390×844 and 1024×768. Actual mail delivery, authenticated hosted planner and CV uploads, and iPhone focus behavior have not been exercised in this pass.

## Profile editor photo picker, 2026-11-29

Avatar selection and removal live in the profile editor and commit with nickname and bio in one update. The picker requests all images so the iOS Viewer can present Photos. Local flows verified photo selection, unified save, cancellation, removal and compatibility of text-only updates. The form rendered at 320×640 and 1024×768. The native system picker was not exercised on a physical iPhone.

## Editor controls and responsive text, 2026-11-29

The editor repeats directional movement and rotation during a hold. Each step uses the existing collision check. Release, cancellation or a refused step ends the repeat. Tapping the selected object again closes its controls. The editor toolbar wraps on narrow screens, the plan action is smaller, and welcome and assistant labels stay within their containers. TypeScript, the app build, eleven app flows and two unit suites passed. Headless layout and gesture checks passed at 320×640, 390×844, 768×1024 and 1024×768. Native iPhone gesture verification remains pending.

## Gallery reopening and profile images, 2026-11-29

Gallery publications now share one grid, and both ordered feed modes use a unique final pagination key. A test against the local LeCodes database created two publications and found both after a full client restart in New and For You. Signed-in users can upload or remove their public avatar. The project retains a 192 px maximum derivative and displays initials if the image is unavailable. Build, TypeScript, eleven flows and two unit suites passed. Avatar upload, removal and gallery reopening were also checked at tablet dimensions. The native iPhone Viewer and older hosted releases remain unverified.

## Gallery ordering and comment spacing, 2026-11-29

The gallery opens on the New tab and shows known floor area on every cover. Comments have separate surfaces, a taller input, and a shared row for discussion and send. TypeScript, the app build, ten flows and two unit suites passed. The headless gallery and comments scenario passed 24 steps at 390×844 and 1024×768. Native Viewer rendering remains unverified for this change.

## Gallery and space card refinements, 2026-11-29

The gallery shows compact like and bookmark totals on all feed cards. Reactions update the targeted card without replacing the feed. A three-publication regression covers reactions on the middle card and keeps adjacent publications visible. The welcome screen has the shorter dash, the comment send buttons are centered and compact, and the publication form shares its bottom action layout with its preview. Both gallery and spaces use separate cards. Compilation, TypeScript, ten app flows, two unit suites and headless layouts at 390×844 and 1024×768 passed. Native Viewer touch and rendering were not verified.

## Phone interface fixes, 2026-11-29

The release branch includes the twelve changes from the iPhone screenshots. The app rebuilt, TypeScript passed, and the final run passed all ten app flows and two unit suites. Headless renders verified the code caret and publication confirmation footer at 390×844 and 1024×768. A phone-sized headless flow exercised the manual form, focus shortcuts and editor overlays. Chromium sign-in passed at both viewport sizes. Browser runs of the wider manual and gallery scenarios did not reach their target screens. Check the iOS keyboard, live gallery touch targets and native 3D safe areas in the Viewer.

## Latest SVG interface pass, 2026-11-29

Used the owner's `MoveLogic_V6_4_All 1.svg` to rebuild the main tabs, space cards, gallery, editor panel, photo review and assistant controls. The live scene, publication data and account state still determine the content shown. App compilation, TypeScript, ten app flows and two unit suites passed. Visual scenarios ran at 390×844 and 1024×768. The latest visual coverage and remaining deviations are recorded in [V64.md](V64.md); full pixel parity, native iPhone rendering and real email delivery were not verified.

## Browser connectivity, 2026-11-29

BUG-11: the public API reported healthy, while preflights from `https://le.codes` to both planner routes and the upload route returned 405 without CORS headers. The web planner now falls back to a fixed LeCodes server relay when the direct request receives no response. It preserves Rust validation, token handling and client route checks. A real Chromium LeCodes player run produced a suggestion through a local Rust API with CORS disabled. All ten app flows and two unit suites passed. To reproduce against the running local stack, configure its public API URL in the test project and run `lecodes test prep/labs/e2e/browser-planner.flow.json --entry main.ts --no-flows --web --width 390 --height 844`.

LeCodes checkpoint #8, «Подключить планировщик в браузере», contains the relay from `fb0b871`. The hosted editor in a clean browser redirects to sign-in. The Chromium evidence above is from the local LeCodes player. With the owner's approval, the production API now allows `https://le.codes`. The API was recreated from the same image after backing up its environment. Public HTTPS returned 200 for upload and both planner preflights, with the correct origin and Authorization header. An unlisted origin received no CORS permission. An authenticated loopback planner request returned a valid route and the configured origin. Database and worker start times were unchanged. Full upload from the hosted player, physical iPhone testing and hosted-model availability remain unverified.

## Team preview, 2026-11-29

LeCodes team project `d31kfe9p` has development checkpoint #7, «Обновить проверку комнат», from client revision `0ce3b5f`. A fresh download matched all 120 versioned app and test files. LeCodes compiled the app and passed all ten standard flows and two unit suites before the upload. The existing cloud design files were retained. The checkpoint is for preview. Production and LeStore were untouched.

## CPU-only contest decision, 2026-11-29

The contest deployment uses the permanent CPU worker. The temporary RTX 4090 rental ends at 20:00 MSK on 29 November. Stop heavy GPU tasks by 15:00, verify the permanent CPU deployment by 17:00 and run the app with the GPU host entirely unreachable by 18:00. The submission deadline remains 19:59 MSK. These gates supersede the earlier GPU rollout proposal below.

The base Compose in the candidate explicitly selects CPU, RF-DETR Seg Nano and disabled extended categories. Compose configuration resolved an internal worker with no device reservation or published worker port. The owner has deferred switching the production profile. The staging SSH route was not located on this Mac; the previously provided permanent-server SSH target denied noninteractive authentication. The public API is reachable. Production, staging, publication and the main integration branch were untouched.

The 83 CV commits, model manifest, Docker and Compose files and 43 benchmark artifacts are preserved in Git. The CPU weights in the local cache passed the pinned checksums. The missing Seg Medium checkpoint was restored from the pinned upstream URL and also passed verification in that cache. Raw GPU-only outputs and ONNX exports remain unverified. With CUDA disabled, no fallback and a loopback worker, the local API reported ready, processed the open test photo and passed restricted preview access checks. The worker reported CPU Nano and v2. Research inputs and the reproducible sources report are under [docs/research](research/README.md). Operational steps live in [deploy/README.md](../deploy/README.md#contest-production-profile-cpu-only).

## Integrated CV release candidate, 2026-11-28

`release/cv-integration` contains the 83 commits from `feat/cv-gpu-quality` (tip `2ae1b35`) and the two later V6.4 commits from `contest-integration` (tip `aba4233`). The merge `f533a19` kept both sides of the only conflict, the change log. The current main integration branch is `contest-integration`; earlier references to its former name are historical. This candidate has an independent working directory, with no LeCodes project linkage.

### Release gaps

| ID and severity | Expectation and evidence | User impact, criterion and status |
| --- | --- | --- |
| GAP-01 · P0 | Saving a CV scan must preserve field provenance. The same regression test against `f533a19` expected `partial` and got `user_confirmed`. Prior review accepted all objects and the room at once. | Every photo-scan save used that path. New tests verify refusal until both room and objects are reviewed. Old photo scenes reopen and require renewed review when explicit review evidence is absent. Older clients receive the original private scene fields. The new client retains uncertainty alongside confirmations. |
| GAP-02 · P0 | A legacy v2 view should flag obstacles lost in v3-to-v2 conversion. Before `33aca20` the projection silently deleted v3-only objects and left complete quality. | Affects opt-in scenes that contain unsupported obstacles; prevalence in production is unknown. Regression checks Rust/Python parity, old-client warning and preservation of v3 objects. Fixed locally. Default remains v2 with extended categories off. |
| GAP-03 · P0 | Browser preflight must permit the actual LeCodes preview origin. Public readiness returns 200, but `OPTIONS /api/v2/scans` from `https://le.codes` returns 405. A PostgreSQL-backed configuration test already covers permitted and denied origins. | Browser uploads can fail before reaching the API. Confirm actual preview origin, apply the exact allowlist to API only and repeat preflight plus photo flow. Blocked on production SSH and approval. Native Viewer has its own check. |
| GAP-04 · P0 | Prove GPU execution across two actual hosts, fail over to CPU, restore pinned images and preserve active jobs. Source artifacts describe a stand-in sshd on one GPU host; local Rust integration tests use simulated workers. | No claim of current RTX 4090 health or two-host recovery. Need host access, agreed capacity during judging and measured backup restore/recovery. Prepared runbook in [deploy/README.md](../deploy/README.md). |
| GAP-05 · P1 | Calibrate and validate geometry/coverage on rooms photographed with a standard phone. No independently measured rooms are available. Prior COCO recall is 57.0% across four classes; unrecognised objects remain a limitation. 281/281 synthetic predictions exceeded the uncertainty limits; focal mismatch lowers coverage. | Unknown real-world frequency and error. The verified route covers geometry present in the model. Record missed obstacles, review effort and incorrect route decisions on a consented pilot with at least five rooms. Paired frame-count tools passed synthetic tests. [Protocol](../ai-engine/bench/README.md) |
| GAP-06 · P1 | Validate hardware UI: Viewer launch, camera/gallery, gestures, uncertainty indicators, interrupted uploads and save/reopen. Headless demos have no native camera or rasterised 3D. | Real iPhone and Android unavailable to automation. Use [SUBMISSION.md](SUBMISSION.md) to run on device and record exact versions. Current draft remains #5. |
| GAP-07 · P1 | Planner results should separate geometric conflict, search exhaustion and unavailable inputs. Existing Rust tests cover swept translation/rotation, route validation and fallback. Local checked routes use rectangular rooms and observed or explicitly reviewed obstacles. | Occluded or unlabelled regions do not have an occupancy proof. The UI explains scope of model calculation; no claim about physical lift, weight or disassembly. Extending arbitrary room polygons and measured uncertainty margins remains deferred until we have room evidence. |
| GAP-08 · P2 | Retain the approved V6.4 structure and validated deployment settings. Detailed source inspection shows outstanding design differences in [V64.md](V64.md). | Full pixel alignment and hosted AI on the contest device remain unverified. Current geometric assistant works in a local flow with hosted model disabled. |

No release has been published. The official rules require LeCodes as the main platform, a LeStore link, the primary-scenario video and dependencies available throughout judging. A team member needs to confirm the final details in the logged-in contest portal. [Official regulation](https://lk.le.codes/storage/docs/regulation.pdf), [LeCodes CLI documentation](https://le.codes/ru/docs/guide/cli/).

### Local verification, 2026-11-28

| Suite | Result | Command and scope |
| --- | --- | --- |
| Python worker, contracts and benchmark tools | 187 passed, zero skipped | `uv sync --directory ai-engine --group bench --locked`, then `ai-engine/.venv/bin/python -m pytest -q -ra ai-engine/tests` at `8fabacb`. An earlier environment without the bench group skipped the two modules importing pycocotools. The locked run executed them. A targeted reordered suite passed 60 cases after the PNG fixture isolation fix. |
| Rust and PostgreSQL | 76 unit and 18 integration passed in the independent review | `MOVELOGIC_TEST_DATABASE_URL=<private loopback test database> cargo test --locked --manifest-path backend/Cargo.toml`, tested the candidate and its v2 coverage guard. Fake workers exercised fallback and retry; real CUDA was unavailable. |
| LeCodes compile and TypeScript | Passed | `lecodes update --local --no-shells --no-cli`, bundled `tsc --pretty false` and `lecodes compile --entry main.ts -o .lecodes/release.js`. |
| LeCodes app and units | 10 app flows and 2 suites passed | `lecodes test --entry main.ts`, `lecodes test --dir tests-unit --entry tests-unit/main.ts`. Scoped verification dialogs rendered at 390×844 and 1024×768. |
| Actual local CV, API and PostgreSQL | 2 candidate flows and 1 previous client flow passed | Run `live-photo-v2` and `ideas-live` with the local service and the documented open photo. Reused the service with the `aba4233` client and its unmodified photo flow. Checked API auth, retry, preview access, save and reopen. The run covers CPU inference on one open photo, not a measured room. |
| Physical devices | Pending | Owner target: iPhone 12, iOS 26.5, Viewer 1.1.17. The Mac has no `devicectl`, and automation has no attached Android device. |
| Real two-host staging | Blocked | Owner has no current GPU staging access or confirmed judging availability. The previous results remain in [DEMO_METRICS.md](DEMO_METRICS.md). |

The source tree has no checked-in GitHub Actions workflows. The test checkout contains no team linkage and did not trigger a LeCodes upload. The pinned weights use the profiles and provenance in [the model card](../ai-engine/bench/README.md#model-card-cv-worker-branch-featcv-gpu-quality-2026-11-28).

## CV quality on the RTX 4090 server, branch `feat/cv-gpu-quality`, 2026-11-28 (22:00 MSK)

Branch from `c090a54` (`codex/contest-integration`), pushed to `origin/feat/cv-gpu-quality`, not merged. Production (`lecodes.lumnex.ru`) was not touched by this branch; according to the sections below it runs the CPU worker with Seg Nano (not re-checked). Full numbers: [ai-engine/bench/README.md](../ai-engine/bench/README.md) "Model card" (baseline against candidate table); history: [CHANGES.md](CHANGES.md) stages A–H.

- **Recommendation.** GPU worker: RF-DETR Seg Medium at 0.35 (fp32 with TF32) plus Depth Anything V2 Metric Indoor Small, in the worker-only mode (API and database stay on their host, the worker on the RTX 4090 behind a restricted SSH tunnel, CPU worker kept as fallback). On COCO indoor-4 test (525 photos) mask AP 0.355 → 0.378 and recall at 0.35 0.511 → 0.570 with higher precision (0.677 → 0.725); 8 photos whole-worker p50 2.96 s (server CPU, Nano) → 1.37 s. The geometry fixes (stages D and R) cut the synthetic centre error median from 0.317 to 0.201 m on 100 rooms. None of this is real-room accuracy: no measured room exists.
- **Go / no-go.** Go, with the owner's permission, for merging the branch and for the worker-only GPU switch with `MOVELOGIC_CV_PROPOSAL_VERSION=2` and `MOVELOGIC_EXTENDED_CATEGORIES=0`. No-go for extended categories (v3) in production until a review and editor pass on a device and an app release with `EXTENDED_PROPOSALS_ENABLED`. No claim of spatial accuracy until `bench/real_bench.py` has run on measured rooms.
- **Staging, left running on the RTX 4090 server, 127.0.0.1 only.** Projects `movelogic-staging` (API on 127.0.0.1:7418, database, SSH tunnel, CPU fallback) and `movelogic-worker-staging` (GPU worker on 127.0.0.1:7417, sshd stand-in). At 21:55 MSK `/ready` reported worker and fallback ready; the GPU worker counted 240 succeeded, 0 failed, 0 out of memory. Shut down with `docker compose -p movelogic-staging ... down` and `docker compose -p movelogic-worker-staging ... down` from `~/movelogic-cv/src-g` with both env files (deploy/README.md, "Staging on the RTX 4090 server").
- **Switch** (deploy/README.md, section "Remote GPU worker", the switch steps 0–6): back up the database and record the running images; on the GPU host `docker compose -f deploy/compose.worker-gpu.yaml --env-file <private env> up -d --build` and wait for `/health` `ready` with `cuda:NVIDIA GeForce RTX 4090`; on the API host add the `MOVELOGIC_TUNNEL_*` values and run `docker compose -f compose.yaml -f deploy/compose.prod.yaml -f deploy/compose.remote-worker.yaml up -d --build vision vision-cpu api`; check `/ready` and one smoke scan. Stop if the smoke scan is served by `cpu`, the GPU worker's `failed` or `out_of_memory` counters grow, or 8-photo p95 exceeds 3 s.
- **Rollback**: `docker compose -f compose.yaml -f deploy/compose.prod.yaml up -d --build vision api`, then `... -f deploy/compose.remote-worker.yaml rm -sf vision-cpu`; the database and stored scans are untouched. Model rollback without a rebuild: `MOVELOGIC_SEG_MODEL=rf-detr-seg-nano` in the GPU host's env file and step 2 again. Code rollback ref: `c090a54`.
- **Owner decisions pending:** (1) permission for the worker-only GPU switch; (2) the restricted tunnel user and key on the GPU host; (3) whether the GPU host's shared use (CI runners, other containers) is acceptable for judging; (4) Seg XLarge/2XLarge licence (unused; README and FAQ disagree); (5) whether unknown obstacles should stay unconfirmed after review (v3 only); (6) the larger position-uncertainty rings in the editor; (7) measured rooms with consent for `real_bench.py`.

## Studio V6.4 interface update, 2026-11-28

- The current working tree uses the V6.4 mineral palette and Inter. The home page leads to the assistant and new-space modes. The account entry uses inline password sign-in, and the editor has a tablet sidebar. See [SCREENS.md](SCREENS.md) for the implementation and visual verification scope.
- Studio V6.4 (`d9dad92`) is development checkpoint #3 in the team project `d31kfe9p`. All 85 remote files were pulled back and verified against the upload. A public release is pending.
- The API is live at `https://lecodes.lumnex.ru`. Docker Compose project `movelogic` has its own database and an API listener on `127.0.0.1:7318`. The existing Nginx stream map routes only this hostname to the new loopback TLS listener, with the existing site checked before and after reload. On the server, `sudo bash "$HOME/movelogic.xF9xaO/movelogic-nginx.sh" rollback` removes the MoveLogic route and listener. The manually issued certificate expires on 2027-02-26 and needs manual renewal. LeCodes project keys require the owner's explicit approval.
- The first vision image export was stopped at the owner's request. The rebuilt worker uses pinned Linux x86-64 CPU wheels and explicitly gives its unprivileged user read access to the Python sources. The API, worker, and database are healthy. An authenticated synthetic planner request returned a route, and the same request without a token returned 401. A single open-source photo completed in 5.96 seconds over an SSH tunnel and in 5.68 seconds over public HTTPS, with a signed JPEG preview and expected access-control responses. The iPhone run is pending.
- The user approved adding `PUBLIC_MOVELOGIC_API` and `MOVELOGIC_API_SECRET` to team project `d31kfe9p`. The current LeCodes CLI login can clone the project but the platform rejected the secret write for insufficient rights. Both keys remain missing and require a project-owner login. The downloaded checkpoint passed both live headless app flows using temporary local settings and the public API.
- Development checkpoint #4 adds actionable photo review, collision diagnostics and the comparison accessibility map. Checkpoint #5 extends the assistant to window access, moving the sofa to a different wall, and follow-up alternatives. Local tests ran the updated Rust and Python stack. The public server still runs the previous backend image until SSH access is restored for a scoped rollout. Team settings show the current account as a developer, so the application keys still require the LeCodes project owner. See [SUBMISSION.md](SUBMISSION.md) for iPhone verification and recording steps.
- All three LeCodes keys are present. The public API readiness check returns HTTP 200. The browser preflight with `Origin: https://le.codes` returns HTTP 405 and lacks CORS headers. Confirm the preview origin and configure that exact origin on the MoveLogic deployment when SSH is available. V6.4 work covers capture, processing, navigation, project actions, welcome and assistant controls. The source frames, verification and pending visual work are tracked in [V64.md](V64.md).

Written 2026-11-27 at about 20:00 Moscow time, when the LeCodes48 contest stage starts. It is the full operating manual for the next agent (Codex, ChatGPT or Claude). Read it together with [AGENTS.md](../AGENTS.md), [contracts/README.md](../contracts/README.md), [ARCHITECTURE.md](ARCHITECTURE.md), [LOGIC.md](LOGIC.md) and [CHANGES.md](CHANGES.md).

## Contest integration update, 2026-11-27

- Work locally on `codex/contest-integration`. Merge `76d7e1f` combines `movelogic-v2` at `5f8480b` and `wip/app-integration` at `ec1500f`. All five component branches were already ancestors of the integration ref. `b4aa1d0` is an ancestor of both and is dated 19:34:47 MSK. Sections 1–5 below record the earlier handoff. The contest track and evaluation PDFs have now been checked, and the integration and local P0 scenario have been reproduced.
- LeCodes 2.14.3 compiles the combined app. The integrated client calls v2; the old v1 recognition code and legacy editor entry point were removed. The two live tests in `prep/labs/e2e/` run against the real Rust API. Guest photo upload, CV, review, plan playback, saving a variant, session restart and comparison work locally. `CHANGES.md` records the results and the scope of the synthetic benchmark.
- Route playback checks swept footprints independently on the client. The assistant has a tab, a guest demo, project and editor entry points, a text chat and a preview before applying a proposal. The built-in rules and Rust-verified drafts work without a hosted model. Optional classification by the LeCodes model is off in local QA. Identical uploaded frames reuse neural inference for their overlays.
- The target device is the owner's iPhone with LeCodes Viewer. The owner chose local verification for this round. A LAN dev build can exercise capture and native 3D with the demo; the complete iPhone scenario still needs an HTTPS Rust endpoint. No project secrets, LeCodes deployment or publication were changed. This checkout has no manifest for the shared LeCodes project. Real-room accuracy remains unverified without consented, measured rooms.
- The [screen inventory](SCREENS.md) follows all 46 original mobile frames and the tablet frame. It maps separate destinations and interaction states and records the remaining design and platform gaps. The original LAN preview was unreachable from iPhone Safari. The replacement personal-hotspot preview served its browser landing page and native bundle from the Mac. Viewer confirmation is pending.

## 1. Situation

- **Contest.** LeCodes48, track "Product". Contest stage 2026-11-27 20:00 → **2026-11-29 19:59 MSK**. What counts is the version published in LeStore by the deadline, plus (regulation 8.2) a link to it, project name, team, short idea, main scenario description, launch instructions if needed, a **screen recording of the main scenario**, and the list of external services and test accounts. External services must work for the whole judging period (regulation 6.6, 8.3). Full regulation: `/Volumes/smokkkkiiii/Projects/Le codes/reference/regulation.txt` on the dev Mac and https://lk.le.codes/storage/docs/regulation.pdf. The full contest task is published at the start in the team's account; nobody has read it yet; check it first.
- **Organisers' answer (forwarded by the user):** Rust backend and Python AI/CV on our own server are allowed; no limit on server-side logic; the mobile app must use LeCodes substantively; the external server and all main functions must work during judging.
- **Product.** MoveLogic turns 1–8 photos of one real room into an editable 3D/2D plan with furniture in metres, lets the person rearrange it, checks collisions, computes how to physically move the furniture (Rust planner) and plays the moves step by step. UI copy is Russian.
- **Repository.** https://github.com/jfghmrr/Le.codes_Hack. Branches:
  - `pre-hackathon` — the team's prototype before this work. Do not rewrite or push to it without the user.
  - `movelogic-v2` — integration branch with everything verified (backend, CV, contracts, docs, interface stubs). Contest start revision (last commit before 20:00 MSK): `b4aa1d0`.
  - `wip/*` — unmerged app work from a parallel workflow (section 4). Not verified together.
- **LeCodes project.** "MoveLogic", handle `ixw8nzig`, created and linked from the dev Mac (`.lecodes/manifest.json`, gitignored). Nothing has been pushed or published to LeCodes yet. Logged-in LeCodes account: the user's (see AGENTS.md for who may publish).

## 2. Verified state on `movelogic-v2`

| Area | State | Evidence (re-run these) |
|---|---|---|
| Contracts v2 (`contracts/`) | Done. Conventions, API v2, token format, 4 JSON Schemas, golden fixtures. Branch `feat/cv-gpu-quality` adds the opt-in SceneProposal v3 (`scene-proposal-v3.schema.json`, extended categories): Rust serves it only on `?proposal_version=3` and down-converts otherwise, the app flag `EXTENDED_PROPOSALS_ENABLED` is off, the worker emits it only for a request with `X-MoveLogic-Proposal-Version: 3` and `MOVELOGIC_EXTENDED_CATEGORIES=1` (stage F); real worker answers in both versions are fixtures in `contracts/fixtures/worker/` | `uvx --from check-jsonschema==0.34.1 check-jsonschema --check-metaschema contracts/*.schema.json` and each fixture against its schema: all ok |
| CV worker (`ai-engine/movelogic_cv/`) | Implemented: RF-DETR Seg masks (Nano on CPU in production; Medium is the GPU image default), Depth Anything V2 Metric Indoor Small depth, floor RANSAC, Manhattan walls, ceiling, object boxes with prior completion, floor-pixel exclusion, blob clustering, depth-bleed guard, SIFT registration through floor frames, fusion, reference-consistency pass, opt-in extended categories as SceneProposal v3, FastAPI `/v2/reconstruct` (version header, warm-up before ready, OOM → 503 retryable), `/v2/progress/{id}`, `/health` (status, model profile, counters) | `uv sync --directory ai-engine --locked --group bench` then `ai-engine/.venv/bin/python -m pytest ai-engine/tests` → 185 passed (2026-11-28, stage V, fresh `git archive` export; without the `bench` group 164 pass and the two pycocotools modules skip) |
| GPU worker (prepared, not deployed) | `ai-engine/Dockerfile.gpu`, `deploy/compose.gpu.yaml`, `deploy/compose.worker-gpu.yaml`, `deploy/compose.remote-worker.yaml` (SSH tunnel), procedures in deploy/README.md. Whole-worker runs on the RTX 4090: 0 errors and 100 % valid answers on 40 sets per GPU profile; 8 photos p50 1.37 s (Seg Medium, v2). Staging through the Rust API on the RTX 4090 server (both GPU modes, tunnel, CPU fallback, malformed input, cancel, restarts) passed; the worker-only staging stack is left running on 127.0.0.1 (API 7418, worker 7417); 8 photos end to end p50 1.7-1.9 s | `ai-engine/bench/results/pipeline-worker-2026-11-28.md`, `ai-engine/bench/results/staging-acceptance-2026-11-28.md`; `bench/pipeline_bench.py`, `bench/staging_acceptance.py`; deploy/README.md "Staging on the RTX 4090 server" |
| CV accuracy, synthetic | Random rooms, 3 photos each, ground-truth masks, depth with ±10 % per-photo scale bias, 3 % smooth warp, 0.3 % speckle. After stage D (`…-W4-*`), 100 rooms (seeds 3000–3099): 99 % photos registered, recall 100 %, precision 97.2 %, 3 duplicates, absolute centre error median 20.1 cm (p90 46), arrangement 9.0 cm (p90 23), centre-to-wall 9.3 cm, width/depth median 5.5/6.0 cm, footprint IoU median 0.60, room size median 16.0 cm, position uncertainty coverage 97 %, 11 overlapping footprint pairs and 2 footprints crossing the room outline (baseline of the stage: centre 31.7 cm, room size 22.7 cm, IoU 0.45). 20 rooms (seeds 1000–1019): centre 16.4 cm (p90 32), room size 9.3 cm. Discrete counts differ slightly on Linux x86-64 (precision 0.948 vs 0.972 on 100 rooms at E9) | `ai-engine/.venv/bin/python -I ai-engine/bench/synthetic_bench.py 20 1000` (also `60 2000`, `100 3000`); results in `ai-engine/bench/results/synthetic-geometry-2026-11-28-*.json`. Measures geometry only, not the neural models |
| CV on real photos | 4 Unsplash interiors (local test only, not in Git): masks correct for sofa, chair, bed (scores 0.89–0.97). Living room: floor found, camera height 1.22 m, ceiling 2.99 m, sofa 1.96 × 0.84 m, chair 0.92 × 0.56 m `partial`. Bedroom: bed 2.05 × 2.12 m. ~0.8 s per photo warm on Apple M4 CPU (8 threads). **Real accuracy is not measured**: no tape-measured rooms yet | `prep/labs/cv/run_pipeline.py OUT PHOTO...` draws masks and a plan |
| Rust API v2 (`backend/`) | Durable PostgreSQL jobs (leases, retries, GC), mlt1 token auth, private frames + signed previews, proposal validation, quotas (daily quota survives deletes), CORS, `/ready`, planner v2 with temporary parking for swaps | `MOVELOGIC_TEST_DATABASE_URL=postgres:///movelogic_test cargo test --locked --manifest-path backend/Cargo.toml` → 76 unit + 18 integration (2026-11-28, stage V, fresh export, local PostgreSQL); `cargo clippy --locked --all-targets -- -D warnings` clean |
| Backend end to end | Real photo → token → upload → job → worker (real models) → proposal → signed preview in 2.4 s; no token 401, foreign owner 404, tampered preview 404, idempotent request_id | `prep/labs/e2e/backend_e2e.py PHOTO` with worker + API running |
| LeCodes app on this branch | **Transitional.** It is still the old prototype UI plus typed stubs of the new interfaces. Compiles and the 2 old flows pass, but its network calls still target removed `/api/v1/*` routes, so recognition and "Как переставить" do not work against the new backend until the `wip/*` app branches are integrated | `lecodes compile --entry main.ts -o /tmp/movelogic.js`, `lecodes test --entry main.ts` |
| Deployment | State of 2026-11-27, superseded: production now runs on `lecodes.lumnex.ru` with the CPU worker (top sections). `deploy/Caddyfile`, `deploy/compose.prod.yaml`, `deploy/README.md`; the CPU worker Dockerfile bakes pinned weights. GPU variants: row above | At handoff no Docker daemon or server was available; the GPU image and compose files were built and run on the RTX 4090 server on 2026-11-28 (deploy/README.md) |

## 3. Architecture in one screen

```
LeCodes app (TS)  ── RPC ──►  LeCodes server functions + platform DB + sign-in   (identity, spaces, variants, gallery,
   │                                                                                apiToken() mints mlt1 tokens)
   └── HTTPS + Bearer mlt1 token ──► Rust API (Axum, PostgreSQL) ── worker key ──► Python CV worker (FastAPI, PyTorch)
```

- Photos never pass through LeCodes (server functions cannot read file bytes; stored-file URLs are public).
- Token: `mlt1.<base64url(JSON {"v":1,"aud":"movelogic-api","sid","uid"|null,"iat","exp"})>.<base64url(HMAC-SHA256(MOVELOGIC_API_SECRET, "mlt1."+payload))>`, 15 min, no padding. The LeCodes `apiToken()` and Rust must agree byte for byte; `prep/labs/e2e/backend_e2e.py` has a reference Python minter.
- Coordinates: metres, +Y up, floor Y=0, origin at the room's inner corner, yaw like LeCodes `Node.eulerAngles[1]` (+90° maps local +X to −Z), width on local X, depth on local Z, front faces local +Z. See contracts/README.md.
- Geometry statuses: `unknown`, `prior`, `estimated`, `partial` are drafts; only `measured` and `user_confirmed` may drive the physical planner.

## 4. Unmerged app work (`wip/*` branches)

A five-track workflow built the new LeCodes app and backend in parallel on top of the interface commit "Общие интерфейсы клиента v2" (fixed signatures in `src/scene/types.ts`, `src/server/types.ts`, `src/api/rust.ts`, `src/server/*.server.ts`, `src/editor.ts openSceneEditor`, `src/publish.ts publishScreen`, `src/scan.ts scanScreen`). Each track committed in its own branch; their own checks are reported in their commits but **nothing was verified together**, and the adversarial review did not run.

| Branch | Content |
|---|---|
| `wip/app-scene-core` | `src/scene/{validate,geometry,convert,demo,check}.ts`, `src/api/rust.ts` client (token cache, upload, polling with backoff, Russian error messages), `tests-unit/` |
| `wip/app-lecodes-backend` | `src/server/db.server.ts` (defineDb + withAuth), `auth.server.ts` (email code, password, apiToken HMAC), `spaces.server.ts`, `gallery.server.ts`, `access.server.ts`, `crypto.ts`, `scene.ts`, server flow tests |
| `wip/app-capture-review` | `src/scan.ts` (1–8 photos, camera/gallery, tips, privacy note), processing screen, `src/review*.ts` (mask overlays, 2D plan, inspector, scale reference) |
| `wip/app-editor-planner` | `src/editor*.ts` on SceneDocument v2, `src/catalog.ts`, planner calls and playback |
| `wip/app-shell-social` | `main.ts`, welcome and sign-in, spaces library, gallery, profile, publish screen, design tokens in `src/ui.ts`, Manrope fonts (`assets/fonts`, `FONT-NOTICES.md`) |
| `wip/app-integration` | **Start here.** The integrator merged all five branches onto `movelogic-v2` (five merge commits); the workflow was stopped before its fix-up and review phases |

**State of `wip/app-integration`, checked at handoff in an isolated export** (`git archive` into a folder outside the repo, then `lecodes update --local --no-shells --no-cli`): `lecodes compile --entry main.ts` builds a 1020 KB bundle with the new screens (73 modules; server files type-check; warning: `PUBLIC_MOVELOGIC_API` unset); `lecodes test --entry main.ts` → **10/10 flows pass** (editor, gallery, photos, review, scan, shell, server, server-limits, server-pages, server-token); `lecodes test --dir tests-unit --entry tests-unit/main.ts` → 2/2 pass. The LeCodes `apiToken()` known-answer vectors (`tests/server-token.flow.json`, key `mlt1-contract-test-secret-0123456789abcdef`) are byte-identical to the Python reference minter in `prep/labs/e2e/backend_e2e.py`, whose tokens the Rust API accepted end to end. Not done: adversarial review, phone test, design pass. Cleanup left: delete the dead `src/recognition.ts` (no imports, still calls `/api/v1`) and the legacy `openEditor` export in `src/editor.ts`.

**Pitfall: compile in the right folder.** Agent worktrees under `.claude/worktrees/` sit inside the main checkout, which is linked to LeCodes; `lecodes compile/test` run inside such a worktree walked up to the main checkout's project and built the OLD app (the bundle had none of the new screens). The parallel agents' own "compile/tests pass" claims may therefore describe the main checkout. Always verify a branch in a separate clone or an isolated export (as above), or in the main checkout after merging.

**How to finish the integration:** merge `wip/app-integration` into `movelogic-v2` (fast-forward or `--no-ff`), apply the cleanup, run the checks above plus `lecodes render` at 390×844 and 768×1024 and look at the PNGs, then review, especially:

1. `apiToken()` in `src/server/auth.server.ts` against the Rust verifier: mint a token with the server function and call the Rust API (known-answer test).
2. Ownership checks on every server function (foreign → 404), sanitized gallery snapshots (no scan ids, observation ids, confidences, uncertainty), no email leaks, input limits, `MOVELOGIC_API_SECRET` never in the app bundle (LeCodes compile fails on leaks; still check).
3. Planner playback must accept a repeated object id in `ordered_steps`: the Rust planner parks an object aside (`temporary: true`) and moves it again later. The integrated editor already shows such steps ("временно в сторону"); check `PlanStep` in `src/scene/types.ts` carries the optional field too.
4. Estimates shown as estimates, no dead buttons, no fake data, no browser/Node APIs.

## 5. Remaining work (priority order, with acceptance)

**P0, needed for submission**

1. Read the official contest task (published at 20:00) and adjust scope if it adds requirements.
2. Finish the app integration from `wip/app-integration` (section 4). Accept: compile + all flows + unit entry green in a correctly rooted folder; every screen reachable; review items fixed; dead legacy code removed.
3. Local end to end with LeCodes: `lecodes dev` (server functions run locally on `.lecodes/db`, keys from `.env`), Rust API, worker. Accept: sign in or guest → scan (gallery photos) → processing with stages → review → confirm → editor → move → "Как переставить" → playback → save variant → reopen.
4. Deploy the server (`deploy/README.md`). Needs a Linux host (≥ 8 cores, ≥ 8 GB RAM) and a domain from the user. Accept: `https://<domain>/ready` 200 from outside, `backend_e2e.py` passes against it.
5. LeCodes keys (owner only): `lecodes secrets set MOVELOGIC_API_SECRET` (same value as the server) and `PUBLIC_MOVELOGIC_API=https://<domain>`. Then `lecodes push` and test on a phone (camera, 3D, gestures) via `lecodes dev` QR or the viewer.
6. With the user's explicit approval only: `lecodes publish`, check the LeStore card, record the screen video of the main scenario, fill the submission form (regulation 8.2), provide test access. Leave the last hours for fixes, not features.

**P1, quality**

7. Real-room benchmark: rooms with consent, 3–6 overlapping photos each, measured walls, openings and furniture positions in the format `ai-engine/bench/real-room.schema.json` → `bench/real_manifest.py` (private manifest, split by building) → `bench/real_bench.py run … --split val`. Report raw and after one reference length; open the test split once per final candidate. No room has been measured yet.
8. Furniture beyond COCO: OWLv2 base (Apache-2.0, pinned in `ai-engine/models.json` as experimental; resume with `ai-engine/.venv/bin/python -I ai-engine/fetch_models.py --only owlv2-base-patch16-ensemble`) on one keyframe with prompts wardrobe / chest of drawers / desk / bookshelf / nightstand / armchair / tv stand; 3D points from the box minus floor and wall planes; widen the category enum in `contracts/scene-proposal.schema.json`, `backend/src/schema/proposal.rs` and `src/scene/types.ts` together.
9. AR capture (needs a phone): ARScene `captureFrame()` + floor hit-test grid → screen-to-floor homography; AR floor points calibrate the depth scale (see the research brief §F). Add optional AR fields to ScanCapture in all three layers.
10. Robust multi-cue scale fusion (research brief §A/B formulas); ceiling below 2.5 m (SP 54.13330.2022 minimum) as a warning cue, never a silent correction.
11. Planner: non-rectangular rooms, door keep-clear zones from `openings`, door width/height checks.
12. Design pass against Figma `KDjd3I3q4nz9V2wTxf41kk` once access works (section 7).

**P2**

13. MoGe-2 ViT-S A/B (MIT + Apache-2.0, weights pinned as experimental). The current MoGe release pulls Gradio and a CUDA GEMM library; vendor only the MoGe-2 inference code instead of installing the package.
14. Kaggle fine-tune of RF-DETR Seg for extra classes (needs the user's Kaggle token; licence-clean data only; no private photos).
15. AI layout suggestions through LeCodes `ai.send` (Anthropic models; costs the owner's credits); every suggested pose must pass the geometry check and the planner.
16. CPU export (ONNX Runtime / OpenVINO) only after FP32 parity on real photos.

## 6. Commands

```sh
# one-time (`--group bench` adds pycocotools for the COCO/LVIS bench tests; without it 21 of them skip)
uv sync --directory ai-engine --locked --group bench
ai-engine/.venv/bin/python -I ai-engine/fetch_models.py           # RF-DETR + Depth Anything, ~235 MB, resumable
lecodes update --local --no-shells --no-cli                        # SDK types into .lecodes/types (gitignored)
export PATH="$HOME/.cargo/bin:$PATH"                               # rustc/cargo live there on the dev Mac

# run (repo root, after: set -a; . ./.env; set +a)
uv run --directory ai-engine --locked uvicorn worker:app --host 127.0.0.1 --port 7317
cargo run --locked --manifest-path backend/Cargo.toml
lecodes dev --entry main.ts

# test
ai-engine/.venv/bin/python -m pytest ai-engine/tests
MOVELOGIC_TEST_DATABASE_URL=postgres:///movelogic_test cargo test --locked --manifest-path backend/Cargo.toml
lecodes compile --entry main.ts -o /tmp/movelogic.js && lecodes test --entry main.ts
ai-engine/.venv/bin/python -I prep/labs/e2e/backend_e2e.py PHOTO.jpg
```

`.env.example` lists every variable. The dev Mac has a filled `.env` (mode 600, gitignored) with locally generated secrets, PostgreSQL 16 (Homebrew) with databases `movelogic_dev` and `movelogic_test`, and the weights in `~/.cache/movelogic-models`.

## 7. Environment facts and pitfalls

- **Network on the dev Mac is slow and drops** (~60 KB/s from PyPI/Hugging Face). Use the resumable `fetch_models.py`; git-URL installs broke mid-transfer.
- **Claude Code's auto-mode safety check** refused a direct `uv pip install` from a git URL outside the lockfile. Add dependencies through `pyproject.toml`/`uv.lock` instead.
- **LeCodes runtime:** not a browser, not Node. App `fetch` has sync `json()`, a `timeout` option, no abort; FormData file parts go as `application/octet-stream`; an app `File` has only name and size. Server functions: 30 s limit, cannot read uploaded bytes; stored-file URLs are public; app code may read only `PUBLIC_*` keys; only the project owner sets secrets; `lecodes test` runs its own backend on `.lecodes/test-db`; headless tests cannot prove camera, AR or native 3D. Local docs mirror (2026-11-25, identical to live on 2026-11-27): `/Volumes/smokkkkiiii/Projects/Le codes/reference/lecodes-docs/`.
- **Camera:** `CameraView.takePhoto()` returns only a JPEG; whether EXIF (focal length) survives is unknown, so intrinsics fall back to an assumed 26 mm equivalent and the proposal says so (`intrinsics_assumed`).
- **Depth convention:** Depth Anything V2 metric predicts planar Z (training converts Hypersim distance to depth with f = 886.81 px at 1024×768, ~60° HFOV). Its scale is an estimate (`scale_unverified`) until the person types one real length.
- **Figma:** the Framelink connector's token has expired; the official Figma connector is logged in as the user's account without edit access to the file. The user must share edit access or refresh the token. Do not claim you saw the mockups otherwise.
- **Docker:** Docker Desktop is installed but its daemon was not running; nothing was built.
- **Rust toolchain** is in `~/.cargo/bin` (not on PATH by default). `deslop-please` is installed and reports one old field-leak in `backend/src/planner/search.rs`.

## 8. Rules from the user (also in AGENTS.md)

- Answer the user in English; UI copy Russian; project docs English (README and STATUS stay Russian for the team and jury).
- Git identity `coder-smookki <medved3loy@yandex.ru>` (set in the repo config). Commit titles: Russian, one short line, no body, no co-author trailer. Push work branches; never push to `pre-hackathon`, never force-push or publish without the user's explicit OK. The one-time author rewrite of this session's earlier commits was approved and done at handoff.
- Verify facts against current docs (Context7 for libraries, primary sources for licences). Never present estimated geometry as measured; never invent metrics; keep provenance honest (pre-hackathon vs contest work by timestamps).
- Licences: production code and weights must allow commercial use. Excluded: UniDepth, DUSt3R/MASt3R, original VGGT, SuperPoint, Mask2Former/SegFormer model-zoo weights, YOLO/Ultralytics (AGPL) unless licensed, ScanNet++/Replica data.
- Privacy: user photos go only to our server; no uploads to Kaggle, notebooks or third-party APIs; logs carry no images, tokens or EXIF.

## 9. Blockers that need the user

| Blocker | Unblocks |
|---|---|
| Server host + domain (+ SSH access) | deployment, phone testing against real backend, judging |
| Phone with the LeCodes viewer | camera, AR, native 3D and gesture checks |
| Tape-measured rooms with consent | honest real accuracy, scale tuning |
| Figma write access, only if edits are requested | design edits; read access was verified through the official connector |
| LeCodes project owner setting secrets; approval to publish | release |
| Kaggle API token (optional) | fine-tuning extra classes |
