# REV-258 Owner Withdrawal and Pro-Rata Refund Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An owner who consented can take the consent back with a private link. The link is in the confirmation email, and the request page can do the same with its view token. Withdrawal runs the existing opt-out for every studio, in one transaction with the request's move `CONSENTED → WITHDRAWN`. When the right that ends was bought (`PURCHASE` or `INBOUND`), the buyer gets back the unused part of the price, `floor(price × unused time / total time)`, through Stripe and the ledger. This refund applies to every opt-out, not only to withdrawals.

**Architecture:**
- **One opt-out core.** `recordBusinessOptOut` (`packages/db/src/opt-out.ts`) is split into a session-taking core, `optOutInSession`, and the old wrapper. The core gains one step: when it ends a purchased right, it writes a `RightRefund` row with status `PENDING` in the same transaction. It never calls Stripe.
- **One withdrawal function.** `withdrawOwnerConsent` (new, `packages/db/src/owner-withdrawal.ts`) runs one transaction: it writes the business, compare-and-sets the request `CONSENTED → WITHDRAWN` with `consent.withdrawnAt`, then calls `optOutInSession` with the confirmed address.
- **A worker job makes the Stripe call.** The API queues `partial-refund` on the existing payments queue (`QUEUE_NAMES.LOT_RESERVATION`) after the transaction commits. The workers' one-minute sweep queues any `PENDING` row that was left behind. The job calls Stripe with `amount` and the idempotency key `partial-refund-<rightId>`. The webhook's `refund.updated` / `refund.failed` finds the row by its Stripe refund id.
- **Statuses.** `RightRefund.status` has its own table, `RIGHT_REFUND_TRANSITIONS` (`@revamp/validation`). Every write is an atomic `status: { $in: rightRefundStatusesInto(to) }` filter. `@revamp/db` receives the sets from the caller, as everywhere else.

**Tech Stack:** TypeScript, Express, Mongoose (`@revamp/db`), Zod (`@revamp/validation`), BullMQ, Stripe (test mode; a test double in unit tests), Vitest (+ the `mongodb-memory-server` replica set for real-MongoDB tests), React/MUI (one public page).

**Spec:** `docs/superpowers/specs/2026-11-30-e4-inbound-owner-flow-design.md` §6, §8, §10. Earlier plans: `2026-12-03-rev-256-owner-prototype.md`, `2026-12-05-rev-257-owner-consent-inbound-lot.md` (its "Hooks left for later tickets → REV-258"). Ticket: [REV-258](https://linear.app/revamp-proect/issue/REV-258). Epic REV-172, story US8.

## Global Constraints

- **HITL is unchanged.** Withdrawal and refunds only end things: rights, campaigns, lots. Nothing is queued for sending.
- **No second money path for buying.** The partial refund is a new, separate path. It only gives money back for a right that already exists. It never touches `LotReservation.status`: a `SUCCEEDED` reservation stays `SUCCEEDED`.
- **The opt-out transaction never calls Stripe.** A missing Stripe key, a Stripe outage or a refused refund can never undo or block an opt-out. Stripe runs only in the worker job, after the commit.
- **A `/public` response never shows rights, studios, lots or refunds.** The withdrawal answer has the same keys and status whether or not a right ended, a refund was written or a lot was withdrawn. A test compares the keys.
- **Tenant isolation (REV-209).** `RightRefund` has a `tenantId` (the buyer's studio) and joins `GUARDED` in `apps/api/src/__tests__/tenant-guard.ts`. The API reads it only in `apps/api/src/data/payment-lookup.ts` (the webhook has no studio). Every write is in `@revamp/db`. The new public routes go into `route-auth.spec.ts` (public, never 401) and `tenant-isolation.spec.ts` (`NO_TENANT_DATA`).
- **Every status write goes through its table, with an atomic `$in` filter.**
  - `OwnerRequest.status`: `OWNER_WITHDRAWABLE = ownerRequestStatusesInto('WITHDRAWN')` (= `CONSENTED`).
  - `RightRefund.status`: `rightRefundStatusesInto('CREATED' | 'SUCCEEDED' | 'FAILED')`.
  - `Lead.status`: `leadStatusesInto('UNSUBSCRIBED')`, as today. `Lot.status`: `LOT_LIVE_STATUSES`, as today.
- **The write-skew rule from REV-257.** Every transaction here writes the `Business` document first (`$set: { updatedAt }`, `timestamps: false`). So the withdrawal, an unsubscribe click, a consent, a grant and the RESERVED-exit hook always conflict with each other, and the loser retries and sees the winner's result. This now covers `optOutInSession` too: today it writes the business only the first time (`optedOutAt` absent).
- **Personal data.** Logs carry ids only: never an address, a token or a refund amount next to an address. Tokens are stored only as SHA-256 hashes (`hashOwnerToken`).
- **Errors.** Codes come only from `API_ERROR_CODES` (plus blueprint §5). Routes throw `AppError`.
- **Schemas.** Mongoose schemas live only in `packages/db`. The apps re-export them.
- **Gates before push:** `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run docs:check-dictionary`. Also run `npm run test:coverage`, because this ticket adds a lot of code. Run Vitest from the repo root only (memory: never inside an app).

## Rulings (the six decisions the ticket asked for, plus the small ones; cost if wrong)

1. **How the withdrawal link is authenticated: a separate token, hashed at rest.**
   - A new random token (32 bytes, base64url, 43 characters, `generateOwnerToken`) is made together with each confirmation token in `recordOwnerConfirmation`. Its SHA-256 goes to `OwnerRequest.confirmation.withdrawTokenHash` (sparse unique index). The raw token exists only in the outbox message, like the confirmation token.
   - Why not reuse the view token: the view token belongs to whoever *started* the check. The withdrawal link must reach the *address owner*, who may be a different person. A view token in an email would also let its reader consent. A separate token can only withdraw.
   - The token sits inside `confirmation`, so a resend (a new confirmation, maybe to another address) replaces it. The first address can then no longer withdraw a consent given for the second one. Its old link answers "invalid".
   - It never expires. Consent never expires either, and withdrawal must work at any time.
   - The request page (REV-259) uses its view token instead: `POST /public/checks/:viewToken/withdrawal`. Both routes call the same service.
   - Link: `${PUBLIC_APP_URL}/check/withdraw#<token>`. The token is in the URL fragment, so it never reaches a server log. The API takes it in a POST body, like `POST /public/confirm`.
   - Requests confirmed before this ticket have no withdrawal token. They can still withdraw through the view-token route. There are no real consents in production yet (no LLM key, invite-only), so no backfill.
   - Cost if wrong: one field and one index.

2. **The pro-rata clock and price.**
   - **Start** is `right.grantedAt`. **End** is `right.expiresAt` as granted. `endContactRight` sets `endedAt` and moves only the business's `contactHold`, never `right.expiresAt`, so the value is still the original one.
   - **Total** = `expiresAt − grantedAt`. **Unused** = `expiresAt − endedAt`, clamped to `[0, total]`. A clock that runs backwards gives a full refund, never more.
   - **Price** = `LotReservation.amountCents` of the `SUCCEEDED` reservation with this `rightId`. That is the amount Stripe charged: `markReservationPaid` refuses an amount mismatch. "Net of any earlier refund" is always the full amount: a `SUCCEEDED` reservation is never refunded in full (refunds only come from `REFUNDING`), and `rightId` is unique on `RightRefund`, so a right gets at most one partial refund.
   - **Amount** = `floor(price × unused / total)`, computed in `BigInt`. `CONTACT_RIGHT_DAYS` has no upper bound, and `price × ms` can pass 2^53.
   - **Zero** (including "almost expired", where under 1 cent is left): no row, no job, no ledger entry. An **expired** right is never ended (`recordBusinessOptOut` ends only an active right), so it gets nothing.
   - The function is pure and lives in `@revamp/db` (`right-refunds.ts`, `proRataRefundCents`), because the opt-out core needs it and `@revamp/db` does not depend on `@revamp/validation`.
   - Cost if wrong: one function and its table of tests.

3. **Which rights are refunded, and how failures are recorded.**
   - Every right in `PURCHASED_RIGHT_SOURCES` (`PURCHASE`, `INBOUND`) that `optOutInSession` ends: an unsubscribe click (REV-227), an owner's withdrawal, and any future caller. `ADD_LEAD` and `MIGRATION` rights get nothing: nobody paid for them.
   - `RightRefund.cause` records why: `opt_out` (unsubscribe) or `owner_withdrawal`.
   - A purchased right with no `SUCCEEDED` reservation cannot happen: `completeLotPurchase` writes `rightId` in the grant transaction. If it happens anyway, the opt-out goes on, writes no row and logs `console.error` with the right id.
   - In the worker:
     - **No Stripe key:** the row stays `PENDING`, an error is logged, and the sweep tries again. This is the same as today's full refunds (`not_configured`).
     - **No `paymentIntentId`:** `PENDING → FAILED` with code `no_payment`, plus a `PARTIAL_REFUND_FAILED` entry.
     - **Stripe refuses the refund** (`StripeInvalidRequestError`, for example the amount is too high or the charge is disputed): `PENDING → FAILED` with Stripe's code and a message clipped to 300 characters, plus `PARTIAL_REFUND_FAILED`.
     - **A temporary error** (connection, rate limit, 5xx): the job throws and BullMQ retries it. After the last attempt the row stays `PENDING`, and the sweep queues it again.
   - **`PENDING → FAILED` is an extra edge** next to the ticket's `PENDING → CREATED → SUCCEEDED | FAILED`. Without it, a refund that Stripe refuses before any refund id exists would stay `PENDING` forever and be retried every minute. Deviation D1.
   - Cost if wrong: one edge in the table.

4. **The public screen and the request-page link.**
   - Dashboard public route `/check/withdraw` (`ROUTES.ownerWithdraw`), outside `RequireAuth`, like `/invite/:token`. The page `OwnerWithdrawPage.tsx` is lazy-loaded.
     - It reads the token from `location.hash`, then removes the hash with `history.replaceState`.
     - It calls `POST /public/withdrawals/lookup` and shows the domain and the consent date.
     - It explains what happens, then a **Withdraw consent** button runs `POST /public/withdrawals`.
     - States: loading, invalid link, nothing to withdraw (no consent yet), consented (the button), withdrawn (with the date), error.
   - Five locales, namespace `ownerWithdraw.*`. Theme tokens only.
   - The confirmation email gets the link and one paragraph: "If you give consent and later change your mind, open this link to withdraw it. It keeps working."
   - The request page does not exist yet (REV-259 builds `/check`). This ticket ships what REV-259 needs: `IOwnerCheckView.canWithdraw`, `consent.withdrawnAt`, and `POST /public/checks/:viewToken/withdrawal`. Deviation D2: the "link on the request page" is API-only here.
   - Cost if wrong: if the user wants the screen to wait for REV-259, drop Task 9. The email link then leads nowhere until REV-259, which is already true of the confirmation link (`/check/confirm`).

5. **Where the refund job lives: the existing payments queue, with an outbox-style sweep.**
   - The queue is `QUEUE_NAMES.LOT_RESERVATION`, which already has the workers' Stripe key, a 60 s repeating sweep and the full-refund code. The new job name is `partial-refund`, the job id is `partial-refund-<rightRefundId>`, and the data is `IPartialRefundJobData { tenantId, rightRefundId }`. It gets 5 attempts with exponential backoff from 30 s. There is no new queue name.
   - The API queues the job after the transaction commits (`withTimeout`, logged on failure). There is no enqueue-or-revert: the opt-out must stand whatever happens to the queue.
   - Sweep (c) of the existing repeating job: every `PENDING` row whose `updatedAt` is over 2 minutes old is queued again (`addPartialRefundJob` keeps a live job). The table is the outbox, and the sweep is the relay.
   - **Idempotency beyond Stripe's 24 h key window.** The job passes `metadata: { rightRefundId, rightId }` to `refunds.create`. Before creating, it lists the PaymentIntent's refunds and adopts the one with this `rightRefundId`. Without this, a crash after Stripe created the refund but before `CREATED` was written, followed by a sweep more than 24 h later, would refund twice.
   - Cost if wrong: one extra Stripe list call per job.

6. **The two open product questions (both built as below unless the user says otherwise; both need the user).**
   - **Q1. The global opt-out lift versus "exactly one studio".**
     - REV-257's consent clears `Business.optedOutAt` for the whole platform. The text promises that exactly one studio will contact the owner.
     - After that studio's right ends naturally (and its cooldown), any studio may claim the business again through Add lead or discovery. That goes beyond the promise.
     - Withdrawal closes the gap for owners who withdraw: it sets a new global opt-out and suppresses the address.
     - **Recommendation:** no change in REV-258. Open a follow-up ticket: "a consent that lifted an opt-out puts it back when the consent's right ends". It touches the grant and the expiry side of REV-257, not withdrawal.
   - **Q2. An admin-withdrawn inbound lot leaves its consent without a lot.** The request stays `CONSENTED` / `LOT_CREATED` with a dead `lotId`, and no studio will ever buy it.
     - **Recommendation:** no change in REV-258. An admin withdraws a lot on purpose (for example, a fake owner). Placing the consent again would undo that decision.
     - The owner can still withdraw. A real-MongoDB test pins this: the opt-out, `WITHDRAWN`, and no refund.
     - If the user wants more, the cheapest step is a placement `WITHDRAWN_BY_ADMIN` written by `withdrawLot` for an INBOUND lot (one enum value and one write).

7. **Only a `CONSENTED` request can be withdrawn.**
   - Before consent, nothing has reached any studio. The lookup answers `state: 'NOT_CONSENTED'`, and the POST answers `409 OWNER_WITHDRAWAL_NOT_ALLOWED` with `details.status`. The owner already sees that status, so it reveals nothing new.
   - A repeat on `WITHDRAWN` answers the same 200 and writes nothing.
   - An unknown token or a replaced one answers `400 OWNER_WITHDRAWAL_INVALID` (one answer for every reason, like `OWNER_CONFIRMATION_INVALID`).
   - The view-token route keeps `loadOwnerRequest`'s `404 OWNER_REQUEST_NOT_FOUND`. `WITHDRAWN` is not expirable, so it stays readable.

8. **The owner's prototype is deleted after withdrawal.**
   - The hourly deletion sweep (`ownerPreviewsToDelete`) now takes the request statuses as an option. The caller passes `OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES = ['EXPIRED', 'WITHDRAWN']` (`@revamp/validation`).
   - `WITHDRAWN` stays out of `OWNER_PREVIEW_REQUEST_STATUSES`, so the view stops showing the prototype and no job claims it.
   - The consent itself (text, address, times) is kept: it is the record of what the owner agreed to and when they took it back. Retention is REV-176.
   - Cost if wrong: one status in a list.

9. **A pending placement is never placed after withdrawal.** The withdrawal moves the request out of `CONSENTED`. `placeOwnerConsent` and the INBOUND grant both filter on `CONSENTED`, so a consent waiting on a reservation is dropped, and an inbound sale that is being paid for is refunded in full (`opted_out`, REV-257). No new code is needed. Tests pin both cases.

10. **Lots withdrawn by a withdrawal keep `withdrawReason: 'opted_out'`.** A withdrawal is an opt-out. A new reason would add an enum value, a dictionary row and dashboard labels, for no new behavior.

11. **Ledger uniqueness without changing an existing index.**
    - Mongoose's autoIndex cannot change an index that already exists (packages/db AGENTS.md), and production has `reservationId_1_type_1`.
    - So the three new types get a **second** partial unique index with a different key order: `{ type: 1, reservationId: 1 }`, named `partial_refund_once`, with `partialFilterExpression: { type: { $in: [PARTIAL_REFUND_CREATED, PARTIAL_REFUND_SUCCEEDED, PARTIAL_REFUND_FAILED] } }`.
    - No migration is needed: no such entries exist yet.

12. **The webhook never mistakes a partial refund for a full one.** `handleRefundEvent` first looks up `RightRefund` by `refund.id`.
    - If it is not found but `metadata.rightRefundId` is set, the worker has not written `CREATED` yet. The handler throws, the route answers 500, and Stripe retries later.
    - Only after that does the old path (find the reservation by PaymentIntent) run. Without this guard, a failed partial refund would write `REFUND_FAILED` against a `SUCCEEDED` reservation.

## Atomicity and races

| Race | Result |
|---|---|
| Two withdrawals of one request (link + request page, or a double click) | Both write the business, so they serialize. The `CONSENTED → WITHDRAWN` compare-and-set has one winner. The loser writes nothing and answers 200 with the view. |
| Withdrawal vs. unsubscribe click on the buyer's campaign | Both write the business, so they serialize. The first one ends the right and writes the one `RightRefund`. The second finds the right already ended. The unique `rightId` index is the second guard. A real-MongoDB test runs it 10 times. |
| Withdrawal vs. `completeLotPurchase` of the inbound lot | The grant reads the request (`CONSENTED`) and writes the business and the request, so they conflict. If the grant wins: the INBOUND right is ended almost at once and the pro-rata refund is about the full price. If the withdrawal wins: the grant is refused as `opted_out` and the reservation is refunded in full (REV-257 path). The money is never kept without a right. |
| Withdrawal while the inbound lot is RESERVED (PENDING payment) | The opt-out withdraws the lot (`LOT_LIVE_STATUSES` includes RESERVED). A later payment hits `markReservationPaid` → `refund` (lot not RESERVED by it), as today. |
| Withdrawal vs. a consent waiting on a reservation (`PENDING_RESERVATION`) | The request leaves `CONSENTED`, so the hook's filter skips it. No inbound lot is ever made. |
| Refund job retried or run twice | The compare-and-set `PENDING → CREATED` has one winner. Stripe's idempotency key `partial-refund-<rightId>` returns the same refund within 24 h. The metadata lookup finds it after that. Ledger `CREATED` is unique per reservation. |
| Webhook replayed | The compare-and-set `CREATED → SUCCEEDED/FAILED` has one winner. `stripeEventId` is unique. A replay writes nothing. |
| Webhook before the worker wrote `CREATED` | The refund id is unknown and `metadata.rightRefundId` is set: 500, and Stripe retries (ruling 12). |

## Deviations from the ticket text

- **D1.** The status table has `PENDING → FAILED` (ruling 3).
- **D2.** "On the request page" ships as API only (`canWithdraw`, `POST /public/checks/:viewToken/withdrawal`). REV-259 draws the button, because the page does not exist yet (ruling 4).
- **D3.** "A failed refund stays visible" means: the `FAILED` row, a `PARTIAL_REFUND_FAILED` ledger entry and a `console.error` with ids. There is no admin screen; REV-241 (retries) is where an admin list belongs. If the user wants it now: `GET /admin/right-refunds` plus one table on the admin page (about half a task).
- **D4.** A zero amount writes **no** `RightRefund` row at all ("a zero amount gives no refund"), so there is no `SKIPPED` status.

## File Structure

| File | Change |
|---|---|
| `packages/shared-types/src/index.ts` | `RIGHT_REFUND_STATUSES`, `RightRefundStatus`, `RIGHT_REFUND_CAUSES`, `LEDGER_ENTRY_TYPES` + 3, `IPartialRefundJobData`, `IOwnerWithdrawalView`, `IOwnerCheckView.canWithdraw` and `consent.withdrawnAt`, 2 error codes |
| `packages/validation/src/right-refund-status.ts` (new) | `RIGHT_REFUND_TRANSITIONS`, `canRightRefundTransition`, `rightRefundStatusesInto` |
| `packages/validation/src/owner-request.ts` | `OWNER_WITHDRAWABLE`, `OwnerWithdrawalTokenSchema`, `OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES` |
| `packages/validation/src/lot-purchase.ts` | `StripeRefundEventSchema.metadata` |
| `packages/validation/src/index.ts` | Exports |
| `packages/db/src/models/RightRefund.model.ts` (new) | The model |
| `packages/db/src/models/LedgerEntry.model.ts` | Index `partial_refund_once` |
| `packages/db/src/models/LotReservation.model.ts` | Index `{ rightId: 1 }` (sparse) |
| `packages/db/src/models/OwnerRequest.model.ts` | `confirmation.withdrawTokenHash` + index |
| `packages/db/src/right-refunds.ts` (new) | `proRataRefundCents`, `writePendingRightRefund`, `markRightRefundCreated`, `markRightRefundSucceeded`, `markRightRefundFailed`, `pendingRightRefundsToRequeue` |
| `packages/db/src/opt-out.ts` | `optOutInSession` core, business touch first, the refund row, `rightRefund` in the result, `cause` |
| `packages/db/src/owner-withdrawal.ts` (new) | `withdrawOwnerConsent`, `findOwnerRequestByWithdrawToken` |
| `packages/db/src/owner-requests.ts` | `recordOwnerConfirmation` makes the withdrawal token |
| `packages/db/src/owner-previews.ts` | `ownerPreviewsToDelete(limit, { requestStatuses })` |
| `packages/db/src/data-dictionary.ts`, `index.ts` | New model, exports |
| `packages/db/src/__tests__/right-refunds.spec.ts` (new, pure) and `real-mongo.spec.ts` | Tests |
| `apps/api/src/models/RightRefund.model.ts` (new) | Re-export |
| `apps/api/src/data/payment-lookup.ts` | `rightRefundByRefundId` |
| `apps/api/src/__tests__/tenant-guard.ts` | `RightRefund` in `GUARDED` |
| `apps/api/src/queues/lot-reservation.queue.ts` | `addPartialRefundJob` |
| `apps/api/src/services/partial-refund-enqueue.ts` (new) | `queuePartialRefund(result)`: after-commit, timeout, logged |
| `apps/api/src/services/tracking.service.ts` | Queue the refund after `recordBusinessOptOut` |
| `apps/api/src/services/owner-withdrawal.service.ts` (new) | `lookupOwnerWithdrawal`, `withdrawByToken`, `withdrawByViewToken` |
| `apps/api/src/services/owner-check.service.ts` | `canWithdraw`, `consent.withdrawnAt` |
| `apps/api/src/services/owner-confirmation-email.ts`, `owner-confirmation.service.ts` | The withdrawal link |
| `apps/api/src/routes/public.routes.ts` | 3 routes |
| `apps/api/src/services/payments/purchase.service.ts` | Partial refunds in `handleRefundEvent` |
| `apps/workers/src/models/RightRefund.model.ts` (new) | Re-export |
| `apps/workers/src/queues/lot-reservation.queue.ts` | `PARTIAL_REFUND_JOB_NAME`, `addPartialRefundJob` |
| `apps/workers/src/services/stripe-partial-refund.ts` (new) | `processPartialRefundJob` |
| `apps/workers/src/workers/lot-reservation.worker.ts` | Dispatch, sweep (c) |
| `apps/workers/src/workers/owner-preview.worker.ts` | Pass the deletable statuses |
| `apps/dashboard/src/api/owner.ts` (new), `routes/paths.ts`, `routes/lazyPages.ts`, `routes/AppRoutes.tsx`, `pages/OwnerWithdrawPage.tsx` (new), `i18n/locales/*.ts` | The public screen |
| `README.md`, `apps/*/AGENTS.md`, `packages/db/AGENTS.md`, `../Revamp-docs/*` | Docs (Task 10) |

No new environment variable.

---

### Task 1: Shared types

**Files:** `packages/shared-types/src/index.ts`, `packages/shared-types/__tests__/right-refund.spec.ts` (new).

- [ ] **Step 1: Write the failing tests.**
  - `it('RIGHT_REFUND_STATUSES are PENDING, CREATED, SUCCEEDED, FAILED')`.
  - `it('the three partial refund ledger types are ledger entry types')`.
  - `it('OWNER_WITHDRAWAL_INVALID and OWNER_WITHDRAWAL_NOT_ALLOWED are API error codes')`.
  - `it('RIGHT_REFUND_CAUSES are opt_out and owner_withdrawal')`.
  - Run `npx vitest run packages/shared-types`. Expect a failure: the exports are missing.
- [ ] **Step 2: Implement.**
  ```ts
  // 12c. Owner withdrawal and partial refunds (REV-258)
  export const RIGHT_REFUND_STATUSES = ['PENDING', 'CREATED', 'SUCCEEDED', 'FAILED'] as const;
  export type RightRefundStatus = (typeof RIGHT_REFUND_STATUSES)[number];
  /** Why the purchased right ended: an unsubscribe click (REV-227) or the owner's withdrawal (REV-258) */
  export const RIGHT_REFUND_CAUSES = ['opt_out', 'owner_withdrawal'] as const;
  export type RightRefundCause = (typeof RIGHT_REFUND_CAUSES)[number];
  // LEDGER_ENTRY_TYPES gains, after REFUND_FAILED:
  //   'PARTIAL_REFUND_CREATED', 'PARTIAL_REFUND_SUCCEEDED', 'PARTIAL_REFUND_FAILED'
  // (one comment: the unused part of a purchased right that ended early, one each per reservation)
  export interface IPartialRefundJobData {
    /** The buyer's studio: the worker refuses a job whose tenant is not its row's */
    tenantId: string;
    rightRefundId: string;
  }
  /** `POST /public/withdrawals/lookup` and `POST /public/withdrawals`: never a right, studio, lot or refund */
  export interface IOwnerWithdrawalView {
    state: 'CONSENTED' | 'WITHDRAWN' | 'NOT_CONSENTED';
    domain: string;
    consentedAt?: string;
    withdrawnAt?: string;
  }
  ```
  - `IOwnerCheckView` gains `canWithdraw?: boolean` (true only while `CONSENTED`). Its `consent` gains `withdrawnAt?: string`.
  - Add `OWNER_WITHDRAWAL_INVALID` and `OWNER_WITHDRAWAL_NOT_ALLOWED` to `API_ERROR_CODES`, next to the `OWNER_CONSENT_*` codes.
- [ ] **Step 3:** Run the tests. Expect a pass. Then `npm run build:packages`.
- [ ] **Step 4:** Commit `feat(REV-258): right refund statuses, partial refund ledger types and withdrawal view in shared types`.

### Task 2: Validation (status table, withdrawal schemas, webhook metadata)

**Files:** new `packages/validation/src/right-refund-status.ts`, `owner-request.ts`, `lot-purchase.ts`, `index.ts`. Tests in `packages/validation/__tests__/`.

- [ ] **Step 1: Write the failing tests.**
  - New `right-refund-status.spec.ts`:
    - `it('PENDING moves to CREATED or FAILED; CREATED to SUCCEEDED or FAILED; SUCCEEDED and FAILED are final')`.
    - `it('rightRefundStatusesInto(CREATED) is PENDING only')`.
    - `it('rightRefundStatusesInto(FAILED) is PENDING and CREATED')`.
    - `it('rightRefundStatusesInto(SUCCEEDED) is CREATED only')`.
    - `it('canRightRefundTransition refuses an unknown status')`.
    - `it('every status has an entry')`.
  - `owner-request.spec.ts`:
    - `it('OWNER_WITHDRAWABLE is CONSENTED only')`.
    - `it('OwnerWithdrawalTokenSchema accepts a 43-character base64url token and refuses others and extra keys')`.
    - `it('OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES are EXPIRED and WITHDRAWN, both final')`.
    - `it('OWNER_PREVIEW_REQUEST_STATUSES still leaves WITHDRAWN out')`.
  - `lot-purchase.spec.ts`:
    - `it('StripeRefundEventSchema keeps metadata.rightRefundId when present and accepts a missing or null metadata')`.
- [ ] **Step 2: Implement.**
  ```ts
  // right-refund-status.ts (REV-258). Same shape as owner-request.ts
  export const RIGHT_REFUND_TRANSITIONS: Readonly<Record<RightRefundStatus, readonly RightRefundStatus[]>> = {
    PENDING: ['CREATED', 'FAILED'], // FAILED: Stripe refused before any refund existed, or no payment (D1)
    CREATED: ['SUCCEEDED', 'FAILED'],
    SUCCEEDED: [],
    FAILED: [], // retries are REV-241
  };
  export function canRightRefundTransition(from: string | null | undefined, to: RightRefundStatus): boolean
  export function rightRefundStatusesInto(to: RightRefundStatus): RightRefundStatus[]
  ```
  - In `owner-request.ts`:
    - `export const OWNER_WITHDRAWABLE = ownerRequestStatusesInto('WITHDRAWN');`
    - `export const OwnerWithdrawalTokenSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid token') }).strict();`
    - `export const OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES: readonly OwnerRequestStatus[] = ['EXPIRED', 'WITHDRAWN'];`
    - Update the `OWNER_PREVIEW_REQUEST_STATUSES` comment: WITHDRAWN is left out on purpose (ruling 8).
  - `StripeRefundEventSchema` gains `metadata: z.record(z.string(), z.string()).nullish()`.
- [ ] **Step 3:** Run `npx vitest run packages/validation`. Expect a pass. Then `npm run build:packages`.
- [ ] **Step 4:** Commit `feat(REV-258): right refund status table, withdrawal token schema and refund metadata`.

### Task 3: db models, indexes and the dictionary

**Files:** new `packages/db/src/models/RightRefund.model.ts`, `LedgerEntry.model.ts`, `LotReservation.model.ts`, `OwnerRequest.model.ts`, `data-dictionary.ts`, `index.ts`, re-exports in `apps/api/src/models/` and `apps/workers/src/models/`.

- [ ] **Step 1: Write the failing tests.** File: `real-mongo.spec.ts`, new `describe('right refund models (REV-258)')`.
  - `it('a RightRefund keeps tenantId, rightId, reservationId, lotId, businessId, paymentIntentId, amountCents, priceCents, currency, clock, cause, status, refundId and failure')`.
  - `it('rightId is unique')`.
  - `it('refundId is unique when present, and many rows may have none')`.
  - `it('amountCents must be at least 1')`.
  - `it('status and cause are enums')`.
  - `it('a second PARTIAL_REFUND_CREATED / _SUCCEEDED / _FAILED of one reservation is a duplicate')`. Use `appendLedgerEntry` without a session and expect `{ duplicate: true }`.
  - `it('REFUND_FAILED may still repeat for one reservation')`. This is a regression check: the old index is unchanged.
  - `it('confirmation.withdrawTokenHash is stored and unique when present')`.
  - `data-dictionary.spec.ts` fails until Task 10 adds the rows. This is expected.
- [ ] **Step 2: Implement.**
  ```ts
  // RightRefund.model.ts — REV-258. Tenant-owned (the buyer's studio). Written PENDING only inside the opt-out
  // transaction (`optOutInSession`), then moved only by right-refunds.ts, each a compare-and-set on `status`.
  export interface IRightRefundDocument extends Document {
    tenantId: Types.ObjectId;
    rightId: Types.ObjectId;        // unique
    reservationId: Types.ObjectId;
    lotId: Types.ObjectId;
    businessId: Types.ObjectId;
    paymentIntentId?: string;
    /** What the buyer gets back: floor(priceCents × unused / total), at least 1 */
    amountCents: number;
    /** What the buyer paid (the reservation's amount) */
    priceCents: number;
    currency: string;
    /** The clock the amount was computed from */
    clock: { grantedAt: Date; expiresAt: Date; endedAt: Date };
    cause: RightRefundCause;
    status: RightRefundStatus;      // default PENDING
    /** Stripe's refund id, set with CREATED */
    refundId?: string;
    refundCreatedAt?: Date;
    settledAt?: Date;
    failure?: { code: string; message: string; at: Date };
    createdAt: Date; updatedAt: Date;
  }
  ```
  - Indexes:
    - `{ rightId: 1 }` unique.
    - `{ refundId: 1 }` unique sparse.
    - `{ status: 1, updatedAt: 1 }` for the sweep.
    - `{ tenantId: 1, createdAt: -1 }`.
  - `failure.code` has `maxlength 100`, `failure.message` has `maxlength 300`, `amountCents` has `min 1`, and `priceCents` has `min 0`.
  - `LedgerEntry`: add the second partial unique index from ruling 11. Leave the first one exactly as it is.
  - `LotReservation`: `LotReservationSchema.index({ rightId: 1 }, { sparse: true })`.
  - `OwnerRequest.ConfirmationSchema`: `withdrawTokenHash: { type: String, match: /^[a-f0-9]{64}$/ }`, plus the index `{ 'confirmation.withdrawTokenHash': 1 }` unique sparse. It is optional, because requests confirmed before this ticket have none.
  - Add `RightRefund` to `data-dictionary.ts` (and fix the model count in its comment). Export the model and its types from `index.ts`. Add the two app re-exports.
- [ ] **Step 3:** Run `npx vitest run packages/db -t "right refund models"`. Expect a pass.
- [ ] **Step 4:** Commit `feat(REV-258): RightRefund model, partial refund ledger index and withdrawal token hash`.

### Task 4: The pro-rata maths

**Files:** new `packages/db/src/right-refunds.ts` (the pure part), new `packages/db/src/__tests__/right-refunds.spec.ts` (no MongoDB).

- [ ] **Step 1: Write the failing tests.** Use `price = 14900` and a 90-day right granted at `T`.
  - `it('a right ended the moment it was granted refunds the full price')`: `endedAt = T` gives `14900`.
  - `it('a right ended halfway refunds half, rounded down')`: `endedAt = T + 45 d` gives `7450`; with `price = 14901` it gives `7450`.
  - `it('a right with one hour left refunds floor(14900 × 1 h / 90 d) = 6')`.
  - `it('a right almost expired (1 ms left) refunds 0')`.
  - `it('an expired right (endedAt >= expiresAt) refunds 0')`.
  - `it('endedAt before grantedAt refunds the full price, never more')`.
  - `it('a zero or negative total time refunds 0')`.
  - `it('a zero price refunds 0')`.
  - `it('no precision is lost at 1 000 000 cents over 3650 days')`. Compare with a `BigInt` result.
  - `it('the result is always a non-negative integer no greater than the price')`. A loop over 1000 random inputs with a seeded generator.
- [ ] **Step 2: Implement.**
  ```ts
  /** REV-258: the unused part of a purchased right, in whole cents, rounded down (BigInt: price × ms can pass 2^53) */
  export function proRataRefundCents(i: { priceCents: number; grantedAt: Date; expiresAt: Date; endedAt: Date }): number {
    const total = i.expiresAt.getTime() - i.grantedAt.getTime();
    if (!(total > 0) || !(i.priceCents > 0)) return 0;
    const unused = Math.min(total, Math.max(0, i.expiresAt.getTime() - i.endedAt.getTime()));
    return Number((BigInt(Math.trunc(i.priceCents)) * BigInt(unused)) / BigInt(total));
  }
  ```
- [ ] **Step 3:** Run `npx vitest run packages/db/src/__tests__/right-refunds.spec.ts`. Expect a pass.
- [ ] **Step 4:** Commit `feat(REV-258): pro-rata refund of the unused part of a right`.

### Task 5: The opt-out core writes the refund row; the refund status moves

**Files:** `packages/db/src/opt-out.ts`, `packages/db/src/right-refunds.ts`, `packages/db/src/index.ts`.

- [ ] **Step 1: Write the failing tests.** File: `real-mongo.spec.ts`, new `describe('partial refunds on opt-out (REV-258)')`. Reuse the REV-234/235/257 fixtures: a business, a studio, a SUCCEEDED reservation of 14900 with `paymentIntentId: 'pi_test_1'`, and the right it granted 30 days ago.

  `describe('optOutInSession')`:
  - `it('ending an active PURCHASE right writes one PENDING RightRefund with the reservation, price, clock and cause opt_out, in the same transaction')`. The amount equals `proRataRefundCents` of the stored clock.
  - `it('an INBOUND right is refunded the same way')`.
  - `it('an ADD_LEAD or MIGRATION right writes no row')`.
  - `it('a right with under one cent left writes no row (zero amount)')`.
  - `it('an expired right is not ended and writes no row')`.
  - `it('a repeat opt-out writes no second row and reports no refund')`.
  - `it('a failing write after the row aborts everything: no row, the right not ended, the business not opted out')`. Make a later step throw with a test hook, or a lead update that a validator refuses.
  - `it('a purchased right without a SUCCEEDED reservation is ended, writes no row and logs the right id only')`. Spy on `console.error`: no address in the log.
  - `it('the result carries rightRefund { id, tenantId } only when a row was written')`.
  - `it('the business document is written even when it was already opted out')`. Check that `updatedAt` moved.
  - `it('an unsubscribe and a withdrawal at once: exactly one RightRefund')`. Run it 10 times with `Promise.all`.
  - `it('recordBusinessOptOut keeps its old answers for the REV-227 cases')`. The existing REV-227 tests still pass, with no change to their assertions.

  `describe('refund status moves')`:
  - `it('markRightRefundCreated moves PENDING to CREATED with refundId and appends PARTIAL_REFUND_CREATED (amount, reservation, lot, studio, cause as reason)')`.
  - `it('a second markRightRefundCreated writes nothing and returns null')`.
  - `it('markRightRefundSucceeded by refundId moves CREATED to SUCCEEDED with settledAt and appends PARTIAL_REFUND_SUCCEEDED with the event id')`.
  - `it('a replayed succeeded event writes nothing')`.
  - `it('markRightRefundFailed from PENDING (no refund id) and from CREATED appends PARTIAL_REFUND_FAILED with the failure reason')`.
  - `it('SUCCEEDED and FAILED never move again')`.
  - `it('pendingRightRefundsToRequeue returns PENDING rows older than the cutoff only')`.
- [ ] **Step 2: Implement `opt-out.ts`.**
  ```ts
  export interface BusinessOptOutInput {
    // existing fields
    /** REV-258: why, stored on a partial refund; default 'opt_out' */
    cause?: RightRefundCause;
  }
  export interface BusinessOptOutResult {
    // existing fields
    /** REV-258: the PENDING partial refund this opt-out wrote; the caller queues its job after the commit */
    rightRefund?: { id: string; tenantId: string };
  }
  /** The opt-out inside the caller's transaction; resets nothing, the caller retries the whole transaction */
  export async function optOutInSession(input: BusinessOptOutInput, session: ClientSession, now: Date): Promise<BusinessOptOutResult>
  export async function recordBusinessOptOut(input: BusinessOptOutInput): Promise<BusinessOptOutResult> // wraps it in mongoose.connection.transaction
  ```
  Order inside the core:
  1. When `businessId` is set: `Business.updateOne({ _id }, { $set: { updatedAt: now } }, { session, timestamps: false })`. This is the first write.
  2. Suppress the address (as today).
  3. Set `optedOutAt` when absent (as today).
  4. Find the active right (as today). Before `endContactRight`, read the right document (`source`, `grantedAt`, `expiresAt`, `tenantId`). After ending it, call `writePendingRightRefund({ right, endedAt: now, cause, session })` when `PURCHASED_RIGHT_SOURCES.includes(right.source)`.
  5. Lots, leads and campaigns (as today).
- [ ] **Step 3: Implement the rest of `right-refunds.ts`.**
  ```ts
  export async function writePendingRightRefund(i: { right: IContactRightDocument; endedAt: Date; cause: RightRefundCause; session: ClientSession }): Promise<IRightRefundDocument | null>
  //  reservation = LotReservation.findOne({ rightId, status: 'SUCCEEDED' }, null, { session }); none → console.error ids, null
  //  amount = proRataRefundCents({ priceCents: reservation.amountCents, grantedAt, expiresAt, endedAt }); 0 → null
  //  RightRefund.exists({ rightId }) → null (the unique index is the second guard; a duplicate would abort the transaction)
  //  RightRefund.create([{ ..., status: 'PENDING' }], { session })
  export async function markRightRefundCreated(i: { id; refundId: string; into: readonly RightRefundStatus[]; now?: Date }): Promise<IRightRefundDocument | null>
  export async function markRightRefundSucceeded(i: { refundId: string; stripeEventId?: string; into: readonly RightRefundStatus[]; now?: Date }): Promise<IRightRefundDocument | null>
  export async function markRightRefundFailed(i: ({ id } | { refundId: string }) & { failure: { code: string; message: string }; stripeEventId?: string; into: readonly RightRefundStatus[]; now?: Date }): Promise<IRightRefundDocument | null>
  export async function pendingRightRefundsToRequeue(olderThan: Date, limit?: number): Promise<IRightRefundDocument[]>
  ```
  - Each `mark*` function is one transaction: `findOneAndUpdate({ ..., status: { $in: into } })`. When it matches, it calls `appendLedgerEntry(..., session)` with:
    - `tenantId`, `reservationId`, `lotId`, `amountCents` (the row's), `currency`, `paymentIntentId`, `refundId`,
    - `reason` = the cause, or the failure code,
    - `stripeEventId` when given.
  - The compare-and-set guards the append, so a duplicate inside the transaction can only be a real bug, and it throws.
- [ ] **Step 4:** Run `npx vitest run packages/db`. All of `real-mongo.spec.ts` must pass.
- [ ] **Step 5:** Commit `feat(REV-258): an opt-out that ends a purchased right writes a PENDING partial refund`.

### Task 6: Owner withdrawal in `@revamp/db`

**Files:** new `packages/db/src/owner-withdrawal.ts`, `owner-requests.ts` (withdrawal token), `owner-previews.ts` (deletable statuses), `index.ts`.

- [ ] **Step 1: Write the failing tests.** File: `real-mongo.spec.ts`, new `describe('owner withdrawal (REV-258)')`. Build the fixtures with the REV-257 helpers (`recordOwnerConsent`).

  `describe('the withdrawal token')`:
  - `it('recordOwnerConfirmation stores the SHA-256 of a new withdrawal token and passes the raw token to the message builders only')`.
  - `it('a resend replaces the withdrawal token: the old one no longer finds the request')`.
  - `it('findOwnerRequestByWithdrawToken finds a CONSENTED request past expiresAt')`.

  `describe('withdrawOwnerConsent')`, with `into: OWNER_WITHDRAWABLE`, `unsubscribableStatuses: leadStatusesInto('UNSUBSCRIBED')` and `withdrawLotStatuses: LOT_LIVE_STATUSES`:
  - `it('moves CONSENTED to WITHDRAWN with consent.withdrawnAt and runs the opt-out: right ended, leads UNSUBSCRIBED, open campaigns closed, live lots withdrawn, the confirmed address suppressed, the business opted out')`.
  - `it('a sold inbound lot: the INBOUND right is ended and one PENDING RightRefund with cause owner_withdrawal is written')`.
  - `it('consent linked to a holder PURCHASE right: that right is refunded pro rata')`.
  - `it('consent linked to a holder ADD_LEAD right: the right ends, no refund')`.
  - `it('before any sale: the OPEN inbound lot is WITHDRAWN (opted_out), no right, no refund')`.
  - `it('a consent PENDING_RESERVATION is withdrawn and the hook never places it afterwards')`. Expire the reservation after the withdrawal: no inbound lot.
  - `it('withdrawal while the inbound lot is being paid for (PAID): completeLotPurchase refuses and refunds in full (opted_out)')`.
  - `it('withdrawal racing completeLotPurchase: either a full refund of the reservation or a granted right that is ended at once with a pro-rata refund, never a kept payment without a right')`. Run it 10 times and assert the invariant each time.
  - `it('an admin-withdrawn inbound lot (Q2): withdrawal still opts out and moves to WITHDRAWN, no refund')`.
  - `it('a repeat writes nothing and reports withdrawn: false with the WITHDRAWN request')`.
  - `it('two withdrawals at once: exactly one winner')`. Run 5 with `Promise.all`.
  - `it('a CONFIRMED, CONFIRMATION_SENT or EXPIRED request is not withdrawn and nothing is written')`.
  - `it('an opt-out step that throws rolls the status back to CONSENTED')`.

  `describe('ownerPreviewsToDelete')`:
  - `it('with requestStatuses EXPIRED and WITHDRAWN it returns the prototypes of both')`.
  - `it('a CONSENTED request prototype is never returned')`.
- [ ] **Step 2: Implement.**
  ```ts
  // owner-requests.ts: recordOwnerConfirmation makes a second token next to the confirmation token
  message: { ...; text: (token: string, expiresAt: Date, withdrawToken: string) => string; html: (same) => string }
  // the $set of `confirmation` gains withdrawTokenHash: hashOwnerToken(withdrawToken)

  // owner-withdrawal.ts
  export type OwnerRequestLookup = { withdrawToken: string } | { viewToken: string };
  export async function findOwnerRequestByWithdrawToken(token: string): Promise<IOwnerRequestDocument | null>
  export interface WithdrawOwnerConsentInput {
    find: OwnerRequestLookup;
    /** OWNER_WITHDRAWABLE */
    into: readonly OwnerRequestStatus[];
    unsubscribableStatuses: readonly LeadStatus[];
    withdrawLotStatuses: readonly LotStatus[];
    now?: Date;
  }
  export async function withdrawOwnerConsent(input: WithdrawOwnerConsentInput): Promise<
    | { withdrawn: true; request: IOwnerRequestDocument; optOut: BusinessOptOutResult }
    | { withdrawn: false; request: IOwnerRequestDocument | null }
  >
  ```
  One `mongoose.connection.transaction`. Reset the result at the start of each try.
  1. Read the request by `confirmation.withdrawTokenHash` or `viewTokenHash` in the session. If there is none, return `{ withdrawn: false, request: null }`.
  2. Write the business: `$set: { updatedAt: now }`, `timestamps: false`.
  3. `OwnerRequest.findOneAndUpdate({ _id, status: { $in: into }, consent: { $exists: true } }, { $set: { status: 'WITHDRAWN', 'consent.withdrawnAt': now } }, { new: true, session })`. If nothing matched, return `{ withdrawn: false, request: current }`.
  4. `optOutInSession({ businessId, recipientEmail: consent.email, unsubscribableStatuses, withdrawLotStatuses, cause: 'owner_withdrawal' }, session, now)`.
  - `ownerPreviewsToDelete(limit, opts: { requestStatuses: readonly OwnerRequestStatus[] })` uses `status: { $in: [...opts.requestStatuses] }`. The option is required, so TypeScript finds every caller.
- [ ] **Step 3:** Run `npx vitest run packages/db`. Expect a pass.
- [ ] **Step 4:** Commit `feat(REV-258): owner withdrawal runs the opt-out in one transaction with CONSENTED to WITHDRAWN`.

### Task 7: API (routes, email link, view, enqueue, webhook)

**Files:**
- `apps/api/src/services/owner-withdrawal.service.ts` (new)
- `apps/api/src/services/partial-refund-enqueue.ts` (new)
- `apps/api/src/queues/lot-reservation.queue.ts`
- `apps/api/src/data/payment-lookup.ts`
- `apps/api/src/__tests__/tenant-guard.ts`
- `apps/api/src/services/tracking.service.ts`
- `apps/api/src/services/owner-check.service.ts`
- `apps/api/src/services/owner-confirmation-email.ts`, `owner-confirmation.service.ts`
- `apps/api/src/routes/public.routes.ts`
- `apps/api/src/services/payments/purchase.service.ts`
- tests: `routes/__tests__/public.routes.spec.ts`, `purchase.routes.spec.ts`, `route-auth.spec.ts`, `tenant-isolation.spec.ts`, `services/__tests__/tracking.service.spec.ts`, `owner-confirmation-email.spec.ts`, `queues/__tests__/*`

- [ ] **Step 1: Write the failing tests.**

  `owner-confirmation-email.spec.ts`:
  - `it('the email carries the withdrawal link /check/withdraw#<token> in text and html, escaped')`.
  - `it('it says the link keeps working and never says delivered')`.

  `public.routes.spec.ts`, new `describe('owner withdrawal (REV-258)')`. Use the in-memory replica set, like the REV-255/256/257 blocks.
  - `it('POST /public/withdrawals/lookup answers state CONSENTED with the domain and consentedAt')`.
  - `it('lookup answers NOT_CONSENTED for a CONFIRMED request and WITHDRAWN with withdrawnAt after withdrawal')`.
  - `it('lookup and POST answer 400 OWNER_WITHDRAWAL_INVALID for an unknown or replaced token')`.
  - `it('400 VALIDATION_ERROR for a malformed token or extra keys; no budget used')`.
  - `it('POST /public/withdrawals withdraws and answers 200 with state WITHDRAWN')`.
  - `it('a repeat answers the same 200 and writes nothing')`.
  - `it('409 OWNER_WITHDRAWAL_NOT_ALLOWED with details.status before consent')`.
  - `it('the answer has the same keys whether a right ended and a refund was written, or only a lot was withdrawn')`. Compare `Object.keys` deeply.
  - `it('POST /public/checks/:viewToken/withdrawal does the same with the view token')`.
  - `it('GET /public/checks/:viewToken carries canWithdraw true while CONSENTED, and consent.withdrawnAt and no preview after withdrawal')`.
  - `it('no /public response carries a right, studio, lot, refund or amount')`. Extend the existing key pin.
  - `it('the refund job is queued once after a withdrawal that wrote a RightRefund, and not at all otherwise')`. Use a spy on `addPartialRefundJob`.
  - `it('a queue that is down still answers 200: the withdrawal stands, the error is logged')`.
  - `it('logs name ids only')`. Spy on `console`: no address, no token.

  `route-auth.spec.ts`: the three new routes are public. `tenant-isolation.spec.ts`: they are `NO_TENANT_DATA`.

  `tracking.service.spec.ts`:
  - `it('an unsubscribe that ended a purchased right queues the partial refund with the studio of the row')`.
  - `it('an unsubscribe without a refund queues nothing')`.

  `purchase.routes.spec.ts` (webhook), new `describe('partial refunds (REV-258)')`:
  - `it('refund.updated succeeded for a known partial refund id moves it to SUCCEEDED and appends PARTIAL_REFUND_SUCCEEDED; the reservation is untouched')`.
  - `it('refund.failed (or updated with failed/canceled) moves it to FAILED and appends PARTIAL_REFUND_FAILED with failure_reason; no REFUND_FAILED')`.
  - `it('a replayed event writes nothing and answers 200')`.
  - `it('an unknown refund id with metadata.rightRefundId answers 500 and writes nothing (the worker has not recorded it yet)')`.
  - `it('a full refund event of a REFUNDING reservation still works as before')`. This is a regression check.
  - `it('refund.updated pending for a partial refund changes nothing')`.

  `tenant-guard.spec.ts`: add `'const r = await RightRefund.findOne({ refundId });'` to the planted lines.
- [ ] **Step 2: Implement.**
  - `lot-reservation.queue.ts` (API):
    ```ts
    /** REV-258: the Stripe call of a partial refund; the workers' sweep queues the same id again for a row left PENDING */
    export async function addPartialRefundJob(data: IPartialRefundJobData) // jobId `partial-refund-${data.rightRefundId}`, name 'partial-refund', attempts 5, backoff exponential 30_000; removes a failed/completed job first
    ```
    The queue's type becomes `Queue<ILotReservationJobData | IPartialRefundJobData>`.
  - `partial-refund-enqueue.ts`:
    ```ts
    export async function queuePartialRefund(refund: BusinessOptOutResult['rightRefund'], deps?: { enqueue?: typeof addPartialRefundJob }): Promise<void>
    ```
    It does nothing without a refund. Otherwise it calls `withTimeout(enqueue(...), AUDIT_ENQUEUE_TIMEOUT_MS, 'Lot reservation queue')`. On an error it logs `[Payments] Could not queue the partial refund <id>; the sweep will` and never throws.
  - `tracking.service.ts` `optBusinessOut`: after `recordBusinessOptOut`, `await queuePartialRefund(outcome.rightRefund)`.
  - `payment-lookup.ts`: `export const rightRefundByRefundId = (refundId: string) => RightRefund.findOne({ refundId }).exec();`. Update the file header: two unscoped reads.
  - `owner-withdrawal.service.ts`:
    ```ts
    export async function lookupOwnerWithdrawal(token: string): Promise<IOwnerWithdrawalView>
    export async function withdrawByToken(token: string, deps?: { enqueue? }): Promise<IOwnerWithdrawalView>
    export async function withdrawByViewToken(viewToken: string, deps?: { enqueue? }): Promise<IOwnerCheckView>
    ```
    - `withdrawOwnerConsent({ find, into: OWNER_WITHDRAWABLE, unsubscribableStatuses: leadStatusesInto('UNSUBSCRIBED'), withdrawLotStatuses: [...LOT_LIVE_STATUSES] })`.
    - `withdrawn: true`: call `queuePartialRefund(result.optOut.rightRefund)`, log `[OwnerWithdrawal] request <id> withdrawn`, and return the view.
    - `withdrawn: false`:
      - `null` → `400 OWNER_WITHDRAWAL_INVALID` (by token) or `404 OWNER_REQUEST_NOT_FOUND` (by view token).
      - `WITHDRAWN` → the view.
      - Any other status → `409 OWNER_WITHDRAWAL_NOT_ALLOWED { status }`.
    - The view: `state` = `CONSENTED` | `WITHDRAWN` | `NOT_CONSENTED`, plus `domain`, `consentedAt` and `withdrawnAt` as ISO strings. Nothing else.
  - `owner-check.service.ts` `viewOf`:
    - `canWithdraw: true` only while `CONSENTED`.
    - `consent.withdrawnAt` when set.
    - The preview is still shown only in `OWNER_PREVIEW_REQUEST_STATUSES`, which is unchanged.
  - `owner-confirmation-email.ts`: the input gains `withdrawLink`, plus the paragraph from ruling 4. `owner-confirmation.service.ts` builds `withdrawLink = ${PUBLIC_APP_URL}/check/withdraw#${withdrawToken}` from the third builder argument.
  - `public.routes.ts`:
    - `router.post('/withdrawals/lookup', validateBody(OwnerWithdrawalTokenSchema), viewLimiter, …)` answers 200.
    - `router.post('/withdrawals', validateBody(OwnerWithdrawalTokenSchema), ipLimiter, …)` answers 200.
    - `router.post('/checks/:viewToken/withdrawal', validateParams(OwnerViewTokenParamsSchema), ipLimiter, …)` answers 200 with the check view.
    - `PublicRoutesDeps` gains `enqueuePartialRefund?`.
  - `purchase.service.ts` `handleRefundEvent`, before the reservation lookup:
    ```ts
    const partial = await rightRefundByRefundId(refund.data.id);
    if (partial) return handlePartialRefundEvent(event, refund.data);       // succeeded → markRightRefundSucceeded; failed|canceled → markRightRefundFailed; else nothing
    if (refund.data.metadata?.['rightRefundId']) throw new Error('partial refund not recorded yet; Stripe will retry'); // ruling 12
    ```
    Pass `into: rightRefundStatusesInto('SUCCEEDED' | 'FAILED')` and `stripeEventId: event.id`. Clip the failure reason with the existing `clip`, and use the code `stripe_<status>`.
- [ ] **Step 3:** Run `npx vitest run apps/api` from the repo root. Expect a pass.
- [ ] **Step 4:** Commit `feat(REV-258): withdrawal routes, withdrawal link in the confirmation email, partial refunds in the webhook`.

### Task 8: Workers (the refund job and the sweep)

**Files:**
- `apps/workers/src/queues/lot-reservation.queue.ts`
- new `apps/workers/src/services/stripe-partial-refund.ts`
- `apps/workers/src/workers/lot-reservation.worker.ts`
- `apps/workers/src/workers/owner-preview.worker.ts`
- tests: new `services/__tests__/stripe-partial-refund.spec.ts`, `workers/__tests__/lot-reservation.worker.spec.ts`, `owner-preview.worker.spec.ts`

- [ ] **Step 1: Write the failing tests.** Use a Stripe test double injected through `deps.stripe` (`refunds.create` / `refunds.list`). Mock the db functions the way the existing `stripe-refund.spec.ts` does.
  - `it('creates a refund of amountCents on the PaymentIntent with idempotency key partial-refund-<rightId> and metadata rightRefundId, rightId; marks CREATED')`.
  - `it('a refund that Stripe reports succeeded at once also marks SUCCEEDED')`.
  - `it('pending stays CREATED; the webhook finishes it')`.
  - `it('a retried job after CREATED calls Stripe zero times (noop)')`.
  - `it('a retried job while still PENDING adopts the refund Stripe already has for this rightRefundId instead of creating another')`. This is the case after the 24 h key window.
  - `it('without a Stripe key nothing is called, the row stays PENDING and an error is logged (not_configured)')`.
  - `it('no paymentIntentId: FAILED with code no_payment')`.
  - `it('StripeInvalidRequestError: FAILED with the Stripe code and a clipped message; the job does not throw')`.
  - `it('a connection error throws so BullMQ retries; the row stays PENDING')`.
  - `it('a job whose tenant is not the row's is refused with UnrecoverableError before anything is written')`.
  - `it('a missing row is missing, not an error')`.
  - `lot-reservation.worker.spec.ts`:
    - `it('the worker runs a partial-refund job by its name')`.
    - `it('the sweep queues every PENDING row older than two minutes and counts them; a live job is not doubled')`.
    - `it('a failing partial sweep does not stop the other sweeps')`.
  - `owner-preview.worker.spec.ts`:
    - `it('the deletion sweep passes OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES')`.
- [ ] **Step 2: Implement.**
  ```ts
  // queues/lot-reservation.queue.ts
  export const PARTIAL_REFUND_JOB_NAME = 'partial-refund';
  export async function addPartialRefundJob(data: IPartialRefundJobData): Promise<boolean> // same id as the API's; a live job is kept (returns false)

  // services/stripe-partial-refund.ts
  export type PartialRefundOutcome = 'created' | 'succeeded' | 'failed' | 'not_configured' | 'noop' | 'missing';
  export interface PartialRefundDeps { secretKey?: string; stripe?: Pick<Stripe, 'refunds'>; now?: () => Date }
  export async function processPartialRefundJob(data: IPartialRefundJobData, deps?: PartialRefundDeps): Promise<{ outcome: PartialRefundOutcome }>
  ```
  Order inside `processPartialRefundJob`:
  1. Read the row. If there is none, the outcome is `missing`.
  2. Check the tenant with `jobTenant` (refuse a mismatch).
  3. If the status is not `PENDING`, the outcome is `noop`.
  4. If there is no key: log, and the outcome is `not_configured`.
  5. If there is no PaymentIntent: `markRightRefundFailed({ id, failure: { code: 'no_payment', … }, into: rightRefundStatusesInto('FAILED') })`.
  6. `refunds.list({ payment_intent, limit: 100 })` and find one whose `metadata.rightRefundId === id`. Otherwise call `refunds.create({ payment_intent, amount, metadata: { rightRefundId, rightId } }, { idempotencyKey: \`partial-refund-${rightId}\` })`.
  7. Then `markRightRefundCreated` and, depending on the status Stripe reports, `markRightRefundSucceeded` or `markRightRefundFailed`.
  - A `StripeInvalidRequestError` (check `error.type === 'StripeInvalidRequestError'`) → `markRightRefundFailed` with `code: error.code ?? 'stripe_refused'`. Any other error is thrown.
  - Never log the key or the idempotency key.
  - Worker:
    - `if (job.name === PARTIAL_REFUND_JOB_NAME) return processPartialRefundJob(job.data as IPartialRefundJobData);`
    - Add `sweepPendingPartialRefunds(now)` as a fourth sweep with its own `.catch`. It uses `pendingRightRefundsToRequeue(now − STUCK_AFTER_MS)` → `addPartialRefundJob`.
    - `WorkerResult` gains `partialRefundsQueued`.
    - `warnWithoutStripeKey` also names partial refunds.
  - `owner-preview.worker.ts`: pass `{ requestStatuses: OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES }`.
- [ ] **Step 3:** Run `npx vitest run apps/workers` from the repo root. Expect a pass.
- [ ] **Step 4:** Commit `feat(REV-258): workers make the partial refund in Stripe, sweep left-behind refunds, delete a withdrawn owner's prototype`.

### Task 9: Dashboard public withdrawal screen

**Files:** `apps/dashboard/src/api/owner.ts` (new), `routes/paths.ts`, `routes/lazyPages.ts`, `routes/AppRoutes.tsx`, `pages/OwnerWithdrawPage.tsx` (new), `i18n/locales/{en,ru,be,pl,lt}.ts`. Tests: `pages/__tests__/OwnerWithdrawPage.spec.ts` (a `.spec.ts` with `createElement`; memory: `.spec.tsx` is skipped), `api/__tests__/owner-client.spec.ts`, `routes/__tests__/*` (paths).

- [ ] **Step 1: Write the failing tests.**
  - `owner-client.spec.ts`:
    - `it('lookup and withdraw POST the token in the body to /public/withdrawals/lookup and /public/withdrawals, with no auth header')`.
  - `OwnerWithdrawPage.spec.ts`:
    - `it('reads the token from the hash and removes it from the address bar')`.
    - `it('shows the domain, the consent date and a Withdraw consent button while CONSENTED')`.
    - `it('pressing the button withdraws and shows the withdrawn state with the date')`.
    - `it('NOT_CONSENTED shows that there is nothing to withdraw, with no button')`.
    - `it('an invalid link (400 OWNER_WITHDRAWAL_INVALID) or no token shows the invalid-link message')`.
    - `it('a failed request shows an error with a retry, never a stand-in result')`.
    - `it('every ownerWithdraw key exists in all five locales')`.
  - Paths: `it('ROUTES.ownerWithdraw is /check/withdraw and it is outside RequireAuth')`.
- [ ] **Step 2: Implement.**
  - `ownerWithdrawalApi.lookup(token)` and `.withdraw(token)`, through the same unauthenticated helper that `invitationApi` uses (`api/client.ts`). They read `ApiError.code`.
  - `ROUTES.ownerWithdraw = '/check/withdraw'`, then `{ path: ROUTES.ownerWithdraw, element: <OwnerWithdrawPage /> }` next to `invite`.
  - The page follows `InvitePage`'s layout (logo, `Card`, theme tokens only).
  - The text says what happens: no studio will contact the owner through Revamp, a studio that already holds the business stops, and the address is blocked. It never names a studio or a refund. Labels: `ownerWithdraw.title`, `.explain`, `.button`, `.done`, `.notConsented`, `.invalid`, `.error`, `.retry`, `.consentedOn`, `.withdrawnOn`.
- [ ] **Step 3:** Run `npx vitest run apps/dashboard` from the repo root. Expect a pass.
- [ ] **Step 4:** Commit `feat(REV-258): public withdrawal screen at /check/withdraw in five languages`.

### Task 10: Docs

- [ ] **Step 1:** In this repo:
  - `packages/db/AGENTS.md`:
    - New "## Owner withdrawal and partial refunds (REV-258)": `RightRefund`, its table and functions, `optOutInSession`, and the business-first write.
    - Update "## Opt-out (REV-227)": the core, the refund row, `cause`.
    - Update "## Buying a lot": the three ledger types and the second index.
    - Update the REV-257 section: withdrawal moves `CONSENTED → WITHDRAWN`; `withdrawnAt` is now set.
  - `apps/api/AGENTS.md`, new "### Owner withdrawal (REV-258)": the routes, the token rules, the same keys for every outcome, the after-commit enqueue with the sweep as backstop, the webhook's partial branch first.
  - `apps/workers/AGENTS.md`: the `partial-refund` job, the metadata adoption, sweep (c), the deletable preview statuses.
  - `apps/dashboard/AGENTS.md`: the public `/check/withdraw` route.
  - `README.md`: the owner flow sentence and the payments section (partial refunds).
  - Root `AGENTS.md` §3.2.8: one sentence that `RightRefund` has its own table (`RIGHT_REFUND_TRANSITIONS`).
- [ ] **Step 2:** `../Revamp-docs`. Read only the needed ranges through `INDEX.md`.
  - `database-expertise.md`:
    - New §4.22 `rightrefunds`.
    - §4.18: the three types and the index.
    - §4.20: `confirmation.withdrawTokenHash`, `consent.withdrawnAt` set.
    - §4.17 (`lotreservations`): the `rightId` index, if that section lists indexes.
  - `spec.md`:
    - §5.11: the three routes, the DTO, the two codes.
    - Requirement 3.11.x: the pro-rata refund for any opt-out of a purchased right.
  - `blueprint.md`:
    - §5 codes.
    - The owner flow: the withdrawal sequence.
    - The webhook sequence: the partial branch.
    - The `lot-reservation-queue` job list.
  - `milestones.md`: tick E4.5.
  - `research.md`: an ADR "The partial refund is its own record written in the opt-out transaction; Stripe runs only in a worker job with a sweep".
  - Run `npm run docs:index` and `npm run docs:check-dictionary`. Commit there as `docs(REV-258): …`.
- [ ] **Step 3:** Run every gate (Global Constraints), including `npm run test:coverage`.
- [ ] **Step 4:** Check end to end on an isolated stack (memory "email e2e isolated stack": in-memory replica set on :27118, a spare Redis DB, API :4100, Vite :5174). Use Stripe test mode, with `stripe listen --forward-to localhost:4100/api/v1/payments/webhook` for the webhook. Never approve a real lead.
  1. **Withdraw before a sale.** Public check → confirmation (copy the confirm link and the withdrawal link from the admin outbox) → confirm → consent with curl. `/admin/lots` shows an OPEN INBOUND lot. Open `/check/withdraw#<token>` in Chrome: the page shows the domain and the date. Press the button: it shows "withdrawn". Check that the lot is WITHDRAWN (`opted_out`), the request is WITHDRAWN, and there is no RightRefund.
  2. **Withdraw after a sale.** A second business: consent → set the lot's release time to now (admin) → buy with card 4242 → the re-check grants → the lead opens with the confirmed address. Open the withdrawal link and withdraw. Then check:
     - The right has `endedAt`, the lead is UNSUBSCRIBED, the campaign is closed and the address is suppressed.
     - The `RightRefund` goes PENDING → CREATED → SUCCEEDED, and its amount is about the full price minus the minutes used.
     - The ledger has `PARTIAL_REFUND_CREATED` and `_SUCCEEDED`.
     - The Stripe test dashboard shows one partial refund with that amount.
  3. **Repeat.** Press withdraw again (or reload): 200, and nothing new in the ledger.
  4. **An ordinary unsubscribe.** A purchased platform lot → the buyer's campaign unsubscribe link → one partial refund, cause `opt_out`.
  5. **Recovery.** Stop the workers, withdraw, wait over 2 minutes, start the workers: the sweep makes the refund.
  6. **Console.** No new errors in the console on `/check/withdraw`.
- [ ] **Step 5:** Commit `docs(REV-258): withdrawal and partial refunds in the agent docs and README`.

## Self-review notes

- **Ticket acceptance criteria → tests:**
  - The link in the email and on the request page → Tasks 6 and 7 (token, routes, `canWithdraw`); the screen → Task 9.
  - The opt-out runs, `withdrawnAt` is set, `WITHDRAWN`, a repeat does nothing → Task 6.
  - Before any sale, only the lot is withdrawn → Task 6.
  - `RightRefund` (unique `rightId`, its table, written PENDING in the transaction) → Tasks 2, 3, 5.
  - The worker, the key `partial-refund-<rightId>`, the webhook by refund id, zero gives nothing → Tasks 4, 7, 8.
  - The ledger types, unique per reservation, a failure stays visible → Tasks 3, 5, 7 (D3).
  - The pro-rata maths for just granted, almost expired and expired → Task 4. Retried jobs and replayed webhooks → Tasks 5, 7, 8. The real-MongoDB opt-out transaction → Tasks 5, 6.
- **Signature changes ripple into existing tests. Update the calls only; do not change the assertions.**
  - `recordOwnerConfirmation`'s message builders get a third argument.
  - `ownerPreviewsToDelete` gets a required option.
  - `recordBusinessOptOut`'s result gains an optional field.
- **The reviewer should check:**
  - No code path calls Stripe inside a MongoDB transaction.
  - Every new transaction writes the business document first.
  - The webhook's partial branch runs before `reservationByPaymentIntent`.
