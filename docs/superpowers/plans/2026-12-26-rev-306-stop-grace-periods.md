# REV-306: an explicit stop grace period for every long-running service — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Every long-running service in the compose files has a `stop_grace_period` sized to what it does on SIGTERM. A test enforces it, and the README explains each value with measured stop times.

**Architecture:** Values go on the services that lack one. The data services already get theirs from `docker/compose/data-services.yml` (MongoDB 30 s, Redis 15 s, MinIO 15 s), and the API (15 s), the workers (60 s) and the production nginx (15 s) already set theirs. A deployment test resolves `extends` and requires the field on every service whose restart policy is `unless-stopped` or `always`. One-shots (`secrets-init`, `mongo-init`, `minio-volume`, `minio-init`, `smoke`) and the `scale: 0` base images are exempt.

**Tech Stack:** Docker Compose, Vitest (`deploy/__tests__/deployment.spec.ts`, which already has a `resolvedService(file, name)` helper that follows `extends`).

**Spec:** Linear REV-306. On `main` after REV-304 (the root `docker-compose.yml` is the whole stack, `docker-compose.dev.yml` the dev infrastructure).

## Global Constraints

- Values (exact):

  | Service | File | Value | Why |
  |---|---|---|---|
  | `dashboard` | `docker-compose.yml`, `docker-compose.prod.yml` | `10s` | nginx-unprivileged: the image's STOPSIGNAL (SIGQUIT) makes nginx finish open requests; static files only |
  | `certbot` | prod | `10s` | `trap exit TERM` ends the sleep loop at once; a renewal in flight is retried by the next loop |
  | `prometheus` | `docker-compose.yml` (monitoring) | `30s` | closes the TSDB head and the WAL |
  | `loki` | `docker-compose.yml` (monitoring) | `30s` | flushes in-memory chunks on shutdown |
  | `grafana` | `docker-compose.yml` (monitoring) | `15s` | closes its SQLite database |
  | `alloy` | `docker-compose.yml` (monitoring) | `15s` | writes the log read positions |
  | `cadvisor`, `docker-socket-proxy` | `docker-compose.yml` (monitoring) | `10s` | no state |

  Write each one in Compose duration form (`'10s'`), with a one-line comment above it that gives the reason.
- Do not change existing values, and do not touch the data services' values outside `data-services.yml` (REV-268 rule). `docker compose config` of dev, full and prod must render the same as before apart from the new `stop_grace_period` lines. Diff the renders against `origin/main` with fake env values.
- Stop only containers of projects you create (`revamp-gracecheck`). Never touch `revamp-stack`, `revamp-mongo` or the dev project.
- Gates: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`. Use Node 22. Under heavy CPU load, re-run a timed-out file alone and do not chase timeouts.
- Implementer tooling: foreground or background Bash, never Monitor. Stop only processes you started.

## Review Focus

1. A service added later with `restart: unless-stopped` and no grace period: the test must name the file and the service in its failure message.
2. A service that gets its value through `extends` (mongo, redis, minio in dev, full and prod) counts as set: the test resolves `extends`, and does not read the raw service.
3. An override file (`docker-compose.test.yml`, `docker-compose.debug.yml`) must not reset a grace period: the test also checks the merged render of `docker-compose.yml` + `docker-compose.test.yml` for `api` and `workers` (`docker compose config --format json` is not available in unit tests, so assert that neither override file mentions `stop_grace_period`).

---

### Task 1: The rule and the values

**Files:**
- Modify: `docker-compose.yml`, `docker-compose.prod.yml`
- Test: `deploy/__tests__/deployment.spec.ts`

- [ ] **Step 1: Write the failing test** `describe('Stop grace periods (REV-306)')`:
  - `it.each(['docker-compose.yml', 'docker-compose.dev.yml', 'docker-compose.prod.yml'])('%s: every long-running service sets stop_grace_period')`: for every service whose resolved `restart` is `unless-stopped` or `always`, `resolvedService(file, name).stop_grace_period` matches `/^\d+s$/`. The message is `${file} ${name}` (Review Focus 1).
  - `it('uses the documented values')`: a table equal to the Global Constraints one, e.g. `expect(resolvedService('docker-compose.yml','loki').stop_grace_period).toBe('30s')`, for every row and for both dashboard files.
  - `it('no override file changes a grace period')` (Review Focus 3): the raw text of `docker-compose.test.yml` and of `docker-compose.debug.yml` does not contain `stop_grace_period`.
- [ ] **Step 2: Run** `npx vitest run deploy/__tests__/deployment.spec.ts -t "REV-306"`. Expected: FAIL, naming `dashboard`, `certbot` and the six monitoring services.
- [ ] **Step 3: Add the values** from Global Constraints, each with its comment.
- [ ] **Step 4: Run** `npx vitest run deploy`. Expected: PASS. Then diff the renders (Global Constraints). Expected: only the new lines.
- [ ] **Step 5: Commit** `feat(REV-306): every long-running service sets its stop grace period`, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

### Task 2: Measure, then document

**Files:** `README.md` (section "Runtime restrictions and shutdown (REV-270)" and the criteria row "Graceful shutdown"), `deploy/__tests__/container-docs.spec.ts`.

- [ ] **Step 1: Measure** on a project of your own, using the existing `revamp-*:local` or `:test` images (`--no-build`). If neither exists, run only the data services and the monitoring services, which are pulled images. Command: `docker compose -p revamp-gracecheck --profile monitoring up -d --wait --no-build`. The stack needs no `.env` since REV-304; pick free ports with `STACK_API_PORT`, `STACK_DASHBOARD_PORT`, `STACK_PROMETHEUS_PORT` and `STACK_GRAFANA_PORT`. Then, for each long-running service, run `/usr/bin/time -p docker compose -p revamp-gracecheck stop <service>` and record the seconds and the exit code (`docker inspect -f '{{.State.ExitCode}}'`). For MongoDB, also record the log line that shows a clean shutdown (`"msg":"Shutting down"` … `"msg":"Now exiting"`, exit code 0). Finish with `down -v`. Note the machine's load average next to the figures.
- [ ] **Step 2: Write the failing doc check** in `container-docs.spec.ts`. The README section "Runtime restrictions and shutdown (REV-270)" holds a table whose rows name every long-running service of `docker-compose.yml` and `docker-compose.prod.yml`, each with the same value as the compose file. Take the values from the parsed files, so the table and the files cannot drift.
- [ ] **Step 3: Run it.** Expected: FAIL.
- [ ] **Step 4: Write the table:** service, `stop_grace_period`, what it does on SIGTERM (or SIGQUIT), and the measured stop time with its exit code. Add one paragraph: Docker sends the stop signal, waits the period and then sends SIGKILL; the default is 10 s, and no service relies on it. Change the criteria row's check command to `grep -n 'stop_grace_period' docker-compose.yml docker-compose.prod.yml docker/compose/data-services.yml`.
- [ ] **Step 5: Run** `npx vitest run deploy` and `npm run format:check`, then all the gates. Expected: green.
- [ ] **Step 6: Commit** `docs(REV-306): the stop grace period of each service, with measured stop times`.

Report: deviations, the measured table and its load average, and the gate results.
