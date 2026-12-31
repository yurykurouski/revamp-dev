# Redis Outage Limits Implementation Plan (REV-317)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every operator request that needs Redis answers within a known time when Redis does not, and leaves nothing half done.

**Architecture:** One small module, `queues/bounded-job.ts`, holds the two limits all these requests need: queue a job within 5 s, and wait for a job no longer than its limit plus a short grace. The page-change and test-email queues use both. Generation and discovery use the first, and generation also returns the lead to its earlier status. The AI worker refuses a generation job whose request was already undone.

**Tech Stack:** Express, BullMQ 5, ioredis, Mongoose, Vitest. No new dependency.

**Spec:** [REV-317](https://linear.app/revamp-proect/issue/REV-317). Follows the pattern of REV-202 (`services/audit-enqueue.ts`) and REV-203 (`services/email-enqueue.ts`).

## Global Constraints

- One new error code: `QUEUE_UNAVAILABLE`, always with status 503. `AUDIT_QUEUE_UNAVAILABLE` and `EMAIL_QUEUE_UNAVAILABLE` stay as they are.
- Queue limit: 5000 ms. Grace after a job's own limit: 5000 ms. Reading or removing a job: 5000 ms each. Provider list: 2000 ms.
- `Lead.status` is written only with an atomic filter on the status it leaves, and only along `LEAD_TRANSITIONS`.
- Only `errorHandler` writes error JSON; services throw `AppError`.
- No change to `redisConnection` options, to worker connections, or to the dashboard's code and texts.
- No message may say that nothing was applied when that is not known.
- Never test an outage on the shared `revamp-redis`.

## What was measured (2026-12-31)

The real queue code ran against a temporary Redis container:

- **Frozen Redis:** `redisStatus()` stays `ready`, and `add` never answers. The status check alone is not enough.
- **Stopped Redis:** the status becomes `reconnecting`, and `add` waits for the connection.
- **Stopped during a wait:** `job.waitUntilFinished(events, ttl)` starts its own timer only after `queue.waitUntilReady()`, and the `getState()` that follows has no limit. Both need one.
- **After a freeze:** the abandoned generation job was in the queue. An abandoned page job was not, because its own code had timed out and removed it.
- **After a restart:** the same `Queue` and `QueueEvents` objects worked again without a new process.

From the code: only `MvpService.generate` sets `previousStatus` on a generation job. The audit chain, recovery, Add lead and purchases do not. Task 3 relies on this.

## Review Focus

1. Redis frozen while the connection says `ready`: the limit must fire, not only the status check (Tasks 1, 2).
2. The job lands after the 503: it is removed, and a generation the lead no longer waits for calls no model (Tasks 1, 3).
3. The lead changed while the queue call was waiting, for example it was rejected: the undo must not overwrite it (Task 3).
4. The state of a job cannot be read after the wait: the answer says the change may still be published (Tasks 1, 2).
5. The first request after an outage works on the listener that was created before or during it (Tasks 1, 6).

## Files

| File | Change |
|---|---|
| `apps/api/src/queues/bounded-job.ts` | New: the two limits |
| `apps/api/src/queues/__tests__/bounded-job.spec.ts` | New: unit tests, and real ioredis and BullMQ against a server that never answers |
| `apps/api/src/queues/mvp-page.queue.ts`, `email-test.queue.ts` | Use both limits; new outcome `unavailable` |
| `apps/api/src/services/queue-unavailable.ts` | New: the 503 `AppError` |
| `apps/api/src/services/generation-enqueue.ts` | New: queue a generation or return the lead |
| `apps/api/src/services/mvp.service.ts`, `outreach.service.ts`, `discovery.service.ts`, `llm-providers.service.ts` | Use them |
| `apps/workers/src/workers/ai.worker.ts` | Refuse a generation that was undone |
| `packages/shared-types/src/index.ts` | `QUEUE_UNAVAILABLE` |
| `apps/api/src/openapi/shared.ts`, `operations/mvp.ts`, `outreach.ts`, `discovery.ts` | Document the 503 |
| `apps/api/AGENTS.md`, `apps/workers/AGENTS.md` | The rule |
| Specs next to each changed file | Tests |

---

### Task 1: The two limits

**Files:** Create `apps/api/src/queues/bounded-job.ts` and `apps/api/src/queues/__tests__/bounded-job.spec.ts`.

**Consumes:** `withTimeout(promise, ms, what)` of `services/with-timeout.ts`; `redisStatus()` of `queues/connection.ts`.

**Produces:**

```ts
export const ENQUEUE_TIMEOUT_MS = 5000;
export const JOB_GRACE_MS = 5000;
export const JOB_READ_TIMEOUT_MS = 5000;

/** `maybeQueued`: the queue call was sent but not answered, so the job may still land */
export class QueueUnavailableError extends Error {
  constructor(message: string, readonly maybeQueued: boolean);
}

/** Queues a job, or throws QueueUnavailableError. `add` gets a signal that aborts at the limit */
export function enqueueWithin<T extends { remove(): Promise<unknown> }>(
  add: (signal: AbortSignal) => Promise<T>,
  what: string,
  timeoutMs?: number,
): Promise<T>;

/** Reads from a queue, or throws QueueUnavailableError with maybeQueued false */
export function readWithin<T>(read: () => Promise<T>, what: string, timeoutMs?: number): Promise<T>;

export type WaitOutcome<R> =
  | { status: 'done'; result: R }
  | { status: 'failed'; reason: string }
  /** `running`: a worker had started or finished the job, or its state could not be read */
  | { status: 'timeout'; running: boolean };

export function waitForJob<R>(
  job: Pick<Job<unknown, R>, 'waitUntilFinished' | 'getState' | 'remove'>,
  events: QueueEvents,
  timeoutMs: number,
  limits?: { graceMs?: number; readMs?: number },
): Promise<WaitOutcome<R>>;
```

Behavior the signatures leave open:

- `enqueueWithin` throws at once, without calling `add`, unless `redisStatus()` is `ready` (`maybeQueued: false`). At the limit it aborts the signal and throws with `maybeQueued: true`. If `add` resolves later, it calls `job.remove()` and ignores a failure of that call. An `add` that rejects is rethrown as `QueueUnavailableError` with `maybeQueued: false`.
- `waitForJob` bounds `waitUntilFinished(events, timeoutMs)` with `timeoutMs + graceMs`. After any rejection it reads the state within `readMs`: `failed` gives `failed` with the rejection's message; `waiting`, `delayed` and `prioritized` give `running: false` after a bounded `remove()` whose failure is ignored; a state that cannot be read gives `running: true`; any other state (`active`, `completed`, `unknown`) gives `running: true`, because the job was or may have been run. A `failed` job whose event was lost has its reason read by a second wait, never our timeout text.

- [x] **Step 1: Write the failing unit tests** (mock `../connection.js` with a changeable status, as `services/__tests__/email-enqueue.spec.ts` does; fake timers for the limits):

| Test | Asserts |
|---|---|
| refuses at once while Redis is not ready | rejects with `maybeQueued: false`; `add` was not called |
| refuses when the queue does not answer in time | rejects after 5000 ms with `maybeQueued: true`; the signal is aborted |
| removes a job that lands after the limit | `add` resolves later; `remove` was called once, and a rejecting `remove` causes no unhandled rejection |
| passes a queue error on as unavailable | `add` rejects; `maybeQueued: false` |
| ends a wait that never settles | `waitUntilFinished` pending, `getState` gives `active`: `{ status: 'timeout', running: true }` after 1000 + 5000 ms for a limit of 1000 |
| does not claim an unknown state was dropped | `waitUntilFinished` and `getState` pending: `{ status: 'timeout', running: true }`; `remove` not called |
| drops a job nobody picked up | state `waiting`: `running: false`, `remove` called |
| ends even when the removal does not answer | state `waiting`, `remove` pending: `running: false` after the read limit |

- [x] **Step 2: Write the failing tests on a real connection**, in the same file: a loopback `net` server that accepts connections and never answers, an ioredis client with the options of `connection.ts` pointed at it, and a real BullMQ `Queue`.

| Test | Asserts |
|---|---|
| a server that stops answering | the client's status is `ready`; `enqueueWithin(() => queue.add('x', {}), 'Test queue', 300)` rejects with `maybeQueued: true` in under 1500 ms |
| a server that went away | after the server closes and the status leaves `ready`, it rejects with `maybeQueued: false` in under 100 ms |

Close the client with `disconnect()` in `afterEach`, and attach an `error` listener to the client and the queue.

- [x] **Step 3:** Run `npx vitest run apps/api/src/queues/__tests__/bounded-job.spec.ts`. Expected: fails, module not found.
- [x] **Step 4:** Implement the module.
- [x] **Step 5:** Run the same command. Expected: all pass, no unhandled rejection.
- [x] **Step 6:** Commit `feat(REV-317): time limits for queueing a job and waiting for it`.

### Task 2: Page changes and test emails

**Files:** Modify `queues/mvp-page.queue.ts`, `queues/email-test.queue.ts`, `services/mvp.service.ts` (`runPageChange`), `services/outreach.service.ts` (`sendTest`), `packages/shared-types/src/index.ts`. Create `services/queue-unavailable.ts`. Test: the spec of each.

**Produces:**

```ts
// services/queue-unavailable.ts
export function queueUnavailable(message: string, details?: Record<string, unknown>): AppError; // 503 QUEUE_UNAVAILABLE

// added to MvpPageOutcome and EmailTestOutcome
| { status: 'unavailable'; maybeQueued: boolean }

export function runMvpPageJob(data, timeoutMs: number, enqueueTimeoutMs?: number): Promise<MvpPageOutcome>;
export function sendTestEmailJob(data, timeoutMs?: number, enqueueTimeoutMs?: number): Promise<EmailTestOutcome>;
```

Both queue functions put `events.waitUntilReady()` and `queue.add()` inside one `enqueueWithin` call and check `signal.throwIfAborted()` between them, so an abandoned request adds nothing. Keep the wait for the listener before the add: without it a fast job can finish before anyone listens. Then they call `waitForJob`. `EmailTestOutcome` keeps `sent` and a `timeout` without `running`.

Messages, exact:

| Case | Message |
|---|---|
| Page change, not queued | `The queue is unavailable, so the change was not applied. Try again in a moment.` |
| Page change, `maybeQueued` | `The queue did not answer. The change may still be published: reload the MVP before trying again.` |
| Test email, both cases | `The test email could not be queued. Try again in a moment.` |

- [x] **Step 1: Write the failing tests.** Add `redisStatus: () => 'ready'` to the connection mocks of both queue specs; the existing tests there must pass unchanged otherwise.

| Spec | Test asserts |
|---|---|
| both queue specs | Redis not ready: `{ status: 'unavailable', maybeQueued: false }`, `add` not called |
| both queue specs | `add` pending: `{ status: 'unavailable', maybeQueued: true }` |
| both queue specs | `waitUntilReady` pending past the limit, then resolved: `add` is never called |
| `mvp.service.spec.ts` | each `unavailable` outcome gives an `AppError` 503 `QUEUE_UNAVAILABLE` with the message above, for `updateTokens`, `restoreVersion` and `changePage` |
| `outreach.service.spec.ts` | `sendTest` gives 503 `QUEUE_UNAVAILABLE` |

- [x] **Step 2:** Run `npx vitest run apps/api/src/queues apps/api/src/services/__tests__/mvp.service.spec.ts apps/api/src/services/__tests__/outreach.service.spec.ts`. Expected: the new tests fail.
- [x] **Step 3:** Add `'QUEUE_UNAVAILABLE'` to `API_ERROR_CODES` after `'EMAIL_QUEUE_UNAVAILABLE'` with a one-line comment (REV-317), run `npm run build:packages`, and implement.
- [x] **Step 4:** Run the same command. Expected: all pass.
- [x] **Step 5:** Commit `fix(REV-317): page changes and test emails end when Redis does not answer`.

### Task 3: Generation

**Files:** Create `services/generation-enqueue.ts` and its spec. Modify `services/mvp.service.ts` (`generate`), `apps/workers/src/workers/ai.worker.ts` (the claim, about line 59), and the specs of both.

**Produces:**

```ts
export const GENERATION_QUEUE_ERROR =
  'The generation queue was unavailable, so no prototype was generated. Try again in a moment.';

/** Queues a generation whose lead was just moved to GENERATING, or returns the lead to `previousStatus` and throws 503 */
export function enqueueGenerationOrRevert(
  scope: TenantScope,
  data: IAiGenerationJobData & { previousStatus: LeadStatus },
  timeoutMs?: number,
): Promise<{ jobId?: string }>;
```

The undo is `scope.leads.findOneAndUpdate({ _id: leadId, status: 'GENERATING' }, { $set: { status: previousStatus, generationError: GENERATION_QUEUE_ERROR } })`. If the undo itself fails, log it and still throw the 503, as `enqueueEmailOrRevert` does. The error carries `details.leadId`.

Worker rule: when `job.data.previousStatus` is set, the API had already moved the lead to `GENERATING`, so the claim's filter is `status: 'GENERATING'` only. Without it the filter stays `leadStatusesInto('GENERATING', { includeSelf: true })`. A lead that does not match takes the existing skip path.

One case stays open on purpose: the operator presses Generate again before the late job of the first request is removed. Then both jobs find `GENERATING`, and two runs can start. Closing it needs a run id on the lead, which this ticket does not add.

- [x] **Step 1: Write the failing tests:**

| Spec | Test asserts |
|---|---|
| `generation-enqueue.spec.ts` | success returns the job id and writes nothing |
| | Redis not ready, `add` rejecting, and `add` pending past the limit each give 503 `QUEUE_UNAVAILABLE` with `details.leadId`, and the exact undo filter and update above |
| | for `AUDITED` and for `NEEDS_APPROVAL`, `canTransition('GENERATING', previousStatus)` is true |
| | an undo that rejects still gives the 503 |
| `mvp.service.spec.ts` | `generate` with an unavailable queue rejects with the 503; the existing payload tests stay unchanged |
| `ai.worker.spec.ts` | a job with `previousStatus: 'AUDITED'` claims with `status: 'GENERATING'`; when nothing matches, the result is `skipped: true` and the model is not called |
| | a job without `previousStatus` still claims an `AUDITED` lead |

- [x] **Step 2:** Run `npx vitest run apps/api/src/services/__tests__/generation-enqueue.spec.ts apps/api/src/services/__tests__/mvp.service.spec.ts apps/workers/src/workers/__tests__/ai.worker.spec.ts`. Expected: the new tests fail.
- [x] **Step 3:** Implement. Leave the Add lead path (`lead.service.ts`) alone: it has its limit, and its lead stays `AUDITED`.
- [x] **Step 4:** Run the same command. Expected: all pass.
- [x] **Step 5:** Commit `fix(REV-317): a generation that cannot be queued returns the lead`.

### Task 4: Searches and the model list

**Files:** Modify `services/discovery.service.ts` (`startDiscovery`, `getOwnedJob`, `getDiscoveryStatus` and the import, which reads the same job at line 187) and `services/llm-providers.service.ts`. Test: `discovery.service.spec.ts` (add a `../../queues/connection.js` mock) and a new `llm-providers.service.spec.ts` if none exists.

- [x] **Step 1: Write the failing tests:**

| Test | Asserts |
|---|---|
| `startDiscovery`, Redis not ready or `add` pending | 503 `QUEUE_UNAVAILABLE`, `The search could not be queued. Try again in a moment.` |
| `getDiscoveryStatus`, `getDiscoveryJob` or `getState` pending | 503 `QUEUE_UNAVAILABLE`, `The search status is unavailable right now. Try again in a moment.` |
| the import, `getDiscoveryJob` or `getState` pending | 503 `QUEUE_UNAVAILABLE`, `The search results are unavailable right now. Try again in a moment.`; no lead is created |
| `getDiscoveryStatus`, unknown job | still 404 `DISCOVERY_JOB_NOT_FOUND` |
| `getLlmProviders`, `get` pending | resolves after 2000 ms with `workersOnline: false` and every provider `available: false` |

- [x] **Step 2:** Run both specs. Expected: the new tests fail.
- [x] **Step 3:** Implement with `enqueueWithin`, `readWithin` and `queueUnavailable`; the model list uses `withTimeout` inside its existing `try`.
- [x] **Step 4:** Run both specs. Expected: all pass.
- [x] **Step 5:** Commit `fix(REV-317): searches and the model list end when Redis does not answer`.

### Task 5: API reference and rules

- [x] **Step 1:** Add a shared response `QueueUnavailable` in `openapi/shared.ts`: `` `QUEUE_UNAVAILABLE`: the queue (Redis) is down or did not answer within 5 s; `message` says whether the change may still be published ``. Reference it as `'503'` on `generateMvp`, the three page-change operations, the test email, `startDiscovery`, the discovery status and the import. For `generateMvp`, add to the description that the lead goes back to its earlier status.
- [x] **Step 2:** Run `npx vitest run apps/api/src/openapi`. Expected: all pass.
- [x] **Step 3:** `apps/api/AGENTS.md`, "Transactions and enqueueing": a request that queues a job or reads one uses `enqueueWithin`, `readWithin` or `waitForJob`, never a bare `add` or `waitUntilFinished`; name the undo of a generation. `apps/workers/AGENTS.md`: a generation job with `previousStatus` runs only for a lead in `GENERATING`.
- [x] **Step 4:** Commit `docs(REV-317): the queue limits in the API reference and the agent rules`.

### Task 6: Gates and a real outage

- [ ] **Step 1:** Run the gates. Those on one line do not depend on each other, so run them together:
  - `npm run build:packages`
  - `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm audit --audit-level=high`
  - `npm test`
  - `npm run build`
  - `npm run test:e2e`, then `npm run demo:rehearse`
- [ ] **Step 2: Try a real outage in the browser.** Start a Redis of your own, `docker run -d --name rev317-redis -p 127.0.0.1:26399:6379 redis:7.2.17-alpine`, and run the rehearsal on it with `E2E_REDIS_PORT=26399` and a temporary, uncommitted act `e2e/demo/zz-outage.demo.ts` that runs alone:

| Do | Expect |
|---|---|
| `docker pause`, then **Apply colors** on Demo Fitness Club | `mvp-page-error` shows the "did not answer" message within 6 s |
| `docker unpause`, then **Apply colors** again | The colors are published |
| `docker stop`, then **Send a test to myself** | The queue message shows at once |
| `docker stop`, then `POST /mvp/generate` for the lead through the API | 503; the lead is **Needs approval** again with the reason |
| `docker start`, wait for the connection, then send the test again | **simulated – not delivered** |

The rehearsal's workers have no model, so no generation can cost anything. Leave the container running until the rehearsal has ended: its cleanup clears the Redis database it claimed. Delete the temporary act and the container afterwards.

- [ ] **Step 3:** Report the measured time of each row.

After the merge, in `../Revamp-docs`: the `503 QUEUE_UNAVAILABLE` row in `blueprint.md` §5, the waiting paragraph of the page queue there (line 342), and the generated API reference (`npm run docs:openapi`, then the three `redocly` commands of `docs/agents/ticket-pipeline.md` §4.3 step 6).

## Self-review

- Criteria and tasks: 503 at once or within 6 s (1, 2, 3, 4), the end of a wait (1, 2), the lead's return (3), no late model call (1, 3), the model list (4), recovery without a restart (6), tests, reference and docs (1–5), gates (6).
- Longest answers: page color or restore 120 + 15 s, a described change 420 + 15 s, a test email 30 + 15 s.
- The five points of Review Focus have a test or a check in the tasks named there.
