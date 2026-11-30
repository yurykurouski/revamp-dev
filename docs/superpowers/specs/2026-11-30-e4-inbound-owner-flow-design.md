# E4: Inbound flow — public owner audit and consent (REV-172)

Status: design, 2026-11-30. Epic [REV-172](https://linear.app/revamp-proect/issue/REV-172), story US8 (Should).
Builds on E1 (tenants), E2 (contact registry, opt-out) and E3 (lots, reservations, Stripe, ledger).

## 1. Intent

A business owner checks their own site on a public page without registering, sees the deterministic audit, and, after
proving they speak for the business, sees a prototype of a better site and can give explicit consent to be contacted by
one studio. The consented business enters the market as a **verified inbound lot** at a fixed platform price. Studios
buy it through the existing E3 purchase flow. The owner can withdraw at any time; withdrawal is an opt-out and refunds
the buyer for the unused days of the right.

Why: it gives the owner a voice (BA goal 3), produces consent-based leads that lower the ePrivacy risk of outbound
email, and completes US8 for the diploma.

## 2. Goals, non-goals, anti-goals

Goals
- Audit for anyone, no account (captcha + rate limits).
- Prototype and consent only after the owner confirms an email address tied to the business.
- Consent stored with time, the exact text shown, its version, the confirmed address and the source.
- A consent becomes a lot (`origin: INBOUND`, fixed price), released at the next published release slot for all studios.
- Withdrawal through a private link: opt-out for every studio, queued emails cancelled, pro-rata refund in the ledger.

Non-goals
- Owner accounts, an owner dashboard, choosing a studio, talking to studios on the platform.
- Real email delivery (still simulated, REV-221) and a legal sign-off of the consent text (REV-176).
- Promoting the page anywhere; it is never linked from unsubscribe/opt-out pages.

Anti-goals (a failure even if it works)
- A second money path: inbound sales must go through the E3 reservation, webhook grant and ledger, unchanged.
- Anonymous visitors triggering paid model calls (prototype) without a confirmed address.
- Anything that reads as "delivered" for the simulated confirmation email, or a stand-in audit/prototype on failure.
- A studio that signalled interest getting a head start on an inbound lot.
- Revealing in the public page whether a studio holds a right, or which one.

## 3. Constraints (from the project)

- HITL unchanged: the owner flow never sends outreach; the buyer's operator approves every email.
- Deterministic grounding: audit and contacts come from the platform audit (`createPlatformAudit`), never from a model.
- No mock providers: captcha is real (Cloudflare Turnstile, test keys in dev). Without `TURNSTILE_SECRET_KEY` the
  public check answers `503 CAPTCHA_NOT_CONFIGURED`, like `PAYMENTS_NOT_CONFIGURED`.
- One schema per collection (`@revamp/db`), Zod on every payload, `AppError` + `API_ERROR_CODES`, lot moves only
  through `LOT_TRANSITIONS` / `transitionLot`.
- Owner-facing records are platform-owned (no `tenantId`); the tenant guard is unaffected because no tenant model is
  read outside `scopeFor()`.

## 4. Approaches

1. **Reuse the E3 market (chosen).** Consent creates an ordinary `Lot` with `origin: 'INBOUND'` and a fixed price; the
   listing, reservation, Stripe payment, exactly-once grant (`completeLotPurchase`), re-check and ledger stay as they
   are. New: an `OwnerRequest` record, public routes, a platform-owned owner preview, pro-rata refunds.
2. A separate inbound offer with its own purchase flow — rejected: duplicates the money path E3 made safe.
3. Assign the consented lead to an interested studio without a sale — rejected: contradicts "sold as an inbound right"
   and gives the signalling studio a head start (decision log 2026-10-20).

## 5. Decisions made in the conversation

- **Gate (user chose A):** audit for everyone; prototype and consent only after an email confirmation.
- **Verified opt-out override (my call, user said "go on"):** a confirmed consent lifts an earlier business opt-out
  (`Business.optedOutAt` cleared, the consent records `liftedOptOutAt`). A suppressed *address* hash stays suppressed
  unless it is the address the owner confirmed.
- **Conflicts (from US8):** if a studio holds an active right, it keeps it; the consent is recorded and linked to that
  right (its lead shows "Owner consented"), and no lot is made. If the business is in cooldown, the lot is created as
  DRAFT with its release at the first slot after `cooldownUntil`. If a live platform lot exists (DRAFT/OPEN), it is
  replaced by the inbound lot (new withdraw reason `superseded_by_inbound`); a RESERVED lot is left to finish and the
  consent waits (see §7.4).
- **Prototype first, listing only on "continue" (user):** confirming the address produces the owner's prototype and
  nothing else. A lot is made only when the owner gives consent ("I want a studio to contact me"). Without it nothing
  reaches the market. The owner can come back through the private link and continue within
  `OWNER_REQUEST_REPEAT_DAYS` (30); after that the request expires (`EXPIRED`) and the preview is deleted.
- **Inbound lots skip the k threshold (user chose A):** the owner asked to be contacted, so an inbound lot is listed
  even in a (niche, city, band) group below k. Platform lots keep k, and an inbound lot does not count toward k for
  platform lots in its group.

## 6. The owner's path

```
/check (public)            site URL + captcha  ──► audit (shared, reused if COMPLETED)
  └─ audit result page     "See your prototype": pick an address ──► confirmation email (simulated outbox)
       └─ /check/r/:token  confirmed ──► owner preview generated (platform job) ──► prototype + consent text
            └─ consent     stored ──► inbound lot (or recorded for the holding studio)
  withdrawal link (in the confirmation email and on the request page) ──► opt-out + pro-rata refund
```

### 6.1 Check
- `POST /api/v1/public/checks` `{ url, captchaToken }`: Turnstile verify, rate limit per IP and per domain, then
  `createPlatformAudit` with the niche the owner picks (or `other`) and the city from the audit/Business when known.
  Returns a request id + an unguessable `viewToken` (stored hashed).
- `GET /api/v1/public/checks/:viewToken`: status and the audit summary (the same deterministic fields a lot shows, plus
  the business's own site screenshots — it is their site). Polling while QUEUED/PROCESSING; a failed audit shows the
  failure, never a stand-in.

### 6.2 Confirm an address
- Allowed addresses: emails the audit extracted from the site (`contacts`), or any address whose domain equals the
  business domain (or a subdomain). Anything else → `400 OWNER_ADDRESS_NOT_ALLOWED`.
- `POST .../:viewToken/confirmations` `{ email }` → a single-use confirmation token (hashed, 24 h), rate limited per
  request and per address; a suppressed address is allowed only through this path.
- The confirmation email is rendered and recorded in a **platform outbox** with `deliveryMode: 'SIMULATED'`, visible on
  the admin page as "Simulated – not delivered". Nothing is sent.
- `POST /api/v1/public/confirm` `{ token }` marks the request CONFIRMED.

### 6.3 Owner preview (prototype)
- On confirmation, a platform job (`owner-preview`, no `tenantId`) runs the existing page generator
  (`MvpPageGenerator.generate` with the audit and desktop capture) and publishes the page to
  `revamp-demos/owner-previews/<requestId>/`. It is shown in the same sandboxed iframe rules as dashboard previews.
- Daily platform cap `OWNER_PREVIEW_DAILY_LIMIT`; at the cap the request waits with a clear message (no stand-in).
  A generation failure is shown as a failure with a retry that respects the cap.
- One preview per request; a new request for the same business within `OWNER_REQUEST_REPEAT_DAYS` reuses it.

### 6.4 Consent
- The consent text is a versioned constant (`OWNER_CONSENT_TEXT_V1`, five locales follow the dashboard's languages if
  cheap, English required). It names the platform, says exactly one studio will contact the owner at the confirmed
  address, that the studio is named in its first email, and how to withdraw. Marked draft pending REV-176.
- `POST .../:viewToken/consent` `{ accepted: true, textVersion }` stores `consent = { at, textVersion, text, email,
  source: 'public_check', ip hash }`, then in one transaction applies §5 (lift opt-out, conflict rules) and creates the
  lot via `createLot` with `origin: 'INBOUND'`, `priceCents = INBOUND_LOT_PRICE_CENTS`, `ownerRequestId`.

## 7. Market and rights

1. **Lot:** new fields `origin: 'PLATFORM' | 'INBOUND'` (default PLATFORM) and `ownerRequestId`. Inbound lots skip
   price decay (REV-242) and keep the fixed price; their band still comes from `priceFromAudit` (only the price is
   replaced). Listings show a "Verified owner request" marker and list inbound lots regardless of k (§5).
   `createLot` gains an optional `session` and an `inbound` option that allows a business in cooldown; an inbound lot
   is created **OPEN with `releaseAt`** at the first release slot (after `cooldownUntil` when in cooldown), so no admin
   step is needed. The city comes from the check form (the owner picks niche and city), so every request has one.
   INBOUND rights count toward `MAX_PURCHASED_RIGHTS_PER_STUDIO` like PURCHASE rights.
2. **Right:** `CONTACT_RIGHT_SOURCES` gains `INBOUND`; `completeLotPurchase` grants it for inbound lots. The buyer's
   lead carries `ownerRequestId`, and `completeLotPurchase` sets its `contactEmail` to the **confirmed address** (the
   right is for that address); the draft names the studio (already true since REV-223). Consent deletes the
   `SuppressedAddress` row of the confirmed address, so the grant's suppression check passes. If the buyer's existing
   lead for the business is `UNSUBSCRIBED` (an opt-out the consent lifted), a new edge `UNSUBSCRIBED → AUDITED` in
   `LEAD_TRANSITIONS` is used, only by the inbound grant (with its tests).
3. **Buyer's prototype:** the normal E3 path (generation queued after purchase) runs unchanged; the owner's preview is
   linked on the lead for reference. (Copying the owner preview into the buyer's MvpProject is left out: it couples
   two pipelines for little gain.)
4. **Consent while a lot is RESERVED:** the consent is stored as pending; `expireLotReservation`,
   `cancelLotReservation` and `completeLotPurchase` call one hook (`applyPendingOwnerConsent`) inside their own
   transactions: an unpaid end withdraws the platform lot and makes the inbound lot; a paid one links the consent to the
   buyer's right (as in §5). This is the only change to the E3 purchase functions besides the INBOUND source.

## 8. Withdrawal

- Link `.../withdraw/:withdrawToken` (in the confirmation email and on the request page), confirm screen, then
  `POST` → `recordBusinessOptOut` (existing: ends right, unsubscribes leads, closes open campaigns, withdraws live lots,
  suppresses the confirmed address) plus `consent.withdrawnAt`.
- **Pro-rata refund:** if the ended right came from a purchase (INBOUND or PURCHASE), refund
  `floor(price × unusedMs / totalMs)` in whole cents; zero → no refund. The existing refund path only does full
  refunds of a REFUNDING reservation, and a SUCCEEDED reservation is terminal, so the partial refund gets its own small
  record `RightRefund` (`rightId` unique, `reservationId`, `amountCents`, status `PENDING → CREATED → SUCCEEDED |
  FAILED`, own transition table). The opt-out writes it `PENDING` in its transaction; a worker job (like today's
  refunds) calls Stripe with `amount` and idempotency key `partial-refund-<rightId>`; the webhook's `refund.updated`
  is matched to it by refund id. Ledger types `PARTIAL_REFUND_CREATED` / `PARTIAL_REFUND_SUCCEEDED` /
  `PARTIAL_REFUND_FAILED` (unique per reservation). A failed refund stays visible (REV-241 tracks retries).
- "Queued emails cancelled" means what `recordBusinessOptOut` already does: open campaigns closed and leads
  unsubscribed; the email worker re-checks the right at send time (REV-226), so no BullMQ job is removed.
- Withdrawing twice is a no-op; withdrawal also works before any sale (the lot is simply withdrawn).
- The same pro-rata refund applies to any opt-out that ends a purchased right (the BA risk table already promises it).

## 9. Abuse limits (settings in `.env.example`)

`TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `PUBLIC_CHECK_RATE_LIMIT` / `_WINDOW_SECONDS` (per IP),
`PUBLIC_CHECK_DOMAIN_REPEAT_HOURS` (same domain reuses the request), `OWNER_CONFIRM_RATE_LIMIT` (per request and per
address), `OWNER_PREVIEW_DAILY_LIMIT`, `INBOUND_LOT_PRICE_CENTS`. All validated in the env schema with bounds.

## 10. Data

`OwnerRequest` (platform-owned, `@revamp/db`): `businessId`, `auditId`, `status` (`AUDITING | AUDITED |
CONFIRMATION_SENT | CONFIRMED | CONSENTED | WITHDRAWN | FAILED`, with its own transition table like lots),
`viewTokenHash`, `confirmation { emailHash, email, tokenHash, expiresAt, confirmedAt }`, `preview { status, storagePath,
error }`, `consent { at, textVersion, text, email, source, ipHash, liftedOptOutAt, withdrawnAt }`, `lotId`, `rightId`,
`requesterIpHash`, `expiresAt` (status `EXPIRED` added). Tokens are stored hashed only. Platform outbox: a small `PlatformEmail` collection (to, subject,
html, `deliveryMode: 'SIMULATED'`, `ownerRequestId`).

## 11. Proposed ticket split

| # | Ticket | Depends on |
|---|---|---|
| E4.1 | `OwnerRequest` model and transition table, public check API (URL, niche, city) with Turnstile and rate limits, audit result, expiry | — |
| E4.2 | Address confirmation: allowed addresses, tokens, platform outbox (simulated) and admin view | E4.1 |
| E4.3 | Owner preview job (platform-owned prototype) with daily cap | E4.2 |
| E4.4 | Consent: text v1, storage, opt-out and suppression lift, conflict rules and the reservation hook, inbound lot (`origin`, fixed price, no decay, skips k), `INBOUND` right, lead address and link | E4.3 |
| E4.5 | Withdrawal link and pro-rata partial refunds (`RightRefund`, worker, webhook, ledger), also for other opt-outs of purchased rights | E4.4 |
| E4.6 | Public pages in the dashboard (`/check`, request page, consent, withdrawal), market marker, five locales | E4.1–E4.5 (can start after E4.1) |

## 12. Left to the builder

Exact token formats and TTLs within the bounds above; how the niche is asked (select with "other"); polling interval;
the admin outbox layout; whether Turnstile renders invisible or managed.
