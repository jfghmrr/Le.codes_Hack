# Deploying the MoveLogic server

The LeCodes app and its platform backend are released with `lecodes publish`. This folder covers our own server: Rust API, CV worker and PostgreSQL behind Caddy with automatic HTTPS. Status: prepared, **not yet deployed or validated** (no host or domain has been provided; `caddy validate` and a full `docker compose up` still have to run on the target).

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

Switch (after staging and with the owner's permission):
1. GPU host: `docker compose -f deploy/compose.worker-gpu.yaml --env-file <private env> up -d --build`; wait until `docker inspect --format '{{.State.Health.Status}}'` is `healthy`, then `curl -s 127.0.0.1:7317/health` shows the expected `profile`.
2. API host: `docker compose -f compose.yaml -f deploy/compose.prod.yaml -f deploy/compose.remote-worker.yaml up -d --build vision vision-cpu api`. This replaces the worker container with the tunnel, starts the CPU worker as `vision-cpu` and recreates the API with the fallback origin; the database and stored scans are untouched. Check `/ready` (`worker` is the GPU worker, `fallback_worker` the CPU one), then one smoke scan from a test account.
3. Watch the first jobs (`docker compose logs -f api vision`; worker counters in `/health` on the GPU host).

Rollback: `docker compose -f compose.yaml -f deploy/compose.prod.yaml up -d --build vision api` brings back the local CPU worker as the only one (then `docker compose -f compose.yaml -f deploy/compose.prod.yaml -f deploy/compose.remote-worker.yaml rm -sf vision-cpu` removes the spare); the GPU host's worker can stay or be stopped with `docker compose -f deploy/compose.worker-gpu.yaml down`. Rolling the model back without a rebuild: set `MOVELOGIC_SEG_MODEL=rf-detr-seg-nano` (and `MOVELOGIC_EXTENDED_CATEGORIES=0`) and recreate the worker container.

Failure behaviour: before each attempt the API asks the GPU worker's `/health`; when it is not `ready` (tunnel or GPU host down, models loading or failed) and the CPU worker is, the attempt goes to the CPU worker. A retry (the GPU worker already failed this scan transiently: 429 while still busy with an abandoned request, 503 out of GPU memory, a timeout or a broken link) also goes to the CPU worker when it is ready, because the GPU worker's `/health` stays `ready` in those cases; before this rule every retry went back to the busy GPU worker. The choice is made before anything is sent, so one attempt never reaches two workers; after a timeout the GPU worker may still finish the old request (computed twice, result stored once). With no ready CPU worker, the attempt goes to the GPU worker and its failure is retried with backoff, at most 3 attempts in total (`MAX_ATTEMPTS`). A CUDA out-of-memory error in the worker frees the job's memory and answers 503 (retryable) without restarting the worker. The CPU fallback answers v2 only (no extended categories); a v3-gated API accepts that.
