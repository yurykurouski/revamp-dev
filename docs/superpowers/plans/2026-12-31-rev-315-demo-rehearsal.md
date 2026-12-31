# Demo Rehearsal Implementation Plan (REV-315)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm run demo:rehearse` plays the repeatable acts of the demo scenario in a real browser on a throw-away copy of the system.

**Architecture:** A `--demo` mode of `scripts/e2e.ts`, next to the existing `--screenshots` mode. It adds three things to the stack that script already starts: the real workers with no provider configured, a small in-memory object storage, and a spare Redis database. Its specs live in `e2e/demo/*.demo.ts` with their own Playwright config, so `npm run test:e2e` and CI never collect them.

**Tech Stack:** Playwright 1.63, tsx, mongodb-memory-server, ioredis, BullMQ, Vitest. No new dependency.

**Spec:** [REV-315](https://linear.app/revamp-proect/issue/REV-315); the acts are those of `docs/demo/full-demo-scenario.md` (untracked, in the main checkout).

**Starts after:** REV-314 is merged. Act 5 opens the tracked link from the email text, which `main` does not have before it.

## Global Constraints

- No change to runtime code of `apps/api`, `apps/workers` or `apps/dashboard`.
- No stand-in for a model, a payment or the map service. "Describe a change", "Regenerate MVP", "Generate redesign anyway", scans, discovery and buying are never clicked.
- The worker environment is built from scratch, never from the parent's.
- Redis: index 15 by default, `E2E_DEMO_REDIS_DB` overrides it, 0 is refused, a non-empty index is refused, and only a claimed index is flushed.
- Never `revamp-mongo`, MinIO or the ports 4000, 5173, 4100, 5174.
- Specs find elements by role, visible English text or an existing `data-testid`. No CSS selectors, no fixed sleeps.
- CI does not change. `test:e2e` stays exactly `tsx scripts/e2e.ts` (`deploy/__tests__/ci-workflow.spec.ts` checks it).
- One run takes at most 3 minutes.

## What the probe showed (2026-12-30)

A temporary script ran the real API and workers this way. These points are measured, not assumed:

- The workers start with no provider and log two warnings about it. Every step below ran without a model.
- `tsx --import <file> apps/workers/src/index.ts` loads the file before `mx.validator.ts` captures `dns.promises.resolveMx`, so a mail-server answer for `.test` can be supplied there.
- Storage needs only `PUT`, `GET`, `HEAD` and `DELETE` on path-style addresses, and a 200 for a bucket. Request signatures can be ignored.
- "Apply colors" took 3.9 s, a restore 2.4 s, a test send 0.4 s. The whole run took 88 s, including an 18 s random send delay and the 30 s visit.
- The seeded lead has one version, which is the current one, so nothing can be restored. The runner must add a second.
- A seeded page has no tracker script. A page published again by "Apply colors" has it. So Act 5 reaches `ENGAGED` only after Act 4.
- The republished page's speed is recorded as not measured (`BLOCKED_ADDRESS`), because the storage is on a loopback address. This is expected here; do not assert a speed.
- **Retry audit** is in the queue's detail panel (`QueueDetail.tsx`), not on `/leads/:id`.
- Not measured: how long a retried audit takes to fail again. It has 3 attempts with 3 s and 6 s pauses; allow 60 s.

## Review Focus

1. A model key in the developer's shell: the workers must still start with none (Task 2).
2. The `claude` program on PATH counts as an available provider: the worker's `CLAUDE_CLI_PATH` must point nowhere (Task 2).
3. Redis index 15 in use by another session: refuse, and flush nothing (Task 3).
4. Ctrl+C or a failure halfway: workers, API, storage and database stop, and the claimed index is flushed after the workers and API have stopped (Task 3).
5. A real recipient domain: only names ending in `.test` get the supplied answer, all others go to real DNS (Task 2).

## Files

| File | Change |
|---|---|
| `packages/db/src/seed/demo-dataset.ts` | Contacts of the seeded page become links |
| `packages/db/src/__tests__/demo-dataset.spec.ts` | Test for it |
| `scripts/lib/demo-rehearsal.ts` | New: worker environment, in-memory storage, second version, options |
| `scripts/__tests__/demo-rehearsal.spec.ts` | New: its tests |
| `scripts/lib/demo-mx.mjs` | New: mail-server answer for `.test` names |
| `scripts/lib/demo-seed.ts` | Also returns the seeded pages |
| `scripts/e2e.ts` | `--demo` mode |
| `e2e/demo/playwright.config.ts`, `e2e/demo/steps.ts`, `e2e/demo/*.demo.ts` | New: the acts |
| `package.json`, `e2e/tsconfig.json`, `README.md`, `AGENTS.md` | Script, type-check, docs |

---

### Task 1: Seeded prototypes show contacts as links

**Files:** Modify `packages/db/src/seed/demo-dataset.ts` (`page()`, line 546, and its two calls, lines 888 and 892). Test `packages/db/src/__tests__/demo-dataset.spec.ts`.

The page checker accepts a placeholder only as a whole link target, so the stored version uses `href="{{phone}}"` and the published page the real target.

- [ ] **Step 1: Write the failing test**

```ts
it('shows the phone and email of a seeded prototype as links, in the version and the published page (REV-315)', () => {
  const fitness = ds.pages.find((p) => p.slug === 'demo-fitness')!;
  expect(fitness.versionHtml).toContain('<a href="{{phone}}">{{phone}}</a>');
  expect(fitness.versionHtml).toContain('<a href="{{email}}">{{email}}</a>');
  expect(fitness.indexHtml).toContain('<a href="tel:+48710000005">+48 71 000 0005</a>');
  expect(fitness.indexHtml).toContain(
    '<a href="mailto:team@fitness-club.test">team@fitness-club.test</a>',
  );
});
```

Use the spec file's own dataset variable if it is not called `ds` in that block.

- [ ] **Step 2:** Run `npx vitest run packages/db/src/__tests__/demo-dataset.spec.ts`. Expected: this test fails.
- [ ] **Step 3:** Change the `contacts` parameter of `page()` to `{ phone: string; phoneHref: string; email: string; emailHref: string }` and render each contact as a link. `phoneHref` is `tel:` plus the number without spaces.
- [ ] **Step 4:** Run the same command, then `npm run build:packages`. Expected: both pass.
- [ ] **Step 5:** Commit `feat(REV-315): seeded prototypes show the phone and email as links`.

### Task 2: Helpers of the rehearsal

**Files:** Create `scripts/lib/demo-rehearsal.ts`, `scripts/lib/demo-mx.mjs`, `scripts/__tests__/demo-rehearsal.spec.ts`. Modify `scripts/lib/demo-seed.ts`.

**Produces:**

```ts
/** From the API's environment (buildApiEnv plus the demo settings); PORT is dropped */
export function buildWorkerEnv(apiEnv: Record<string, string>): Record<string, string>;

export interface MemoryStorage {
  origin: string;
  put(bucket: string, key: string, body: string | Buffer, contentType: string): void;
  get(bucket: string, key: string): { body: Buffer; contentType: string } | undefined;
  close(): Promise<void>;
}
export function startMemoryStorage(port: number): Promise<MemoryStorage>;

/** Default 15; throws for 0, a non-integer or an index above 15 */
export function demoRedisDb(value: string | undefined): number;

/** The seeded page with the two service words swapped; throws when the text is not there */
export function secondVersionOf(page: string): string;
```

`seedDemoData` also returns `pages: { slug: string; versionHtml: string; indexHtml: string }[]`; its two current callers ignore it.

- [ ] **Step 1: Write the failing tests** in `scripts/__tests__/demo-rehearsal.spec.ts`:

| Test | Asserts |
|---|---|
| gives the workers no provider | None of `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `MVP_LLM_PROVIDER`, `VISION_LLM_PROVIDER`, `GOOGLE_PLACES_API_KEY`, `STRIPE_SECRET_KEY` is set; `CLAUDE_CLI_PATH` is `/nonexistent/claude`; `MVP_COMPLETENESS_LLM` is `false` |
| takes nothing from the developer's shell | With all those keys in `process.env` (`vi.stubEnv`), the result is the same |
| points outside services nowhere | `OVERPASS_URL` and `NOMINATIM_URL` are `http://127.0.0.1:9`; `METRICS_PORT` is `0`; `PORT` is undefined; `MONGODB_URI`, `REDIS_URL` and `S3_ENDPOINT` equal the API's |
| stores and serves an object | The real `S3Client` (path style) puts and gets a text; a plain `fetch` of `<origin>/<bucket>/<key>?token=x` returns it with its content type; after a delete the get rejects with `NoSuchKey` and the fetch answers 404 |
| answers for a bucket | `HeadBucketCommand` resolves |
| `demoRedisDb` | `undefined` gives 15, `'7'` gives 7; `'0'`, `'x'` and `'16'` throw |
| `secondVersionOf` | Gives `Appointments, consultations and friendly advice.` for the seeded text; throws for a page without it |
| supplies a mail server only for `.test` | A child `node --import scripts/lib/demo-mx.mjs -e …` prints one record for `fitness-club.test`; for `example.invalid` the lookup rejects |

- [ ] **Step 2:** Run `npx vitest run scripts/__tests__/demo-rehearsal.spec.ts`. Expected: fails, module not found.
- [ ] **Step 3:** Implement. `demo-mx.mjs` replaces `dns.promises.resolveMx` with a function that answers `[{ exchange: 'mx.' + domain, priority: 10 }]` when the name ends in `.test` and otherwise calls the original. A missing object answers 404 with `<Error><Code>NoSuchKey</Code></Error>`.
- [ ] **Step 4:** Run the same command and `npx vitest run scripts/__tests__/e2e-stack.spec.ts`. Expected: both pass.
- [ ] **Step 5:** Commit `feat(REV-315): helpers for the demo rehearsal`.

### Task 3: The `--demo` mode

**Files:** Modify `scripts/e2e.ts`, `package.json`. Create `e2e/demo/playwright.config.ts`, `e2e/demo/01-look-around.demo.ts` (sign-in only, Task 4 fills it).

**Consumes:** everything Task 2 produces; `buildApiEnv`, `findFreePorts`, `waitUntil`, `stopChild` of `scripts/lib/e2e-stack.ts`. Follow `scripts/load-test.ts` lines 139–163 and 60–72 for claiming and flushing the Redis index.

With `--demo`, and only then, `main()` does this in addition:

1. Claims the Redis index before anything else starts.
2. Starts the storage on a third free port and seeds with its origin. Stores each page's `indexHtml` at `v/<slug>/index.html` and `versionHtml` at `v/<slug>/versions/1.html` in `revamp-demos`.
3. Gives the Demo Fitness Club project a second version: `page` becomes `secondVersionOf(page)`, the list gets `{ n: 2, kind: 'change', instruction: 'Name appointments first', model: 'demo-seed', storagePath, createdAt }`, and the storage gets `versions/2.html`.
4. Adds to the API environment `REDIS_URL`, `S3_ENDPOINT` and `PLATFORM_ADMIN_EMAILS=demo-owner@revamp-demo.test`.
5. Starts the workers with `tsx --import scripts/lib/demo-mx.mjs apps/workers/src/index.ts` in the same empty working directory as the API, and waits up to 40 s for `All background workers are active` in their output.
6. Runs Playwright with `e2e/demo/playwright.config.ts`, passing `E2E_BASE_URL`, `E2E_API_URL`, `E2E_REDIS_URL` and, with `--video`, `E2E_VIDEO=1`.

Teardown order: Playwright, workers, API, preview, then the Redis flush, storage, MongoDB, temp directory.

- [ ] **Step 1:** Add to `e2e/demo/playwright.config.ts`: `testMatch: '**/*.demo.ts'`, `workers: 1`, `retries: 0`, `maxFailures: 1`, `timeout: 90_000`, `expect.timeout: 10_000`, locale `en-US`, trace and screenshot as in the existing config, `outputDir` `reports/demo/results`, `video: process.env['E2E_VIDEO'] ? 'on' : 'off'`. It throws without `E2E_BASE_URL`, like the existing one.
- [ ] **Step 2:** Add `"demo:rehearse": "tsx scripts/e2e.ts --demo"` to `package.json`.
- [ ] **Step 3:** Implement the mode. Without `--demo` the script must behave as before.
- [ ] **Step 4: Check**, all from the repository root:

| Run | Expected |
|---|---|
| `npm run demo:rehearse` | 1 passed, exit 0, index 15 empty afterwards |
| `docker exec revamp-redis redis-cli -n 15 set rehearsal-guard 1`, then the command | Refuses, exit 1, the key is still there. Delete that key afterwards |
| The command, then Ctrl+C while the acts run | No `tsx`, `vite` or `mongod` process of this run is left, index 15 is empty |
| `npm run test:e2e` | The same 6 tests pass |

- [ ] **Step 5:** Commit `feat(REV-315): npm run demo:rehearse starts the full system for the demo acts`.

### Task 4: Acts 1 and 4

**Files:** Create `e2e/demo/steps.ts`, `e2e/demo/04-review.demo.ts`. Fill `e2e/demo/01-look-around.demo.ts`.

**Produces** in `steps.ts`: `openFromQueue(page: Page, bucket: 'Needs you' | 'In progress' | 'Outreach' | 'Closed', name: string): Promise<Locator>`, which opens the bucket's tab, selects the lead and returns the region `Selected lead`. Reuse `signIn`, `trackPageErrors` and the account constants of `e2e/sign-in.ts`. Every act ends with `expect(pageErrors).toEqual([])`.

- [ ] **Step 1: Act 1**, signed in as the owner:

| Do | Assert |
|---|---|
| Open the queue | `Needs you` is selected; the four bucket tabs are visible |
| Press `j`, `k`, `Enter` | The address becomes `/leads/<id>` |
| Press `1`, choose **Filter**, pick a score band | Text matching `/^\d+ of \d+$/`; **Clear filters** removes it |
| Press `?`, then `Escape` | Dialog **Keyboard shortcuts** opens and closes |
| Press `2`, switch **Table** and **Board** | Demo Bistro is visible in both |
| Press `/`, type `clinic` | Demo Clinic is visible, Demo Bistro is not; clear the search |
| Press `3`, switch the theme, then Polski and back to English | The heading changes from **Settings** and returns |

- [ ] **Step 2: Act 4** on Demo Fitness Club:

| Do | Assert |
|---|---|
| Audit step | **LCP (speed)**, **a11y issues** and **SEO & web standards** are visible |
| Prototype step, fill `mvp-color-hex` with the page's background color | `mvp-colors-apply` is disabled and the low-contrast text shows |
| Fill it with `#7a1f5c` and apply | The page at the preview address contains `#7a1f5c`; the data check does not show the critical-data warning |
| `mvp-version-restore-1` | **Restored and published as version 3.** |
| Email step, add ` (rehearsal)` to the subject | **Draft saved** |
| **Send a test to myself**, recipient `demo-owner@revamp-demo.test` | **Test email to demo-owner@revamp-demo.test simulated – not delivered.** |

- [ ] **Step 3:** Run `npm run demo:rehearse`. Expected: 2 passed.
- [ ] **Step 4:** Commit `feat(REV-315): rehearse acts 1 and 4`.

### Task 5: Acts 5 and 6

**Files:** Create `e2e/demo/05-approve-and-track.demo.ts`, `e2e/demo/06-problem-cases.demo.ts`. Add to `steps.ts`: `sendNow(): Promise<void>`, which promotes the delayed job of `QUEUE_NAMES.EMAIL_DISPATCH` in `E2E_REDIS_URL`. It skips the random 15–45 s send delay; the email worker still does all its checks.

- [ ] **Step 1: Act 5.** The lead statuses are read in the dashboard, after a reload.

| Do | Assert |
|---|---|
| Demo Fitness Club, email step | The country note names the consent on file; **Approve & send (HITL)** is enabled |
| Approve | No **Approve with missing business data?** dialog appears; the lead is in **Outreach** as **Scheduled** |
| `sendNow()`, then **View sent email** | **Simulated – not delivered**; the lead is **Sent** |
| Open the `/track/click/` address from the email text in a page of a new, signed-out context | It lands on the prototype with `?token=`; the lead is **Link clicked** |
| Keep that page open and visible | Within 45 s the lead is **Engaged (30s+ / CTA)**, in **Closed** |
| Request `track/open/demo-token-bistro.gif`, then `track/click/demo-token-bistro` | Demo Bistro is **Opened**, then **Link clicked** |
| Open `track/unsubscribe/demo-token-builders` | Demo Builders is still **Opened** |
| Press **Unsubscribe** on that page | Demo Builders is **Unsubscribed** |

- [ ] **Step 2: Act 6.**

| Do | Assert |
|---|---|
| **Needs you**, Demo Auto Repair | The reason contains `(demo data)`; **Retry audit** and **Reject lead** are visible |
| **Retry audit** | Within 60 s it is **Audit failed** again, and the reason no longer contains `(demo data)` |
| **In progress**, Demo Law Office | Text starting **Not measured.** |
| **In progress**, Demo Beauty Salon, email step | **No contact email. Add one before approval** |
| Demo Multi-service Clinic, step 2 | `standards-offer` is visible, **Generate redesign anyway** is enabled and not clicked |
| The same lead, email step | `marketing-consent-notice` is visible, **Approve & send (HITL)** is disabled |

If Demo Beauty Salon has no reachable email step in its status, assert the missing email where the dashboard does show it, and report the difference.

- [ ] **Step 3:** Run `npm run demo:rehearse`. Expected: 4 passed.
- [ ] **Step 4:** Commit `feat(REV-315): rehearse acts 5 and 6`.

### Task 6: Acts 7 and 10

**Files:** Create `e2e/demo/07-team-and-analytics.demo.ts`, `e2e/demo/10-admin.demo.ts`.

- [ ] **Step 1: Act 7.** The invited person uses a second browser context.

| Do | Assert |
|---|---|
| **Team**, invite `rehearsal-viewer@revamp-demo.test` as **Viewer** | `invitation-link` holds an address; the invitation is listed as pending |
| Open the address in the second context, set a 12-character password, join | The review queue opens; no **Add lead**; `read-only-notice` on a lead |
| Owner changes the role to **Operator**; the second context reloads | **Add lead** is visible |
| Owner removes the member; the second context reloads | It can no longer read the studio's leads |
| **Settings** | The section **Studio sender** shows the sender |
| **Analytics** | Funnel entry **Engaged (30s+ / CTA)** is 2 and **Unsubscribed** is 2 (the seed has 1 of each, Act 5 adds one) |

- [ ] **Step 2: Act 10**, as the owner, who is the platform admin of this stack:

| Do | Assert |
|---|---|
| **Admin → Simulation**, run twice with the same values | The first `simulation-scenario` has the same text both times |
| **Privacy**, look up `team@fitness-club.test` | `privacy-matches` lists 1 lead |
| **Export JSON** | A file `privacy-export-*.json` is downloaded and parses |
| **Erase…** | **Erase data** is disabled; **Cancel** closes the dialog and the lookup still lists 1 lead |
| Request `/api/v1/openapi.json` and `/metrics` of the API | Both answer 200 |

- [ ] **Step 3:** Run `npm run demo:rehearse -- --video`. Expected: 6 passed, 3 minutes or less, a video per act under `reports/demo/`. Watch one to check it is readable.
- [ ] **Step 4:** Commit `feat(REV-315): rehearse acts 7 and 10`.

### Task 7: Docs and gates

- [ ] **Step 1:** `README.md`: the script in the commands table; a section "Demo rehearsal (REV-315)" after "Browser e2e tests" with what it starts, needs and never touches, the acts it covers and the ones it does not, `E2E_DEMO_REDIS_DB`, and `--video`. Update the directory line for `e2e/`.
- [ ] **Step 2:** Root `AGENTS.md`, §3.2.5: the read-only rule covers `e2e/*.e2e.ts`; `e2e/demo/*.demo.ts` may write, only on the stack of `npm run demo:rehearse`, never clicks an action that needs a model, the map or a payment, and does not run in CI.
- [ ] **Step 3:** Run the gates. Those on one line do not depend on each other, so run them together:
  - `npm run build:packages`
  - `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm audit --audit-level=high`
  - `npm test`
  - `npm run build`
  - `npm run test:e2e`, then `npm run demo:rehearse`
- [ ] **Step 4:** Commit `docs(REV-315): the demo rehearsal in README and AGENTS.md`.

After the merge, add one line to section 1.6 of `docs/demo/full-demo-scenario.md`: run `npm run demo:rehearse` the day before. That file is untracked, so it is not part of the PR.

## Self-review

- Every acceptance criterion has a task: acts (4–6), no paid call (2), isolation (2, 3), video (3, 6), `test:e2e` and CI unchanged (3), contact links (1, 4), duration (6), docs and gates (7).
- The five points of Review Focus have a test or a check in Tasks 2 and 3.
- Demand, scans and lots of Act 10 are left out: they depend on Act 9 or on paid audits.
