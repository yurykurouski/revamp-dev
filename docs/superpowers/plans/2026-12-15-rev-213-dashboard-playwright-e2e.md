# REV-213: browser e2e tests with Playwright for sign-in and lead review

Ticket: [REV-213](https://linear.app/revamp-proect/issue/REV-213/dashboard-browser-e2e-tests-with-playwright-for-sign-in-and-lead) (Improvement, High). Branch `ymorpheus/rev-213-dashboard-playwright-e2e`, worktree `../Revamp-dev-rev213`.

## Where we are

- **Dashboard tests:** 708 Vitest tests, all in happy-dom. None runs the built dashboard in a real browser against the real API.
- **Playwright:** a dependency of the workers (`playwright ^1.63`). `npm run setup` and CI's Test job install Chromium. `@playwright/test` isn't installed.
- **Demo seed:** `@revamp/db` holds the demo dataset (`buildDemoDataset`, `seedDemoDataset`, `assertLocalSeedTarget`):
  - the owner, operator and viewer of one studio (`demo-*@revamp-demo.test`, password `demo-owner-password`);
  - ten leads, one per status, among them `NEEDS_APPROVAL`, `AUDIT_FAILED` and `SENT`.
- **`npm run db:seed` writes into the configured database** (the shared one in dev) and needs MinIO for the demo pages.
- **The isolated pattern already exists** and worked for REV-221 (memory `email-e2e-isolated-stack`): an in-memory MongoDB replica set from `mongodb-memory-server` (already a dependency, binary pinned to 7.0.14), the API on its own port, and the dashboard on its own port.
- **The viewer's read-only notice** has `data-testid="read-only-notice"` (`ReviewActionBar.tsx`).

## Decisions

### 1. One orchestrator script, not Playwright's `webServer`

`npm run test:e2e` runs `scripts/e2e.ts` (tsx). It owns the whole throw-away environment, like `stack:test` does for containers:

1. Starts a `MongoMemoryReplSet` (1 node, wiredTiger) on a free port.
2. Seeds it in-process with `buildDemoDataset(now)` and `seedDemoDataset(ds, { reset: true })`.
   - The demo MVP pages are not uploaded: there is no MinIO. The prototype step still renders; its iframe has no page.
   - `assertLocalSeedTarget` runs first.
3. Builds the dashboard with `VITE_API_URL=http://127.0.0.1:<apiPort>/api/v1` into a temp `outDir`.
   - The served app is the production build (the ticket asks for "the built app").
   - It's served by `vite preview` on a free port.
4. Starts the API (`tsx apps/api/src/index.ts`) with its own environment:
   - `PORT`, `MONGODB_URI` (the memory replica set), `CORS_ORIGIN` (the preview origin), `PUBLIC_API_URL`;
   - a random 48-char `JWT_SECRET`, `NODE_ENV=development`;
   - high `AUTH_LOGIN_RATE_LIMIT` and `API_RATE_LIMIT`;
   - `REDIS_HOST` and `REDIS_PORT` from the process environment (default `localhost:6379`, see decision 3);
   - dummy S3 values.
   - **No `--env-file`, and the root `.env` is never read.** No workers are started, so nothing can audit, generate or send.
5. Waits for `GET /api/v1/health` and the preview page.
6. Runs `npx playwright test -c e2e/playwright.config.ts` with `E2E_BASE_URL`.
7. Always tears down: kills only the child processes it started (by their PIDs), stops the replica set and deletes the temp `outDir`. This also runs on failure, `SIGINT` and `SIGTERM`.

**Testable logic** goes in `scripts/lib/e2e-stack.ts` and is unit-tested:
- building the API environment;
- free ports;
- the readiness wait with a deadline.

**Why not Playwright's `webServer` and `globalSetup`:** the database must be seeded before the API starts, and the seed and ports are shared by three processes. One script makes the order and the cleanup explicit.

### 2. Specs and config

- **Location:** specs live in `e2e/` at the root, named `*.e2e.ts`, so Vitest (`**/*.spec.ts`, `**/*.test.ts`) never picks them up.
- **`e2e/playwright.config.ts`:**
  - Chromium only, `workers: 1`, `retries: 1` in CI and 0 locally;
  - `trace: 'retain-on-failure'`, `screenshot: 'only-on-failure'`;
  - report in `reports/playwright/`, which is git-ignored.
- **`@playwright/test`** becomes a root devDependency, pinned to the exact version of the workers' `playwright`, so the installed Chromium matches.
- **Scenario 1, owner** (`e2e/lead-review.e2e.ts`):
  1. Sign in through the sign-in form as the demo owner.
  2. The review queue shows the seeded `NEEDS_APPROVAL` lead in "Needs you".
  3. Open it. The Audit step renders (step text "Step 1 of 3" and the metrics).
  4. "Next: Prototype" shows the Prototype step, and "Next" shows the Email step with the seeded draft subject.
  - Every assertion uses roles and visible text, or `data-testid` where one exists. No CSS selectors.
  - **Nothing is approved:** the spec never clicks Approve, Send test, Regenerate or Reject.
- **Scenario 2, viewer** (`e2e/viewer-read-only.e2e.ts`):
  1. Sign in as the demo viewer.
  2. Open the same lead: `read-only-notice` is visible, and Approve is absent or disabled.
  3. Add lead and Find businesses in the top bar are absent or disabled. Match whatever the dashboard does today, and record it in the spec.
- **Both scenarios fail on uncaught page errors** (`page.on('pageerror')`). Console 4xx from the empty iframe page doesn't count.
- **Data:** each scenario signs in fresh. Neither writes anything, so their order doesn't matter.

### 3. Redis

- **The API needs Redis** for its queues, the sign-in limiter and the new API-wide limiter (REV-195). `apps/api` has no Redis DB index setting.
- **Locally:** the e2e API uses the dev Redis from `npm run docker:up`.
  - The API itself puts nothing in a queue unless a write route is called, and the specs call none. With no workers, even a stray job would never run in the e2e environment.
  - The only keys it writes are rate-limit counters, which expire within their window.
  - The orchestrator checks that Redis answers before it starts. If not, it stops with "run `npm run docker:up`".
- **In CI:** the job runs a Redis service container on the same pinned image as `docker/compose/data-services.yml` (`redis:7.2.17-alpine`), so no new image enters the scan list.
  - If `deploy/__tests__/deployment.spec.ts` or the image-scan list read image tags from `ci.yml`, keep them consistent and report it.

### 4. CI: a required job

- **New job `e2e` (name "E2E") in `ci.yml`:**
  - restores the MongoDB binary cache (same key as Test);
  - runs `npm ci`, then `npx playwright install --with-deps chromium`, then `npm run build:packages`, then `npm run test:e2e`;
  - uploads `reports/playwright/` as an artifact on failure.
- **`gates.needs` becomes `[checks, test, build, e2e]`,** so the required `Gates` check covers it. There is no ruleset change.
- **Why required:** two read-only scenarios against a seeded memory database are deterministic. A flaky e2e gets `retries: 1`, and the trace shows the cause.

## Changes

1. Root `package.json`: `@playwright/test` (exact version), the `test:e2e` script `tsx scripts/e2e.ts`, and `reports/playwright` in `.gitignore`.
2. `scripts/e2e.ts`, `scripts/lib/e2e-stack.ts` and `scripts/__tests__/e2e-stack.spec.ts`.
3. `e2e/playwright.config.ts`, `e2e/lead-review.e2e.ts`, `e2e/viewer-read-only.e2e.ts` and a small `e2e/sign-in.ts` helper.
4. tsconfig, ESLint and Prettier cover `e2e/` and `scripts/e2e.ts`. Add a tsconfig in `e2e/` if the root one doesn't include it.
5. `.github/workflows/ci.yml`: the E2E job, and Gates' `needs`.
6. Docs:
   - **README:** a "Browser e2e tests (REV-213)" section with how to run, what it needs (`npm run docker:up` for Redis, Chromium from setup), what it never touches, that CI runs it as the E2E job, and where the report lands. Also its row in the scripts table, if one exists.
   - **Root `AGENTS.md` §3.2.5:** one line on where e2e specs live (`e2e/*.e2e.ts`, never `.spec.ts`), that they run through `npm run test:e2e` on a throw-away database, and that they never click a write action.
   - **`apps/dashboard/AGENTS.md`:** one line on keeping `data-testid` and role names stable for the e2e specs.

## Docs in `../Revamp-docs` (Opus)

- `frontend-expertise.md` §10 (testing) and §13 (item 22): the two scenarios and the CI job.
- `milestones.md` or a testing section, if it lists the test layers.
- Run `docs:index`.

## Steps for the implementer (Sonnet)

1. Unit tests for `scripts/lib/e2e-stack.ts` first (red, then green).
2. Write the orchestrator, then the specs. Run `npm run test:e2e` locally until both scenarios pass three runs in a row.
3. Make a spec fail on purpose once (for example a wrong text) to check that the failure is reported, the trace is written and the teardown leaves no process or port behind. Revert it.
4. Gates: `npm audit --audit-level=high`, `format:check`, `build:packages`, `typecheck`, `lint` (0 errors, 9 warnings), `npm test`, `build`, and `npm run test:e2e`.
5. Commit `feat(REV-213): …` with the Sonnet co-author line. Don't push.

**Rules:**
- Foreground or background Bash only, never Monitor. Kill only your own PIDs.
- No `git stash`, and no `npm ci` in the main checkout. Run `npm install` in the worktree.
- Never touch `revamp-mongo`, and never run `npm run db:seed` against the dev database.
- Never read `.env`.
- Use free ports, never 4000 or 5173.
- Report every deviation.

## Verification (Opus)

- All gates are green, and `npm run test:e2e` passes locally.
- After a run: no process left on the e2e ports, and no temp directory left.
- The dev database is untouched: the demo owner is still absent from the shared dev data.
- The CI E2E job passes on the PR, and Gates waits for it.

## Out of scope

- More scenarios (market, buying, team).
- Visual regression.
- Running the workers in e2e.
- Mobile viewport e2e (that's REV-214).
