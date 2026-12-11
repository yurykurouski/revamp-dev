# REV-270: Container hardening: stop grace periods, runtime restrictions, patch-pinned images, healthchecks everywhere

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (one `implementer` agent runs the whole plan). Steps use checkbox (`- [ ]`) syntax.

Planner: Opus. Implementer: Sonnet. Date: 2026-12-11. Branch: `ymorpheus/rev-270-container-hardening` (worktree `../Revamp-dev-rev270`), from `main` at `17ba3f3` (REV-266 and REV-268 merged).

**Goal:**
- A `docker stop` or a deploy never kills a worker mid-job. Every long-running container runs with `no-new-privileges` and the fewest Linux capabilities it needs, and its file system is read-only wherever that works.
- No third-party image follows a moving minor or patch tag.
- Every long-running container reports `healthy`.

**Architecture:**
- **Workers:** a deadline-bound drain (`closeWorkersWithin`). The workers wait for their active jobs up to a deadline, then force-close. BullMQ then hands an unfinished job back to the queue (stalled-job recovery, `maxStalledCount` 1).
- **Compose settings:**
  - Hardening for the data services goes into the shared `docker/compose/data-services.yml` (REV-268), so dev, full and prod get it at once.
  - The apps, nginx, certbot and Prometheus get it through an `x-hardening` anchor in their own files.
  - Every exception (a `cap_add`, a missing `read_only`, a root user) carries a comment and a README row.

**Spec:** Linear [REV-270](https://linear.app/revamp-proect/issue/REV-270/containers-hardening-gaps-stop-grace-period-runtime-restrictions-patch) and the criterion PDF "Containerization": Security (non-root, versioned images), production-ready features (healthcheck for each container, graceful shutdown), and the restrictions on `--privileged`, root without justification, and ignoring exit codes and OS signals.

## Global Constraints

- **Production runs this compose file on merge** (`deploy.sh`, REV-211). Every prod change is first proven on a local **separate project** (`revamp-rev270-prod-check`), never on the live server. That means healthy containers, the dashboard served through nginx, and a demo page through the files host.
- **Pin rule:** pin each image to the patch tag (or digest) **whose digest equals the digest the floating tag resolves to today**, so pinning changes nothing at run time. Record each pair in the README bump table.
- **Node images:** pin `BASE_VARIANTS` (`scripts/lib/docker-images.mjs`), `docker/base/Dockerfile`'s `ARG NODE_IMAGE` default, the full compose base `args` and the app runners together. The base hash then changes once; that is expected (CI rebuilds the base once).
- **Never `privileged: true`. No `cap_add` without a comment that names the operation needing it.**
- **Shared containers stay untouched:** `revamp-mongo`, `revamp-redis`, `revamp-minio` and `listonosz-*`. Dev compose changes (through the shared file) are checked on a separate project, `-p revamp-rev270-dev-check`.
- Gates: `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, and `npm run stack:test` (the REV-268 smoke run, which covers the full stack with the new settings).

## Facts (2026-12-11, `main` at 17ba3f3)

1. `apps/workers/src/index.ts` `shutdown()` runs `await Promise.all(worker.close() …)` with no deadline. BullMQ's `close()` waits for active jobs, and an MVP generation can take minutes, so any grace period ends in `SIGKILL` mid-job. `owner-preview` sets `maxStalledCount: 0`: a killed preview fails as `stalled`, by design (`apps/workers/AGENTS.md`). The other workers use BullMQ's default (1): a job whose lock expires goes back to `wait` once.
2. The audit worker's first write uses `leadStatusesInto('AUDITING', { includeSelf: true })`, so a job that runs again on a lead already in `AUDITING` proceeds.
3. The API forces its exit after `SHUTDOWN_TIMEOUT_MS = 8_000` (`apps/api/src/shutdown.ts`). Docker's default grace period is 10 s.
4. Floating third-party tags today:
   - `mongo:7.0` (data-services) and `redis:7.0-alpine` (data-services)
   - `nginx:1.27-alpine` (prod)
   - `nginxinc/nginx-unprivileged:1.27-alpine` (dashboard runner)
   - `node:22-alpine` and `node:22-bookworm-slim` (base, api runner, workers runner, `BASE_VARIANTS`)

   Already pinned: `prom/prometheus:v3.16.0`, `certbot/certbot:v5.10.0`, MinIO by digest.
5. No healthcheck today: `prometheus` (full, profile `monitoring`), `nginx` and `certbot` (prod). The certbot entrypoint is a `while :; do certbot renew …; sleep 12h; done` loop.
6. Root today: `minio-volume` (a `chown` one-shot) and `mongo-init` (`mongosh` in the mongo image, as root); `mongo` and `redis` start as root and drop to their user (`gosu` / `su-exec`); prod `redis` runs its `/bin/sh -c` wrapper as root, which reads the password secret; prod `nginx` master as root (binds 80/443); `certbot` as root. The apps run as `node` / `nginx`.

## Rulings

- **R1. Drain deadline:** `WORKERS_SHUTDOWN_TIMEOUT_MS`, default **50 000**, range 5 000–600 000, in the workers env schema. Workers `stop_grace_period: 60s`, which leaves 10 s for closing the browser, Redis and MongoDB. API: `stop_grace_period: 15s` (8 s internal plus margin). mongo `30s`, redis and minio `15s`, nginx `15s`; everything else keeps Docker's default.
- **R2. After the deadline:** `worker.close(true)` (force) on the ones still open, a `console.warn` naming the queues with active jobs, then the normal close of browser, Redis and Mongo, exit code **0**. A forced job is not failed by us: its lock expires and BullMQ's stalled check returns it to the queue (or fails it as `stalled` for owner-preview, as designed).
- **R3. Hardening defaults:**
  - Every long-running and one-shot service gets `security_opt: ["no-new-privileges:true"]` and `cap_drop: [ALL]`.
  - `read_only: true` with `tmpfs` goes on api, workers, dashboard, prod nginx and prometheus. The data services get it only if their healthy-start check passes (report which).
  - The `cap_add` sets below are **starting hypotheses**. Keep a capability only if removing it breaks a start or a healthcheck, and say which in the comment:

    | Service | Starting `cap_add` |
    |---|---|
    | mongo | `CHOWN`, `SETUID`, `SETGID`, `DAC_OVERRIDE` |
    | redis | `CHOWN`, `SETUID`, `SETGID` (prod: `DAC_OVERRIDE` to read its secret as root) |
    | minio-volume | `CHOWN`, `DAC_OVERRIDE`, `FOWNER` |
    | mongo-init (prod) | `DAC_OVERRIDE` to read the secrets |
    | prod nginx | `CHOWN`, `SETUID`, `SETGID`, `NET_BIND_SERVICE`, `DAC_OVERRIDE` |
    | certbot | `DAC_OVERRIDE`, `FOWNER` |
    | everything else | none |
- **R4. Root, justified:** `minio-volume`, `mongo-init`, the root phase of `mongo`, `redis`, prod `nginx` and `certbot` stay root. Each gets a one-line reason in the compose comment and in the README container table (new column "Runs as / why").
- **R5. nginx health endpoint:** a `server { listen 127.0.0.1:8081; access_log off; location = /healthz { return 200 "ok\n"; } location / { return 404; } }` block in `deploy/nginx/nginx.conf`. Bound to loopback, so it never reaches the internet. The healthcheck runs `nginx -t -q && wget -q -O /dev/null http://127.0.0.1:8081/healthz`.
- **R6. certbot heartbeat:** the loop does `touch /tmp/certbot-heartbeat` after each `certbot renew` attempt, success or not (a failed renewal is visible in the logs; the container is alive). The healthcheck passes when the file is younger than 13 h (`find /tmp/certbot-heartbeat -mmin -780 | grep -q .`), with `start_period: 120s`.
- **R7. Prometheus healthcheck:** `wget -q -O /dev/null http://127.0.0.1:9090/-/healthy`.

## Review Focus

1. **A job that runs again after a forced close** must not end its lead in `AUDIT_FAILED`. Covered by fact 2 and checked end to end (Task 5).
2. **A capability too few makes a prod service crash-loop on the server.** Every prod change is proven on `revamp-rev270-prod-check`, all healthy, before the PR (Task 5).
3. **`read_only` breaks Chromium** (it writes to `/tmp`, `$HOME/.cache`, `/dev/shm`). The end-to-end audit check must reach the page load. A workers container that is healthy but can't launch Chromium is a failure.
4. **A pin that is not the digest in use today** silently changes the runtime. Each pin's digest is compared and recorded.
5. **The nginx health server leaks outside.** It binds `127.0.0.1`; a test asserts the `listen 127.0.0.1:8081` line and that no compose file publishes 8081.

---

### Task 1: Deadline-bound drain in the workers

**Files:**
- Create: `apps/workers/src/shutdown.ts`
- Modify: `apps/workers/src/index.ts` (use it), the workers env schema (`WORKERS_SHUTDOWN_TIMEOUT_MS`), `.env.example` (commented line with the default)
- Test: `apps/workers/src/__tests__/shutdown.spec.ts`

**Interfaces:**
```ts
export interface ClosableWorker { name: string; close(force?: boolean): Promise<void> }
/** Closes every worker gracefully, waiting at most `timeoutMs`; force-closes the ones still open after that.
 *  Resolves with the names that had to be forced (empty when all drained in time). Never rejects: a close error is logged and counted as forced. */
export async function closeWorkersWithin(workers: ClosableWorker[], timeoutMs: number, log?: Pick<Console, 'log' | 'warn'>): Promise<string[]>;
```
`index.ts` passes the nine workers (`name` = the queue name), then closes the browser, Redis and MongoDB as today, then `process.exit(0)`. A second signal during the drain is ignored and logged.

- [ ] **Step 1: Failing tests** (fake workers and fake timers):
  - all workers resolve before the deadline → `[]`, no `close(true)`;
  - one resolves after the deadline → its name is returned, `close(true)` is called on it only, and the warn line names it;
  - one rejects → counted as forced and does not throw;
  - the env schema accepts 50 000 as the default, rejects 1 000 and 700 000.
- [ ] **Step 2:** Run `npx vitest run apps/workers/src/__tests__/shutdown.spec.ts` plus the env spec. Expected: fail.
- [ ] **Step 3:** Implement and wire it into `index.ts`.
- [ ] **Step 4:** Run the same specs. Expected: pass.
- [ ] **Step 5:** Commit `feat(REV-270): workers drain active jobs up to a deadline, then hand them back to the queue`.

### Task 2: Patch pins and the bump procedure

**Files:**
- Modify: `docker/compose/data-services.yml` (mongo, redis), `docker-compose.prod.yml` (nginx), `apps/dashboard/Dockerfile` (`nginx-unprivileged`), `apps/api/Dockerfile` and `apps/workers/Dockerfile` (runners), `docker/base/Dockerfile` (`ARG NODE_IMAGE` default), `docker-compose.full.yml` (base `args`), `scripts/lib/docker-images.mjs` (`BASE_VARIANTS`)
- Test: `deploy/__tests__/deployment.spec.ts` ("Image versions"), `scripts/__tests__/docker-images.spec.ts`

- [ ] **Step 1:** For each floating tag in fact 4:
  - read today's digest with `docker buildx imagetools inspect <tag> --format '{{json .Manifest.Digest}}'`;
  - find the patch tag with the same digest (Docker Hub tag list, or `imagetools inspect` of candidate patch tags);
  - write the pairs into a scratch table for the README.

  If no patch tag matches (a rebuild happened after the last patch tag), pin by `tag@sha256:digest` and say so.
- [ ] **Step 2: Failing test:** in every compose file, every `FROM` line of every Dockerfile, every `NODE_IMAGE` arg and every `BASE_VARIANTS` value, a third-party reference must match one of:
  - `/:\d+\.\d+\.\d+([-.][\w.]+)?$/`
  - `/@sha256:[0-9a-f]{64}$/`
  - `/^v\d+\.\d+\.\d+$/` after the colon

  Our own images (`revamp-*`, `${IMAGE_REGISTRY…}`, `base`) and Dockerfile `ARG` references are exempt. The `BASE_VARIANTS` / Dockerfile default / full-compose args consistency test from REV-266 must still pass.
- [ ] **Step 3:** Apply the pins.
- [ ] **Step 4:** Run `npx vitest run deploy/__tests__ scripts/__tests__/docker-images.spec.ts`. Expected: pass.
- [ ] **Step 5:** Commit `fix(REV-270): pin every third-party image to the patch release in use today`.

### Task 3: Healthchecks for prometheus, nginx and certbot

**Files:**
- Modify: `deploy/nginx/nginx.conf` (R5 server block), `docker-compose.prod.yml` (nginx and certbot healthchecks, certbot loop `touch`), `docker-compose.full.yml` (prometheus healthcheck)
- Test: `deploy/__tests__/deployment.spec.ts`

- [ ] **Step 1: Failing tests:**
  - every service of `docker-compose.full.yml` and `docker-compose.prod.yml` that is long-running (no `restart: "no"`, no `scale: 0`) has a `healthcheck`, or is one of `api`, `workers`, `dashboard`, whose Dockerfile `HEALTHCHECK` covers it (assert that Dockerfile contains `HEALTHCHECK`);
  - nginx.conf contains `listen 127.0.0.1:8081;` and `location = /healthz`;
  - no compose file publishes `8081`;
  - the certbot entrypoint contains `touch /tmp/certbot-heartbeat`, and its healthcheck test contains `-mmin -780`.
- [ ] **Step 2:** Run the spec. Expected: fail.
- [ ] **Step 3:** Implement R5, R6 and R7. Every healthcheck gets `interval`, `timeout`, `retries` and `start_period`. For nginx and certbot, use the interval and timeout values of the neighboring prod services.
- [ ] **Step 4:** Run the spec. Expected: pass.
- [ ] **Step 5:** Commit `feat(REV-270): healthchecks for nginx, certbot and prometheus`.

### Task 4: Stop grace periods and runtime restrictions

**Files:**
- Modify: `docker/compose/data-services.yml` (data services: `stop_grace_period`, `security_opt`, `cap_drop`, `cap_add`, and `read_only`/`tmpfs` where they pass), `docker-compose.full.yml` and `docker-compose.prod.yml` (an `x-hardening` anchor with `security_opt` and `cap_drop`, merged into api, workers, dashboard, prometheus, nginx and certbot; per-service `stop_grace_period`, `read_only`, `tmpfs`, `cap_add` and comments), `docker-compose.test.yml` (only if the smoke service needs the same; it is a one-shot)
- Test: `deploy/__tests__/deployment.spec.ts`

**tmpfs starting points:**

| Service | tmpfs |
|---|---|
| api | `/tmp` |
| workers | `/tmp`, `/home/node`, and `shm_size: 256m` or a `/dev/shm` tmpfs for Chromium |
| dashboard | `/tmp` |
| prod nginx | `/var/cache/nginx`, `/var/run`, `/etc/nginx/conf.d` (the template step renders into it) |
| prometheus | none (data is a volume) |

- [ ] **Step 1: Failing tests** (parse the YAML; resolve `extends` by reading the shared file):
  - every service in full and prod (base-* excepted) has `no-new-privileges:true` in `security_opt` and `ALL` in `cap_drop`;
  - every `cap_add` entry is in an allow-list constant in the test, one entry per service, matching what Task 5 proves;
  - no service is `privileged`;
  - `stop_grace_period` is `60s` for workers, `15s` for api, `30s` for mongo, `15s` for redis, minio and nginx (R1);
  - `read_only: true` on api, workers, dashboard, prometheus and prod nginx.
- [ ] **Step 2:** Run the spec. Expected: fail.
- [ ] **Step 3:** Implement R1, R3 and R4. Then shrink the `cap_add` sets by experiment (Task 5 step 1) and update the allow-list to match.
- [ ] **Step 4:** Run the spec. Expected: pass.
- [ ] **Step 5:** Commit `feat(REV-270): stop grace periods, no-new-privileges, dropped capabilities and read-only file systems`.

### Task 5: Prove it end to end, document, gates

**Files:**
- Modify: `README.md`, `apps/workers/AGENTS.md` (one line: the drain deadline and what happens to a forced job), root `AGENTS.md` §3.1.1 (one bullet: every service runs with `no-new-privileges`, `cap_drop: ALL` and only the justified `cap_add`; pins follow the bump procedure)
- Test: `deploy/__tests__/container-docs.spec.ts`

README changes:
- Container table: a "Runs as / why" column (R4), plus the grace period, the capabilities added and whether the file system is read-only, per container.
- Healthcheck rows for nginx, certbot and prometheus.
- An "Image versions and bumping" subsection: the pin table from Task 2 (image, pinned tag, digest, date) and the bump procedure (look up the new patch tag, compare digests, update the one place: `data-services.yml`, `BASE_VARIANTS` and its three mirrors, or the Dockerfile; then run `npm run stack:test` and the prod check).
- Graceful shutdown: the drain deadline and its default.

- [ ] **Step 1: Shrink capabilities and prove the stacks healthy.**
  - Full stack, own project and ports: `docker compose -p revamp-rev270-check -f docker-compose.full.yml --profile monitoring up -d --build --wait`. Every container must be healthy. For each `cap_add` entry, remove it, `up -d --force-recreate <svc> --wait`, observe, restore. Keep only what broke something, and write the failure it caused into the comment.
  - Dev compose on `-p revamp-rev270-dev-check`, through `npm run docker:up` logic, or `docker compose -p … up -d --wait` plus `mongo-init` equivalence. It must come up healthy with the shared-file hardening.
  - Prod compose on `-p revamp-rev270-prod-check`:
    - `ENV_FILE` with generated values, secrets from `deploy/prepare-secrets.sh` into a temp dir;
    - a scratch override that maps 80/443 to free local ports;
    - a self-signed certificate written into the project's `certs` volume for two `*.localhost` names;
    - `DASHBOARD_HOST` / `FILES_HOST` set to them.

    All containers must be healthy. `curl -k --resolve` against the dashboard host returns the SPA, `/api/v1/health` returns 200, and the files host serves an object (upload one demo page with `mc`). Tear it down with `down -v`.
  - `npm run stack:test` passes.
- [ ] **Step 2: Graceful stop end to end,** on the `revamp-rev270-check` project, with an LLM-free audit. A missing vision model fails the audit at the design step, after the page load (memory: simulate-model-failures-e2e), so the stop must land during the page load. Serve a page that answers after 30 s, reachable from the workers container. Check first whether the Add-lead URL validation allows it; if no slow target is allowed, say so and use the longest real public page load available. Two runs:
  - **(a) drain:** add the lead, `docker stop` the workers about 5 s into the audit. Expected:
    - the stop takes as long as the job needs, and less than 60 s;
    - the log shows the drain;
    - the exit code is 0;
    - the lead's audit ends by its normal path (the design-step failure without a model), never with a stall or shutdown reason.
  - **(b) forced:** set `WORKERS_SHUTDOWN_TIMEOUT_MS=5000` on the check project and repeat. Expected:
    - the log names the forced queue and the exit code is 0;
    - after `docker start`, the job is picked up again: the lead stays `AUDITING`, then ends by the normal path, not `AUDIT_FAILED` with a stall reason (Review Focus 1).

  Write down the timings.
- [ ] **Step 3:** Write the README and AGENTS changes. Doc tests: the section contains "Runs as", `WORKERS_SHUTDOWN_TIMEOUT_MS`, "Image versions and bumping", and each pinned tag from the compose files (parse them, assert each appears in the README). Run `npx vitest run deploy/__tests__`. Expected: fail before the README edit, pass after.
- [ ] **Step 4: Gates:** `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`. Rerun a load timeout alone and report it.
- [ ] **Step 5:** Commit `docs(REV-270): hardening, image pins and graceful shutdown documented`. Then remove every check project (`down -v`), scratch override, temp secret dir, self-signed cert and `rev270` image tag.

## Acceptance criteria → where they are met

| AC | Task |
|---|---|
| `stop_grace_period` for every long-running service, value documented | 4, 5 |
| `docker stop` during an audit lets the worker finish or return the job to the queue, end to end on a separate project | 1, 5 step 2 |
| Security options set; full and production configs start healthy (prod on a separate project) | 4, 5 step 1 |
| No third-party image uses a floating minor tag | 2 |
| Every long-running container reports `healthy` | 3, 5 step 1 |
| README container table and the Vitest compose check updated; all gates green | 3, 4, 5 |

## After the merge (main session)

The deploy runs the hardened prod file. Watch `Deploy`, then check:
- `/api/v1/health`;
- the dashboard and a files-host object over HTTPS;
- `docker ps` health on the server through the deploy logs.

`deploy.sh` rolls back when the API is unhealthy, but not when nginx or certbot is. An nginx failure would show as an unreachable site, so check that first.
