# REV-256 Owner Prototype Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Once an owner's request is `CONFIRMED`, a platform job with no studio designs a prototype page from the shared audit, publishes it to `revamp-demos/owner-previews/<requestId>/…`, and the owner sees its status and URL through the private view link.

**Architecture:** The API marks the request's new `preview` subdocument `QUEUED` and queues an `owner-preview` job when the address is confirmed (and again on a retry). A new worker processes the job. It first reuses a ready preview of the same business made within `OWNER_REQUEST_REPEAT_DAYS` (a storage copy, no model call). Otherwise it takes a slot of the daily platform cap (Redis counter per UTC day), runs `MvpPageGenerator.generate` (which already runs `checkMvpPage`), finishes the page without a tracker, and uploads it. A repeating sweep on the same queue expires requests past `expiresAt` and deletes their previews from storage. Startup recovery re-queues lost jobs and never touches demo-seed businesses.

**Tech Stack:** TypeScript, Express, Mongoose (`@revamp/db`), Zod (`@revamp/validation`), BullMQ + Redis, S3/MinIO (`@aws-sdk/client-s3`), Vitest (+ `mongodb-memory-server` for the real-MongoDB tests).

**Spec:** `docs/superpowers/specs/2026-11-30-e4-inbound-owner-flow-design.md` §6.3, §5 ("Prototype first"), §9, §10. Ticket: [REV-256](https://linear.app/revamp-proect/issue/REV-256).

## Global Constraints

- Owner records are platform-owned: no `tenantId` on `OwnerRequest`, on the job payload or in any write. `tenant-guard.spec.ts` must stay green, so the API never imports `Lead`, `MvpProject`, `EmailCampaign` or `AnalyticsEvent` as values outside `src/data/`.
- No stand-in page, ever (REV-45, REV-100). At the cap the request waits. A failure is stored and shown as a failure. Nothing is published unless `checkMvpPage` accepted the page.
- Every write of `OwnerRequest.status` uses an atomic `status: { $in: ownerRequestStatusesInto(to) }` filter. Every write of `OwnerRequest.preview.status` uses an atomic `'preview.status': { $in: ownerPreviewStatusesInto(to) }` filter (new table, Task 1). `@revamp/db` takes these sets from the caller.
- Error codes come only from `API_ERROR_CODES`; routes throw `AppError`; only `errorHandler` writes error JSON.
- A `/public` response never reveals holds, rights, lots, leads or studios. The new `preview` field carries only `status`, `url`, `waitingUntil`, `attempts`, `canRetry` and a fixed `message`. It never carries the stored error text.
- Queue name from `QUEUE_NAMES`. Mongoose schema only in `packages/db`; the apps only re-export it.
- An automatic job never queues work for a business that has a lead tagged `demo-seed` (`DEMO_SEED_TAG`, REV-204).
- The preview is shown only through the view link and only from `CONFIRMED` on. Dashboard embeds use `<iframe sandbox="allow-scripts allow-same-origin">`. That page is E4.6 (REV-259) and is not in this ticket.
- Gates before push: `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, plus `npm run docs:check-dictionary` after the docs change.

## Rulings (decisions this plan makes; cost if wrong)

1. **Queue name `owner-preview-queue`** (`QUEUE_NAMES.OWNER_PREVIEW`), following the `-queue` suffix every other queue uses. The ticket says "`owner-preview` queue"; the job name is `owner-preview`. If the literal name was meant, it is a one-line rename.
2. **Daily cap = Redis counter per UTC day** (`owner-preview:day:<YYYY-MM-DD>`, `INCR` then `EXPIREAT` 48 h). It is atomic across worker processes. Every generation run counts, including runs that fail (the model call was paid for). A reuse does not count. At the cap the job moves back to the delayed set until the next 00:00 UTC, and the request shows `WAITING` with `waitingUntil`. Cost if wrong: if Redis loses the key, the cap resets for that day. That is accepted, because Redis also holds the queue.
3. **At most `OWNER_PREVIEW_MAX_ATTEMPTS = 3` generations per request** (a constant, not a setting). Without a limit, one confirmed owner could use up the platform's whole cap by retrying. After 3 attempts a retry answers `409 OWNER_PREVIEW_RETRY_LIMIT`. The ticket only says "retry within the cap". Cost if wrong: one constant.
4. **No BullMQ retries** (`attempts: 1`). Every failure becomes a stored `FAILED` with a reason, and the owner chooses to retry. This keeps the cap count honest. A stalled job is closed as `FAILED` (`stalled`) by the worker's `failed` handler, as REV-145 does for audits.
5. **Reuse = storage copy.** A new request of the same business, within `OWNER_REQUEST_REPEAT_DAYS` of an earlier request's `preview.readyAt`, gets a copy of that `index.html` under its own key (`reusedFromRequestId` records the source). This means every request owns its own files, and deleting an expired request's files never breaks another request. The alternative (a shared key plus a reference check before delete) saves a few KB per reuse but makes deletion racy.
6. **Storage key `owner-previews/<requestId>/<nonce>/index.html`** in `S3_BUCKET_DEMOS`. The nonce is 16 random bytes in base64url. The files host serves every key of the bucket without listing, and an ObjectId is partly guessable (its time and counter). Without the nonce, anyone could probe which businesses asked for a preview. The path still sits under `owner-previews/<requestId>/`, as the ticket asks.
7. **The served page is the finished page with no tracker** (`finishMvpPage` with no `publicApiUrl` and no `trackingToken`). Contacts are filled from the audit's verified contacts only (there is no lead). The booking form stays, as it is part of the design, but it posts nowhere. No completeness judge (a paid call), no banner and no web-vitals run: those are studio review tools. No self-review (`MVP_PAGE_SELF_REVIEW` is ignored here), to keep the cost to one call plus one retry. Cost if wrong: a later ticket can add them; nothing stored changes.
8. **The preview URL is the files-host URL** (`storageService.getPublicUrl`, the same kind of URL as `MvpProject.fullPreviewUrl`, which the dashboard already iframes in a sandbox). There is no API redirect route: a route keyed by the view token would put the token into iframe `src`, logs and `Referer`. The URL appears in the view only while `preview.status` is `READY`.
9. **`preview` appears in `GET /public/checks/:viewToken` only when the request is `CONFIRMED` or `CONSENTED`.** It is left out for `WITHDRAWN` (REV-258 decides what a withdrawn owner sees). An `EXPIRED` request is already a 404.
10. **The confirmation still answers `200 { status: 'CONFIRMED' }` when the queue is down.** The preview is then stored as `FAILED` with `queue_unavailable`, and the owner can retry. Undoing a confirmed address because Redis was down would be worse.
11. **The expiry sweep runs in the workers** (a repeating `owner-preview-sweep` job every hour, and once at startup). Today a request becomes `EXPIRED` only when its link is read, so an unread request would keep its files forever.
12. **Only the workers read `OWNER_PREVIEW_DAILY_LIMIT`** (1 to 1000, default 20; `.env.production.example` sets 5). The workers also read `OWNER_REQUEST_REPEAT_DAYS` (same bounds as the API: 1 to 90, default 30) for the reuse window.
13. **Demo guard in two places:** `startOwnerPreview` (API) and `recoverOwnerPreviews` (workers) skip a business that has a `demo-seed` lead. The API answers `200 CONFIRMED` and stores the preview as `FAILED` with `demo_data`, which is never retryable. In practice the seed's `.test` domains never resolve, so an owner check cannot reach them; this is defence in depth, and it is what the REV-204 test pins.

## Open questions (built as ruled above unless the user says otherwise)

- Q1: Should failed runs count toward the daily cap (Ruling 2)? Counting is safer for cost. Not counting is friendlier to owners when the model is down.
- Q2: Is 3 generations per request right (Ruling 3)?
- Q3: Should the owner preview get the self-review and the completeness judge like a studio MVP (Ruling 7)? Each adds one paid call per preview.

## Review Focus

1. **Expiry during generation:** the request expires (or the sweep runs) while the model is working. Expected: `finishOwnerPreview` matches nothing, the worker deletes the file it just uploaded, and no `READY` preview exists on an `EXPIRED` request. Test in Task 4: `deletes the uploaded page when the request expired during generation`.
2. **Two confirm or retry calls racing:** expected one queued job and one `QUEUED` preview. The atomic `$exists: false` / `FAILED` filters decide, and the job id `owner-preview-<id>` deduplicates. Tests in Task 2 (`queueOwnerPreview runs once`) and Task 3 (`a second retry while QUEUED answers 409 OWNER_PREVIEW_NOT_RETRYABLE`).
3. **The cap boundary:** with limit N, the (N+1)th run that day waits, and its count is given back (the `DECR`) so that day's total stays N. Test in Task 4: `cap: the run past the limit waits until 00:00 UTC and leaves the counter at the limit`.
4. **A preview being reused whose source has just expired:** the copy fails with NoSuchKey. Expected: the worker falls through to a normal generation, never a `READY` without a file. Test in Task 4: `falls back to generation when the reused object is gone`.
5. **The public view never leaks internals:** a `FAILED` preview whose stored `error.message` holds a model or host message shows only `OWNER_PREVIEW_FAILED_MESSAGE`. Test in Task 3: `a failed preview shows the fixed message and never the stored error`.

---

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `packages/shared-types/src/index.ts` | modify | `QUEUE_NAMES.OWNER_PREVIEW`, `OWNER_PREVIEW_JOB_NAMES`, `IOwnerPreviewJobData`, `OWNER_PREVIEW_STATUSES`, `OWNER_PREVIEW_FAILURE_CODES`, `OWNER_PREVIEW_MAX_ATTEMPTS`, the two messages, `IOwnerPreviewView`, `IOwnerCheckView.preview`, three API codes |
| `packages/validation/src/owner-request.ts` | modify | `OWNER_PREVIEW_TRANSITIONS`, `canOwnerPreviewTransition`, `ownerPreviewStatusesInto` |
| `packages/validation/__tests__/owner-request.spec.ts` | modify | table tests |
| `packages/db/src/models/OwnerRequest.model.ts` | modify | `preview` subdocument and the reuse index |
| `packages/db/src/owner-previews.ts` | create | every atomic preview write, the reuse lookup, expiry, recovery filter, demo check |
| `packages/db/src/index.ts` | modify | export `owner-previews.js` |
| `packages/db/src/__tests__/real-mongo.spec.ts` | modify | `describe('owner previews (REV-256)')` |
| `apps/api/src/queues/owner-preview.queue.ts` (+ `queues/index.ts`) | create | `addOwnerPreviewJob` |
| `apps/api/src/services/owner-preview.service.ts` | create | `startOwnerPreview`, `retryOwnerPreviewByToken`, `ownerPreviewView` |
| `apps/api/src/services/owner-confirmation.service.ts` | modify | start the preview after a confirmation |
| `apps/api/src/services/owner-check.service.ts` | modify | `viewOf` adds `preview` |
| `apps/api/src/routes/public.routes.ts` | modify | `POST /checks/:viewToken/preview/retry` |
| `apps/api/src/routes/__tests__/{public.routes,route-auth,tenant-isolation}.spec.ts` | modify | route tests and route lists |
| `apps/workers/src/config/env.ts` | modify | `OWNER_PREVIEW_DAILY_LIMIT`, `OWNER_REQUEST_REPEAT_DAYS` |
| `apps/workers/src/services/storage.service.ts` | modify | `uploadOwnerPreview`, `copyObject` |
| `apps/workers/src/services/owner-preview-cap.ts` | create | `takeOwnerPreviewSlot` |
| `apps/workers/src/services/mvp-page-publish.ts` | modify | `pageContext` takes a `PageLead` and `{ tracker }` |
| `apps/workers/src/queues/owner-preview.queue.ts` | create | queue, `addOwnerPreviewJob`, sweep scheduler |
| `apps/workers/src/workers/owner-preview.worker.ts` | create | `processOwnerPreviewJob`, `sweepOwnerPreviews`, `recoverOwnerPreviews`, `createOwnerPreviewWorker` |
| `apps/workers/src/index.ts` | modify | start, track, recover, sweep, close |
| `.env.example`, `.env.production.example`, `README.md`, `AGENTS.md` files, `../Revamp-docs` | modify | docs (Task 6) |

Compose files: none list these settings. `docker-compose.full.yml` and `docker-compose.prod.yml` read them from `.env` / `.env.production` (`env_file`), so no compose change is needed. Task 6 checks this again.

---

### Task 1: Shared types and the preview status table

**Files:**
- Modify: `packages/shared-types/src/index.ts` (`QUEUE_NAMES` ~l.751; `API_ERROR_CODES` after `OWNER_CONFIRMATION_INVALID`; section 14 ~l.1615)
- Modify: `packages/validation/src/owner-request.ts`, `packages/validation/src/index.ts` (if it re-exports by name)
- Test: `packages/validation/__tests__/owner-request.spec.ts`

**Interfaces:**
- Produces:
  - `QUEUE_NAMES.OWNER_PREVIEW = 'owner-preview-queue'`
  - `OWNER_PREVIEW_JOB_NAMES = { GENERATE: 'owner-preview', SWEEP: 'owner-preview-sweep' } as const`
  - `interface IOwnerPreviewJobData { ownerRequestId: string }` (no `tenantId`; the doc comment says this is the REV-210 exception, like `IPlatformAuditJobData`)
  - `OWNER_PREVIEW_STATUSES = ['QUEUED','WAITING','GENERATING','READY','FAILED','DELETED'] as const`, `type OwnerPreviewStatus`
  - `OWNER_PREVIEW_FAILURE_CODES = ['not_configured','call_failed','invalid_page','publish_failed','audit_missing','queue_unavailable','stalled','demo_data'] as const`, `type OwnerPreviewFailureCode` (the first three equal `MVP_PAGE_FAILURES`)
  - `OWNER_PREVIEW_MAX_ATTEMPTS = 3`
  - `OWNER_PREVIEW_WAITING_MESSAGE = "Today's prototypes are all in use. Yours is queued and will be made after the time shown."`
  - `OWNER_PREVIEW_FAILED_MESSAGE = 'The prototype could not be made'`
  - `interface IOwnerPreviewView { status: OwnerPreviewStatus; url?: string; waitingUntil?: string; attempts: number; canRetry: boolean; message?: string }`
  - `IOwnerCheckView.preview?: IOwnerPreviewView`
  - API codes `'OWNER_PREVIEW_NOT_RETRYABLE'` (409), `'OWNER_PREVIEW_RETRY_LIMIT'` (409), `'OWNER_PREVIEW_QUEUE_UNAVAILABLE'` (503), with a comment `// Owner preview (REV-256): …`
  - `OWNER_PREVIEW_TRANSITIONS`, `canOwnerPreviewTransition(from, to): boolean`, `ownerPreviewStatusesInto(to): OwnerPreviewStatus[]`

- [ ] **Step 1: Write the failing tests** in `owner-request.spec.ts`, `describe('OWNER_PREVIEW_TRANSITIONS (REV-256)')`:

```ts
it('lists an entry for every preview status', () => {
  expect(Object.keys(OWNER_PREVIEW_TRANSITIONS).sort()).toEqual([...OWNER_PREVIEW_STATUSES].sort());
});
it('allows the generation path and the retry', () => {
  expect(canOwnerPreviewTransition('QUEUED', 'GENERATING')).toBe(true);
  expect(canOwnerPreviewTransition('QUEUED', 'READY')).toBe(true);      // reuse
  expect(canOwnerPreviewTransition('QUEUED', 'WAITING')).toBe(true);    // cap
  expect(canOwnerPreviewTransition('WAITING', 'GENERATING')).toBe(true);
  expect(canOwnerPreviewTransition('GENERATING', 'READY')).toBe(true);
  expect(canOwnerPreviewTransition('FAILED', 'QUEUED')).toBe(true);     // retry
});
it('never leaves READY except to DELETED, and DELETED is final', () => {
  expect(ownerPreviewStatusesInto('DELETED').sort()).toEqual(['FAILED','GENERATING','QUEUED','READY','WAITING']);
  expect(OWNER_PREVIEW_TRANSITIONS.READY).toEqual(['DELETED']);
  expect(OWNER_PREVIEW_TRANSITIONS.DELETED).toEqual([]);
  expect(canOwnerPreviewTransition('READY', 'QUEUED')).toBe(false);
});
it('lets a stalled run start again', () => {
  expect(canOwnerPreviewTransition('GENERATING', 'GENERATING')).toBe(true);
});
it('rejects unknown statuses', () => {
  expect(canOwnerPreviewTransition(undefined, 'QUEUED')).toBe(false);
  expect(canOwnerPreviewTransition('NOPE', 'QUEUED')).toBe(false);
});
```

- [ ] **Step 2: Run** `npx vitest run packages/validation/__tests__/owner-request.spec.ts` (from the repo root). Expected: FAIL, the exports are missing.

- [ ] **Step 3: Implement.** Add the types and constants to shared-types. Add the table to `owner-request.ts` next to `OWNER_REQUEST_TRANSITIONS`:

```ts
export const OWNER_PREVIEW_TRANSITIONS: Readonly<Record<OwnerPreviewStatus, readonly OwnerPreviewStatus[]>> = {
  QUEUED: ['WAITING', 'GENERATING', 'READY', 'FAILED', 'DELETED'],
  WAITING: ['WAITING', 'GENERATING', 'READY', 'FAILED', 'DELETED'],
  GENERATING: ['GENERATING', 'READY', 'FAILED', 'DELETED'],
  READY: ['DELETED'],
  FAILED: ['QUEUED', 'DELETED'],
  DELETED: [],
};
```

`ownerPreviewStatusesInto` and `canOwnerPreviewTransition` copy the shape of the owner-request versions. A missing `preview` is the start state; it is handled by `$exists: false` in `@revamp/db`, not by the table.

- [ ] **Step 4: Run** `npm run build:packages && npx vitest run packages/validation`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(REV-256): owner preview types, queue name and status table`

---

### Task 2: `OwnerRequest.preview` and its atomic writes (`@revamp/db`)

**Files:**
- Modify: `packages/db/src/models/OwnerRequest.model.ts`
- Create: `packages/db/src/owner-previews.ts`; export it from `packages/db/src/index.ts`
- Test: `packages/db/src/__tests__/real-mongo.spec.ts` (new `describe('owner previews (REV-256)')` next to `owner address confirmation (REV-255)`; one file for real-MongoDB tests, per `packages/db/AGENTS.md`)

**Interfaces:**
- Consumes: Task 1 types.
- Produces (`into` arguments are the caller's `ownerPreviewStatusesInto(...)` / `ownerRequestStatusesInto(...)` results; all return `Promise<IOwnerRequestDocument | null>` unless stated):
  - `interface IOwnerPreview { status; attempts: number; queuedAt: Date; startedAt?; readyAt?; waitingUntil?; storagePath?; url?; reusedFromRequestId?: Types.ObjectId; error?: { code: OwnerPreviewFailureCode; message: string; at: Date }; deletedAt? }`. `IOwnerRequestDocument.preview?: IOwnerPreview`.
  - `queueOwnerPreview(requestId, { requestStatuses: readonly OwnerRequestStatus[]; now? })`: sets `preview = { status: 'QUEUED', attempts: 0, queuedAt }` only when `preview` does not exist, the status is in `requestStatuses` and `expiresAt > now`.
  - `retryOwnerPreview(requestId, { into, requestStatuses, maxAttempts, now? })`: `preview.status ∈ into('QUEUED')` (i.e. FAILED), `preview.attempts < maxAttempts`, `preview.error.code ∉ ['demo_data']`, request status in `requestStatuses`, `expiresAt > now`. It sets QUEUED and `queuedAt`, and unsets `error` and `waitingUntil`.
  - `claimOwnerPreview(requestId, { into, requestStatuses, now? })`: sets GENERATING, `$inc attempts`, `startedAt`, unsets `waitingUntil`.
  - `markOwnerPreviewWaiting(requestId, waitingUntil, { into })`
  - `finishOwnerPreview(requestId, { storagePath, url, reusedFromRequestId?, into, requestStatuses, now? })`: READY, `readyAt`; filtered on request status and `expiresAt > now`.
  - `failOwnerPreview(requestId, { code, message, into, now? })`: `message` is cut to 300 characters.
  - `findReusableOwnerPreview({ businessId, excludeRequestId, since, now? })`: the newest request of the business, other than this one, with `preview.status: 'READY'`, `preview.readyAt >= since`, a `storagePath`, a status other than `EXPIRED`, and `expiresAt > now`.
  - `expireOwnerRequests({ expirable, now? }): Promise<number>`: `updateMany` of `status ∈ expirable, expiresAt <= now` to `EXPIRED`.
  - `ownerPreviewsToDelete(limit: number)`: `EXPIRED` requests with `preview.storagePath` and `preview.status ≠ DELETED`.
  - `markOwnerPreviewDeleted(requestId, { into, now? })`: DELETED, `deletedAt`, unsets `url`.
  - `ownerPreviewRecoveryFilter(now)`: `{ status: 'CONFIRMED', 'preview.status': { $in: ['QUEUED','WAITING'] }, expiresAt: { $gt: now } }`.
  - `businessHasDemoLead(businessId): Promise<boolean>`: `Lead.exists({ businessId, tags: DEMO_SEED_TAG })`.
  - Index `OwnerRequestSchema.index({ businessId: 1, 'preview.status': 1, 'preview.readyAt': -1 })`.

- [ ] **Step 1: Write the failing tests** (real MongoDB, using the existing helper of the REV-255 block to create a request in a given status):
  - `queueOwnerPreview runs once`: two parallel calls on a CONFIRMED request → exactly one returns a document; the stored preview is `{ status: 'QUEUED', attempts: 0 }`.
  - `queueOwnerPreview refuses an AUDITED, an EXPIRED and a past-expiresAt request` → null; `preview` is absent.
  - `retryOwnerPreview moves FAILED to QUEUED below the limit and refuses at the limit`: with `attempts: 3`, `maxAttempts: 3` → null; with `attempts: 1` → QUEUED and `error` unset.
  - `retryOwnerPreview refuses a demo_data failure` → null.
  - `claimOwnerPreview increments attempts and refuses READY`.
  - `finishOwnerPreview refuses an expired request` (`expiresAt` in the past) → null; the status is not READY.
  - `findReusableOwnerPreview returns the newest READY preview of the business within the window`: three requests (READY 10 days ago, READY 40 days ago, FAILED) with `since = now - 30 d` → the 10-day one. It ignores the same request, another business and an EXPIRED one.
  - `expireOwnerRequests expires only expirable requests past expiresAt`: a CONSENTED request past its date stays CONSENTED; a CONFIRMED one becomes EXPIRED; the count is 1.
  - `ownerPreviewsToDelete lists EXPIRED requests with files that are not yet deleted`.
  - `the data dictionary lists every preview field`: extend the existing `data-dictionary.spec.ts` case if it pins field lists; otherwise Task 6's `docs:check-dictionary` covers it.

- [ ] **Step 2: Run** `npx vitest run packages/db/src/__tests__/real-mongo.spec.ts -t "owner previews"`. Expected: FAIL.

- [ ] **Step 3: Implement** the subschema (`_id: false`; `status` enum `OWNER_PREVIEW_STATUSES` required; `attempts` min 0 default 0; `storagePath` maxlength 300 with `match: /^owner-previews\/[a-f0-9]{24}\/[A-Za-z0-9_-]{22}\/index\.html$/`; `url` maxlength 2048; `error.code` enum `OWNER_PREVIEW_FAILURE_CODES`; `error.message` maxlength 300) and the functions. Each function is one `findOneAndUpdate(..., { new: true })` (`updateMany` for the expiry). No `Schema.Types.Mixed`.

- [ ] **Step 4: Run** the same command. Expected: PASS. Then `npm run build:packages`.

- [ ] **Step 5: Commit** `feat(REV-256): owner preview subdocument and atomic writes`

---

### Task 3: API: start on confirmation, retry, and the public view

**Files:**
- Create: `apps/api/src/queues/owner-preview.queue.ts` (export from `queues/index.ts`)
- Create: `apps/api/src/services/owner-preview.service.ts`
- Modify: `owner-confirmation.service.ts` (`confirmOwnerAddressByToken`), `owner-check.service.ts` (`viewOf`), `routes/public.routes.ts`
- Test: `apps/api/src/routes/__tests__/public.routes.spec.ts`, `route-auth.spec.ts` (add `'POST /public/checks/:viewToken/preview/retry'` to the public list), `tenant-isolation.spec.ts` (same entry under `NO_TENANT_DATA`, next to the other `/public` routes), `apps/api/src/queues/__tests__/` (queue spec if that folder holds one per queue)

**Interfaces:**
- Consumes: Task 2 functions; Task 1 constants.
- Produces:
  - `addOwnerPreviewJob(data: IOwnerPreviewJobData): Promise<Job>`: queue `QUEUE_NAMES.OWNER_PREVIEW`, job name `OWNER_PREVIEW_JOB_NAMES.GENERATE`, `jobId: owner-preview-<ownerRequestId>`, `attempts: 1`, `removeOnComplete: { count: 100 }`, `removeOnFail: { count: 500 }`. A failed or completed job with the same id is removed first (the `addLotReservationExpiryJob` pattern).
  - `startOwnerPreview(request: IOwnerRequestDocument, deps?: { enqueue?: typeof addOwnerPreviewJob; timeoutMs?: number }): Promise<void>`: (1) if `businessHasDemoLead` → `queueOwnerPreview` then `failOwnerPreview('demo_data')`, and return; (2) `queueOwnerPreview`; a null result means the preview already exists, so it does nothing more; (3) enqueue with a `timeoutMs` race (default `AUDIT_ENQUEUE_TIMEOUT_MS`, 5000); on error or timeout → `failOwnerPreview('queue_unavailable', 'The preview queue was unavailable')`. It never throws.
  - `retryOwnerPreviewByToken(viewToken, deps?): Promise<IOwnerPreviewView>`: `loadOwnerRequest` (404 as today), then `retryOwnerPreview`. On null it reads the request again: `attempts >= OWNER_PREVIEW_MAX_ATTEMPTS` → `409 OWNER_PREVIEW_RETRY_LIMIT`; anything else → `409 OWNER_PREVIEW_NOT_RETRYABLE` with `details.status` (the preview status, or the request status when there is no preview). Then it enqueues; on failure it writes `failOwnerPreview('queue_unavailable')` and throws `503 OWNER_PREVIEW_QUEUE_UNAVAILABLE` (this attempt is not counted, because `attempts` only grows in `claimOwnerPreview`).
  - `ownerPreviewView(preview: IOwnerPreview): IOwnerPreviewView`: `url` only when READY; `waitingUntil` only when WAITING; `message` is `OWNER_PREVIEW_WAITING_MESSAGE` when WAITING and `OWNER_PREVIEW_FAILED_MESSAGE` when FAILED; `canRetry = status === 'FAILED' && attempts < OWNER_PREVIEW_MAX_ATTEMPTS && error?.code !== 'demo_data'`. `DELETED` shows `{ status: 'DELETED', attempts, canRetry: false }`.
  - `viewOf` adds `preview: ownerPreviewView(request.preview)` when `request.status ∈ ['CONFIRMED','CONSENTED']` and `request.preview` exists.
  - Route `POST /public/checks/:viewToken/preview/retry`: `validateParams(OwnerViewTokenParamsSchema)`, `ipLimiter` (the `public-check-ip` budget), handler → `202 { success: true, data: IOwnerPreviewView }`. There is no body.
  - `confirmOwnerAddressByToken` calls `await startOwnerPreview(request)` after a successful confirm and still returns `{ status: 'CONFIRMED' }`.
  - `PublicRoutesDeps.enqueuePreview?: typeof addOwnerPreviewJob`, so tests inject it. `confirmOwnerAddressByToken(token, deps?)` passes it on.

- [ ] **Step 1: Write the failing tests** in `public.routes.spec.ts` (real MongoDB replica set as today; inject `enqueuePreview: vi.fn()`):
  - `confirming queues one owner-preview job with no tenantId`: `POST /public/confirm` → 200 `{ status: 'CONFIRMED' }`; `enqueuePreview` was called once with exactly `{ ownerRequestId: String(request._id) }` (`toEqual`, so a stray `tenantId` fails); stored `preview.status === 'QUEUED'`.
  - `the queue down still confirms and records queue_unavailable`: `enqueuePreview` rejects → 200; `preview.status === 'FAILED'`, `preview.error.code === 'queue_unavailable'`; GET shows `preview: { status: 'FAILED', canRetry: true, message: OWNER_PREVIEW_FAILED_MESSAGE }`.
  - `a business with a demo-seed lead queues nothing`: create `Lead` with `tags: ['demo-seed']` and the request's `businessId` → confirm 200; `enqueuePreview` not called; `preview.error.code === 'demo_data'`; `canRetry: false`.
  - `GET shows no preview before confirmation`: AUDITED and CONFIRMATION_SENT requests → `body.data.preview` is `undefined`.
  - `GET shows the URL only when READY`: CONFIRMED + preview READY with `url` → `preview.url` equals it; QUEUED → no `url` key.
  - `GET shows WAITING with waitingUntil and the waiting message`.
  - `a failed preview shows the fixed message and never the stored error`: stored `error.message = 'ECONNREFUSED 10.0.0.5:9000'` → the JSON text does not contain `10.0.0.5`; `message === OWNER_PREVIEW_FAILED_MESSAGE`.
  - `retry: FAILED below the limit → 202 QUEUED and one job`.
  - `retry: at OWNER_PREVIEW_MAX_ATTEMPTS → 409 OWNER_PREVIEW_RETRY_LIMIT`, nothing enqueued.
  - `a second retry while QUEUED answers 409 OWNER_PREVIEW_NOT_RETRYABLE` with `details.status === 'QUEUED'`.
  - `retry: queue down → 503 OWNER_PREVIEW_QUEUE_UNAVAILABLE and the preview stays FAILED and retryable`.
  - `retry on an unknown or expired token → 404 OWNER_REQUEST_NOT_FOUND`; on an AUDITED request → 409 `OWNER_PREVIEW_NOT_RETRYABLE`.
  - Extend the existing key-shape test ("a held business answers the same shape") so it also covers `preview` keys: `['attempts','canRetry','status', …]` only.

- [ ] **Step 2: Run** `npx vitest run apps/api/src/routes/__tests__/public.routes.spec.ts apps/api/src/routes/__tests__/route-auth.spec.ts apps/api/src/routes/__tests__/tenant-isolation.spec.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the queue, the service and the route as in Interfaces. Add the three codes to `blueprint.md` §5 in Task 6.

- [ ] **Step 4: Run** the same command plus `npx vitest run apps/api/src/__tests__/tenant-guard.spec.ts`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(REV-256): queue the owner preview on confirmation, retry route and public view`

---

### Task 4: Worker: generate, cap, reuse, publish, fail

**Files:**
- Modify: `apps/workers/src/config/env.ts`: `OWNER_PREVIEW_DAILY_LIMIT: z.coerce.number().int().min(1).max(1000).default(20)`, `OWNER_REQUEST_REPEAT_DAYS: z.coerce.number().int().min(1).max(90).default(30)`
- Modify: `apps/workers/src/services/storage.service.ts`
- Create: `apps/workers/src/services/owner-preview-cap.ts`
- Modify: `apps/workers/src/services/mvp-page-publish.ts` (`pageContext`)
- Create: `apps/workers/src/queues/owner-preview.queue.ts`, `apps/workers/src/workers/owner-preview.worker.ts`
- Test: `apps/workers/src/workers/__tests__/owner-preview.worker.spec.ts`, `apps/workers/src/services/__tests__/owner-preview-cap.spec.ts`, plus a `pageContext` case in the existing publish spec (or `deploy-page.spec.ts` if `pageContext` is tested there)

**Interfaces:**
- Consumes: Task 2 functions, Task 1 constants, `MvpPageGenerator` / `defaultPageGenerator`, `desktopCapture`, `finishMvpPage`, `findAudit`-style `Audit.findById`, `Business`.
- Produces:
  - `storageService.uploadOwnerPreview(requestId: string, html: string): Promise<{ key: string; url: string }>`: key `owner-previews/<requestId>/<randomBytes(16).toString('base64url')>/index.html`, bucket `env.S3_BUCKET_DEMOS`, the same `ContentType`, `CacheControl` and metadata as `uploadHtml`.
  - `storageService.copyObject(srcKey: string, dstKey: string, bucket = env.S3_BUCKET_DEMOS): Promise<void>` (`CopyObjectCommand`, `CopySource: ${bucket}/${srcKey}`).
  - `ownerPreviewKey(requestId: string): string` (exported pure helper used by both methods).
  - `takeOwnerPreviewSlot(redis: Pick<Redis,'incr'|'expireat'|'decr'>, limit: number, now: Date): Promise<{ ok: true } | { ok: false; waitingUntil: Date }>`: key `owner-preview:day:${now.toISOString().slice(0,10)}`; `n = INCR`; when `n === 1` → `EXPIREAT` at next midnight + 24 h; `n > limit` → `DECR` and return `waitingUntil` = next 00:00 UTC.
  - `type PageLead = Pick<ILead,'businessName'|'niche'|'city'|'originalUrl'|'contactPhone'|'contactEmail'>`; `pageContext(lead: PageLead, audit: IAudit, opts: { tracker?: boolean } = {})`: `publicApiUrl` only when `opts.tracker !== false`. The studio callers stay unchanged.
  - `processOwnerPreviewJob(job: Job<IOwnerPreviewJobData>, token: string | undefined, deps?: { generator?: Pick<MvpPageGenerator,'generate'>; redis?; storage?; capture?; now?: () => Date }): Promise<{ outcome: 'ready' | 'reused' | 'waiting' | 'failed' | 'skipped'; reason?: string }>`
  - `handleOwnerPreviewJobFailed(job, err)`: `failOwnerPreview('stalled', err.message)`, only from QUEUED, WAITING or GENERATING (the table's `into('FAILED')`).

The processor's order (this is where the decisions live):

1. Load the request. Skip (`skipped`) when it is missing, its status is not `CONFIRMED`/`CONSENTED`, `expiresAt <= now`, or `preview.status ∉ ['QUEUED','WAITING']`. A repeated or stale job changes nothing.
2. Reuse: `findReusableOwnerPreview({ businessId, excludeRequestId, since: now − OWNER_REQUEST_REPEAT_DAYS })`. On a hit → `copyObject(src.preview.storagePath, ownerPreviewKey(id))` → `finishOwnerPreview(…, reusedFromRequestId)` → `reused`. A copy error (for example NoSuchKey) is logged, and the processor goes on to step 3.
3. Cap: `takeOwnerPreviewSlot`. If it is not ok → `markOwnerPreviewWaiting`, then `job.moveToDelayed(waitingUntil.getTime(), token)` and `throw new DelayedError()` (the `lot-reservation.worker.ts:299` pattern).
4. `claimOwnerPreview` (null → `skipped`).
5. Load the audit (`Audit.findById(request.auditId)`, which must be `COMPLETED`) and the `Business`. If either is missing → `failOwnerPreview('audit_missing')` → `failed`.
6. `pageContext({ businessName: business.businessName || request.domain, niche: request.niche, city: request.city, originalUrl: business.originalUrl }, audit, { tracker: false })`. With no lead, the contacts come only from `audit.extractedContacts`.
7. `generator.generate({ brief, screenshot? })`, with no `operatorLocale` and no `review`. `!ok` → `failOwnerPreview(result.reason, result.message)` → `failed` (the call is not thrown again, per Ruling 4).
8. `html = finishMvpPage(result.page, { ...finish, theme: result.theme })` → `uploadOwnerPreview` (on error → `publish_failed`) → `finishOwnerPreview`. If that returns null (the request expired or moved meanwhile), delete the uploaded key and return `skipped`.

- [ ] **Step 1: Write the failing tests.** In `owner-preview-cap.spec.ts` (fake Redis as a `Map`):
  - `allows up to the limit in one UTC day`
  - `cap: the run past the limit waits until 00:00 UTC and leaves the counter at the limit` (limit 2, three calls at `2026-12-03T22:00Z` → third `{ ok: false, waitingUntil: 2026-12-04T00:00:00.000Z }`, counter 2)
  - `a new UTC day starts a new count`

In `owner-preview.worker.spec.ts` (models mocked as in `platform-audit.spec.ts`; or real MongoDB if that file's pattern uses it; the generator, storage, capture and Redis are injected):
  - `job payload: processes { ownerRequestId } with no tenantId and writes no lead, project or campaign` (assert `Lead`, `MvpProject` and `EmailCampaign` writes are never called)
  - `generates, finishes without a tracker and publishes under owner-previews/<requestId>/` (the uploaded html contains no `revamp-tracker.js`; the key matches `/^owner-previews\/<id>\/[A-Za-z0-9_-]{22}\/index\.html$/`; `finishOwnerPreview` gets the url)
  - `calls generate with the brief and the desktop capture, no operatorLocale and no review`
  - `the cap: at the limit it marks WAITING, moves the job to the next UTC midnight and calls no model` (expects `DelayedError`, `generate` not called, `moveToDelayed` called with the midnight timestamp)
  - `a model failure is stored with its reason and nothing is published` (for each of `not_configured`, `call_failed`, `invalid_page`: `failOwnerPreview` with that code; `uploadOwnerPreview` not called; it does not throw)
  - `a retried request generates again and counts again` (attempts 1 → claim → 2; the slot is taken a second time)
  - `reuses a ready preview of the same business: copies it, takes no slot and calls no model`
  - `falls back to generation when the reused object is gone`
  - `deletes the uploaded page when the request expired during generation` (`finishOwnerPreview` → null ⇒ `deleteObject(key)`)
  - `skips a repeated job whose preview is already READY`
  - `the stalled handler marks the preview FAILED with stalled`

- [ ] **Step 2: Run** `npx vitest run apps/workers/src/workers/__tests__/owner-preview.worker.spec.ts apps/workers/src/services/__tests__/owner-preview-cap.spec.ts` from the repo root (not inside `apps/workers`; see the memory note about the real LLM path). Expected: FAIL.

- [ ] **Step 3: Implement** as in Interfaces. The worker queue file mirrors `lot-reservation.queue.ts`. `createOwnerPreviewWorker()` dispatches on `job.name` (`GENERATE` → `processOwnerPreviewJob(job, token)`, `SWEEP` → `sweepOwnerPreviews()` from Task 5), with `concurrency: env.AI_CONCURRENCY` and `on('failed')` → `handleOwnerPreviewJobFailed` (generate jobs only; not for `DelayedError`, which BullMQ does not report as failed).

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(REV-256): owner-preview worker with daily cap and reuse`

---

### Task 5: Expiry sweep, startup recovery and the demo-seed guard

**Files:**
- Modify: `apps/workers/src/workers/owner-preview.worker.ts`, `apps/workers/src/queues/owner-preview.queue.ts`, `apps/workers/src/index.ts`
- Test: `apps/workers/src/workers/__tests__/owner-preview.worker.spec.ts`; `apps/workers/src/__tests__/` (an index/startup spec, if one exists, that lists the workers)

**Interfaces:**
- Produces:
  - `sweepOwnerPreviews(deps?: { storage?; now?: () => Date; batch?: number }): Promise<{ expired: number; deleted: number; failed: number }>`: `expireOwnerRequests({ expirable: OWNER_REQUEST_EXPIRABLE })`, then for each of `ownerPreviewsToDelete(batch = 100)`: `deleteObject(storagePath)` → `markOwnerPreviewDeleted`. A failed delete is logged and counted, and the next sweep tries again. It never throws.
  - `recoverOwnerPreviews(deps?: { enqueue?; now? }): Promise<{ queued: number; skippedDemo: number }>`: requests matching `ownerPreviewRecoveryFilter(now)`, minus `businessHasDemoLead`, each passed to `addOwnerPreviewJob({ ownerRequestId })` (the same job id, so a live job is not doubled).
  - `scheduleOwnerPreviewSweep()`: `upsertJobScheduler('owner-preview-sweep', { every: 3_600_000 }, { name: OWNER_PREVIEW_JOB_NAMES.SWEEP, data: {} })`.
  - `index.ts`: create the worker, add it to the metrics `track` list and to `shutdown`, then after `sweepLotReservations`: `await recoverOwnerPreviews().catch(log)` and `await sweepOwnerPreviews().catch(log)`.

- [ ] **Step 1: Write the failing tests:**
  - `sweep: expires a CONFIRMED request past expiresAt and deletes its preview from storage` (`deleteObject` called with the key; the preview is `DELETED`, `url` unset)
  - `sweep: leaves a CONSENTED request and its preview alone`
  - `sweep: a failed delete is counted and retried by the next sweep`
  - `recovery: re-queues QUEUED and WAITING previews of CONFIRMED requests`
  - `seeded demo data queues nothing (REV-204)`: load `buildDemoDataset()` through `seedDemoDataset` into the in-memory replica set (as the db seed tests do), add one CONFIRMED request with a QUEUED preview on a seeded business → `recoverOwnerPreviews()` returns `{ queued: 0, skippedDemo: 1 }` and `enqueue` is never called. With the seed alone, `queued: 0`. If the worker spec cannot reach a real MongoDB, put this case in `packages/db/src/__tests__/real-mongo.spec.ts` against `ownerPreviewRecoveryFilter` + `businessHasDemoLead`, and keep a mocked version in the worker spec.

- [ ] **Step 2: Run** `npx vitest run apps/workers/src/workers/__tests__/owner-preview.worker.spec.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** as in Interfaces.

- [ ] **Step 4: Run** the same command, then all the gates: `npm run build:packages && npm run typecheck && npm run lint && npm test && npm run build`. Expected: all green, 0 failures, no new lint warnings. Also run `npm run test:coverage` once, because the change adds a fair amount of code.

- [ ] **Step 5: Commit** `feat(REV-256): sweep expired owner previews and recover lost jobs`

---

### Task 6: Settings and docs

**Files:**
- Modify: `.env.example` (after `OWNER_CONFIRMATION_HOURS`), `.env.production.example`, `README.md` (env table and the owner check section), `apps/workers/AGENTS.md`, `apps/api/AGENTS.md`, `packages/db/AGENTS.md`, root `AGENTS.md` (only if a rule changes: add `owner-preview` to the list of platform jobs with no `tenantId` in §3.2.10's workers pointer; otherwise leave it)
- Modify (docs repo `../Revamp-docs`, committed there as `docs(REV-256): …`): `blueprint.md` (§5 error table: the three codes; §5.11: the retry endpoint and the `preview` field; the queue list: `owner-preview-queue`; storage layout: `owner-previews/<requestId>/<nonce>/index.html`), `spec.md` (endpoint and DTO), `database-expertise.md` §4.20 (one row per `preview.*` field), `milestones.md` (tick REV-256), then `npm run docs:index` and commit `INDEX.md`

- [ ] **Step 1:** `.env.example`:

```
# REV-256: owner prototypes the platform designs per UTC day, across all owners (1 to 1000). At the limit a request waits
# until 00:00 UTC; no stand-in page is shown. The workers also read OWNER_REQUEST_REPEAT_DAYS: a later check of the same
# business within that many days reuses the ready prototype (no model call).
OWNER_PREVIEW_DAILY_LIMIT=20
```

`.env.production.example`: `OWNER_PREVIEW_DAILY_LIMIT=5` and `OWNER_REQUEST_REPEAT_DAYS=30` (only if the API's value is not already listed there).

- [ ] **Step 2:** README env table rows: `OWNER_PREVIEW_DAILY_LIMIT | workers | REV-256: …` and `OWNER_REQUEST_REPEAT_DAYS` changed to `api, workers`. Add an "Owner prototype (REV-256)" paragraph after the REV-255 one: when it is made, the cap and waiting, failure and retry (max 3), reuse, deletion on expiry, the URL only from `CONFIRMED`, the sandboxed iframe rule.

- [ ] **Step 3:** `apps/workers/AGENTS.md`: a new section "Owner preview (REV-256)" holding Rulings 2, 4–8 and 11–13 as rules (no `tenantId`, the second written exception next to the platform audit; never a stand-in; counter key; reuse by copy; the nonce key; no tracker; the sweep; demo guard). `apps/api/AGENTS.md`: in "Public owner check", a bullet for the start on confirm (never fails the confirm), the retry route and its codes, and `preview` visibility. `packages/db/AGENTS.md`: the `preview` subdocument and `OWNER_PREVIEW_TRANSITIONS`.

- [ ] **Step 4:** Run `npm run docs:check-dictionary` → `All … model fields are documented`. Run `npm run docs:index` in this repo (it writes `../Revamp-docs/INDEX.md`), then `npm run docs:check-index` → clean.

- [ ] **Step 5:** End-to-end check (ticket pipeline step 3): run the stack (`npm run dev`, with Turnstile test keys and a model key or CLI). Do a public check of a real public site, confirm through the outbox link, and poll `GET /public/checks/:viewToken` until `preview.status` is `READY`. Open `preview.url` in Chrome inside a page with `<iframe sandbox="allow-scripts allow-same-origin">`: the page renders and the console shows no errors. With `OWNER_PREVIEW_DAILY_LIMIT=1`, a second business's confirmation shows `WAITING`. Never confirm or generate for a `demo-seed` business.

- [ ] **Step 6: Commit** `docs(REV-256): owner prototype settings, rules and data dictionary` (this repo), and the docs-repo commit separately.

---

## Self-review notes

- Ticket AC → task: queue and worker reusing the generator and checks, no tenant or lead (T1, T4); daily cap with waiting and no stand-in (T4 cap tests, T3 WAITING view); failure recorded and retry within the cap (T2, T3, T4); one preview per request (T2 `queueOwnerPreview runs once`), reuse within `OWNER_REQUEST_REPEAT_DAYS` (T4), expired preview deleted (T5); GET shows status and URL only after confirmation, served for a sandboxed iframe (T3, Ruling 8, T6 Chrome check); Vitest for payload, cap, failure and retry, demo-seed (T4, T5).
- Names used across tasks: `ownerPreviewStatusesInto`, `queueOwnerPreview`, `retryOwnerPreview`, `claimOwnerPreview`, `markOwnerPreviewWaiting`, `finishOwnerPreview`, `failOwnerPreview`, `findReusableOwnerPreview`, `expireOwnerRequests`, `ownerPreviewsToDelete`, `markOwnerPreviewDeleted`, `ownerPreviewRecoveryFilter`, `businessHasDemoLead`, `addOwnerPreviewJob`, `startOwnerPreview`, `retryOwnerPreviewByToken`, `ownerPreviewView`, `takeOwnerPreviewSlot`, `uploadOwnerPreview`, `copyObject`, `ownerPreviewKey`, `processOwnerPreviewJob`, `handleOwnerPreviewJobFailed`, `sweepOwnerPreviews`, `recoverOwnerPreviews`, `scheduleOwnerPreviewSweep`.
- Out of scope: the public pages (REV-259), consent and the link on the buyer's lead (REV-257), withdrawal (REV-258).
- Deploy order: deploy the workers before the API. Otherwise a job is queued on a queue nobody consumes; it waits and runs once the workers start, so the order is preferred but not required.
