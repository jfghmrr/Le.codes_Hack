# Deploying the MoveLogic server

The LeCodes app and its platform backend are released with `lecodes publish`. This folder covers the MoveLogic Rust API, CV worker and PostgreSQL. The Caddy files are a standalone deployment example. The existing production API is behind shared Nginx, with its own Compose override and a loopback backend. Use the [existing production acceptance procedure](#existing-production-acceptance-procedure) for that installation.

## Contest production profile: CPU only

Use the existing Nginx installation and its local worker, with RF-DETR Seg Nano FP32 at 0.35 and Depth Anything V2 Metric Indoor Small. The base Compose worker explicitly selects CPU and disables experimental categories. Keep `MOVELOGIC_CV_PROPOSAL_VERSION=2` and leave `MOVELOGIC_VISION_FALLBACK_ORIGIN` empty for this single-worker deployment. The API must address the local `vision` service. Exclude the GPU and remote-worker overlays from this deployment.

Before replacing any service, record its image digest and exact Compose files, preserve PostgreSQL and scan storage and verify a database backup on an isolated instance. After owner approval, replace only MoveLogic's worker and API using their existing project and file list. Verify the worker reports CPU and ready, run an actual scan with 1/3/6/8 frames, confirm preview access, and run the app with the temporary GPU endpoint entirely unreachable. Verify restart, queue recovery and existing project access. For rollback use the retained CPU/API images and prior configuration with the original volumes.

The RTX 4090 is reserved for time-bounded research through 29 November 2026 at 20:00 MSK. Its previous staging results and the GPU overlays below are retained as research and optional reference. The contest service remains on permanent CPU infrastructure throughout judging.

## Requirements

- A Linux host with Docker Engine + Compose v2.24+ (for `!reset`), ≥ 8 CPU cores and ≥ 8 GB RAM (the worker keeps two models in memory and runs on CPU).
- A domain with an A/AAAA record pointing at the host; ports 80 and 443 open.

## Steps

1. Copy the repository to the host and create `.env` from `.env.example`. Generate secrets with `openssl rand -base64 48` for `MOVELOGIC_API_SECRET` (the same value goes to the LeCodes project key of that name) and `MOVELOGIC_WORKER_KEY`; set `POSTGRES_PASSWORD`, `DATABASE_URL`, `MOVELOGIC_DOMAIN`, `MOVELOGIC_ACME_EMAIL`, `MOVELOGIC_PUBLIC_URL=https://<domain>`.
2. `docker compose -f compose.yaml -f deploy/compose.prod.yaml up -d --build` (the worker image downloads and checks the pinned weights at build time).
3. Wait for `docker compose ps` to show the worker healthy, then check `https://<domain>/health` and `/ready`.
4. In the LeCodes project set the keys `MOVELOGIC_API_SECRET` (secret) and `PUBLIC_MOVELOGIC_API=https://<domain>` with `lecodes secrets set` (owner only), then push.
5. From a phone outside the host's network: open the app, scan a room, confirm the scan reaches `ready`.

## Browser preview

The browser sends an `OPTIONS` preflight before a cross-origin scan upload because the request carries an `Authorization` header. Configure `MOVELOGIC_CORS_ORIGINS` with the exact browser origin shown in the request, such as `https://le.codes` for the LeCodes editor, then recreate the API service to load the setting. The configured origins are comma-separated scheme/host/port values. Native Viewer requests do not need browser CORS.

```sh
curl -i -X OPTIONS https://<domain>/api/v2/scans \
  -H 'Origin: https://le.codes' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: authorization,content-type'
```

Expect HTTP 200, an `Access-Control-Allow-Origin` header matching the request's origin and an `Access-Control-Allow-Headers` header allowing Authorization. An origin absent from the allowlist must get no `Access-Control-Allow-Origin` header. A passing `/ready` only checks the server's dependencies and is independent of this preflight.

## Operations

- Logs: `docker compose logs -f api vision` (no photos, tokens or EXIF are logged).
- Backups: `docker compose exec db pg_dump -U movelogic movelogic > backup.sql` daily; photos are short-lived and not backed up.
- Restart safety: jobs survive API restarts (leases in PostgreSQL); the worker reloads models on start and reports `loading` until ready.

## GPU worker (prepared 2026-11-28, not deployed)

Built and checked on the RTX 4090 server only: image build, `docker compose config` of every combination below, the worker container's health and real requests. No production host was changed and no switch was made; that needs the owner's permission.

The GPU image is `ai-engine/Dockerfile.gpu`: the same worker code, torch 2.15.0+cu134 and its CUDA wheels pinned by hash (`ai-engine/gpu/requirements-cuda134.txt`), everything else by hash from `uv.lock`, non-root (uid 65534). Weights are not baked in; a host directory is mounted read-only at `/models` and `gpu/entrypoint.sh` checks the sha256 of every file the configured profile loads before the worker starts. `/health` answers `loading` until the models are loaded and one synthetic warm-up scan has run, then `ready` with a `profile` (worker version, device, segmentation model and threshold, depth model revision, extended detector, proposal versions) and job counters. The Rust API reads only `status`.

Fetch the weights once into the host directory (`MOVELOGIC_MODEL_DIR=<dir> python -I ai-engine/fetch_models.py --only <name>` for `rf-detr-seg-medium`, `depth-anything-v2-metric-indoor-small`, and with extended categories `owlv2-base-patch16-ensemble` and `sam2.1-hiera-tiny`).

### Profiles

| Profile | Files | Worker settings |
| --- | --- | --- |
| CPU (production today) | `compose.yaml` [+ `deploy/compose.prod.yaml`] | image from `ai-engine/Dockerfile`, weights baked in; `MOVELOGIC_DEVICE` unset (cpu), Seg Nano at 0.35, extended categories off |
| Single GPU host | `compose.yaml` [+ `deploy/compose.prod.yaml`] + `deploy/compose.gpu.yaml` | `MOVELOGIC_VISION_TAG=<git short sha>`, `MOVELOGIC_MODEL_HOST_DIR=<weights dir>`, defaults `MOVELOGIC_DEVICE=cuda`, `MOVELOGIC_SEG_MODEL=rf-detr-seg-medium` (threshold 0.35 from the registry), `MOVELOGIC_EXTENDED_CATEGORIES=0`, `MOVELOGIC_TORCH_THREADS=8` |
| Worker only, GPU host | `deploy/compose.worker-gpu.yaml` on the GPU host; `compose.yaml` + `deploy/compose.prod.yaml` + `deploy/compose.remote-worker.yaml` on the API host | GPU host: the single-host settings plus `MOVELOGIC_WORKER_KEY` (the API's value) and `MOVELOGIC_WORKER_PORT` (default 7317, published on 127.0.0.1 only). API host: `MOVELOGIC_TUNNEL_TARGET=<user>@<gpu host>`, `MOVELOGIC_TUNNEL_KEY_FILE`, `MOVELOGIC_TUNNEL_KNOWN_HOSTS`, optional `MOVELOGIC_TUNNEL_PORT` |
| CPU fallback | part of the worker-only row: `deploy/compose.remote-worker.yaml` keeps the CPU worker on the API host as `vision-cpu` and sets `MOVELOGIC_VISION_FALLBACK_ORIGIN=http://vision-cpu:7317` | as CPU. An attempt goes to it when it reports `ready` and the GPU worker does not, or when the attempt is a retry (see Failure behaviour). Measured on the RTX 4090 server's CPU (8 threads, Seg Nano): 1 photo p50 0.34 s, 8 photos p50 3.1 s. The production host's CPU was not measured |

`MOVELOGIC_EXTENDED_CATEGORIES=1` only loads the extended detector (OWLv2 + SAM 2.1). On the whole-worker benchmark peak VRAM was 1398 MiB allocated / 1764 MiB reserved with it and 428 / 924 MiB without it (Seg Medium). Jobs get v3 only when the Rust gate `MOVELOGIC_CV_PROPOSAL_VERSION=3` asks for it; with the default 2 the worker answers exactly v2 and never runs the extended pass.

### Remote GPU worker: the API and the database stay on their host

The API reaches the worker through one SSH session that only forwards a port. SSH gives encryption, integrity and the GPU host's identity (pinned `known_hosts`, no trust on first use); the worker key in every request is still checked by the worker. No CV port is public: the worker listens on the GPU host's 127.0.0.1, and the forward on the API host exists only inside its compose network (the `vision` service; the API keeps `MOVELOGIC_VISION_ORIGIN=http://vision:7317`).

On the GPU host (owner, once): a system user without a shell, and in its `authorized_keys` one dedicated key that can do nothing but forward to the worker:

```
restrict,port-forwarding,permitopen="127.0.0.1:7317" ssh-ed25519 AAAA... movelogic-api-tunnel
```

On the API host: generate that key pair (`ssh-keygen -t ed25519 -N '' -f <file>`), store the private key with `install -m 0600 -o 10001 -g 10001` (the tunnel container runs as uid 10001), and write `known_hosts` from a host key fingerprint checked out of band (`ssh-keyscan -t ed25519 <gpu host>`, compared with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` run on the GPU host). Never commit either file.

Switch to the worker-only GPU mode (only with the owner's permission; nothing below has been run on the production host):

0. Record what runs now, for the rollback: on the API host `git rev-parse --short HEAD`, `docker compose -f compose.yaml -f deploy/compose.prod.yaml images`, and a database backup (`docker compose exec db pg_dump -U movelogic movelogic > backup-<date>.sql`). Keep the current `.env`.
1. GPU host, once: the restricted tunnel user and key as above, the weights directory (`fetch_models.py --only rf-detr-seg-medium` and `--only depth-anything-v2-metric-indoor-small`, then `fetch_models.py --check` for both), and a private env file (mode 0600) with `MOVELOGIC_WORKER_KEY` (the API host's value), `MOVELOGIC_VISION_TAG=<git short sha>`, `MOVELOGIC_MODEL_HOST_DIR=<weights dir>`. Leave `MOVELOGIC_EXTENDED_CATEGORIES` unset (0).
2. GPU host: `docker compose -f deploy/compose.worker-gpu.yaml --env-file <private env> up -d --build`. Wait for `docker inspect --format '{{.State.Health.Status}}' movelogic-worker-vision-1` = `healthy` (on staging: worker ready 7.7 s after start, docker reports healthy at its next 10 s check). Then `curl -s 127.0.0.1:7317/health` must show `"status":"ready"`, `"device":"cuda:NVIDIA GeForce RTX 4090"`, `"segmentation":{"model":"rf-detr-seg-medium","threshold":0.35,...}`, `"proposal_versions":[2]`, and `ss -lnt` must show the port on 127.0.0.1 only.
3. API host: in `.env` add `MOVELOGIC_TUNNEL_TARGET=<tunnel user>@<gpu host>`, `MOVELOGIC_TUNNEL_KEY_FILE`, `MOVELOGIC_TUNNEL_KNOWN_HOSTS` (and `MOVELOGIC_TUNNEL_PORT` if sshd is not on 22); keep `MOVELOGIC_CV_PROPOSAL_VERSION=2`. Check the tunnel key by hand first: `ssh -i <key> -o UserKnownHostsFile=<known_hosts> -o StrictHostKeyChecking=yes -N -L 127.0.0.1:17317:127.0.0.1:7317 <target>` and `curl -s 127.0.0.1:17317/health` from a second shell, then stop that ssh.
4. API host: `docker compose -f compose.yaml -f deploy/compose.prod.yaml -f deploy/compose.remote-worker.yaml config --quiet`, then `... up -d --build vision vision-cpu api`. The database and the stored scans are not touched. `vision` becomes the tunnel, `vision-cpu` is the CPU worker, the API is recreated with `MOVELOGIC_VISION_FALLBACK_ORIGIN=http://vision-cpu:7317`.
5. Verify: `curl -s https://<domain>/ready` = `{"database":"ok","fallback_worker":"ready","status":"ready","storage":"ok","worker":"ready"}` (the CPU worker takes about 20 s to load). One smoke scan from a test account (`prep/labs/e2e/backend_e2e.py` with a test photo, run on the API host with Python and `requests`, `PUBLIC_MOVELOGIC_API=https://<domain>` and the API secret from the env): `ready`, preview 200, tampered preview 404, another owner 404. The proposal's `pipeline.device` must start with `cuda`; on the GPU host the worker's `counters.succeeded` grows by one per scan.
6. Watch the first real jobs: `docker compose logs -f api vision` on the API host (a line `using the fallback CV worker` means the GPU path is down), counters in the GPU worker's `/health`, `nvidia-smi` on the GPU host.

Expected latency, measured on the staging stack where the API and the GPU worker run on the same machine and the tunnel crosses a local Docker network (`ai-engine/bench/results/staging-acceptance-2026-11-28.json`, two Seg Medium series of 20 and 60 scans): end to end through the API, p50 / p95, 1 photo 0.25-0.31 s / 0.38-0.76 s, 3 photos 0.71-0.75 s / 0.79-1.02 s, 6 photos 1.30-1.44 s / 1.36-1.87 s, 8 photos 1.68-1.86 s / 1.90-2.20 s. Between two real hosts every upload also crosses the tunnel, and that transfer was not measured; the COCO test photos are 0.1-0.3 MB each, phone photos are usually several times larger. For comparison, the CPU worker through the same API with the GPU side down: 1 photo 0.54 s, 8 photos 4.6 s p50 (Seg Nano, 4 threads, the RTX 4090 server's CPU, 2 scans per size; the production host's CPU was not measured).

Stop and roll back when: `/ready` does not show `worker: ready` after the GPU worker reports healthy, the smoke scan fails or is served by `cpu`, the GPU worker's `out_of_memory` or `failed` counters grow, or p95 for 8 photos goes above 3 s (2.2 s on staging).

Rollback to the CPU worker on the API host (the same commands as before the switch; no data is lost, stored scans stay readable):
1. `docker compose -f compose.yaml -f deploy/compose.prod.yaml up -d --build vision api` brings back the local CPU worker as `vision` and recreates the API without the fallback origin.
2. `docker compose -f compose.yaml -f deploy/compose.prod.yaml -f deploy/compose.remote-worker.yaml rm -sf vision-cpu` removes the spare CPU worker.
3. Check `/ready` (`worker: ready`, no `fallback_worker`) and one smoke scan (`pipeline.device` = `cpu`).
4. The GPU host's worker can stay up or be stopped with `docker compose -f deploy/compose.worker-gpu.yaml down`; remove the tunnel key line from the tunnel user's `authorized_keys` if the mode is abandoned.
Rolling the model back without a rebuild: set `MOVELOGIC_SEG_MODEL=rf-detr-seg-nano` (and `MOVELOGIC_EXTENDED_CATEGORIES=0`) in the GPU host's env file and run step 2 of the switch again.

Failure behaviour: before each attempt the API asks the GPU worker's `/health`; when it is not `ready` (tunnel or GPU host down, models loading or failed) and the CPU worker is, the attempt goes to the CPU worker. A retry (the GPU worker already failed this scan transiently: 429 while still busy with an abandoned request, 503 out of GPU memory, a timeout, or a connection that broke before the answer arrived, such as a worker killed mid-job; the last one counts as transient since 2026-11-28, before that it ended the scan at once) also goes to the CPU worker when it is ready, because the GPU worker's `/health` stays `ready` in those cases; before this rule every retry went back to the busy GPU worker. The choice is made before anything is sent, so one attempt never reaches two workers; after a timeout the GPU worker may still finish the old request (computed twice, result stored once). With no ready CPU worker, the attempt goes to the GPU worker and its failure is retried with backoff, at most 3 attempts in total (`MAX_ATTEMPTS`). A CUDA out-of-memory error in the worker frees the job's memory and answers 503 (retryable) without restarting the worker. The CPU fallback answers v2 only (no extended categories); a v3-gated API accepts that.


## Existing production acceptance procedure

The production domain, Nginx service, database, storage and API loopback address remain in place. The generic `compose.prod.yaml` Caddy example and its switch/rollback commands above apply to a standalone stack. Confirm the existing Compose project, file list, service names and volume mappings on the production host before preparing an override for that host. Same-host staging and local tests do not establish readiness of the actual two-host route. Record test time, candidate SHA and image digests in the release evidence. This procedure is prepared. Host inventory, a two-host fault drill, a backup restore and production rollout still require verification.

### Restricted SSH session

The production tunnel is a local forward from the API host to the GPU worker's loopback listener `127.0.0.1:7317`. The GPU worker and tunnel ports must stay private. Configure a dedicated account with a valid noninteractive shell, no sudo, Docker group or Docker socket, and one authorized public key. The private key stays readable only by the tunnel container UID (10001) on the API host. Pin the GPU host key independently before enabling the tunnel. Review the GPU host's existing login and address restrictions before appending a targeted rule.

On the GPU host, prepare this `sshd_config` fragment for the dedicated account. Use the host's actual worker port in both `PermitOpen` and the authorized key if it differs from 7317.

```sshdconfig
Match User movelogic-tunnel
    PubkeyAuthentication yes
    AuthenticationMethods publickey
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    AllowTcpForwarding local
    PermitOpen 127.0.0.1:7317
    PermitListen none
    AllowStreamLocalForwarding no
    AllowAgentForwarding no
    X11Forwarding no
    PermitTTY no
    PermitTunnel no
    PermitUserRC no
    MaxSessions 0
Match all
```

Use `restrict,port-forwarding,permitopen="127.0.0.1:7317"` on that public key as a second restriction. `MaxSessions 0` denies shell, commands and subsystems while permitting forwarding. Retain a separate administrative session and an owner-accessible saved copy of the original sshd configuration and authorized keys; check file ownership and modes. On the GPU host, an administrator validates the complete effective configuration with `sshd -t` and `sshd -T -C user=movelogic-tunnel,host=<api-host>,addr=<api-source-address>`, verifies the admin user's effective settings, then reloads the existing SSH unit only after approval. Confirm a new admin login before closing the recovery session. Restore the saved files and reload through the existing admin session if account or connectivity checks fail. [OpenSSH sshd configuration](https://man.openbsd.org/sshd_config), [OpenSSH authorized key options](https://man.openbsd.org/sshd#AUTHORIZED_KEYS_FILE_FORMAT).

On isolated staging, use that account only to prove the allowed connection, and verify refusal of unauthorized ports, remote and Unix-socket forwards, command/PTY sessions and an unpinned host key. Test an interrupted SSH session, restoration and recovery with the existing container restart policy and keepalives. Capture recovery time and restart counters. Validate the GPU worker bind, Compose network visibility and device on the remote host; a container-side health check alone omits the forwarding path. Confirm that the staging CPU worker continues serving when the link is down, and that the next healthy new scan selects the GPU again.

### Rollout gates, monitoring and rollback

1. Record the current Git SHA, running API/CPU image digests, exact Compose files and project, service overrides, networks, volume identities, scan schema and public readiness/latency. Record only relevant flag values and redact secrets. Compare synthetic test-account scan results with the currently released app. Confirm the shared GPU allocation and an operator for the entire judging window.
2. Protect the current Compose and environment files, the pinned CPU/API images, and a database backup. Insist on a restore to an isolated PostgreSQL instance and verify representative project or scan reads. Keep active production DB storage and scan volumes attached. Do not restore a snapshot onto production to reverse this image-only rollout.
3. On separate staging, run the exact candidate API and a private GPU tunnel with a local CPU Nano fallback. Keep both version gates off (v2 and `MOVELOGIC_EXTENDED_CATEGORIES=0`). Verify 1/3/6/8-frame scans, negotiated v2 and compatibility with historical rows, queue/cancel/retry, bounded sequential and small-concurrency runs, and a GPU failure/recovery drill. Check p50/p95/max, frame bytes, GPU signal from both the proposal and counters, cold/warm timings, VRAM/RAM and CPU headroom. Test pinned-image/config rollback and record elapsed recovery. Staging metadata from prior experiments can guide but cannot satisfy this two-host gate.
4. After owner approval, start the private remote worker and production tunnel as independent services alongside the currently healthy CPU service. Stage an override for the specific existing project using the tunnel service as primary and the existing CPU service as fallback. Validate the merged Compose config before any change. Switch only the MoveLogic API after both backends are ready. Keep the existing Nginx TLS configuration, old API image, CPU service, DB and volumes available. Confirm HTTPS, browser origin when applicable, actual CUDA use, valid scenes and read/write behavior with a designated test account first.
5. Take pre-change and post-change observations of `/ready` (primary and fallback separately), GPU worker profile/counters, container restarts, resource headroom, disk capacity, queue age and failed jobs. Record the agreed alert thresholds and contacts before rollout. Keep failures and latency segmented by frame count, worker and request size. An unhealthy or wrong-device primary, pending jobs that breach the agreed budget, an unexpected fallback surge, data or auth regression, or a meaningful latency/parse-failure regression triggers rollback. For the first hour, watch the first smoke scan immediately and record regular checks; assign a named operator and cadence for the judging window.
6. Rollback re-applies the saved CPU-only API environment and pinned API image in the same existing Compose project. Restore only the API routing to the already-running CPU worker; retain DB and storage mappings. Verify public readiness, a CPU scan, existing test-account reads/writes, and queue recovery before marking rollback successful. Record the outage interval, pending job count and verification results. Keep staging available until its shutdown is separately authorized.

## Staging on the RTX 4090 server (2026-11-28)

Both GPU modes ran on the RTX 4090 server as separate compose projects, next to the server's other services and without touching them. Everything listens on 127.0.0.1 only; secrets were generated on the server by `deploy/staging/make-env.sh` into a mode-0600 file that never left it. The stack was left running.

| Project | Containers | Port |
| --- | --- | --- |
| `movelogic-staging` (API host side) | `movelogic-staging-api-1`, `movelogic-staging-db-1` (own volume), `movelogic-staging-vision-1` (SSH tunnel), `movelogic-staging-vision-cpu-1` (CPU fallback) | API on 127.0.0.1:7418 |
| `movelogic-worker-staging` (GPU host side) | `movelogic-worker-staging-vision-1` (GPU worker, Seg Medium 0.35), `movelogic-worker-staging-sshd-1` (stand-in for the GPU host's sshd) | worker on 127.0.0.1:7417 |

Commands, from a checkout synced with `git archive HEAD`, with `--env-file <secrets> --env-file <settings>` on every call (settings: `MOVELOGIC_STAGING_TAG`, `MOVELOGIC_VISION_TAG`, `MOVELOGIC_API_PORT`, `MOVELOGIC_PUBLIC_URL=http://127.0.0.1:<API port>`, `MOVELOGIC_WORKER_PORT`, `MOVELOGIC_MODEL_HOST_DIR`, `MOVELOGIC_SIM_SSHD_DIR`, the `MOVELOGIC_TUNNEL_*` values with target `tunnel@gpu-host`, port 2222 and remote `gpu-worker:7317`):
- single host: `docker compose -p movelogic-staging -f compose.yaml -f deploy/compose.gpu.yaml -f deploy/staging/compose.api-host.yaml up -d`;
- worker only, GPU side first (it creates the internal network `movelogic-staging-link`): `docker compose -p movelogic-worker-staging -f deploy/compose.worker-gpu.yaml -f deploy/staging/compose.gpu-host.yaml up -d`, then the API side `docker compose -p movelogic-staging -f compose.yaml -f deploy/compose.remote-worker.yaml -f deploy/staging/compose.api-host.yaml -f deploy/staging/compose.api-host-remote.yaml up -d vision vision-cpu api`.

The tunnel is the production one (`deploy/tunnel`, unchanged). Its far side is a container running sshd with the production key options (`restrict,port-forwarding,permitopen=...`) instead of the server's own sshd, so no `authorized_keys` or user on the shared host was changed. The one difference: it forwards to `gpu-worker:7317` on a Docker network instead of the GPU host's 127.0.0.1:7317. That made one measurement differ from a real host: with the GPU worker container stopped, sshd's name lookup of it hangs, so each attempt waited for the API's 2 s health timeout before going to the CPU worker; with the whole GPU side down the refusal was immediate.

Checks (all through the real Rust API; details and numbers in `ai-engine/bench/results/staging-acceptance-2026-11-28.json`, tooling `ai-engine/bench/staging_acceptance.py`):
- `backend_e2e.py` in both modes: ready, no-token 401, same request id gives the same scan, another owner 404, preview 200, tampered preview 404.
- Tunnel: forward to the worker works; any other port is "administratively prohibited"; commands are refused; an unpinned host key fails; the API cannot reach the worker except through the tunnel.
- Malformed uploads: wrong magic bytes and non-images 415, a header claiming 13000 px 413, 9 frames 422 `PHOTO_LIMIT`, a frame over 12 MiB 413, byte-size mismatch, broken capture JSON and no frames 400, no or expired token 401, `proposal_version=x` 400. A JPEG cut in half passed the API's decoder and the worker refused it: the scan ended `failed` with `INVALID_INPUT`, not retryable.
- The 31st scan of one guest session within 24 hours: 429 `RATE_LIMIT`, not retryable.
- Cancel while queued: `cancelled` at once. Cancel while running: stays `running` until the worker answers, then `cancelled` with no result served. Originals were removed in both cases (database row and `frames/` directory).
- GPU worker stopped: `/ready` shows `worker: unreachable`, `fallback_worker: ready`, and 20 of 20 scans were served by the CPU worker; started again, the API used it at once.
- Mid-job failures on an 8-photo scan: a graceful worker restart lets the job finish on the GPU; killing the worker, after the fix in `backend/src/worker/vision.rs`, gives a retry 10 s later on the CPU fallback (or on the GPU worker once it is back, when the fallback is stopped); restarting the tunnel moves the attempt to the CPU worker; restarting the API reclaims the job, whose first new attempt meets the GPU worker still busy (429) and whose retry goes to the CPU worker. Every case ended `ready` with the originals removed. Before the fix, the kill case ended the scan at once as `failed`, `RECOGNITION_UNAVAILABLE`.
- Extended categories (worker with `MOVELOGIC_EXTENDED_CATEGORIES=1`, API gate 3) against the legacy path on the same 20 photo sets: the legacy view held only the four v2 classes, validated as v2, was identical apart from timings to the answer of the gate-2 run in 20 of 20 sets, and equalled `to_v2` of the v3 view.
