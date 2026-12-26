# REV-310: CPU limits for every production service — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No production container can take both vCPUs of the server; an audit's Chromium leaves CPU for the API, nginx and MongoDB.

**Architecture:** `deploy.resources.limits.cpus` next to the existing `memory` of every service in `docker-compose.prod.yml`, each with a one-line reason. A deploy test pins the values (like the REV-211 memory test). The README production section and the criteria row show and check them.

**Tech Stack:** Docker Compose, Vitest deploy tests, the throw-away full stack for the measurement.

**Spec:** Linear REV-310; containerization review recommendation B2.2.

## Facts measured during planning (26 Dec 2026)

- **Server:** `nproc` = 2, 3814 MB RAM.
- **Idle `docker stats`:** workers 1.2 %, api 0.7 %, mongo 4.2 %, nginx 10.5 %, everything else under 1 %.
- **Memory limits today:** mongo 768M, redis 128M, minio 256M, api 384M, workers 1536M, dashboard, nginx and certbot 64M each. No `cpus` on any service.
- **Audit load:** an audit peaks at about 160 % CPU in the workers (README Metrics, REV-265; that run had a 2.0 cap).
- **Full-stack CPU limits** (`docker-compose.yml`), for reference: api 1.0, workers 2.0, mongo 1.0, minio 0.5, redis 0.5, dashboard 0.5.
- **Existing test:** `deploy/__tests__/deployment.spec.ts`, "limits the memory of every long-running service to what a 3.8 GB server with 2 GB swap can hold (REV-211)", near line 1713, has a `memoryMb` helper.

## Global Constraints

These are the values. Limits may sum to more than 2: each one caps a single container, and the sum is not a reservation. No value may be above 1.5, so no container can take both vCPUs.

| Service | `cpus` | Reason (one-line comment in the file) |
| --- | --- | --- |
| workers | `'1.5'` | An audit's Chromium peaks around 1.6 CPUs; capped at 1.5 so half a vCPU always stays for the API, nginx and MongoDB |
| mongo | `'1.0'` | Queries and index builds; at most one vCPU |
| api | `'0.75'` | Express plus auth hashing; idle under 1 % |
| minio | `'0.5'` | Serves the demo pages and screenshots |
| nginx | `'0.5'` | TLS and the proxy for every request |
| redis | `'0.25'` | Queues and tokens |
| dashboard | `'0.25'` | Static files only |
| certbot | `'0.25'` | One renewal check every 12 h |
| mongo-init, minio-init, minio-volume | `'0.5'` | One-shots at start-up |

- Keep the memory values unchanged.
- Quote the values the way the full-stack file does (`cpus: '1.5'`).
- Never deploy by hand. Never run anything against the production server except read-only `docker inspect` and `docker stats` after the merge. Never `docker compose up` the prod file locally: render only, with `docker compose config`.
- Run the measurement only under your own project (`revamp-rev310-check`) and remove it with `down -v`. Never touch `revamp-stack`, `revamp-mongo` or the other shared names. Use your own tags and don't move `:local` or `:test`.

## Review Focus

1. **An audit still finishes under the workers limit.** The 1.5 cap must not push the audit's own timeouts (page load, screenshot) over their limits on a 2-vCPU machine.
   - *Test:* Step 3 runs one audit on a stack confined to 2 CPUs with the prod values and records whether it succeeded and how long it took.
2. **The API stays responsive while an audit runs**, which is the point of the ticket.
   - *Test:* Step 3 measures `/api/v1/health` latency (p50 and p95 over at least 60 requests at 2/s) during the audit, twice: with the workers at the new 1.5 limit and with no workers limit. Both results are reported. If the limit makes no measurable difference, say so; do not invent one.
3. **A one-shot without a limit:** the test must cover every service in the file, the one-shots included, so a new service without `cpus` fails it.
4. **Compose syntax:** `deploy.resources.limits.cpus` must survive `docker compose config` of the prod file. Check that the rendered JSON shows the value as a number, the way Compose normalizes it.
5. **README consistency:** the "Resource limits" criteria row's check command must read both files, and `container-docs.spec.ts` must still pass.

---

### Task 1: Limits, test, measurement, docs

**Files:**
- Modify: `docker-compose.prod.yml` (a `cpus` line and comment in every service's `deploy.resources.limits`, adding the `deploy` block to the one-shots if they have none)
- Modify: `deploy/__tests__/deployment.spec.ts` (new test next to the REV-211 memory test)
- Modify: `README.md` (the production resources paragraph near line 611 and the "Resource limits" criteria row near line 835)

- [ ] **Step 1: Failing test.** Add `it('limits the CPU of every production service so none can take both vCPUs (REV-310)')`.
  - A `cpus(name)` helper reads `compose.services[name].deploy.resources.limits.cpus` as a number.
  - Expect the exact table values for every service.
  - For every key of `compose.services`, expect `cpus(name)` to be defined, greater than 0 and at most 1.5.

  Run `npx vitest run deploy/__tests__/deployment.spec.ts`. Expected: FAIL (no `cpus`).
- [ ] **Step 2: Add the limits** from the table, each with its comment, and run the test again. Expected: PASS. Then run `docker compose -f docker-compose.prod.yml config --no-interpolate --format json` and check that every service shows `cpus`.
- [ ] **Step 3: Measure (Review Focus 1–2).**
  - **Stack:** project `revamp-rev310-check`, built from `docker-compose.yml` and `docker-compose.test.yml`, plus a scratchpad override (never committed) that:
    - sets `cpuset: '0,1'` on every service to imitate the 2-vCPU server;
    - sets the table's `cpus` values on api, workers, mongo, redis, minio and dashboard.

    Generated secrets come as in `npm run stack:test`; read `scripts/lib/stack-test.mjs` for how it prepares the temp dir and env, and reuse that. No `.env`. Images under your own tag via `IMAGE_TAG=rev310`.
  - **Audit:** sign up a throw-away account and add one lead with URL `https://www.w3.org/` (the `stack:metrics` default). Sign-up and add-lead are the calls `scripts/stack-metrics.mjs` makes; reuse them. There is no model key, so no paid calls.
  - **During the audit:** sample `/api/v1/health` latency and `docker stats`.
  - **Second run:** repeat with the workers' `cpus` removed in the override (cpuset unchanged).
  - **Report:** audit status and duration, health p50/p95 and peak workers CPU for both runs.
  - **Clean up:** `down -v`, remove the `rev310` tags.
- [ ] **Step 4: README.**
  - Production paragraph: name the CPU limits and their rule (none above 1.5 of the 2 vCPUs, the workers' reason) and the Step 3 figures with the date.
  - Criteria row "Resource limits": check command `docker compose -f docker-compose.yml config | grep -E 'memory:|cpus:'` and the same for `docker-compose.prod.yml`, the second with `--no-interpolate` if it needs env values.

  Run `npx vitest run deploy/__tests__/container-docs.spec.ts deploy/__tests__/deployment.spec.ts`. Expected: PASS.
- [ ] **Step 5: Gates.** Run on Node 22: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`. Under heavy load, use `--maxWorkers=3 --testTimeout=30000 --hookTimeout=60000` for `npm test`, and say so.
- [ ] **Step 6: Commit.** Subject: `feat(REV-310): every production service has a CPU limit, none can take both vCPUs`, with the Co-Authored-By trailer.

### After the merge (main session)

- Check the deploy and health.
- On the server, read only:
  - `docker inspect --format '{{.Name}} {{.HostConfig.NanoCpus}}'` for every `revamp-prod-*` container must match the table;
  - a demo page answers 200.
- Docs repo: update the B2.2 / resources row in `containerization-expertise.md`, then run `npm run docs:index`.
