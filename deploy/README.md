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

## Operations

- Logs: `docker compose logs -f api vision` (no photos, tokens or EXIF are logged).
- Backups: `docker compose exec db pg_dump -U movelogic movelogic > backup.sql` daily; photos are short-lived and not backed up.
- Restart safety: jobs survive API restarts (leases in PostgreSQL); the worker reloads models on start and reports `loading` until ready.
