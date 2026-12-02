# REV-211 plan: first production deployment on one Hetzner CX23

Server: Ubuntu 26.04, 2 vCPU, 3.8 GB RAM, 38 GB disk, no Docker, no swap, IPv4 2.29.178.216. REV-260 is deferred by the owner.

## A. Code (Sonnet implementer, tests first)
1. `docker-compose.prod.yml`: add mongo (rs0, keyFile), mongo-init, redis, minio, minio-volume, minio-init, taken from
   `docker-compose.full.yml`. New internal network `data` (`internal: true`); no data port published. Redis requires a password
   (Docker secret). Memory limits: mongo 768m (wiredTiger cache 0.25 GB), redis 128m, minio 256m, api 384m, workers 1536m,
   dashboard 64m, nginx 64m, certbot 64m (3.2 GB), plus 2 GB host swap. Workers need `data` and an egress network.
2. Images: `image: ghcr.io/yurykurouski/revamp-<app>:${IMAGE_TAG}`. CI `deploy` job builds and pushes the commit tag to GHCR
   (`packages: write` on that job only); `deploy.sh` pulls with `--no-build`, removes images older than the previous release,
   and rolls back to the previous tag when the health probe fails.
3. Concurrency from the environment, default unchanged: `AUDIT_CONCURRENCY`, `AI_CONCURRENCY`, `DEPLOY_CONCURRENCY`;
   production sets 1.
4. Public storage address: new optional `S3_PUBLIC_URL`, used by `getPublicUrl` and nowhere else; unset = `S3_ENDPOINT`.
   Readers that fetch those URLs on the server (desktop-capture, mvp-page-publish, mvp-performance) work through the public URL.
   nginx serves `/storage/<bucket>/` read-only (GET, HEAD), two known buckets, on a SEPARATE host name from the dashboard, because
   prototype pages are model-written HTML and must not share the dashboard's origin.
5. nginx: the server names come from the environment (template), `proxy_read_timeout 450s` for `/api/v1/mvp/` (an edit may wait
   420 s), no `/metrics`.
6. First certificate: `deploy/init-cert.sh` (certbot standalone for the host names before nginx starts; idempotent), and nginx reloads after
   renewals.
7. Registration switch: `REGISTRATION_MODE=open|invite` (default open; production invite). In invite mode `POST /auth/register`
   without an invitation answers `403 REGISTRATION_CLOSED` (new code); the dashboard shows the text in five languages.
   `npm run create-owner` makes the first studio and reads the password from stdin. Login and registration get a per-IP limit
   (existing `createKeyedRateLimiter`).
8. `deploy/server-setup.sh` (idempotent): Docker, 2 GB swap, `deploy` user with a deploy-only key, ufw 22/80/443, SSH keys only,
   unattended upgrades, and a DOCKER-USER rule that drops container traffic to 169.254.169.254.
9. Backups: daily `mongodump` and storage archive, 7 kept on the server. A copy outside the server is a later step.
10. `.env.production.example`, README, AGENTS files, `verify-production-env`, OpenAPI error code.

## B. While REV-260 is open
Sign-up by invitation only; the public owner check stays off (`TURNSTILE_SECRET_KEY` unset answers 503); MongoDB, Redis and MinIO
need passwords; the metadata address is blocked. A signed-in user could still point an audit at an internal service.

## C. Rollout (Opus session, after the merge)
Owner: domain or sslip.io decision, LLM key typed on the server by the owner. Session: server-setup over SSH, env file with generated secrets,
GitHub `production` secrets, first deploy, certificate, first owner, check from outside (HTTPS, sign-in), one real audit while
measuring memory, reboot test, restore test of a backup. Then the docs with the public address.

## Owner's decisions (2026-12-02)
Plan approved. Sign-up by invitation only. Host names: `2-29-178-216.sslip.io` (dashboard, API) and
`files.2-29-178-216.sslip.io` (storage). No LLM key for now (Anthropic later): the stack must start and stay healthy without any
key, `deploy.sh` and `verify:env` must warn, not fail, and AI steps fail visibly, never with stand-in values. The public URL in
the docs uses the variables, not hard-coded host names.
