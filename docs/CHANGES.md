# Change history

Times are Moscow time. The LeCodes48 contest stage starts on 2026-11-27 at 20:00; everything before that line is pre-hackathon preparation of the team's own prototype (see [prep/provenance.md](../prep/provenance.md)).

## 2026-11-27 (pre-hackathon)

### Baseline and environment (17:20–17:50)

- Cloned `jfghmrr/Le.codes_Hack` at `f8d010e` (branch `pre-hackathon`), work branch `movelogic-v2`.
- Baseline checks: `lecodes compile --entry main.ts` (504 KB bundle) and `lecodes test --entry main.ts` (2 flows) pass; `cargo test --locked --manifest-path backend/Cargo.toml` 5/5 planner tests pass.
- Verified in SDK 2.14.5 types: `CameraView.takePhoto()` returns only a JPEG `File`; `ARScene` offers planes, hit tests and `captureFrame()`; the platform has server functions, a database and sign-in; server functions cannot read uploaded file bytes and stored-file URLs are public.
- Linked the folder to a new LeCodes project `MoveLogic` (`ixw8nzig`) at the user's request. Nothing pushed.

### Contracts v2 (`659d09f`, 17:59)

- `contracts/`: conventions, API v2, token format, JSON Schemas for ScanCapture, SceneProposal, SceneDocument, ScanStatus, golden fixtures. All schemas pass the 2020-12 metaschema and the fixtures validate (`check-jsonschema 0.34.1`).

### CV worker v2 (`212717e` 18:18, `d44728f` 18:27, `0022f6b` 18:30)

- Replaced the bbox-only worker with `ai-engine/movelogic_cv`: masks, metric depth estimate, floor/walls/ceiling, object boxes with honest prior completion, SIFT registration of photos through their floor frames, fusion, SceneProposal v2, internal HTTP API (`/v2/reconstruct`, `/v2/progress`, `/health`).
- Depth convention checked against the Depth Anything V2 training code: Hypersim distance is converted to planar depth (f = 886.81 px at 1024×768).
- Pinned weights in `ai-engine/models.json` with a resumable fetcher; added `opencv-python-headless`, dev deps `pytest`, `jsonschema`, `httpx`.
- Tests: `ai-engine/.venv/bin/python -m pytest tests/` → 14 passed. Synthetic ray-cast rooms with exact ground truth: floor height within 2 cm, walls within 5 cm, object boxes within 20 cm / 25 cm; a three-photo L2 run registers every photo, keeps the unseen wall `bounded`, fuses each object from ≥ 2 photos and validates against the schema.
- Not yet verified: real photos (weights still downloading over a slow link), runtime on the production CPU.

### Shared client interfaces (`958c3ef`, 18:33)

- `src/scene/types.ts`, `src/server/types.ts`, typed stubs for scene validation/geometry/conversion/demo, the Rust API client, LeCodes server functions, `openSceneEditor`, `publishScreen`. App compiles, 2 flows pass.

### Commit identity (19:03)

- Repository Git identity set to `coder-smookki <medved3loy@yandex.ru>` (worktrees share it). Earlier commits carry the unconfigured machine identity `smokkkkiiii@MacBook-Air-smokkkkiiii.local`; by the user's decision they are rewritten once, after the Rust and workflow branches are merged (author and committer only, dates kept), followed by one force-push of `movelogic-v2` and an update of the commit IDs quoted in these docs.

### In progress

- Rust API v2 (durable jobs, token auth, previews) by a subagent in a separate worktree.
- App v2 and LeCodes backend by a five-track workflow, then integration and review.
