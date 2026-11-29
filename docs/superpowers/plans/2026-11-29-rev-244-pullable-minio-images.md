# REV-244: images anyone can pull for the S3 dependency — implementation plan

Ticket: [REV-244](https://linear.app/revamp-proect/issue/REV-244). Branch: `ymorpheus/rev-244-pullable-minio-images`. Worktree: `../Revamp-dev-rev244`.

## Goal

`npm run setup`, `npm run docker:up` and `npm run stack:up` work on a clean machine with no registry login and no local build. Keep MinIO (same S3 API, same `mc` bucket commands, same data format), so no app code changes.

## Findings (verified 2026-11-29, Docker Compose v5.4.0)

* `quay.io/minio/minio@sha256:14cea4…` and `quay.io/minio/mc@sha256:a7fe34…` → `no such manifest`; `minio/minio` on Docker Hub → `unauthorized`. MinIO removed its free images (Docker Hub, Sep 2026; quay gated). Existing machines only work from the local cache.
* `cgr.dev/chainguard/minio:latest` and `cgr.dev/chainguard/minio-client:latest` pull anonymously. The **server image also contains `mc`, `/bin/sh` and coreutils** (no `find`, no `curl`). It runs as uid **65532**, entrypoint `/usr/bin/minio`, version `RELEASE.2026-11-23T00-10-37Z`. Digest: `cgr.dev/chainguard/minio@sha256:fdbc0d5b977a24ad86a8525f49c6bec64fe869742f92b9009957e67f80729ae4`.
* Probe on a throwaway container: `mc ready local` healthy; `mc mb`, `mc anonymous set download`, `mc cp` work; anonymous GET of an object → 200; the console on :9001 → 200.
* **An existing volume written by the old root image fails**: `FATAL Unable to initialize backend: … file access denied`. After `chown -R 65532:65532 /data` (as root, from the same image) the new server starts and reads the old object. A one-shot compose service with `user: "0:0"` that the `minio` service `depends_on` with `condition: service_completed_successfully` makes `docker compose up -d --wait minio` pass, also on a second run.

## Decisions

1. **One image for the server, the volume fix and the bucket init:** `cgr.dev/chainguard/minio@sha256:fdbc0d5b…`, pinned by digest (REV-217 forbids `latest`). The init uses the `mc` inside it, so `minio-client` is not needed, and server and client always match.
2. **New one-shot service `minio-volume`** (in `docker-compose.yml` and `docker-compose.full.yml`): `user: "0:0"`, `entrypoint: ["/bin/sh", "-c", "chown -R 65532:65532 /data"]`, mounts `minio_data:/data`, `restart: "no"`. `minio` gets `depends_on: { minio-volume: { condition: service_completed_successfully } }`. The server keeps running as non-root (65532). In both files `minio-volume` gets `network_mode: none` (it needs no network); in the full stack also the `logging: *logging` anchor and a small limit (`cpus: "0.25", memory: 64m`) like the other services.
3. **`minio-init` uses the same image**, with `entrypoint: ["/bin/sh", "-c", "…"]` and the same `mc` lines as today (`$$S3_ACCESS_KEY` escaping stays). Dev file keeps its `;` chain and `exit 0`; full stack keeps `&&`.
4. Healthcheck unchanged: `["CMD", "mc", "ready", "local"]`. `command: server /data --console-address ":9001"` unchanged.
5. **Risk, stated in the README and the ADR:** Chainguard's free tier publishes only `latest`; an old digest may stop being served one day. The README says how to refresh the pin (`docker pull cgr.dev/chainguard/minio:latest && docker image inspect --format '{{index .RepoDigests 0}}' cgr.dev/chainguard/minio:latest`) and names the fallback (build MinIO from source at the same release tag: `docker build` from the AGPL source, or another S3 server), and a troubleshooting row for `unauthorized` / `no such manifest`.
6. `docker-compose.prod.yml` has no MinIO (production uses managed S3); no change there. `docker-compose.debug.yml` only adds ports; no change.

## Steps (test first for each)

### 1. Tests in `deploy/__tests__/deployment.spec.ts` (fail first)

Add a `describe('S3 storage image (REV-244)')`:
* for `docker-compose.yml` and `docker-compose.full.yml`: every `image:` line of the `minio`, `minio-volume` and `minio-init` services is exactly `cgr.dev/chainguard/minio@sha256:<64 hex>`, and the three are the same string (parse the service blocks the way the existing tests do: slice from `\n  minio:\n` etc. to the next `\n  <name>:` at two-space indent);
* neither file contains `quay.io/minio` or `minio/mc`;
* `minio-volume` has `user: "0:0"` and runs `chown -R 65532:65532 /data`;
* `minio` depends on `minio-volume` with `condition: service_completed_successfully`;
* `minio-init`'s entrypoint starts with `/bin/sh` and still runs `mc mb --ignore-existing` for `revamp-assets` and `revamp-demos` and `mc anonymous set download` for both.
Extend the existing service lists in the full-stack tests (L223, L230, L241) only if they enumerate every service and would now fail for the new one (read them; add `minio-volume` where the test means "every service has a limit / logging / restart policy").

Add to `deploy/__tests__/container-docs.spec.ts`: the README image table names `cgr.dev/chainguard/minio` and does not say "official images" for MinIO; the README troubleshooting table has a row containing `unauthorized`.

Run `npx vitest run deploy/__tests__` from the repo root → the new tests fail.

### 2. Compose changes

Edit `docker-compose.yml` (L46–75) and `docker-compose.full.yml` (L111–150) per decisions 1–4. Comments explain why (REV-244: MinIO's own images are no longer pullable; uid 65532; the chown fixes volumes written by the old root image). Re-run the deploy tests → green. Run `docker compose config -q` and `docker compose -f docker-compose.full.yml config -q` (with the STACK_* vars set to dummies in the environment for the latter) → no error.

### 3. `scripts/lib/dev-stack.mjs`

`INFRA_SERVICES` stays `['mongo', 'redis', 'minio']`: compose starts `minio-volume` through `depends_on`. Check `scripts/__tests__/dev-stack.spec.ts` still passes. If the bucket-init failure hint names the image, update it.

### 4. Docs in this repo

* `README.md`: image table row (L286) → `minio`, `minio-volume`, `minio-init` | S3 storage, volume ownership, bucket creation | `cgr.dev/chainguard/minio` pinned by digest (MinIO's own images are no longer published, REV-244) | … | `mc ready`. Mermaid diagram (L263–272): add `minio-volume (one-shot)` → `minio`. Start-order bullet (L240): `minio-volume` fixes the volume owner before `minio` starts. Add a short **"S3 image (REV-244)"** paragraph after the Images paragraph (L234) with decision 5 (refresh command, fallback). Troubleshooting table: row "`unauthorized` / `no such manifest` when pulling the MinIO image" → refresh the pin as above, or report it.
* Root `AGENTS.md` L57 (`MinIO + minio-init`) → `MinIO (Chainguard image) + minio-volume + minio-init`.

### 5. Clean-machine check (separate compose project, never the shared `revamp-*` containers)

From the worktree, with a copy of `.env` (copy `MONGODB_URI`, `MONGO_*_PASSWORD`, `JWT_SECRET` from the main checkout per root AGENTS.md):
1. `docker image rm quay.io/minio/minio:latest quay.io/minio/mc:latest cgr.dev/chainguard/minio:latest` (whichever exist; check that no running container uses them first — `revamp-minio` of the main checkout does use the quay one: **do not remove it while it runs**; instead do the clean pull check with `docker pull cgr.dev/chainguard/minio@sha256:fdbc…` after `docker logout cgr.dev`).
2. `COMPOSE_PROJECT_NAME=rev244check docker compose up -d --wait minio` with other host ports (override via a temp `docker-compose.override.yml` in the scratchpad passed with `-f`, ports 19000/19001), then `docker compose run --rm minio-init` on that project → buckets exist; `curl` an uploaded object anonymously → 200; console → 200.
3. Volume migration: create the volume of that project with the old cached image running as root and an object in `revamp-demos`, then `up --wait` with the new files → healthy, object readable.
4. `docker compose -p rev244check down -v`.
5. Full stack: `npm run stack:up` uses project `revamp-stack`; if no stack is running, run it, check all services healthy, then `npm run stack:down`. If one is running for another session, skip and say so.

### 6. Gates

`npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` from the worktree root. No dashboard change, so no Chrome check is required by the change itself; after merge, the main checkout's `npm run dev` recreates `revamp-minio` on the new image (the chown runs once) — confirm the dashboard preview of a seeded MVP still loads in Chrome at that point.

## Docs outside this repo

* `../Revamp-docs/research.md`: next free ADR number (check the file; REV-242 may have taken 26): "S3-хранилище в разработке: образ Chainguard MinIO вместо официального (REV-244)" — context (images removed), options (Chainguard MinIO, community rebuilds, Garage/SeaweedFS), decision, consequences (digest refresh, non-root uid, chown service, fallback).
* `../Revamp-docs/blueprint.md` Docker topology section: name the image and the `minio-volume` one-shot. Then `npm run docs:index`.

## Out of scope

Replacing MinIO with another S3 server; production storage (managed S3).
