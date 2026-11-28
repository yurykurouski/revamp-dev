# REV-235 (E3.5): Re-check the site before granting and refund invalid businesses — Implementation Plan

> **For agentic workers:** executed by the `implementer` agent (Sonnet), whole plan in one run, TDD (write each test, run it, see it fail, then implement). Steps use checkbox (`- [ ]`) syntax.

**Goal:** After a lot is paid and before the right is granted, the platform re-checks the business's site deterministically; a site that is gone or already redesigned is refunded in full (lot withdrawn, ledger entries, the reason shown to the studio); a valid one is granted as today.

**Architecture:** The grant moves from the webhook into a worker job. `payment_intent.succeeded` now only moves the reservation `PENDING → PAID` (new status), extends the lot's hold, writes `PAYMENT_SUCCEEDED` and queues `verify-purchase` on `lot-reservation-queue` (job id `verify-<reservationId>`). The worker fetches the home page once with the existing deterministic `fetchHomePage` (REV-98) and reads the HTML-only site era with `readSiteEra` (REV-114); then either `completeLotPurchase` (unchanged transaction, now called from the worker) or `markReservationInvalid` + refund. The 60 s sweep re-queues PAID reservations whose job is gone.

**Tech Stack:** TypeScript, BullMQ, Mongoose, `stripe` 23.x (workers), Vitest, mongodb-memory-server.

**Spec:** Linear REV-235 acceptance criteria; Business Analysis US5 risk "re-checking the site before the right is granted and refunding the price when the business turns out to be invalid (closed, unreachable, site already redesigned)"; root `AGENTS.md` §3.2.2 (deterministic code, never an LLM). Read first: root `AGENTS.md`, `packages/db/AGENTS.md` (Lot purchase), `apps/api/AGENTS.md` (payments), `apps/workers/AGENTS.md` (lot-reservation queue, site assessment, site era).

## Global Constraints

- §3.2.2: the re-check is one HTTP fetch of the home page plus HTML parsing; no Playwright, no Vision, no LLM.
- Refunds go through Stripe with idempotency key `refund-<reservationId>` (the same key the API uses, so the two paths can never refund twice); a refund is marked REFUNDED only when Stripe says `succeeded` (the API's `refund.updated` handling stays the finisher).
- Queue payloads carry `tenantId`; the worker checks it against the reservation before any write (REV-210).
- Every new outcome is a ledger entry through `appendLedgerEntry`; no ledger update or delete.
- HITL unchanged; no email.

## Decisions (fixed here)

**Reservation statuses:** add `PAID` to `RESERVATION_STATUSES`; transitions: `PENDING → PAID | EXPIRED | CANCELED | REFUNDING` (remove `PENDING → SUCCEEDED`), `PAID → SUCCEEDED | REFUNDING`. Expiry and cancel touch only `PENDING` (unchanged), so a paid reservation is never expired. `refundReason` gains `invalid_business` and `verification_failed`; new field `invalidReason?` enum `INVALID_BUSINESS_REASONS = ['unreachable','closed','redesigned','blocked']`; new field `paidAt?`.

**Webhook (`purchase.service.ts`), `payment_intent.succeeded`:** new db function `markReservationPaid({ paymentIntentId, eventId, amountCents, currency, now, holdMinutes })` in one transaction: CAS `PENDING → PAID` (`paidAt`), lot `reservation.expiresAt = now + holdMinutes` (hold for the check; `holdMinutes` = `LOT_RESERVATION_MINUTES`), ledger `PAYMENT_SUCCEEDED`. Outcomes: `paid` → queue `addPurchaseVerificationJob({ reservationId, tenantId })` (5 s timeout; failure logged — the sweep re-queues); `already` (PAID, SUCCEEDED, REFUNDING, REFUNDED) → nothing; `refund` (EXPIRED, CANCELED, amount mismatch, lot no longer RESERVED) → the existing refund path, unchanged. The webhook no longer calls `completeLotPurchase` or queues MVP generation.

**Verification rule (`apps/workers/src/services/purchase-verification.ts`, pure decision + one fetch):** `verifyBusinessSite({ url, auditSiteEraScore, now, fetchFn? }): Promise<{ valid: true } | { valid: false; reason: InvalidBusinessReason } | { retry: true; failure }>` using `fetchHomePage(url, { timeoutMs: 15_000, userAgent: DISCOVERY_USER_AGENT })`:
- `blocked_host` → invalid `blocked`.
- `http_error` with status 404 or 410 → invalid `closed`.
- `timeout`, `unreachable`, `not_html`, other `http_error` (5xx, 403, 429…) → `retry` (transient until the last attempt).
- Page fetched (a certificate fallback to http counts as fetched) → `readSiteEra({ html, now })` (HTML signs only); `auditSiteEraScore >= SITE_DATED_THRESHOLD` and the fresh score `=== 0` → invalid `redesigned`; otherwise valid. An audit with no `siteEra` never counts as redesigned.
- A redirect to another domain is **valid** (the business still exists; the studio sees the domain after purchase).
Export `AssessmentFailure` (and its `failure`/`httpStatus`) from `site-assessment.service.ts` for this.

**Job `verify-purchase` (`lot-reservation.worker.ts`, dispatch on `job.name`):** attempts **4**, exponential backoff **60 s** (≈ 1, 2, 4 min). Steps: load reservation; tenant check; not `PAID` → return (idempotent); load the lot's audit and business URL (`Business.originalUrl`); `verifyBusinessSite`:
- valid → `completeLotPurchase` adapted to take a `reservationId` and accept `PAID` as the source status (all other outcomes as today: `granted` → queue MVP generation with the AUDITED-only rule and set `mvpQueued`; `refund` → refund path).
- invalid → `markReservationInvalid({ reservationId, reason, now })`: one transaction: `PAID → REFUNDING` (`refundReason: 'invalid_business'`, `invalidReason`), lot `RESERVED → WITHDRAWN` (`withdrawReason` new value `'invalid_business'`), ledger `BUSINESS_INVALID` (new type) with the reason. Then refund (below).
- `retry` and not the last attempt → throw (BullMQ retries). Last attempt still `retry` → treat as invalid `unreachable`.
- An unexpected error on the last attempt (e.g. Mongo down for 7 min) → `markReservationInvalid` with `refundReason: 'verification_failed'`, no `invalidReason`; then refund. Money is never kept without a right.

**Refund in the workers (`apps/workers/src/services/stripe-refund.ts`):** `refundPaymentIntent(paymentIntentId, reservationId)` → `stripe.refunds.create({ payment_intent }, { idempotencyKey: 'refund-' + reservationId })`; ledger `REFUND_CREATED`; `succeeded` → `markRefunded`; `pending` → leave REFUNDING (webhook finishes); `charge_already_refunded` → list refunds, take the succeeded one, `markRefunded`. Without `STRIPE_SECRET_KEY` in the workers → leave REFUNDING and `console.error` (`[Purchase] reservation <id> needs a refund but the workers have no Stripe key`); the sweep retries it.

**Sweep (existing 60 s scheduler):** also (a) PAID reservations with `paidAt` older than 2 min and no waiting/active/delayed `verify-<id>` job → remove a failed/completed job with that id, re-add; (b) REFUNDING reservations whose ledger has no `REFUND_CREATED` and `updatedAt` older than 2 min → `refundPaymentIntent` (covers a refund call that failed).

**API view:** `IReservationView` gains `status: 'PAID'` (shown as "Payment received, checking the site") and `invalidReason?`; `refundReason` values as above. No new route.

**Ledger types:** add `BUSINESS_INVALID` to `LEDGER_ENTRY_TYPES` (one-time type: include it in the partial unique `{ reservationId, type }` list).

## Review Focus

1. **Webhook delivered twice while the check runs:** one PAID transition, one verification job, one `PAYMENT_SUCCEEDED`; the grant happens once. Real-MongoDB.
2. **A transient failure then success:** first attempt `unreachable`, second fetches a valid page → granted, no refund, no `BUSINESS_INVALID`. Worker test with a fetch double.
3. **Every invalid path refunds exactly once:** `closed` (404), `blocked`, `redesigned`, unreachable on the last attempt, unexpected error on the last attempt → one `BUSINESS_INVALID` (or none for `verification_failed`), one `REFUND_CREATED`, one Stripe refund call with key `refund-<id>`, lot WITHDRAWN, no right, no lead. Running the job again changes nothing.
4. **Redesign rule boundaries:** audit era score 3 and fresh 0 → invalid; audit 3 and fresh 1 → valid; audit 2 and fresh 0 → valid; no `siteEra` on the audit → valid.
5. **Expiry vs paid:** the expiry job runs for a reservation that became PAID (its delay passed during the check) → nothing changes; the lot stays RESERVED until the check ends.

---

### Task 1: Types and status table
**Files:** `packages/shared-types/src/index.ts`, `packages/validation/src/lot-purchase.ts`, `packages/validation/__tests__/lot-purchase.spec.ts`.
- [ ] Failing tests for the new table (PAID edges; PENDING no longer → SUCCEEDED), the new enums and view fields → implement → pass → `npm run build:packages` → commit `feat(REV-235): PAID reservations and invalid-business reasons`.

### Task 2: db
**Files:** `packages/db/src/models/LotReservation.model.ts`, `packages/db/src/models/LedgerEntry.model.ts` (type, partial unique list), `packages/db/src/models/Lot.model.ts` (`withdrawReason` value), `packages/db/src/lot-purchase.ts` (`markReservationPaid`, `markReservationInvalid`, `completeLotPurchase` by `reservationId` from `PAID`), tests in `real-mongo.spec.ts` (`describe('purchase re-check (REV-235)')`), and update the REV-234 tests whose flow changed.
- [ ] Failing tests: Review Focus 1, 3 (db part), 5; `markReservationPaid` on EXPIRED → `refund`; `completeLotPurchase` refuses a PENDING reservation now → implement → pass → commit `feat(REV-235): mark paid, mark invalid and grant from PAID`.

### Task 3: Workers
**Files:** `apps/workers/src/services/site-assessment.service.ts` (export `AssessmentFailure`), create `apps/workers/src/services/purchase-verification.ts`, `apps/workers/src/services/stripe-refund.ts`, modify `apps/workers/src/workers/lot-reservation.worker.ts` (job, sweep), `apps/workers/src/queues/lot-reservation.queue.ts` (`addPurchaseVerificationJob`), tests `purchase-verification.spec.ts`, `stripe-refund.spec.ts`, `lot-reservation.worker.spec.ts`.
- [ ] Failing tests: Review Focus 2, 3, 4; the sweep cases (a) and (b); tenant mismatch → `UnrecoverableError`, nothing written; no Stripe key → REFUNDING left and logged → implement → pass → commit `feat(REV-235): re-check the site and refund invalid businesses`.

### Task 4: API
**Files:** `apps/api/src/services/payments/purchase.service.ts` (webhook uses `markReservationPaid` + `addPurchaseVerificationJob`), `apps/api/src/queues/lot-reservation.queue.ts`, the view, `apps/api/src/routes/__tests__/purchase.routes.spec.ts`.
- [ ] Failing tests: succeeded webhook → PAID + one verification job, no right yet, no MVP job; replay → no second job; view shows PAID and later `invalidReason`; late payment after expiry still refunds from the webhook → implement → pass → commit `feat(REV-235): the webhook hands the paid reservation to the site check`.

### Task 5: Area rules
- [ ] `packages/db/AGENTS.md`, `apps/api/AGENTS.md`, `apps/workers/AGENTS.md`: the PAID step, the verification rule and its reasons, retries, `verification_failed`, the workers' refund with the shared idempotency key, sweep (a) and (b). Commit `docs(REV-235): area rules for the purchase re-check`.

### Task 6: Gates and end-to-end
- [ ] `npm run build:packages`, `typecheck`, `lint` (0 errors, 8 warnings), `npm test`, `npm run build`, `docs:check-dictionary` (report).
- [ ] E2E with Stripe test mode on an **isolated** stack (in-memory replset :27118, an empty Redis DB — check DBSIZE 0, not DB 7 — API :4100, `stripe listen --events payment_intent.succeeded,payment_intent.payment_failed,payment_intent.canceled,refund.updated,refund.failed --forward-to localhost:4100/api/v1/payments/webhook`). Workers: only the lot-reservation worker through a scratch script (no AI/audit/deploy workers, so no model call), on the isolated DB. Seed straight into the isolated DB: business A with `originalUrl` `https://example.com` (fetchable, simple page) and a COMPLETED audit with `siteEra.score 0`; business B with `originalUrl` `https://example.com/this-page-does-not-exist-rev235` (404) — if example.com answers 200 for unknown paths, use `https://httpbin.org/status/404` instead and say which; open lots for both. Buy A with `pm_card_visa` → PAID → SUCCEEDED, right PURCHASE, lead AUDITED, one MVP job queued and not consumed. Buy B → PAID → REFUNDING → REFUNDED (`refund.updated` succeeded), `invalidReason: 'closed'`, lot WITHDRAWN, ledger `PAYMENT_CREATED, PAYMENT_SUCCEEDED, BUSINESS_INVALID, REFUND_CREATED, REFUND_SUCCEEDED`, `stripe refunds list --payment-intent <pi>` shows one refund. Paste outputs (no secrets). Stop everything by port/PID; flush only the Redis DB you used.

## Docs to update (Opus session, after merge)
`database-expertise.md` (`paidAt`, `invalidReason`, new enum values, `BUSINESS_INVALID`), `blueprint.md` (purchase sequence: PAID and the verification job), `spec.md` §3.11 (re-check rule, reasons, retries), `research.md` ADR 24 "Re-check before the grant: one deterministic fetch, refund on doubt", OpenAPI 2.9.0 (`Reservation.status` PAID, `invalidReason`), CHANGELOG; `npm run docs:index`.
