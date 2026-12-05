# REV-257 Owner Consent and Inbound Lot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A confirmed owner can give explicit consent to be contacted by one studio. Only then does the platform act. In the normal case it creates an `INBOUND` lot at a fixed price, which opens at the next release slot and is sold through the unchanged E3 flow. The buyer gets an `INBOUND` right for the confirmed address. If a studio already holds the business, the consent is linked to that studio's right instead. If the business is in cooldown, the lot opens after the cooldown. If a platform lot is live, it is replaced. If a platform lot is being paid for, the consent waits for that purchase to end.

**Architecture:** One `@revamp/db` function decides what a consent does: `placeOwnerConsent`. Two callers use it.
- `recordOwnerConsent`, the consent transaction behind `POST /public/checks/:viewToken/consent`.
- `applyPendingOwnerConsent`, a hook. It runs inside every `lot-purchase.ts` transaction that takes a lot out of `RESERVED`.

The consent text is a versioned constant in `@revamp/shared-types`. The server renders it with the confirmed address and stores the exact text. The lot's price, band and signals are computed by the API when the owner consents, and are stored on the consent, so the hook needs no price logic. Release slots stay in `@revamp/validation`. Each app passes a small `InboundPlacementSettings` object (`releaseAt`, `reopenLeadFrom`, `supersedable`) into the db functions, because `@revamp/db` must not depend on `@revamp/validation`.

**Tech Stack:** TypeScript, Express, Mongoose (`@revamp/db`), Zod (`@revamp/validation`), BullMQ, Stripe test double, Vitest (+ `mongodb-memory-server` replica set for the real-MongoDB tests), React/MUI (one chip).

**Spec:** `docs/superpowers/specs/2026-11-30-e4-inbound-owner-flow-design.md` §5, §6.4, §7, §10. Ticket: [REV-257](https://linear.app/revamp-proect/issue/REV-257). Epic REV-172, story US8.

## Global Constraints

- **HITL is unchanged.** Consent only creates or links records. No email is queued or sent. The buyer's operator still approves every email (`requiresContactRight('SCHEDULED')`, REV-226).
- **No money path of its own** (design anti-goal). An inbound lot is reserved, paid, re-checked and granted only through `reserveLot` → `markReservationPaid` → `verify-purchase` → `completeLotPurchase`. The only changes to the E3 functions are: the `INBOUND` source, the inbound lead fields, and one hook call where a lot leaves `RESERVED`.
- **A `/public` response never reveals holds, rights, lots, leads or studios.** The consent answer has the same keys and the same status code whether the consent made a lot, linked to a studio's right, waits on a reservation, or joined another inbound lot. A test compares the keys.
- **Tenant isolation (REV-209).** The API never imports `Lead`, `ContactRight`, `LotReservation` or another tenant-owned model as a value for this work. Any write to a studio's lead or right (the holder's or the buyer's) happens inside `@revamp/db`, like `recordBusinessOptOut`. `tenant-guard.spec.ts` stays green. The new public route goes into `route-auth.spec.ts` (public, never 401) and into `tenant-isolation.spec.ts` (`NO_TENANT_DATA`).
- **Every status write goes through its table, with an atomic `$in` filter.**
  - `OwnerRequest.status`: `ownerRequestStatusesInto('CONSENTED')`.
  - `Lot.status`: `lotStatusesInto(...)`.
  - `Lead.status`: the new edge, through `INBOUND_GRANT_REOPENABLE` (derived from `LEAD_TRANSITIONS`).
  - `@revamp/db` takes these sets from the caller.
- **Strict grounding.** The lot's band, need and signals come from `priceFromAudit` / `lotBandFromNeed` on the request's own COMPLETED audit. The price is the fixed `INBOUND_LOT_PRICE_CENTS`. There is no model call and no made-up band.
- **Personal data.**
  - The confirmed address is stored in plain text only where the studio needs it: `OwnerRequest.consent.email`, plus `Lead.contactEmail` / `Lead.ownerConsentEmail` of the one studio with the right.
  - Logs carry ids only, never the address or the IP.
  - The IP is stored only as an HMAC (`ipHashKey()`, the same key as `requesterIpHash`).
- **Errors.** Codes come only from `API_ERROR_CODES` (and blueprint §5). Routes throw `AppError`.
- **Schemas.** Mongoose schemas live only in `packages/db`. The apps only re-export them.
- **Gates before push:** `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run docs:check-dictionary`. Also run `npm run test:coverage`, because this ticket adds a lot of code.

## Rulings (decisions this plan makes; cost if wrong)

1. **The cooldown case: the lot is created `OPEN` with `releaseAt`, not as a DRAFT.** It opens at the first release slot at or after both `cooldownUntil` and `now + LOT_RELEASE_MIN_LEAD_MINUTES`. Design §5 says "DRAFT", but §7.1 and the ticket say "OPEN with `releaseAt`" and "no admin step". This plan follows the ticket. Cost if wrong: none in data. A DRAFT would need an admin step that nobody would take.

2. **Consent needs a `CONFIRMED` request, not a `READY` prototype.**
   - Why: production has no LLM key yet, so every prototype fails with `not_configured`. A prototype can also reach its retry limit. With a `READY` gate, no owner could ever consent in those cases.
   - Cost if wrong: one extra check (`preview.status === 'READY'`) in `consentToOwnerCheck`, plus its test. The expiry fix in ruling 3 stays harmless either way.

3. **The deferred question: a `CONSENTED` request never expires, in every part of the flow.**
   - The view is already fine. `findOwnerRequestByViewToken` returns `CONSENTED` past `expiresAt`, because `OWNER_REQUEST_EXPIRABLE` does not include it. A new test pins this (a `GET` 200 past `expiresAt`).
   - The prototype is the problem. `queueOwnerPreview`, `retryOwnerPreview`, `claimOwnerPreview`, `finishOwnerPreview` and `ownerPreviewRecoveryFilter` all filter on `expiresAt > now`. So the prototype of a consented request would stop getting made once the 30 days pass.
   - Fix: each of these takes a new required option, `expirable` (the callers pass `OWNER_REQUEST_EXPIRABLE`). The filter becomes `$or: [{ expiresAt: { $gt: now } }, { status: { $nin: expirable } }]`. Together with the existing `requestStatuses` filter (`CONFIRMED`, `CONSENTED`), this keeps expiry for `CONFIRMED` and drops it for `CONSENTED`.
   - `ownerPreviewsToDelete` already deletes only `EXPIRED` requests. So the prototype of a consented request is kept until REV-258 decides what happens on withdrawal.
   - Cost if wrong: if the user wanted a consented prototype frozen at its 30-day state, revert the `$or`. If nothing were done, a consented owner whose prototype was still queued or had failed after 30 days would see a prototype that never finishes, and could not retry.

4. **The consent is snapshotted.** At consent time the API computes `{ amountCents: INBOUND_LOT_PRICE_CENTS, currency, need, band, signals }` from the request's audit and stores it as `OwnerRequest.consent.lotPrice`. Both the immediate lot and a lot made later by the hook use this snapshot.
   - An audit with no price signal (no band) answers `409 OWNER_CONSENT_UNAVAILABLE` before anything is written. This is rare: an `AUDITED` request needs a COMPLETED audit, and that audit would have to have measured none of the four signals.
   - Cost if wrong: such an owner cannot consent. The alternative, a default band, would break strict grounding.

5. **One decision function (`placeOwnerConsent`), checked in this order.** The result is stored in `consent.placement`:
   1. The request is not `CONSENTED` (REV-258 withdrew it): do nothing.
   2. The business is opted out. This can only happen in the hook, after a new opt-out: `BLOCKED_OPTED_OUT`, no lot.
   3. A studio holds an active right (`contactHold.expiresAt > now`): `LINKED_TO_RIGHT`. The right and that studio's lead are linked, and no lot is made.
   4. A live lot with `origin: 'INBOUND'` exists (another request of the same business consented earlier): `JOINED_INBOUND_LOT`. `lotId` is set to that lot, and no second lot is made.
   5. A live platform lot is `RESERVED`: `PENDING_RESERVATION`. The hook finishes the placement later.
   6. A live platform lot is `DRAFT`/`OPEN`: it is withdrawn with an atomic filter on its id and status (`superseded_by_inbound`), then step 7 runs.
   7. Otherwise: `LOT_CREATED`. An inbound lot is created `OPEN` with `releaseAt` (after the cooldown when there is one), and `OwnerRequest.lotId` is set.
   - Cost if wrong: each branch is one `if` with its own test.

6. **The hook runs at every exit from `RESERVED`, not only the three the ticket names.** A lot also leaves `RESERVED` in two more places:
   - `markReservationInvalid`: the re-check withdraws the lot, or reopens it on `verification_failed`.
   - `markReservationPaid`: the amount-mismatch branch reopens the lot.
   - Without the hook in these two, a pending consent would hang forever. So the hook is one function (`applyPendingOwnerConsent`), called in five places: `endReservation` (expire and cancel), `completeLotPurchase` (both the grant and the refund transaction), `markReservationInvalid`, and the mismatch branch of `markReservationPaid`.
   - The hook re-runs `placeOwnerConsent`. A sale has just granted the buyer's right in the same session, so step 3 links the consent to that right. An unpaid end withdraws the reopened lot (step 6) and creates the inbound lot.
   - Cost if wrong: two extra call sites. Each is a no-op without a pending consent.

7. **The hook runs inside the purchase transaction.** This is the design's intent, and it is atomic.
   - Failure mode: if the hook throws, the money transaction aborts.
     - An expiry is retried by the existing sweep.
     - A cancel answers 500, and the studio retries.
     - `completeLotPurchase` throws, BullMQ retries it, and the last attempt refunds the buyer (`verification_failed`).
   - Mitigation: `placeOwnerConsent` never throws for a known state. A real-MongoDB test runs the hook in every branch.
   - Cost if wrong: a bug in the hook could turn a sale into a refund. The money stays safe either way.

8. **A live `INBOUND` lot blocks Add lead and the discovery import.** They are refused with `ContactRightRefusedError('held')` and no date (`409 CONTACT_RIGHT_HELD` without `details.expiresAt`), instead of withdrawing the lot.
   - Today the user's ruling is "Add lead wins over a lot". If that applied here, any studio could take a consented business for free, and the owner's consent would be lost. That would also be the "head start" the design forbids.
   - A platform lot keeps the old ruling.
   - This is an **open question** (Q2). Cost if wrong: one condition in `addLeadToBusiness` and one test.

9. **Linking to the holder's right does not overwrite `Lead.contactEmail`.** The holder's lead gets `ownerRequestId`, `ownerConsentedAt` and `ownerConsentEmail`. The dashboard shows an "Owner consented" chip with the address in its tooltip. The holder's right gets `ownerRequestId`.
   - Overwriting the address could break a campaign that is already approved or sent. The operator chooses the address.
   - For the buyer of an inbound lot, `contactEmail` is set to the confirmed address, as the ticket says. That right exists for that address.
   - Cost if wrong: one `$set` in the link step.

10. **The new lead edge `UNSUBSCRIBED → AUDITED` is used only by the inbound grant.**
    - `INBOUND_GRANT_REOPENABLE` (`@revamp/validation`) is `leadStatusesInto('AUDITED')` filtered to `UNSUBSCRIBED`. It travels inside `InboundPlacementSettings.reopenLeadFrom`.
    - A guard test fails when any other source file calls `leadStatusesInto('AUDITED')` or `canTransition(…, 'AUDITED')`. Today no code does. Without the guard, the new edge would quietly let a future "back to AUDITED" writer revive unsubscribed leads.
    - The reopened lead loses its `unsubscribed` tag and its `outreachError`.

11. **`INBOUND` rights count toward `MAX_PURCHASED_RIGHTS_PER_STUDIO`.** A new constant, `PURCHASED_RIGHT_SOURCES = ['PURCHASE', 'INBOUND']` (`@revamp/shared-types`), replaces the literal `'PURCHASE'` in `reserveLot`'s count.

12. **Listing.**
    - k counts only platform lots: `$sum` of a `$cond` on `$ifNull: ['$origin', 'PLATFORM']`. Lots made before this ticket have no `origin`, so no migration is needed.
    - An inbound lot passes the group filter whatever its group size.
    - `MaskedLotRow` and `IMaskedLot` gain `verifiedOwnerRequest: boolean`. It cannot identify a business: it only says that the owner asked for contact, and the owner agreed to be listed.
    - The market chip "Verified owner request" is UI from design E4.6, so it stays in **REV-259**. This ticket ships the DTO field.

13. **Price decay is skipped.** `currentPriceOfLot` returns `priceCents` for `origin: 'INBOUND'`. `reserveLot`'s `priceOf` now receives `origin`.
    - `INBOUND_LOT_PRICE_CENTS`: an API setting, default `14900`, at least `LOT_PRICE_STEP_CENTS` and at most 1 000 000. It must be a multiple of `LOT_PRICE_STEP_CENTS`, or startup fails. This keeps the listing's rounding rule true.
    - Open question Q3 covers the amount.

14. **The consent text is English only, version `v1`, a draft pending REV-176.** `OWNER_CONSENT_TEXT_V1` has an `{email}` placeholder. The server renders it with the confirmed address (`renderOwnerConsentText`) and stores the exact rendered text. The view returns that same rendered text as `consentOffer.text`, so the page shows exactly what will be stored.
    - Translations into the other four languages wait for legal wording (REV-176). Translating draft legal text now would mean doing it twice.

15. **The consent endpoint is idempotent and answers 200 with the view.**
    - A repeat on a `CONSENTED` request answers the same 200 and writes nothing. Two racing consents of one request: the status compare-and-set has one winner, and the loser reads `CONSENTED` and answers 200.
    - A request in another status answers `409 OWNER_CONSENT_NOT_ALLOWED` with `details.status`. The owner already sees that status, so it reveals nothing new.
    - An outdated `textVersion` answers `409 OWNER_CONSENT_TEXT_OUTDATED` with `details.textVersion`, the current version.
    - An expired request answers the existing `404 OWNER_REQUEST_NOT_FOUND`.
    - The route uses the per-IP limiter of the check and no captcha: the view token is the credential.

16. **No worker job, no new queue.** An inbound lot is `OPEN` with a future `releaseAt`. The listing and `reserveLot` already wait for `releaseAt <= now`.

17. **Opt-out after consent.**
    - `recordBusinessOptOut` is unchanged. It still withdraws every live lot, inbound included (`opted_out`), and it leaves the request `CONSENTED`.
    - A consent that is still pending finds the business opted out when the hook runs, and ends as `BLOCKED_OPTED_OUT`.
    - Marking the consent as withdrawn is **REV-258**.

## Atomicity and races (what serializes what)

The consent transaction always writes the `Business` document (`$set updatedAt`, and `$unset optedOutAt` when needed). So do `grantContactRight` (Add lead, purchase), `createLot`, `reserveLot` and `recordBusinessOptOut`. Two concurrent transactions that both write it hit a write conflict. Mongoose's `connection.transaction()` retries the loser, and the retry reads the winner's result.

| Race | Result |
|---|---|
| Two consents, same request | The `OwnerRequest` compare-and-set (`status: CONFIRMED`, `consent: { $exists: false }`) has one winner. The loser writes nothing and answers 200 with the view. |
| Two consents, two requests of one business | They serialize on the business. The first is `LOT_CREATED`, the second `JOINED_INBOUND_LOT`. The unique live-lot index is the second guard. |
| Consent vs. `reserveLot` | They serialize on the business and the lot. If reserve wins, the consent sees `RESERVED` and is `PENDING_RESERVATION`. If consent wins, reserve finds no `OPEN` lot and answers `409 LOT_NOT_AVAILABLE`. |
| Consent while a lot is `RESERVED`, then the payment succeeds | `markReservationPaid` → PAID. `completeLotPurchase` makes the lot SOLD, grants the `PURCHASE` right, then the hook links the consent to it (`LINKED_TO_RIGHT`). One transaction. |
| Consent while `RESERVED`, then expiry, cancel, mismatch or `verification_failed` | The lot goes back to OPEN, then in the same transaction the hook withdraws it (`superseded_by_inbound`) and creates the inbound lot. |
| Consent while `RESERVED`, then `invalid_business` or a refused grant | The lot is WITHDRAWN, and the hook creates the inbound lot. A closed or redesigned site is caught again by the inbound purchase's own re-check, which refunds. |
| Consent vs. Add lead | If Add lead wins, the consent sees the active hold and links to it. If consent wins, Add lead sees the live inbound lot and is refused as held (ruling 8). |
| Consent vs. an unsubscribe click (`recordBusinessOptOut`) | If the opt-out comes first, the consent lifts it (the newer, explicit act). If the consent comes first, the opt-out wins: it re-sets `optedOutAt`, suppresses the address and withdraws the inbound lot. |
| Consent vs. withdrawal (REV-258) | Withdrawal will compare-and-set `CONSENTED → WITHDRAWN`, which can only happen after the consent committed. The hook filters on `status: 'CONSENTED'`, so a withdrawn pending consent is never placed. |
| Inbound lot bought twice at once | Unchanged E3 guarantees: the lot `OPEN → RESERVED` compare-and-set, the unique PENDING index, and `PAID → SUCCEEDED`. A five-way real-MongoDB test proves the grant happens exactly once. |

## Open questions (built as ruled above unless the user says otherwise)

1. **Q1. Should consent require a `READY` prototype (ruling 2)?** Production has no LLM key, so with the gate, no owner could consent there.
2. **Q2. Should a live inbound lot refuse Add lead (ruling 8)?** The alternative is to keep "Add lead wins", where the consent is linked to the new right.
3. **Q3. What should `INBOUND_LOT_PRICE_CENTS` default to?** This plan uses 14900, above the platform cap of 9900, because the lead is verified.
4. **Q4. Should the consent text be translated now (ruling 14)?** This plan leaves it English only until REV-176.
5. **Q5. How long should the confirmed address be kept on a consent that never sold?** For example, the inbound lot was withdrawn by an admin. Retention is REV-258/REV-176 work. This ticket keeps it.

## Hooks left for later tickets

- **REV-258 (withdrawal):**
  - `consent.withdrawnAt` (the field exists here, never set).
  - Withdrawal must compare-and-set `CONSENTED → WITHDRAWN`, then call `recordBusinessOptOut` (which withdraws the inbound lot).
  - `completeLotPurchase` refuses an inbound grant when the request is not `CONSENTED` (reason `opted_out`), so a withdrawal between payment and grant refunds the buyer.
  - `OwnerRequest.lotId` and `rightId` let the withdrawal find the right to end and refund.
- **REV-259 (public pages):**
  - The view's `consentOffer { textVersion, text }`, `canConsent` and `consent { at, textVersion, email }`.
  - The `verifiedOwnerRequest` listing flag.
  - The market chip.

## File Structure

| File | Change |
|---|---|
| `packages/shared-types/src/index.ts` | `CONTACT_RIGHT_SOURCES` + `INBOUND`. `PURCHASED_RIGHT_SOURCES`. `LOT_ORIGINS`. `LOT_WITHDRAW_REASONS` + `superseded_by_inbound`. `OWNER_CONSENT_*` constants, text and renderer. `OWNER_CONSENT_PLACEMENTS`. `ILot.origin`, `ownerRequestId`. `IMaskedLot.verifiedOwnerRequest`. `ILead.ownerRequestId`, `ownerConsentedAt`, `ownerConsentEmail`. `IOwnerCheckView.consentOffer`, `canConsent`, `consent`. 3 error codes. |
| `packages/validation/src/lead-status.ts` | Edge `UNSUBSCRIBED: ['AUDITED']`. `INBOUND_GRANT_REOPENABLE`. |
| `packages/validation/src/owner-request.ts` | `OwnerConsentSchema`. `OWNER_CONSENTABLE` (= `ownerRequestStatusesInto('CONSENTED')`). |
| `packages/validation/src/lot-release.ts` | `inboundReleaseAt`, `inboundPlacementSettings`. |
| `packages/validation/src/index.ts` (MaskedLotSchema) | `verifiedOwnerRequest: z.boolean()`. |
| `packages/validation/src/inbound-price.ts` (new) | `inboundLotPriceFromEnv`. |
| `packages/db/src/models/Lot.model.ts` | `origin` (default `PLATFORM`), `ownerRequestId` (required when INBOUND). |
| `packages/db/src/models/OwnerRequest.model.ts` | `consent` subdocument, `lotId`, `rightId`, index. |
| `packages/db/src/models/ContactRight.model.ts` | `ownerRequestId`. |
| `packages/db/src/models/Lead.model.ts` | `ownerRequestId`, `ownerConsentedAt`, `ownerConsentEmail`. |
| `packages/db/src/owner-consent.ts` (new) | `InboundPlacementSettings`, `placeOwnerConsent`, `recordOwnerConsent`, `applyPendingOwnerConsent`. |
| `packages/db/src/lots.ts` | `createLot` options `session`, `inbound`. `listMaskedLots` k rules and the flag. |
| `packages/db/src/lot-purchase.ts` | Hook calls. `INBOUND` grant. Purchased-rights count. New signatures. |
| `packages/db/src/add-lead-to-business.ts` | A live inbound lot → held. |
| `packages/db/src/owner-previews.ts` | The `expirable` option (ruling 3). |
| `packages/db/src/index.ts` | Exports. |
| `packages/db/src/__tests__/real-mongo.spec.ts` | New `describe` blocks (named below). |
| `apps/api/src/config/env.ts` | `INBOUND_LOT_PRICE_CENTS`, `inboundPlacement`. |
| `apps/api/src/services/owner-consent.service.ts` (new) | `consentToOwnerCheck`. |
| `apps/api/src/services/owner-check.service.ts` | View fields. |
| `apps/api/src/routes/public.routes.ts` | `POST /checks/:viewToken/consent`. |
| `apps/api/src/services/lot.service.ts` | Decay skip, the listing flag, admin `origin`. |
| `apps/api/src/services/payments/purchase.service.ts` | Pass `inboundPlacement`. |
| `apps/api/src/services/owner-preview.service.ts` | Pass `expirable`. |
| `apps/api/src/services/lead.service.ts` | Refusal without a date. |
| `apps/workers/src/config/env.ts` | `inboundPlacement`. |
| `apps/workers/src/workers/lot-reservation.worker.ts` | Pass `inboundPlacement`. |
| `apps/workers/src/workers/owner-preview.worker.ts` | Pass `expirable`. |
| `apps/dashboard/src/components/OwnerConsentChip.tsx` (new), `leadReview/LeadReview.tsx`, `i18n/locales/*.ts` | The "Owner consented" chip. |
| `.env.example`, `.env.production.example`, `README.md`, `apps/api/AGENTS.md`, `packages/db/AGENTS.md`, `apps/workers/AGENTS.md`, `apps/dashboard/AGENTS.md`, `../Revamp-docs/*` | Docs (Task 10). |

---

### Task 1: Shared types

**Files:** `packages/shared-types/src/index.ts`, `packages/shared-types/__tests__/*.spec.ts` (whichever spec holds the constants; else a new `owner-consent.spec.ts`).

- [ ] **Step 1: Write the failing tests.** File: `packages/shared-types/__tests__/owner-consent.spec.ts`.
  - `it('the consent text v1 names the platform, one studio, the first email and how to withdraw')`: `OWNER_CONSENT_TEXT_V1` contains `Revamp`, `one studio`, `{email}`, `name in its first email`, `withdraw`.
  - `it('the consent text v1 is marked as a draft pending REV-176')`: `OWNER_CONSENT_TEXTS.v1.draft === true` and `OWNER_CONSENT_TEXTS.v1.pendingTicket === 'REV-176'`.
  - `it('renderOwnerConsentText puts the confirmed address in and leaves no placeholder')`.
  - `it('PURCHASED_RIGHT_SOURCES are PURCHASE and INBOUND, both in CONTACT_RIGHT_SOURCES')`.
  - `it('superseded_by_inbound is a lot withdraw reason')`.
  - `it('the three consent error codes are API error codes')`: `OWNER_CONSENT_NOT_ALLOWED`, `OWNER_CONSENT_TEXT_OUTDATED`, `OWNER_CONSENT_UNAVAILABLE`.
  - Run `npx vitest run packages/shared-types` from the repo root. Expect it to fail: the exports are missing.
- [ ] **Step 2: Implement.** Add these exports:
  ```ts
  export const CONTACT_RIGHT_SOURCES = ['ADD_LEAD', 'PURCHASE', 'MIGRATION', 'INBOUND'] as const;
  /** Rights a studio paid for; they count toward MAX_PURCHASED_RIGHTS_PER_STUDIO (REV-257) */
  export const PURCHASED_RIGHT_SOURCES = ['PURCHASE', 'INBOUND'] as const satisfies readonly ContactRightSource[];
  export const LOT_ORIGINS = ['PLATFORM', 'INBOUND'] as const;
  export type LotOrigin = (typeof LOT_ORIGINS)[number];
  // LOT_WITHDRAW_REASONS gains 'superseded_by_inbound'
  export const OWNER_CONSENT_TEXT_VERSIONS = ['v1'] as const;
  export type OwnerConsentTextVersion = (typeof OWNER_CONSENT_TEXT_VERSIONS)[number];
  export const OWNER_CONSENT_TEXT_VERSION: OwnerConsentTextVersion = 'v1';
  /** DRAFT pending REV-176 (privacy notice and DPA): not legal wording yet */
  export const OWNER_CONSENT_TEXT_V1 =
    'I speak for this business and I ask Revamp to pass my request to one web design studio. ' +
    'Exactly one studio will be able to contact me, only at {email}, about a new website. ' +
    'The studio will give its name in its first email. ' +
    'I can withdraw this consent at any time with the withdrawal link on my request page; after that no studio will contact me through Revamp.';
  export const OWNER_CONSENT_TEXTS: Readonly<Record<OwnerConsentTextVersion, { text: string; draft: boolean; pendingTicket?: string }>> = {
    v1: { text: OWNER_CONSENT_TEXT_V1, draft: true, pendingTicket: 'REV-176' },
  };
  export const renderOwnerConsentText = (version: OwnerConsentTextVersion, email: string): string =>
    OWNER_CONSENT_TEXTS[version].text.replace('{email}', email);
  export const OWNER_CONSENT_SOURCES = ['public_check'] as const;
  export const OWNER_CONSENT_PLACEMENTS = ['LOT_CREATED', 'LINKED_TO_RIGHT', 'PENDING_RESERVATION', 'JOINED_INBOUND_LOT', 'BLOCKED_OPTED_OUT'] as const;
  export type OwnerConsentPlacement = (typeof OWNER_CONSENT_PLACEMENTS)[number];
  ```
  Then:
  - Add `origin?: LotOrigin` and `ownerRequestId?: string` to `ILot`.
  - Add `verifiedOwnerRequest: boolean` to `IMaskedLot`.
  - Add `ownerRequestId?`, `ownerConsentedAt?: string | Date` and `ownerConsentEmail?` to `ILead`.
  - `IOwnerCheckView` gains:
    - `consentOffer?: { textVersion: OwnerConsentTextVersion; text: string }`: only while `CONFIRMED`; the text is rendered with the confirmed address.
    - `canConsent?: boolean`.
    - `consent?: { at: string; textVersion: string; email: string }`: `CONSENTED` and `WITHDRAWN`.
    - Never a placement, lot or right.
  - Add the 3 codes to `API_ERROR_CODES`, next to `OWNER_PREVIEW_RETRY_LIMIT`.
- [ ] **Step 3:** Run the tests again. Expect them to pass. Then `npm run build:packages`.
- [ ] **Step 4:** Commit `feat(REV-257): consent text v1, INBOUND source and lot origin in shared types`.

### Task 2: Validation (lead edge, consent schema, release helper, listing schema, price setting)

**Files:** `packages/validation/src/lead-status.ts`, `owner-request.ts`, `lot-release.ts`, the `MaskedLotSchema` file, new `inbound-price.ts`, `index.ts`. Tests in `packages/validation/__tests__/`.

- [ ] **Step 1: Write the failing tests.**
  - `lead-status.spec.ts`:
    - Change `'reaches every status from QUEUED, and UNSUBSCRIBED is final'` to `'…, and UNSUBSCRIBED only returns to AUDITED (REV-257)'`. Expect `LEAD_TRANSITIONS.UNSUBSCRIBED` to equal `['AUDITED']`.
    - New `it('INBOUND_GRANT_REOPENABLE is exactly UNSUBSCRIBED')`.
    - New `it('leadStatusesInto(AUDITED) now includes UNSUBSCRIBED')`. This documents why the guard below exists.
  - New `packages/validation/__tests__/inbound-edge-guard.spec.ts`:
    - `it('no source file outside lead-status.ts asks for the statuses into AUDITED')`. It walks `apps/*/src/**/*.ts(x)` and `packages/*/src/**/*.ts`, skipping `__tests__`, `dist` and `node_modules`. It fails on `/leadStatusesInto\(\s*['"]AUDITED['"]/` and `/canTransition\([^)]*['"]AUDITED['"]\s*\)/`.
  - `owner-request.spec.ts`:
    - `it('OwnerConsentSchema accepts { accepted: true, textVersion: "v1" }')`.
    - `it('OwnerConsentSchema refuses accepted false, a missing version, an unknown version and extra keys')`.
    - `it('OWNER_CONSENTABLE is CONFIRMED only')`.
    - `it('CONSENTED is not expirable and moves only to WITHDRAWN')`.
  - `lot-release.spec.ts`:
    - `it('inboundReleaseAt is the next slot at least minLead after now')`.
    - `it('inboundReleaseAt in cooldown is the first slot at or after cooldownUntil')`.
    - `it('inboundReleaseAt keeps the lead time when cooldownUntil is within it')`.
    - `it('inboundPlacementSettings carries reopenLeadFrom = INBOUND_GRANT_REOPENABLE and supersedable = LOT_CLAIMABLE_BY_STUDIO')`.
  - `masked-lot.spec.ts` (or the existing listing schema spec):
    - `it('MaskedLotSchema requires verifiedOwnerRequest and still refuses unknown keys')`.
  - `inbound-price.spec.ts`:
    - `it('INBOUND_LOT_PRICE_CENTS defaults to 14900')`.
    - `it('refuses a value that is not a multiple of the price step')`.
    - `it('refuses below one step and above 1 000 000')`.
    - `it('an empty string counts as unset')`.
- [ ] **Step 2: Implement.**
  - `LEAD_TRANSITIONS.UNSUBSCRIBED = ['AUDITED']`. Add the comment: "the inbound grant only (REV-257): an owner's verified consent lifted the opt-out".
  - `export const INBOUND_GRANT_REOPENABLE: readonly LeadStatus[] = leadStatusesInto('AUDITED').filter((s) => s === 'UNSUBSCRIBED');`. The guard test allows this one call, because it lives in `lead-status.ts`.
  - `OwnerConsentSchema = z.object({ accepted: z.literal(true), textVersion: z.enum(OWNER_CONSENT_TEXT_VERSIONS) }).strict()`.
  - `export const OWNER_CONSENTABLE = ownerRequestStatusesInto('CONSENTED');`
  - In `lot-release.ts`:
    ```ts
    export function inboundReleaseAt(i: { now: Date; notBefore?: Date; hoursUtc: readonly number[]; minLeadMinutes: number }): Date {
      const earliest = Math.max(i.now.getTime() + i.minLeadMinutes * 60_000, i.notBefore?.getTime() ?? 0);
      return nextReleaseTimes({ now: new Date(earliest), hoursUtc: i.hoursUtc, count: 1, minLeadMinutes: 0 })[0]!;
    }
    export function inboundPlacementSettings(s: { hoursUtc: readonly number[]; minLeadMinutes: number }) {
      return {
        releaseAt: (now: Date, notBefore?: Date) => inboundReleaseAt({ now, notBefore, ...s }),
        reopenLeadFrom: INBOUND_GRANT_REOPENABLE,
        supersedable: LOT_CLAIMABLE_BY_STUDIO,
      };
    }
    ```
    `nextReleaseTimes` with an empty hour list returns `[]`. `scanSettingsFromEnv` already refuses an empty list, so the `!` is safe. Add a comment saying so.
  - `inboundLotPriceFromEnv(env, stepCents)` in `inbound-price.ts`.
- [ ] **Step 3:** Run `npx vitest run packages/validation`. Expect it to pass. Then `npm run build:packages`.
- [ ] **Step 4:** Commit `feat(REV-257): UNSUBSCRIBED to AUDITED edge for the inbound grant, consent schema and inbound release slot`.

### Task 3: db models and the data dictionary

**Files:** `packages/db/src/models/{Lot,OwnerRequest,ContactRight,Lead}.model.ts`. The models are re-exported unchanged by `apps/*/src/models`.

- [ ] **Step 1: Write the failing tests.** File: `packages/db/src/__tests__/real-mongo.spec.ts`, new `describe('owner consent models (REV-257)')`.
  - `it('a lot defaults to origin PLATFORM')`.
  - `it('an INBOUND lot without ownerRequestId fails validation')`.
  - `it('OwnerRequest.consent keeps at, text, textVersion, email, source, ipHash, liftedOptOutAt, lotPrice and placement')`.
  - `it('consent.ipHash must be 64 hex characters and consent.source public_check')`.
  - `it('ContactRight accepts source INBOUND and an ownerRequestId')`.
  - `it('Lead keeps ownerRequestId, ownerConsentedAt and ownerConsentEmail')`. Mongoose strict mode drops undeclared fields (see memory "new fields need the db schema"), so this test proves the fields are declared.
  - `data-dictionary.spec.ts` fails until the dictionary has the new rows (Task 10, step 3).
- [ ] **Step 2: Implement.**
  - `Lot`: `origin: { type: String, enum: LOT_ORIGINS, default: 'PLATFORM' }` and `ownerRequestId: { type: ObjectId, ref: 'OwnerRequest', required: function () { return this.origin === 'INBOUND'; } }`.
  - `OwnerRequest.consent`: a `ConsentSchema` (`_id: false`) with these fields:
    - `at` (required)
    - `textVersion` (enum, required)
    - `text` (required, maxlength 2000)
    - `email` (required, lowercase, maxlength 254)
    - `source` (enum `OWNER_CONSENT_SOURCES`, required)
    - `ipHash` (required, `/^[a-f0-9]{64}$/`)
    - `liftedOptOutAt?`
    - `lotPrice` (required: `amountCents`, `currency`, `need`, `band` (enum), `signals` (the `PriceSignalSchema` shape))
    - `placement` (enum `OWNER_CONSENT_PLACEMENTS`, required)
    - `placedAt?`
    - `withdrawnAt?`: REV-258 sets it; declared now so the dictionary is complete.
  - `OwnerRequest` also gains top-level `lotId?` and `rightId?`, and the index `{ businessId: 1, status: 1, 'consent.placement': 1 }`, used by the hook's lookup.
  - `ContactRight`: `ownerRequestId?`.
  - `Lead`: `ownerRequestId?`, `ownerConsentedAt?`, `ownerConsentEmail?` (lowercase, maxlength 254).
- [ ] **Step 3:** Run `npx vitest run packages/db -t "owner consent models"`. Expect it to pass.
- [ ] **Step 4:** Commit `feat(REV-257): consent, lot origin and owner links in the db models`.

### Task 4: A consented request never expires for its prototype (ruling 3)

**Files:** `packages/db/src/owner-previews.ts`, `apps/api/src/services/owner-preview.service.ts`, `apps/workers/src/workers/owner-preview.worker.ts`, and their tests.

- [ ] **Step 1: Write the failing tests.** File: `real-mongo.spec.ts`, `describe('owner previews (REV-256)')` → new `describe('a CONSENTED request past expiresAt (REV-257)')`.
  - `it('claimOwnerPreview claims a QUEUED preview of a CONSENTED request past expiresAt')`.
  - `it('finishOwnerPreview finishes it')`.
  - `it('retryOwnerPreview retries its FAILED preview')`.
  - `it('ownerPreviewRecoveryFilter includes it')`.
  - `it('a CONFIRMED request past expiresAt is still refused by all four')`. This is the regression for REV-256.
  - API, `public.routes.spec.ts`: `it('GET /public/checks/:viewToken answers 200 for a CONSENTED request past expiresAt and does not mark it EXPIRED')`.
- [ ] **Step 2: Implement.**
  - Add `expirable: readonly OwnerRequestStatus[]` (required) to the options of `queueOwnerPreview`, `retryOwnerPreview`, `claimOwnerPreview`, `finishOwnerPreview` and `ownerPreviewRecoveryFilter`.
  - Replace `expiresAt: { $gt: now }` with `$or: [{ expiresAt: { $gt: now } }, { status: { $nin: [...opts.expirable] } }]`.
  - The callers pass `OWNER_REQUEST_EXPIRABLE`: the API's `startOwnerPreview` and `retryOwnerPreviewByToken`, and the worker's claim, finish and recovery.
  - `findReusableOwnerPreview` is unchanged. Reuse still needs an unexpired source, which is conservative.
- [ ] **Step 3:** Run the db, API and worker preview tests (`-t "owner previews"`, `owner-preview`). Expect them to pass.
- [ ] **Step 4:** Commit `fix(REV-257): a consented owner request keeps its prototype past expiresAt`.

### Task 5: `createLot` inbound option and `placeOwnerConsent` / `recordOwnerConsent`

**Files:** `packages/db/src/lots.ts`, new `packages/db/src/owner-consent.ts`, `packages/db/src/index.ts`.

- [ ] **Step 1: Write the failing tests.** File: `real-mongo.spec.ts`, new `describe('owner consent (REV-257)')`. A fixture builds:
  - a business with a city,
  - a COMPLETED audit,
  - a `CONFIRMED` request with `confirmation.email = 'owner@shop.example'`,
  - `settings = { releaseAt: (now, nb) => inboundReleaseAt({ now, notBefore: nb, hoursUtc: [9, 17], minLeadMinutes: 60 }), reopenLeadFrom: ['UNSUBSCRIBED'] }`.

  `describe('recordOwnerConsent')`:
  - `it('stores the time, the exact text and version, the confirmed address, the source and the IP hash')`.
  - `it('moves CONFIRMED to CONSENTED once; a second call writes nothing and reports recorded: false')`.
  - `it('two concurrent consents of one request: exactly one records')`. Use `Promise.all` of 5. Expect 1 `recorded: true`, 1 lot, and 1 consent.
  - `it('refuses a request past expiresAt, an unconfirmed one and one in another status, writing nothing')`.
  - `it('lifts Business.optedOutAt and records it as liftedOptOutAt')`.
  - `it('without an earlier opt-out liftedOptOutAt is absent')`.
  - `it('deletes the SuppressedAddress row of the confirmed address only')`. A second suppressed address of the same business stays.
  - `it('without consent no lot is ever created')`. A `CONFIRMED` request with a READY preview: `Lot.countDocuments({ origin: 'INBOUND' }) === 0`. Also: `createLot` with `inbound` refuses an `ownerRequestId` whose request is not `CONSENTED` in the session.

  `describe('placement')`:
  - `it('no conflict: an OPEN INBOUND lot at the next slot, fixed price, the audit band, ownerRequestId, lotId on the request (LOT_CREATED)')`.
  - `it('a studio holds an active right: no lot; consent linked to the right; the holder lead gets ownerRequestId, ownerConsentedAt, ownerConsentEmail; its contactEmail is unchanged (LINKED_TO_RIGHT)')`.
  - `it('in cooldown: the lot opens at the first slot at or after cooldownUntil')`.
  - `it('an opted-out business whose right ended: the consent lifts the opt-out and the lot waits for the cooldown')`. This one combines the two cases.
  - `it('a live DRAFT platform lot is withdrawn as superseded_by_inbound and replaced')`.
  - `it('a live OPEN platform lot is withdrawn as superseded_by_inbound and replaced')`.
  - `it('a RESERVED platform lot is left alone and the consent is PENDING_RESERVATION')`.
  - `it('a second request of the same business joins the live inbound lot (JOINED_INBOUND_LOT), no second lot')`.
  - `it('two requests of one business consenting at once: one LOT_CREATED, one JOINED_INBOUND_LOT')`.
  - `it('consent racing reserveLot of the OPEN platform lot: either the reservation fails or the consent is pending, never both a reservation and an inbound lot')`. Run the race 10 times. Each time, assert the invariant: at most one live lot, and `PENDING_RESERVATION` ⇔ a `RESERVED` lot exists.
  - `it('consent racing grantContactRight (Add lead): either linked or Add lead refused held')`.

  `describe('createLot inbound option')`:
  - `it('creates OPEN with releaseAt inside the caller session; an aborted session leaves no lot')`.
  - `it('allows a business in cooldown only with releaseAt >= cooldownUntil')`. Otherwise it throws `LotError('LOT_NOT_ELIGIBLE')`.
  - `it('still refuses an opted-out business, an active hold and a second live lot')`.
- [ ] **Step 2: Implement `createLot`.** It gains these options:
  ```ts
  session?: ClientSession;
  inbound?: { ownerRequestId: Types.ObjectId; releaseAt: Date };
  ```
  - With `session`, run in it. Without one, keep its own transaction.
  - The eligibility filter for `inbound`:
    ```
    optedOutAt absent
    city present
    $or: [no hold, hold null, 'contactHold.expiresAt' <= now]
    ```
    Then check in code: `releaseAt >= hold.cooldownUntil` when there is a hold.
  - Create the lot with `status: 'OPEN'`, `origin: 'INBOUND'`, `ownerRequestId`, `releaseAt`, `live: true`.
- [ ] **Step 3: Implement `owner-consent.ts`.**
  ```ts
  export interface InboundPlacementSettings {
    /** First release slot for an inbound lot made at `now`, not before `notBefore` (the cooldown's end) */
    releaseAt(now: Date, notBefore?: Date): Date;
    /** `INBOUND_GRANT_REOPENABLE`: the lead statuses the inbound grant may move to AUDITED */
    reopenLeadFrom: readonly LeadStatus[];
    /** `LOT_CLAIMABLE_BY_STUDIO` (DRAFT, OPEN): the platform-lot statuses an inbound consent replaces */
    supersedable: readonly LotStatus[];
  }
  /** Decides and writes what a CONSENTED request does, inside the caller's session (ruling 5). Never throws for a known state. */
  export async function placeOwnerConsent(requestId, { session, now, settings }): Promise<OwnerConsentPlacement | null>
  export async function recordOwnerConsent(input: {
    requestId; into: readonly OwnerRequestStatus[]; textVersion; text; ipHash; lotPrice: LotPriceInput;
    settings: InboundPlacementSettings; now?: Date;
  }): Promise<{ recorded: true; request: IOwnerRequestDocument } | { recorded: false; request: IOwnerRequestDocument | null }>
  /** The RESERVED-exit hook: places every PENDING_RESERVATION consent of the business, inside the caller's transaction */
  export async function applyPendingOwnerConsent(businessId, { session, now, settings }): Promise<number>
  ```
  Steps inside `recordOwnerConsent`, in one `mongoose.connection.transaction`:
  1. `OwnerRequest.findOneAndUpdate` with the filter `{ _id, status: { $in: into }, expiresAt: { $gt: now }, 'confirmation.confirmedAt': { $exists: true }, consent: { $exists: false } }`. It sets `status: 'CONSENTED'` and `consent: { at, textVersion, text, email: <confirmation.email read in-session>, source: 'public_check', ipHash, lotPrice, placement: 'PENDING_RESERVATION' }`. The placement is temporary and is overwritten in step 4.
     - Read the request in-session first, so `email` comes from the stored confirmation, never from the caller.
     - If nothing matched, write nothing and return `{ recorded: false, request: current }`.
  2. `Business.findOneAndUpdate({ _id }, { $set: { updatedAt: now }, $unset: { optedOutAt: '' } }, { new: false, timestamps: false })`.
     - When the old document had `optedOutAt`, write `consent.liftedOptOutAt = old.optedOutAt`.
     - This write always happens, so concurrent registry writers serialize on the business.
  3. `SuppressedAddress.deleteOne({ hash: hashAddress(email) })`.
  4. `placeOwnerConsent(...)`.

  Steps inside `placeOwnerConsent` (ruling 5):
  - Read the request (`status: 'CONSENTED'`), the business and the live lot, all in-session.
  - **Link** (`LINKED_TO_RIGHT`):
    - `ContactRight.updateOne({ _id: hold.rightId }, { $set: { ownerRequestId } })`.
    - `Lead.updateOne({ _id: right.leadId }, { $set: { ownerRequestId, ownerConsentedAt: now, ownerConsentEmail: email } })`.
    - Set `rightId` on the request.
  - **Withdraw**: `Lot.updateOne({ _id, status: { $in: settings.supersedable }, origin: { $ne: 'INBOUND' } }, { $set: { status: 'WITHDRAWN', withdrawnAt: now, withdrawReason: 'superseded_by_inbound' }, $unset: { live: '', reservation: '' } })`.
    - The status set comes from `settings.supersedable` (`LOT_CLAIMABLE_BY_STUDIO`), because `@revamp/db` has no `@revamp/validation`.
  - **Create**: `createLot({ ..., session, inbound: { ownerRequestId, releaseAt: settings.releaseAt(now, cooldownUntil > now ? cooldownUntil : undefined) } })`.
  - Finally write `consent.placement`, `consent.placedAt` and `lotId` / `rightId`, with the filter `{ _id, status: 'CONSENTED' }`.
- [ ] **Step 4:** Run `npx vitest run packages/db -t "owner consent"`. Expect it to pass.
- [ ] **Step 5:** Commit `feat(REV-257): record the owner consent and place it: inbound lot, link to the holder, cooldown, supersede or wait`.

### Task 6: The reservation hook, the INBOUND grant and the purchased-rights count

**Files:** `packages/db/src/lot-purchase.ts`, `packages/db/src/add-lead-to-business.ts`.

- [ ] **Step 1: Write the failing tests.** File: `real-mongo.spec.ts`, new `describe('inbound lots in the purchase flow (REV-257)')`.

  `describe('the RESERVED hook')`. Fixture: a platform lot RESERVED by studio A, then a consent → `PENDING_RESERVATION`.
  - `it('expireLotReservation: the reopened platform lot is superseded and the inbound lot is created in the same transaction')`.
  - `it('cancelLotReservation: the same')`.
  - `it('markReservationPaid with an amount mismatch: the same')`.
  - `it('markReservationInvalid verification_failed: the same')`.
  - `it('markReservationInvalid invalid_business: the platform lot stays WITHDRAWN invalid_business and the inbound lot is created')`.
  - `it('completeLotPurchase granted: the platform lot is SOLD, the consent is LINKED_TO_RIGHT to the buyer PURCHASE right, the buyer lead shows the consent, no inbound lot')`.
  - `it('completeLotPurchase refused (opted out after consent): refund, platform lot WITHDRAWN, consent BLOCKED_OPTED_OUT, no inbound lot')`.
  - `it('without a pending consent the five functions behave exactly as before')`. The existing REV-234/235 specs still pass unchanged, apart from the new signatures.
  - `it('a pending consent of a request that is no longer CONSENTED is not placed')`. Set the request status to `WITHDRAWN` directly in the test. This is the hook for REV-258.

  `describe('buying an inbound lot')`:
  - `it('completeLotPurchase grants an INBOUND right with ownerRequestId; the request gets rightId')`.
  - `it('a new buyer lead gets contactEmail = the confirmed address, ownerRequestId, ownerConsentedAt, ownerConsentEmail, no email-guessed tag')`.
  - `it('an existing UNSUBSCRIBED buyer lead returns to AUDITED through the new edge, loses the unsubscribed tag and outreachError, and gets the confirmed address')`.
  - `it('an existing buyer lead in another status keeps its status and gets the confirmed address')`.
  - `it('exactly-once grant for an inbound lot: five concurrent completeLotPurchase calls give one right, one lead and four already_done')`.
  - `it('an inbound grant whose request is no longer CONSENTED is refused and refunded (opted_out)')`.
  - `it('the confirmed address suppressed again after consent: grant refused, refund opted_out')`.
  - `it('INBOUND rights count toward MAX_PURCHASED_RIGHTS_PER_STUDIO')`. With limit 2, 1 INBOUND right and 1 PURCHASE right, reserving answers `RIGHTS_LIMIT_REACHED`.
  - `it('reserveLot charges the stored price of an inbound lot at any slot count (no decay)')`. Use `priceOf` from the API's `currentPriceOfLot` behaviour: a test double that returns the lot's `priceCents` for INBOUND. The real function is tested in Task 8.

  `describe('Add lead and a live inbound lot')`:
  - `it('Add lead of a business with an OPEN inbound lot (released or not) is refused held with no date and the lot stays')`.
  - `it('Add lead still withdraws a DRAFT/OPEN platform lot (REV-232 ruling unchanged)')`.
- [ ] **Step 2: Implement.**
  - Signatures:
    - `expireLotReservation(reservationId, opts: { now?: Date; inbound: InboundPlacementSettings })`.
    - `cancelLotReservation(reservationId, tenantId, opts: { inbound: InboundPlacementSettings })`.
    - `MarkReservationPaidInput`, `CompleteLotPurchaseInput` and `MarkReservationInvalidInput` each gain `inbound: InboundPlacementSettings`.
    - These are **required**, so TypeScript finds every caller. A caller that forgot the settings would leave a consent pending forever.
  - `endReservation`: after `Lot.updateOne(... OPEN ...)` changed one document (check `modifiedCount`), call `applyPendingOwnerConsent(reservation.businessId, { session, now, settings })`.
  - `markReservationPaid` mismatch branch, `markReservationInvalid` after its `Lot.updateOne`, and the second `completeLotPurchase` transaction after its withdrawal: the same call.
  - `completeLotPurchase` grant path:
    - When `lot.origin === 'INBOUND'`, read `OwnerRequest.findOne({ _id: lot.ownerRequestId, status: 'CONSENTED' })` in-session. If none, throw `GrantRefused('opted_out')`.
    - Lead create: `{ ...set, contactEmail: consent.email, ownerRequestId, ownerConsentedAt: consent.at, ownerConsentEmail: consent.email }`, with tags `['purchased']` (no `EMAIL_GUESSED_TAG`).
    - Existing lead: `Lead.findOneAndUpdate({ _id, tenantId }, { $set: { contactEmail, ownerRequestId, ownerConsentedAt, ownerConsentEmail }, $pull: { tags: EMAIL_GUESSED_TAG } })`. Then a second update, with the filter `{ _id, status: { $in: settings.reopenLeadFrom } }` and `{ $set: { status: 'AUDITED' }, $pull: { tags: 'unsubscribed' }, $unset: { outreachError: '' } }`.
    - Re-read the lead before `grantContactRight({ contactEmail: consent.email, source: 'INBOUND', ... })`.
    - After the grant, set `ContactRight.ownerRequestId` and `OwnerRequest.rightId`.
    - Then call the hook. A platform lot can have a pending consent; an inbound lot has none.
  - `reserveLot`:
    - Count with `source: { $in: [...PURCHASED_RIGHT_SOURCES] }`.
    - `priceOf` receives `{ priceCents, releaseAt, origin }`.
  - `addLeadToBusiness`: next to the RESERVED check, `Lot.exists({ businessId, live: true, origin: 'INBOUND' })` → `throw new ContactRightRefusedError('held')`. `contactRightRefusal` in the API already handles an undefined `until`. Pin it with a test, and leave `details.expiresAt` out when it is absent.
- [ ] **Step 3:** Run `npx vitest run packages/db`. All of `real-mongo.spec.ts` must pass.
- [ ] **Step 4:** Commit `feat(REV-257): RESERVED-exit hook, INBOUND grant with the confirmed address, purchased-rights count`.

### Task 7: Listing rules in `listMaskedLots`

**Files:** `packages/db/src/lots.ts`.

- [ ] **Step 1: Write the failing tests.** File: `real-mongo.spec.ts`, `describe('masked lot listings (REV-233)')` → new `describe('inbound lots (REV-257)')`.
  - `it('an inbound lot is listed alone in its group (below k)')`.
  - `it('an inbound lot does not count toward k: two platform lots plus one inbound lot in a group with k = 3 lists only the inbound one')`.
  - `it('three platform lots plus one inbound lot list all four')`.
  - `it('a lot without origin (made before REV-257) counts as PLATFORM')`. Insert it with `collection.insertOne`, bypassing the default.
  - `it('each row carries verifiedOwnerRequest')`.
  - `it('an unreleased inbound lot is not listed')`.
- [ ] **Step 2: Implement.**
  - `$setWindowFields` output: `groupSize: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$origin', 'PLATFORM'] }, 'INBOUND'] }, 0, 1] } }`.
  - Then `$match: { $or: [{ origin: 'INBOUND' }, { groupSize: { $gte: minGroup } }] }`.
  - Projection: `verifiedOwnerRequest: { $eq: ['$origin', 'INBOUND'] }` and `origin` (for the API's decay). `MaskedLotRow` gains both.
  - The API's `toMaskedCandidate` must drop `origin` before the strict parse (Task 8).
- [ ] **Step 3:** Run the tests. Expect them to pass. Commit `feat(REV-257): inbound lots are listed below k and do not count toward it`.

### Task 8: API (settings, decay, listing, consent route, purchase settings)

**Files:**
- `apps/api/src/config/env.ts`
- `services/lot.service.ts`
- new `services/owner-consent.service.ts`
- `services/owner-check.service.ts`
- `routes/public.routes.ts`
- `services/payments/purchase.service.ts`
- `services/lead.service.ts`
- tests: `routes/__tests__/{public,lot,purchase}.routes.spec.ts`, `route-auth.spec.ts`, `tenant-isolation.spec.ts`, `config/__tests__/env.spec.ts`

- [ ] **Step 1: Write the failing tests.**

  `env.spec.ts`:
  - `it('INBOUND_LOT_PRICE_CENTS must be a multiple of LOT_PRICE_STEP_CENTS')`.
  - `it('inboundPlacement uses LOT_RELEASE_HOURS_UTC and LOT_RELEASE_MIN_LEAD_MINUTES')`.

  `lot.routes.spec.ts`:
  - `it('currentPriceOfLot never lowers an inbound lot')`.
  - `it('GET /lots items carry verifiedOwnerRequest and never origin')`. Extend the leak test's key list.

  `public.routes.spec.ts`, new `describe('POST /public/checks/:viewToken/consent (REV-257)')`. It uses the in-memory replica set like the existing REV-255/256 blocks.
  - `it('400 on a body that is not { accepted: true, textVersion }')`. No budget is used.
  - `it('404 OWNER_REQUEST_NOT_FOUND for an unknown or expired token')`.
  - `it('409 OWNER_CONSENT_NOT_ALLOWED with details.status for AUDITED and CONFIRMATION_SENT')`.
  - `it('409 OWNER_CONSENT_TEXT_OUTDATED for an old version')`. Use a test-only version injected through a dep, since only `v1` exists.
  - `it('409 OWNER_CONSENT_UNAVAILABLE when the audit has no price signal; nothing written')`.
  - `it('200 with the view: status CONSENTED, consent { at, textVersion, email }, no consentOffer')`.
  - `it('a repeat answers the same 200 and writes nothing')`.
  - `it('the answer has the same keys and status whether the consent made a lot, linked to a right, waits on a reservation or joined a lot')`. Four fixtures; compare `Object.keys` deeply.
  - `it('the stored ipHash is the HMAC of the rate-limit key, never the IP')`.
  - `it('GET while CONFIRMED carries consentOffer with the text rendered for the confirmed address and canConsent true')`.
  - `it('no /public response ever carries lotId, rightId, placement or a studio')`. Extend the existing key pin.
  - `it('logs name ids only')`. Spy on `console`: no address, no IP.

  `route-auth.spec.ts`: the new route is listed as public. `tenant-isolation.spec.ts`: it is listed under `NO_TENANT_DATA`.

  `purchase.routes.spec.ts`:
  - `it('cancel passes the inbound placement settings')`. Use a spy on the db function.
  - `it('the webhook paid path passes them to markReservationPaid')`.

  `lead.routes.spec.ts`:
  - `it('Add lead of a business with a live inbound lot answers 409 CONTACT_RIGHT_HELD without details.expiresAt')`.
  - `it('GET /leads/:id carries ownerConsentedAt and ownerConsentEmail for the studio own lead only')`.
- [ ] **Step 2: Implement.**
  - `env.ts`:
    - `INBOUND_LOT_PRICE_CENTS` through `inboundLotPriceFromEnv(process.env, lotPriceSettings.stepCents)`.
    - `export const inboundPlacement = inboundPlacementSettings({ hoursUtc: scanSettings.releaseHoursUtc, minLeadMinutes: scanSettings.releaseMinLeadMinutes });`
  - `lot.service.ts`:
    - `currentPriceOfLot(lot: { priceCents; releaseAt?; origin? })` returns `priceCents` when `origin === 'INBOUND'`.
    - `toMaskedCandidate` destructures `origin` away and passes `verifiedOwnerRequest`.
    - `listLots` is unchanged: `origin` comes through `lean()`.
  - `owner-consent.service.ts`:
    ```ts
    export async function consentToOwnerCheck(viewToken: string, body: OwnerConsent, requesterIp: string, deps = {}): Promise<IOwnerCheckView>
    ```
    1. `loadOwnerRequest` (404).
    2. `CONSENTED` → return the view.
    3. Not in `OWNER_CONSENTABLE` → `409 OWNER_CONSENT_NOT_ALLOWED` `{ status }`.
    4. Version check → `409 OWNER_CONSENT_TEXT_OUTDATED`.
    5. Audit → `priceFromAudit` + `lotBandFromNeed`; no band → `409 OWNER_CONSENT_UNAVAILABLE`.
    6. `recordOwnerConsent({ into: OWNER_CONSENTABLE, text: renderOwnerConsentText(v, request.confirmation.email), ipHash: hmac(ipHashKey(), rateLimitIpKey(ip)), lotPrice: { amountCents: env.INBOUND_LOT_PRICE_CENTS, currency: lotPriceSettings.currency, need, band, signals }, settings: inboundPlacement })`.
    7. `recorded: false` with a stored `CONSENTED` → the view. Otherwise → reload and apply the same rules (the request expired or moved meanwhile).
    8. Log `[OwnerConsent] request <id> consented` only.
  - `owner-check.service.ts` `viewOf`:
    - `consentOffer` and `canConsent: true` only while `CONFIRMED` (and not expired, which `loadOwnerRequest` already guarantees).
    - `consent { at, textVersion, email }` for `CONSENTED` and `WITHDRAWN`.
    - Never `placement`, `lotId` or `rightId`.
  - `public.routes.ts`: `router.post('/checks/:viewToken/consent', validateParams(OwnerViewTokenParamsSchema), validateBody(OwnerConsentSchema), ipLimiter, handler)` → `200 { success: true, data }`.
  - `purchase.service.ts`: pass `{ inbound: inboundPlacement }` to both `cancelLotReservation` calls and to `markReservationPaid`.
  - `lead.service.ts` `contactRightRefusal`: leave out `details.expiresAt` and change the message ("Another studio or a pending sale holds this business.") when `until` is undefined.
- [ ] **Step 3:** Run `npx vitest run apps/api` from the repo root (see memory: never from inside the app). Expect it to pass.
- [ ] **Step 4:** Commit `feat(REV-257): public consent route, fixed inbound price without decay, verified-owner flag in listings`.

### Task 9: Workers and the dashboard chip

**Files:** `apps/workers/src/config/env.ts`, `workers/lot-reservation.worker.ts`, `workers/owner-preview.worker.ts` (Task 4), and their tests. `apps/dashboard/src/components/OwnerConsentChip.tsx`, `leadReview/LeadReview.tsx`, `LeadsDataGrid.tsx` (optional; see below), and all five files in `i18n/locales/`.

- [ ] **Step 1: Write the failing tests.**
  - `lot-reservation.worker.spec.ts`:
    - `it('the expiry job and the sweep pass inboundPlacement to expireLotReservation')`.
    - `it('the check passes it to completeLotPurchase and markReservationInvalid')`.
    - `it('an inbound purchase of a previously UNSUBSCRIBED lead (now AUDITED) queues the MVP generation')`. Use the existing `processPurchaseVerificationJob` test double style.
  - Dashboard `OwnerConsentChip.spec.ts` (a `.spec.ts` with `createElement`; see memory: `.spec.tsx` is skipped):
    - `it('renders "Owner consented" with the address and date in the tooltip when ownerConsentedAt is set')`.
    - `it('renders nothing without ownerConsentedAt')`.
    - `it('has the label in all five locales')`.
- [ ] **Step 2: Implement.**
  - Workers `env.ts`: `export const inboundPlacement = inboundPlacementSettings({ hoursUtc: scanSettings.releaseHoursUtc, minLeadMinutes: scanSettings.releaseMinLeadMinutes });`. Pass it at the three call sites (lines 61, 87, 136, 185 today).
  - Dashboard: `OwnerConsentChip` (MUI `Chip color="success" size="small"`, theme tokens only) beside `ContactRightChip` in the `LeadReview` header. The label is `lead.ownerConsented` in all five locales. The tooltip reads `lead.ownerConsentedTooltip` with `{ email, date }` through `formatDate`. The data grid column is not added; the header is enough for the acceptance criterion.
- [ ] **Step 3:** Run `npx vitest run apps/workers apps/dashboard`. Expect it to pass.
- [ ] **Step 4:** Commit `feat(REV-257): workers pass the inbound placement; Owner consented chip on the lead`.

### Task 10: Settings and docs

- [ ] **Step 1:** `.env.example` and `.env.production.example`: add `INBOUND_LOT_PRICE_CENTS=14900`, with a comment: API only, a multiple of `LOT_PRICE_STEP_CENTS`, no decay.
- [ ] **Step 2:** In this repo, the agent docs:
  - `apps/api/AGENTS.md`, new subsection "### Owner consent (REV-257)": the route, the order of checks, idempotency, the same keys for every placement, the IP hash, ids-only logs, `currentPriceOfLot` and INBOUND, the listing flag, Add lead refused by a live inbound lot.
  - `packages/db/AGENTS.md`, new "## Owner consent and inbound lots (REV-257)":
    - `recordOwnerConsent` / `placeOwnerConsent` and the order of their checks.
    - The hook at every exit from RESERVED, and that `InboundPlacementSettings` is required.
    - The INBOUND grant and the new lead edge.
    - `PURCHASED_RIGHT_SOURCES`, `Lot.origin`, and the k rules.
    - Update the `recordBusinessOptOut` note: it also withdraws inbound lots.
    - Update the REV-256 section: the `expirable` option.
  - `apps/workers/AGENTS.md`: pass `inboundPlacement` to the purchase functions; `expirable` in the preview worker.
  - `apps/dashboard/AGENTS.md`: `OwnerConsentChip`.
  - `README.md`: the env table, and the owner flow sentence.
  - Root `AGENTS.md` §3.2.8: one line on the `UNSUBSCRIBED → AUDITED` edge (inbound grant only).
- [ ] **Step 3:** `../Revamp-docs`. Read only the needed ranges through `INDEX.md`.
  - `database-expertise.md`:
    - §4.20: `consent.*`, `lotId`, `rightId`.
    - §4.15: `origin`, `ownerRequestId`, `superseded_by_inbound`.
    - §4.13: `INBOUND`, `ownerRequestId`.
    - The leads section: the three owner fields.
  - `spec.md`:
    - §5.11: the consent endpoint, DTO and error codes.
    - §5.7: the listing flag, inbound and k.
    - §5.9: the INBOUND grant.
    - The lifecycle: the new edge.
  - `blueprint.md`: §5 codes, and the §3.14 owner flow.
  - `milestones.md`: tick E4.4.
  - `research.md`: an ADR "Owner consent places through one decision function; the RESERVED-exit hook runs inside the purchase transaction".
  - Run `npm run docs:index` and `npm run docs:check-dictionary`.
  - Commit there as `docs(REV-257): …`.
- [ ] **Step 4:** Run every gate (Global Constraints). Then check end to end in Chrome on an isolated stack. See memory "email e2e isolated stack" and "browser check fallback".
  1. Public check → confirm → `POST …/consent` with curl. REV-259 has no page yet.
  2. `GET /admin/lots` shows an OPEN INBOUND lot with `releaseAt`.
  3. After moving the clock or picking a near slot, `GET /lots` in the dashboard market shows it (flag in the network panel).
  4. Reserve with a Stripe test card → re-check → the lead opens with the "Owner consented" chip and the confirmed address.
  5. No new console errors.
  - Never approve a real lead.
- [ ] **Step 5:** Commit `docs(REV-257): owner consent and inbound lots in the agent docs, README and env example`.

## Self-review notes

- **Ticket acceptance criteria → tests:**
  - Consent text v1 → Task 1.
  - Storage and "no lot without consent" → Task 5, `recordOwnerConsent`.
  - Opt-out lift and suppression delete → Task 5.
  - Each conflict case → Task 5 placement plus the Task 6 hook.
  - `Lot.origin`, fixed price, no decay, audit band, listed below k and not counted → Tasks 3, 5, 7, 8.
  - `INBOUND` source, limit count, buyer lead address and link, the new edge → Tasks 2, 6.
  - Exactly-once inbound grant → Task 6.
- **The ticket names three hook sites; this plan uses five** (ruling 6). The reviewer should check that each of the five `Lot` updates that leave RESERVED is followed by the hook, and that `recordBusinessOptOut` (a sixth exit) intentionally is not (ruling 17).
- **Signature changes ripple into existing tests:**
  - `expireLotReservation`, `cancelLotReservation`, `markReservationPaid`, `completeLotPurchase`, `markReservationInvalid` (REV-234/235 specs, API and worker specs).
  - The five preview functions (REV-256 specs).
  - Update the calls only; do not change the assertions.
- **Do not add `origin` to `MaskedLotSchema`.** It is stripped in the API, and only the boolean reaches a studio.
