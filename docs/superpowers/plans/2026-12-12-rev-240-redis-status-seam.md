# REV-240 Redis status read through one function, not written on the live connection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The API tests set the Redis status they need through a stubbed function. The live ioredis connection's reconnect events can't overwrite it, so the health, audit-trigger and outreach-approve tests no longer depend on timing.

**Architecture:** One read function, `redisStatus()` in `apps/api/src/queues/connection.ts`. The three places that read `redisConnection.status` call it instead:
- the health route;
- `audit-enqueue.ts`;
- `email-enqueue.ts`.

Tests mock the module's `redisStatus` export, and no test writes to the live connection any more. A guard test keeps it that way. Behavior is unchanged: the function returns `redisConnection.status`.

**Tech Stack:** TypeScript, Express, ioredis, Vitest.

**Spec:** Linear REV-240 (Bug, Low). AC:
- The health tests read the Redis status from a mocked getter or a stubbed connection, not by assigning to the live `redisConnection`.
- The test passes 20 times in a row, under `--repeat` or in parallel runs.

## Facts established while planning (12 Dec 2026, main 51a3f7e)

1. **Root cause** (from the ticket, confirmed in the code):
   - `apps/api/src/routes/__tests__/api.routes.spec.ts` assigns `(redisConnection as any).status = …` on the real ioredis instance.
   - In CI no Redis listens, so ioredis keeps reconnecting and writes `status` itself (`connecting`, `reconnecting`, `close`, …). A write that lands between the assignment and the request makes the route see a different status.
   - It failed Gates on PR #153, #190 and #192. Each time a rerun passed.
2. **The same race exists in the same file**, beyond the health block (lines 74–126):
   - `POST /api/v1/audits/trigger` (around line 351): `beforeEach` sets `'ready'`, because `audit-enqueue.ts:33` refuses to queue unless the status is `ready`.
   - `POST /api/v1/outreach/:id/approve` (around lines 569–580 and 708): it sets `'ready'` in `beforeEach` and `'reconnecting'` in the REV-203 test; `email-enqueue.ts:24` reads it.
   All of them move to the stub.
3. **Readers of `redisConnection.status` in production code:** `routes/health.routes.ts:12-14`, `services/audit-enqueue.ts:33` and `services/email-enqueue.ts:24`. No others: other modules use the connection itself, as a store, a queue connection or for `get`/`set`.
4. **`audit-enqueue.spec.ts` and `email-enqueue.spec.ts` already stub the module** with `vi.mock('../../queues/connection.js', () => ({ redisConnection: redis }))`, where `redis = vi.hoisted(() => ({ status: 'ready' }))`. They are not flaky. Their mock must also export `redisStatus`, or the enqueue code imports `undefined`.
5. **`api.routes.spec.ts` needs the real module.** `createApp()` mounts routers that take `redisConnection` (rate-limit stores, the LLM provider lookup). So this file mocks the module as "original plus a stubbed `redisStatus`", and does not replace the module.
6. **Vitest has no `--repeat` CLI flag.** "20 times in a row" is a shell loop of 20 `npx vitest run <file>` runs, plus one round of 4 runs in parallel.

## Global Constraints

- No behavior change: `redisStatus()` returns `redisConnection.status` unchanged. The health JSON, the 200/503 codes and the enqueue refusals stay the same, and the existing assertions do not change.
- Edit only these files:
  - `connection.ts`, `health.routes.ts`, `audit-enqueue.ts`, `email-enqueue.ts`;
  - `api.routes.spec.ts` and the two enqueue specs;
  - one new guard spec.
- Run vitest from the repository root, never inside `apps/api`.
- All gates of AGENTS.md §4 are green. This is a test-and-seam change, so it needs no Chrome check: say so in the PR.

## Review Focus

1. **A leftover write to the live connection**, in this file or a new test: the guard test fails on `redisConnection.status =` or `(redisConnection as any).status` in any `apps/api/src/**/*.spec.ts`.
2. **A new production reader of `.status` that skips the function:** the guard fails on `redisConnection.status` in any non-test file under `apps/api/src` except `queues/connection.ts`.
3. **The stub leaking between tests:** the top-level `beforeEach` of `api.routes.spec.ts` resets the stub to `'ready'`, so a test that sets `'reconnecting'` cannot affect the next one.
4. **The enqueue specs breaking:** their module mock gains `redisStatus: () => redis.status`, and the tests that set `redis.status = 'reconnecting'` or `'end'` still see it.
5. **"Fixed" proven only where it never failed:** the 20-run loop runs with Redis pointed at a closed port (`REDIS_HOST=127.0.0.1 REDIS_PORT=6390`), which is the CI condition. A loop against the local `revamp-redis` would prove nothing.

---

### Task 1: The seam, its use, and the tests

**Files:**
- Modify: `apps/api/src/queues/connection.ts`
- Modify: `apps/api/src/routes/health.routes.ts`
- Modify: `apps/api/src/services/audit-enqueue.ts`
- Modify: `apps/api/src/services/email-enqueue.ts`
- Modify: `apps/api/src/routes/__tests__/api.routes.spec.ts`
- Modify: `apps/api/src/services/__tests__/audit-enqueue.spec.ts`
- Modify: `apps/api/src/services/__tests__/email-enqueue.spec.ts`
- Create: `apps/api/src/__tests__/redis-status-guard.spec.ts`

**Interfaces:**
- Produces: `export function redisStatus(): string` in `connection.ts`. It returns `redisConnection.status`. Add a one-line comment: "the one place that reads the live status; tests stub this instead of writing to the connection (REV-240)".

- [ ] **Step 1: Reproduce on unchanged code.** First run `npm ci` and `npm run build:packages` in the worktree. Then:
  ```bash
  for i in $(seq 1 20); do REDIS_HOST=127.0.0.1 REDIS_PORT=6390 npx vitest run apps/api/src/routes/__tests__/api.routes.spec.ts >/dev/null 2>&1 && echo pass || echo FAIL; done | sort | uniq -c
  ```
  Record the counts for the report. A run with 0 failures does not block the work, because the race depends on timing; say so in the report.

- [ ] **Step 2: Write the guard test** `apps/api/src/__tests__/redis-status-guard.spec.ts`. It walks `apps/api/src` with `fs`, skipping `node_modules` and `dist`.
  - `it('no test writes the status of the live Redis connection (REV-240)')`: no `*.spec.ts` file matches `/redisConnection(\s+as\s+any\))?\.status\s*=[^=]/`. Each failure names the file.
  - `it('only queues/connection.ts reads redisConnection.status')`: among non-spec `.ts` files, only `queues/connection.ts` matches `/redisConnection\.status/`.

  Run it. Expected: both tests FAIL, naming `api.routes.spec.ts`, then `health.routes.ts`, `audit-enqueue.ts` and `email-enqueue.ts`.

- [ ] **Step 3: Production.**
  - Add `redisStatus()` to `connection.ts`.
  - In `health.routes.ts`, call it once into a local `const status`, then keep the same `ready` / `connect` → `connected` mapping.
  - In both enqueue files, replace `redisConnection.status` with `redisStatus()`. Drop the `redisConnection` import where nothing else uses it.

- [ ] **Step 4: Update the tests.**
  - **`api.routes.spec.ts`:**
    - Add `const redis = vi.hoisted(() => ({ status: 'ready' }))`.
    - Add `vi.mock('../../queues/connection.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../queues/connection.js')>()), redisStatus: () => redis.status }))`.
    - Set `redis.status = 'ready'` in the top-level `beforeEach`.
    - Replace every `(redisConnection as any).status = X` with `redis.status = X`.
    - Delete the `originalRedisStatus` and `realRedisStatus` constants and the `afterEach`/`afterAll` hooks that only restored them. Keep `vi.restoreAllMocks()` in the health block, for the mongoose spy.
    - Remove the `redisConnection` import if nothing else uses it.
    - Leave the assertions unchanged.
  - **Both enqueue specs:** the mock becomes `({ redisConnection: redis, redisStatus: () => redis.status })`.

- [ ] **Step 5: Run.**
  - `npx vitest run apps/api/src/__tests__/redis-status-guard.spec.ts apps/api/src/routes/__tests__/api.routes.spec.ts apps/api/src/services/__tests__/audit-enqueue.spec.ts apps/api/src/services/__tests__/email-enqueue.spec.ts`. Expected: PASS.
  - The 20-run loop from Step 1, unchanged. Expected: `20 pass`.
  - The parallel round: `for i in 1 2 3 4; do (REDIS_HOST=127.0.0.1 REDIS_PORT=6390 npx vitest run apps/api/src/routes/__tests__/api.routes.spec.ts >/dev/null 2>&1 && echo pass || echo FAIL) & done; wait`. Expected: `4 pass`.

- [ ] **Step 6: Gates** (AGENTS.md §4): `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`. Then commit `fix(REV-240): API tests stub the Redis status instead of writing the live connection`.

## Report back

- Commit.
- Step 1 counts (before) and Step 5 counts (after, sequential and parallel).
- The guard test failing before Step 3 and passing after it.
- Gates.
- Deviations.

For any step that runs longer than a minute, use foreground Bash calls (timeout up to 600000 ms), or background Bash and wait for its completion notification. Never use a Monitor.
