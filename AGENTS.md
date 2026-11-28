# Instructions for coding agents (Codex, ChatGPT, Claude)

MoveLogic: a LeCodes48 hackathon app (LeCodes SDK + TypeScript) with a Rust API and a Python CV worker. Deadline: the LeStore release by **2026-11-29 19:59 Moscow time**.

## Read before changing anything

1. [docs/HANDOFF.md](docs/HANDOFF.md) — current state, what was verified and how, unmerged branches, remaining work, blockers.
2. [contracts/README.md](contracts/README.md) — data contracts, coordinate and yaw conventions, API v2, token format.
3. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/LOGIC.md](docs/LOGIC.md), [docs/CHANGES.md](docs/CHANGES.md).
4. [README.md](README.md) (Russian) — run and test commands; [STATUS.md](STATUS.md) (Russian) — short status.
5. [prep/provenance.md](prep/provenance.md) — what existed before the contest, third-party components and licences.

Keep these documents current after every substantive change: update ARCHITECTURE/LOGIC when behaviour changes, add a dated entry with real check results to CHANGES.md, and refresh HANDOFF.md before you stop.

## Rules

- **Work independently:** do not start subagents or run parallel agent workflows.

- **Language:** UI copy in Russian; project docs in English (README and STATUS stay Russian for the team and jury); reply to the user in English.
- **Git:** identity `coder-smookki <medved3loy@yandex.ru>` (repo config). Commit titles in Russian, one short line, no body, no co-author trailer. Work on `movelogic-v2` or a feature branch and push the work branch. Never push to `pre-hackathon`, never force-push, never rewrite history without the user's explicit OK.
- **LeCodes:** never run `lecodes publish` or change project secrets without the user's explicit OK; `lecodes push` to the preview backend is fine once the app compiles and tests pass. The runtime is not a browser or Node: use only APIs that exist in `.lecodes/types` (generate with `lecodes update --local --no-shells --no-cli`).
- **Contracts first:** any change crossing TS / Rust / Python goes into `contracts/` (schema + fixture) and all three validators in the same change.
- **Honesty:** never present estimated geometry as measured, never invent metrics, mark unverified claims, keep pre-hackathon and contest work separable by commit timestamps.
- **Licences and privacy:** production code and weights must allow commercial use (see HANDOFF §8 for exclusions). User photos go only to our own server; never to Kaggle, notebooks or third-party APIs. No secrets, photos or `.env` in Git.
- **Proof:** run the checks in HANDOFF §6 that cover your change and report real results. Headless LeCodes tests do not prove camera, AR or native 3D; say so.
