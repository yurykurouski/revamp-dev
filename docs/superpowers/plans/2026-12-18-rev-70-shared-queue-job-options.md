# REV-70: one definition of each BullMQ queue's job options

- **Ticket:** [REV-70](https://linear.app/revamp-proect/issue/REV-70/same-bullmq-queue-declared-with-different-retry-options-in-the-api-and) (Improvement).
- **Branch:** `ymorpheus/rev-70-shared-queue-job-options`.
- **Worktree:** `../Revamp-dev-rev70`.

## Findings (Opus, 18 December 2026)

BullMQ applies the `defaultJobOptions` of the `Queue` instance that adds the job. Since the ticket was filed (REV-48 review), the queues have grown from five to nine.

The `Queue` declarations, from `apps/*/src/queues/*.queue.ts`:

| Queue | API | Workers | Same? |
|---|---|---|---|
| `audit-queue` | 3 × exp 3 s, keep 100 / 500 | 3 × exp 3 s, keep 100 / 500 | yes |
| **`ai-gen-queue`** | **3 × exp 3 s, keep 100** / 500 | **3 × exp 5 s, keep 200** / 500 | **no** |
| `deploy-queue` | 3 × exp 5 s, keep 200 / 500 | same | yes |
| `email-queue` | 3 × exp 5 s, keep 200 / 500 | same | yes |
| `email-test-queue` | 1 attempt, keep 100 / 100 | (no producer) | — |
| `discovery-queue` | 2 × exp 10 s, keep completed 7 days and at most 200; failed 200 | (no producer) | — |
| `mvp-page-queue` | 1 attempt, keep 100 / 100 | (no producer) | — |
| `lot-reservation-queue` | 3 × exp 3 s, keep 100 / 500 | same | yes |
| `owner-preview-queue` | 1 attempt, keep 100 / 500 | same | yes |

"keep a / b" means `removeOnComplete: { count: a }`, `removeOnFail: { count: b }`.

Two job-level policies are also written out in both apps' `lot-reservation.queue.ts`:
- `verify-purchase`: 4 attempts, exp 60 s;
- `partial-refund`: 5 attempts, exp 30 s.

blueprint.md §6 documents ai-gen as 3 × exp 5 s. So the API's operator-started generation (`aiGenerationQueue` in `apps/api/src/queues/ai.queue.ts`) retries sooner than documented, and drops its completed-job history at 100 instead of 200. The workers' value is the right one.

Behavior change: only the API's `ai-gen-queue` producer, from 3 s/100 to 5 s/200. Everything else keeps its current values exactly.

## Changes

### 1. `packages/shared-types/src/index.ts`, right after `QueueName`

```ts
/** A queue's default job options (REV-70), structurally what BullMQ's `defaultJobOptions` accepts; shared-types has no bullmq dependency */
export interface QueueJobOptions {
  attempts: number;
  backoff?: { type: 'exponential'; delay: number };
  removeOnComplete: { count: number; age?: number };
  removeOnFail: { count: number };
}

/**
 * Every queue's default job options, defined once (REV-70): BullMQ applies the options of the `Queue` instance that adds a
 * job, so the API and the workers must declare each queue with these, never with their own. Values: blueprint.md §6.
 */
export const QUEUE_JOB_OPTIONS = {
  [QUEUE_NAMES.AUDIT]: { … },
  …
} as const satisfies Record<QueueName, QueueJobOptions>;

/** Job-level retry policies used by more than one producer (REV-70): the API queues them, and the workers' sweeps queue them again */
export const JOB_RETRY_OPTIONS = {
  VERIFY_PURCHASE: { attempts: 4, backoff: { type: 'exponential', delay: 60_000 } },
  PARTIAL_REFUND: { attempts: 5, backoff: { type: 'exponential', delay: 30_000 } },
} as const satisfies Record<string, Pick<QueueJobOptions, 'attempts' | 'backoff'>>;
```

- Fill in the values from the table above, using the workers' ai-gen values (3 × exp 5 s, keep 200 / 500).
- Move each queue's comment to its entry, for example "The operator is waiting for the answer, so a failure is reported instead of retried" and "Keep finished jobs so the operator can poll their result".
- If `as const` makes a readonly type BullMQ rejects, keep the `satisfies` and drop `as const`, or type the map as `Readonly<Record<QueueName, QueueJobOptions>>`. Either way `typecheck` decides, and you say which you used.

### 2. Every `Queue` in both apps uses the map

In each of the 14 queue files (8 in `apps/api/src/queues`, 6 in `apps/workers/src/queues`):
- `defaultJobOptions: QUEUE_JOB_OPTIONS[QUEUE_NAMES.X]`;
- import it through the app's `queue.constants.ts`: add `QUEUE_JOB_OPTIONS` and `JOB_RETRY_OPTIONS` to its re-export, the way `QUEUE_NAMES` is re-exported.

Both `lot-reservation.queue.ts` files then use `...JOB_RETRY_OPTIONS.VERIFY_PURCHASE` and `...JOB_RETRY_OPTIONS.PARTIAL_REFUND` instead of the literals, keeping `jobId`. Update their doc comments only where a number would now be stated twice; keep the human-readable "four attempts, about 1, 2 and 4 minutes" wording.

Don't touch:
- the per-job `attempts: 1` override for scan audits (`apps/workers/src/queues/audit.queue.ts`, `data.scanId`);
- the `delay`/`jobId` options of the reservation-expiry job;
- the sweep scheduler.

### 3. Tests

- **New `packages/shared-types/__tests__/queue-job-options.spec.ts`:**
  - every value of `QUEUE_NAMES` has an entry;
  - the five values blueprint §6 names: audit 3 × exp 3 s, ai-gen 3 × exp 5 s, deploy 3 × exp 5 s, email 3 × exp 5 s, discovery 2 × exp 10 s;
  - the operator-waiting queues (`email-test`, `mvp-page`, `owner-preview`) have 1 attempt and no backoff;
  - `JOB_RETRY_OPTIONS` values are 4 × 60 s and 5 × 30 s.
- **New `apps/api/src/queues/__tests__/queue-options.spec.ts` and `apps/workers/src/queues/__tests__/queue-options.spec.ts`:**
  - mock `bullmq` so `Queue` records its constructor `(name, opts)` and returns a stub, and `QueueEvents` returns a stub;
  - mock `../connection.js` as `{ redisConnection: {} }`;
  - import every `*.queue.ts` of that app;
  - assert that each recorded queue's `opts.defaultJobOptions` is **the same object** (`toBe`) as `QUEUE_JOB_OPTIONS[name]`, and that the recorded names are exactly the app's expected set (API 8, workers 6). A new queue file then has to be added to the test.

  Use `vi.hoisted` for the record, as `audit.queue.spec.ts` does. If importing a queue module pulls in something that needs more mocks, mock the smallest thing and say what.
- **Existing specs:** `lot-reservation.queue.spec.ts` in both apps and others that assert `attempts: 4` / `5` and the backoff should still pass unchanged. Keep their literals, because they pin the behavior. If one asserts the API's old ai-gen values, update it and say so.

### 4. Docs inside the repo

- **Root `AGENTS.md` §3.2 item 7:** the bullet "Queue names come from `QUEUE_NAMES` in `@revamp/shared-types`." becomes "Queue names come from `QUEUE_NAMES` and each queue's default job options from `QUEUE_JOB_OPTIONS` (REV-70), both in `@revamp/shared-types`; never declare a `Queue` with its own options."
- No README change unless it states queue retry values. Grep for `exponential` and `backoff` in `README.md` and the app `AGENTS.md` files, and fix any stated value that changed. That should only be ai-gen in the API.

## Verification

1. The three new specs, and the existing queue specs of both apps, pass.
2. Confirm there's no stray literal: `grep -rn "defaultJobOptions: {" apps/*/src --include='*.ts'` must find nothing outside tests.
3. **Gates, all from the worktree root:**
   - `npm audit --audit-level=high`;
   - `npm run format:check`;
   - `npm run build:packages`;
   - `npm run typecheck`;
   - `npm run lint` (0 errors, 9 warnings);
   - `npm test`;
   - `npm run build`.

   No `test:e2e`: no dashboard, sign-in or review flow change.
4. **Commit:** `fix(REV-70): define each BullMQ queue's job options once in @revamp/shared-types`, with the Sonnet co-author line.

## Hard rules for the implementer

- Work only in `../Revamp-dev-rev70` on this branch. Never `git stash`. Never `npm ci` in the main checkout (in the worktree it's fine if `node_modules` is missing). Never read `.env`.
- Use foreground or background Bash only, never Monitor. Kill only the PIDs you started.
- Temp files go in `/private/tmp/claude-501/s/294128955918/scratchpad`.
- Don't push and don't touch Linear. Report every deviation from this plan.
