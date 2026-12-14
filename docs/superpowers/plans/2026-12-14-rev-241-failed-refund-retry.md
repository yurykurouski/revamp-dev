# REV-241: a failed Stripe refund is retried, then listed for the platform admin

Ticket: [REV-241](https://linear.app/revamp-proect/issue/REV-241/a-failed-stripe-refund-refund-failed-stays-in-refunding-with-no) (Bug, child of E3 REV-171). Branch `ymorpheus/rev-241-failed-refund-retry`, worktree `../Revamp-dev-rev241`.

## Where we are

- **The full refund of a reservation** is made by the API (`refundPayment`, `apps/api/src/services/payments/purchase.service.ts:240`, a payment that arrived for an expired or invalid reservation) or by the workers (`refundPaymentIntent`, `apps/workers/src/services/stripe-refund.ts`, REV-235). Both use the idempotency key `refund-<reservationId>` and write `REFUND_CREATED` once. `{reservationId, type}` is a unique partial index for `REFUND_CREATED` and `REFUND_SUCCEEDED` (`LedgerEntry.model.ts`).
- **`refund.updated` / `refund.failed`** with status `failed` or `canceled` writes `REFUND_FAILED` (one per Stripe event, unique `stripeEventId`). The reservation stays `REFUNDING`.
- **Sweep (b)** (`sweepStuckRefunds`, `lot-reservation.worker.ts:342`) retries only a REFUNDING reservation with **no** `REFUND_CREATED`. A failed refund is never retried, and nobody sees it.
- **A late redelivery is a side door.** When `payment_intent.succeeded` is redelivered for a REFUNDING reservation (`purchase.service.ts:420`), it calls Stripe again with `refund-<id>`. Within Stripe's 24 h idempotency window that replays the failed refund and changes nothing. After it, a new refund is created that the ledger can't record, because `REFUND_CREATED` already exists. That is an uncounted, unrecorded attempt.

## Decisions

- **Retries are a new ledger type, `REFUND_RETRY_CREATED`, with a new field `attempt` (1, 2 or 3).**
  - `REFUND_CREATED` stays the first attempt and keeps its unique index. Mongoose can't change an existing index, and a second `REFUND_CREATED` would break that index's promise.
  - A new unique partial index, `refund_attempt_once`, covers `{ reservationId: 1, type: 1, attempt: 1 }` for `type ∈ {REFUND_RETRY_CREATED, REFUND_FAILED}` with `attempt` present. Each attempt is written at most once, even when two sweeps race.
  - Nothing is updated or deleted, and the ledger stays append-only.
- **The idempotency key of attempt n is `refund-<reservationId>-<n>`,** as the ticket asks. Attempt 0 keeps `refund-<reservationId>`.
- **When a retry is due:** the reservation is REFUNDING, it has a `REFUND_CREATED`, and its latest refund entry (by `createdAt`, then `_id`, among `REFUND_CREATED`, `REFUND_RETRY_CREATED` and `REFUND_FAILED`) is a `REFUND_FAILED`.
  - That entry must be at least **1 hour** old, which keeps two attempts at least an hour apart, as the ticket asks.
  - Fewer than **3** retries must have been made. Attempts made = the highest `attempt` among its entries, 0 if none.
  - A refund still pending at Stripe has `REFUND_CREATED` or `REFUND_RETRY_CREATED` as its latest entry, so it is never retried.
- **Exhausted:** the same, with 3 retries made. It is no longer retried; the admin endpoint lists it.
  - The limit (3) and the spacing (1 h) are constants in `@revamp/db`, not settings, because the ticket fixes them.
- **A Stripe error during a retry:**
  - A refused request, any 4xx except 429 such as a disputed charge, counts as the attempt. The worker writes `REFUND_FAILED` with that `attempt`, `reason` = the Stripe error code (or `stripe_error`), no `refundId` and no `stripeEventId`.
  - Connection errors, 429 and 5xx are transient. They write nothing and count nothing; the next sweep tries the same attempt with the same key, so Stripe can't create two refunds.
  - `charge_already_refunded` is handled as today: a succeeded refund finishes the reservation, and a pending one is recorded as the attempt's `REFUND_RETRY_CREATED`.
- **The API stops refunding a reservation that already has `REFUND_CREATED`.** On a redelivered `payment_intent.succeeded` for a REFUNDING reservation, `refundPayment` calls Stripe only when there's no `REFUND_CREATED`; otherwise the sweep owns the retries. This closes the side door.
- **Resolving an exhausted refund:** the admin refunds in the Stripe dashboard. The `refund.updated` event with status `succeeded` already finishes the reservation (`markRefunded` by PaymentIntent), and then it drops off the list. There's no new button.
- **The admin endpoint is `GET /admin/refunds/failed`,** behind `requireAuth` and `requirePlatformAdmin` like the other `/admin` routes.
  - Each item has `reservationId`, `tenantId`, `lotId`, `amountCents`, `currency`, `attempts`, `reason` (the latest failure's reason, if any), `lastFailedAt` and `paymentIntentId`.
  - It has no card data: the PaymentIntent id is what the admin searches for in Stripe.
  - It is unpaginated and sorted by `lastFailedAt` descending, because the list can only be tiny.
- **All cross-tenant queries live in `@revamp/db`,** a new `packages/db/src/refund-retries.ts`. The API's tenant guard forbids `LotReservation` and `LedgerEntry` queries in the API, as with `reservationByPaymentIntent`.
- **There is no dashboard UI in this ticket.** The acceptance criteria name the endpoint. A "Failed refunds" table on the Admin page would be a small follow-up if wanted.

## Changes

1. **`packages/shared-types`:** add `'REFUND_RETRY_CREATED'` to `LEDGER_ENTRY_TYPES` after `REFUND_FAILED`, with a doc comment. Update the length assertion in `packages/validation/__tests__/lot-purchase.spec.ts` (11 → 12).
2. **`packages/db`:**
   - **`LedgerEntry.model.ts` and `ledger.ts` (`LedgerEntryInput`):** add an optional `attempt: Number` (integer, min 1, max 3). Add the index `refund_attempt_once` described above.
   - **New `refund-retries.ts`**, exported from the package index:
     - `REFUND_RETRY_LIMIT = 3` and `REFUND_RETRY_SPACING_MS = 3_600_000`.
     - `refundRetryState(reservation)` returns `{ attemptsMade, latest, due: boolean, exhausted: boolean }` at a given `now`.
     - `listRefundsToRetry(now)` returns REFUNDING reservations with `paymentIntentId` that are due.
     - `listExhaustedRefunds()` returns the admin list items.
     - Both lists read the REFUNDING reservations, then their refund entries through the existing `{reservationId: 1, createdAt: 1}` index.
3. **`apps/workers`:**
   - **`stripe-refund.ts`:** `refundPaymentIntent(paymentIntentId, reservationId, { attempt = 0, secretKey })`.
     - Attempt 0 behaves exactly as today.
     - Attempt n ≥ 1 uses the key `refund-<id>-<n>`, records `REFUND_RETRY_CREATED` with `attempt: n`, and on a refused request records `REFUND_FAILED` with `attempt: n` and returns `'failed'`. Transient errors are thrown.
     - Keep the existing callers' signature working, or update them.
   - **`lot-reservation.worker.ts`:** a new sweep (e), `sweepFailedRefunds(now)`, that retries `listRefundsToRetry(now)` with `attempt = attemptsMade + 1`. It returns `{ refundsReattempted }`, runs in the repeating sweep inside its own `try/catch` like the others, and logs `[Purchase] refund of reservation <id> exhausted after 3 retries` once, when a retry fails as the third.
   - Sweep (b) is unchanged.
4. **`apps/api`:**
   - **`purchase.service.ts` `refundPayment`:** skip the Stripe call when the reservation already has `REFUND_CREATED`. Use a `@revamp/db` helper such as `hasRefundCreated(reservationId)`, because of the tenant guard.
   - **`admin.routes.ts`:** `GET /refunds/failed` returns `{ success: true, data: await listExhaustedRefunds() }`.
   - Add the route to `route-auth.spec.ts` and the tenant-isolation lists as the other admin routes are.
5. **Tests.** Write each test red first, then make it green.
   - **`packages/db` real-Mongo (`real-mongo.spec.ts`):**
     - `refundRetryState` and the lists: not due within the hour, due after it, the attempt numbering, exhausted after 3, and a pending refund (latest is CREATED) never due.
     - The unique `refund_attempt_once` index refuses a second `REFUND_RETRY_CREATED` with the same `attempt`, and a webhook `REFUND_FAILED` without `attempt` is unaffected.
     - The append-only hooks still refuse updates.
     - REV-180 index guard: add `refund_attempt_once` to `NOT_QUERIED` (a uniqueness constraint), or to `PLANS` if a query really uses it.
   - **Workers, `stripe-refund` spec:**
     - attempt n uses the key `refund-<id>-<n>` and writes `REFUND_RETRY_CREATED` with `attempt`;
     - a succeeded retry finishes the reservation (REFUNDED, `REFUND_SUCCEEDED`);
     - a 4xx refusal writes `REFUND_FAILED` with `attempt` and the code;
     - a connection error or 5xx writes nothing and throws;
     - `charge_already_refunded` behaves as today.
   - **Workers, `lot-reservation.worker` spec:**
     - sweep (e) retries a due reservation and skips one under an hour, one pending, and one exhausted;
     - three failed retries end with it listed as exhausted;
     - two sweeps racing make one Stripe call per attempt key and write one ledger entry;
     - a sweep failure doesn't skip the other sweeps.
   - **API:**
     - `GET /admin/refunds/failed` answers 200 with the item shape and no card fields, 401 without a token and 403 for a non-admin;
     - a redelivered `payment_intent.succeeded` for a REFUNDING reservation with `REFUND_CREATED` makes no Stripe call.
6. **Docs in this repo:**
   - `README.md`: the API table or admin section gets the new route, and the purchase or refund paragraph says retries happen 3 times, an hour apart, then the reservation is listed.
   - `apps/api/AGENTS.md` and `apps/workers/AGENTS.md`: the refund retry rule, the attempt key, and that the API never refunds again once `REFUND_CREATED` exists.
   - `packages/db/AGENTS.md`: the new index, if it lists the ledger indexes.

## Docs in `../Revamp-docs` (Opus, during review)

- **`blueprint.md`:**
  - the ledger type union (~1010) gets `REFUND_RETRY_CREATED` and `attempt`;
  - the refund sequence diagram (~1354–1371) replaces "автоматического повтора пока нет (REV-241)" with the retry and the admin list;
  - §5.6 `/admin` (~1273) gets the new endpoint.
- **`spec.md`:** requirement 3.11.7 and the refund requirements get the retry rule and the endpoint.
- **`database-expertise.md`:**
  - §4.18 gets the `attempt` field and the new type;
  - §6 gets the new index row;
  - §6.1 gets the explain entry, if a plan is added.
  - Run `npm run docs:check-dictionary`.
- **`api-docs/reference/openapi.yaml`:** the new admin operation and its schema. Run `npm run docs:check-openapi` and `npm run docs:index`.

## Steps for the implementer (Sonnet)

1. Build in this order: types, then db with its real-Mongo tests, then the workers, then the API, each with its tests red first. Run the touched spec files after each layer.
2. Do the docs in this repo.
3. Run the gates: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 warnings), `npm test`, `npm run build`, and `npm run docs:check-dictionary` against `../Revamp-docs`. The dictionary check will fail until Opus updates the docs; report it, don't edit `../Revamp-docs`.
4. Commit `fix(REV-241): …`, ending with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Don't push.

**Rules:**
- Use foreground or background Bash only, never Monitor. Kill only your own PIDs.
- No `git stash`, and no `npm ci` in the main checkout.
- Don't touch the `revamp-mongo` container.
- Don't read any `.env` file.
- Never call Stripe for real in tests; use the gateway or fake injection the existing specs use.
- Report every deviation.

## Verification (Opus)

- All gates are green, and the coverage run passes if the diff is large.
- **End to end, in a throw-away setup** (in-memory replica set and spare Redis DB, as in the email e2e stack; never the shared data):
  - seed one REFUNDING reservation whose `REFUND_CREATED` and `REFUND_FAILED` are over an hour old;
  - run sweep (e) against a Stripe test-mode key if the worktree environment has one, with a PaymentIntent created in test mode, or against the injected fake otherwise, and say which;
  - check the ledger gains `REFUND_RETRY_CREATED` with `attempt: 1` and the key;
  - after three recorded failures, `GET /admin/refunds/failed` lists it as a platform admin.
- No Chrome check, because there's no UI change. I'll say so.

## Out of scope

- A dashboard table for failed refunds.
- A manual "retry now" or "mark resolved" action.
- Partial refunds (REV-258 has its own FAILED state).
- Changing the 24 h idempotency handling of attempt 0.
