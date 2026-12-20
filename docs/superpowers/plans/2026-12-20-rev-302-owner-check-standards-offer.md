# REV-302: Owner check — complex sites get the SEO and web-standards offer — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a confirmed owner's site is classed `COMPLEX`, the owner-preview worker stores the code-built SEO and web-standards offer on the request instead of asking the model for a prototype, and the request page (`/check/r`) shows it.

**Architecture:** Reuse REV-124's `decideOffer` (`@revamp/validation`) and `buildStandardsOffer` (`apps/workers/src/services/standards-offer.ts`). The decision is made in `processOwnerPreviewJob` right after the request checks and before reuse, the daily cap and the claim, so a standards request spends no slot and no model call. The offer lives on `OwnerRequest.preview` (`kind: 'standards'`, `reasons`, `standards`), and the preview goes straight to `READY` with no `url`/`storagePath` (the existing edges `QUEUED|WAITING → READY` cover it; no table change). The API view adds `offer` to `IOwnerPreviewView` only while `READY`; the dashboard shows it with a read-only part extracted from REV-124's `StandardsOfferView`.

**Tech Stack:** BullMQ worker, Mongoose (`@revamp/db`), Zod (`@revamp/validation`), Express API + OpenAPI registry, React/MUI dashboard, i18next (5 locales), Vitest.

**Spec:** Linear REV-302; background REV-124 (plan `docs/superpowers/plans/2026-12-20-rev-124-complex-sites-standards-offer.md`), REV-256 (owner preview), `../Revamp-docs/spec.md` §3.14.

## Global Constraints

- No model call and no daily-cap slot for a standards request; no `forceRedesign` on the public side (the owner cannot ask for a redesign).
- Strict Grounding: the offer is built from the audit and the business only (`businessName`, `niche`, `city`, `originalUrl` — the same input `pageContext` gets in step 6); no lead, no contact typed by anyone, nothing that names a studio, a lot or a right.
- The `preview.standards` Mixed value is validated with `StandardsOfferSchema` where it is built (packages/db AGENTS: every Mixed field has its Zod schema); add it to the §4.6 Mixed table in `../Revamp-docs/database-expertise.md` (the data-dictionary test reads it).
- Every preview status write stays an atomic `'preview.status': { $in: ownerPreviewStatusesInto('READY') }` filter plus the request-status filter, as `finishOwnerPreview` does.
- Texts in en, ru, be, pl, lt; theme tokens only.
- Branch `ymorpheus/rev-302-owner-check-standards-offer` (worktree `../Revamp-dev-rev302`); commits `feat(REV-302): …`.

## Review Focus

1. A request that expired or was withdrawn while the offer was built: the atomic finish returns null and nothing is written — worker test.
2. A COMPLEX business with an earlier READY *prototype* (made before this change) must not have it copied: the decision runs before reuse — worker test.
3. The hourly sweep and the reuse lookup skip standards previews (both already filter on `preview.storagePath` existing) — db test asserting a READY standards preview is not returned by `findReusableOwnerPreview` / `ownerPreviewsToDelete`.
4. A FAILED → retry of a COMPLEX request (status `QUEUED` again) produces the offer, not a prototype — covered by the worker test starting from QUEUED with `attempts: 1`.
5. The view never shows `offer` outside READY, and a WITHDRAWN request shows no preview at all (unchanged) — view test.

---

### Task 1: Types, schema and the stored shape

**Files:**
- Modify: `packages/shared-types/src/index.ts`: `IOwnerPreviewView` gets `offer?: { reasons: string[]; standards: IStandardsOffer }` (doc: "Only while READY on a complex site (REV-302): the SEO and web-standards offer instead of a prototype").
- Modify: `packages/db/src/models/OwnerRequest.model.ts`: `IOwnerPreview` gets `kind?: OfferKind` (absent = prototype), `reasons?: string[]`, `standards?: IStandardsOffer`; `PreviewSchema` gets `kind: { type: String, enum: [...OFFER_KINDS] }`, `reasons: { type: [String], default: undefined }`, `standards: { type: Schema.Types.Mixed }`.
- Modify: `packages/db/src/owner-previews.ts`: new `finishOwnerStandardsOffer(requestId, opts: { reasons: string[]; standards: IStandardsOffer; into: readonly OwnerPreviewStatus[]; requestStatuses: readonly OwnerRequestStatus[]; expirable: readonly OwnerRequestStatus[]; now: Date })` — same filter as `finishOwnerPreview` (request status, not expired unless non-expirable, preview status in `into`), `$set` `preview.status: 'READY'`, `preview.readyAt: now`, `preview.kind: 'standards'`, `preview.reasons`, `preview.standards` (parsed with `StandardsOfferSchema` first), `$unset` `preview.waitingUntil`, `preview.error`. Returns the updated doc or null. Export from the package index.
- Modify: `packages/validation/src/offer.ts`: the `decideOffer` doc comment says it is called by the AI worker and the owner-preview worker.
- Test: `packages/db/src/__tests__/real-mongo.spec.ts` (the real-MongoDB file).

- [ ] **Step 1: Failing tests** in `real-mongo.spec.ts`, new `describe('owner standards offer (REV-302)')`:
  - `it('stores the offer and moves a QUEUED preview to READY without a page')`: a CONFIRMED request with `preview: { status: 'QUEUED', attempts: 0, queuedAt }` → `finishOwnerStandardsOffer` returns a doc with `preview.status === 'READY'`, `preview.kind === 'standards'`, `preview.standards.failed` equal to the input, no `preview.url`/`storagePath`.
  - `it('writes nothing on an expired or withdrawn request')`: EXPIRED-by-time CONFIRMED request and a WITHDRAWN one → returns null, preview unchanged.
  - `it('is not reused and not swept')`: after the finish, `findReusableOwnerPreview({ businessId, … })` returns null and `ownerPreviewsToDelete(100, { requestStatuses: ['EXPIRED','WITHDRAWN'] })` does not include it after the request is set EXPIRED.
  - `it('refuses an offer that does not fit StandardsOfferSchema')`: a snippet of 4001 chars → rejects.
- [ ] **Step 2:** `npx vitest run packages/db/src/__tests__/real-mongo.spec.ts -t "REV-302"` → FAIL (function missing).
- [ ] **Step 3:** Implement; `npm run build:packages`.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(REV-302): the owner request stores a standards offer as its ready preview`.

### Task 2: The worker branch

**Files:**
- Modify: `apps/workers/src/workers/owner-preview.worker.ts`:
  - `OwnerPreviewOutcome.outcome` adds `'standards'`.
  - Move step 3 (load audit + business, `audit_missing` failure from `OWNER_PREVIEW_PENDING`) to right after step 1, before reuse; reuse keeps using the request only.
  - New step after the load: `const decision = decideOffer({ complexity: auditData.siteComplexity })`; when `decision.kind === 'standards'`: `standards = buildStandardsOffer({ businessName: business.businessName || request.domain, niche: request.niche, city: request.city, originalUrl: business.originalUrl } as PageLead, auditData)`, then `finishOwnerStandardsOffer(request._id, { reasons: decision.reasons, standards, into: IN.ready, requestStatuses: REQUEST_OK, expirable: OWNER_REQUEST_EXPIRABLE, now: now() })`; null → `{ outcome: 'skipped', reason: 'request changed' }`; else log `[OwnerPreview] Request <id>: standards offer, no prototype (<reasons>)` and return `{ outcome: 'standards' }`. A thrown `buildStandardsOffer` is `fail('call_failed', message, OWNER_PREVIEW_PENDING)`.
  - Update the file's header comment.
- Test: the worker's existing spec (`apps/workers/src/workers/__tests__/owner-preview.worker.spec.ts`; find it with `ls`), using its fakes.

- [ ] **Step 1: Failing tests:**
  - `it('gives a complex site the standards offer: no slot, no model call, no upload')`: audit with `siteComplexity: { class: 'COMPLEX', reasons: ['internal_pages:32'] }` and `standardsChecks` failing `metaDescription` → outcome `'standards'`; generator `generate` not called; redis `incr` not called; storage upload not called; stored `preview.status === 'READY'`, `preview.kind === 'standards'`, `preview.reasons` `['complexity:internal_pages:32']`.
  - `it('does not copy an earlier prototype of a complex business')`: a READY prototype of the same business exists → outcome `'standards'`, `copyObject` not called.
  - `it('keeps the prototype for other classes')`: `ONE_PAGE_BROCHURE` → existing path (generator called) — assert on an existing happy-path test with the class set.
  - `it('writes nothing when the request changed meanwhile')`: request status flipped to WITHDRAWN before the finish (stub or mutate between load and finish as the existing tests do) → `'skipped'`.
- [ ] **Step 2:** Run that spec from the repo root → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS; also the whole `apps/workers` owner-preview specs.
- [ ] **Step 5:** Commit `feat(REV-302): the owner-preview worker offers standards fixes for a complex site`.

### Task 3: API view, wire schema, OpenAPI

**Files:**
- Modify: `apps/api/src/services/owner-preview-view.ts`: when `preview.status === 'READY' && preview.kind === 'standards' && preview.standards` add `offer: { reasons: preview.reasons ?? [], standards: preview.standards }`.
- Modify: `packages/validation/src/responses/leads.ts`: export `StandardsOfferWireSchema`; `packages/validation/src/responses/owner.ts`: `OwnerPreviewViewWireSchema` gets `offer: z.object({ reasons: z.array(z.string()), standards: StandardsOfferWireSchema }).describe('Only while READY on a complex site (REV-302)…').optional()`.
- Modify: `apps/api/src/openapi/operations/owner-check.ts`: an example of a READY standards preview if the file holds examples for preview states.
- Test: the view's spec (`apps/api/src/services/__tests__/owner-preview-view.spec.ts` or where `ownerPreviewView` is tested).

- [ ] **Step 1: Failing tests:** READY standards preview → view has `offer` with reasons and standards, no `url`; QUEUED preview with stale `standards` → no `offer`; READY prototype → `url`, no `offer`; the view object parses with `OwnerPreviewViewWireSchema.strict()`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS, plus `apps/api/src/openapi/__tests__` and `route-auth.spec.ts`.
- [ ] **Step 5:** Commit `feat(REV-302): the request view carries the standards offer`.

### Task 4: Dashboard

**Files:**
- Create: `apps/dashboard/src/components/standards/StandardsOfferDetails.tsx`: the read-only part of `StandardsOfferView` (score line with `scoreFlow`/`scoreOnly`/`notMeasured`, the fix list with snippet + Copy and advice, the `none` state), props `{ standards: IStandardsOffer }`; moves the copy state and `COPIED_MS` with it. `StandardsOfferView` renders it in place of that JSX (behaviour and texts unchanged; its existing tests stay green unmodified).
- Modify: `apps/dashboard/src/utils/ownerCheck.ts`: `OwnerPreviewScreen` adds `'standards'`; `READY` with `preview.offer` → `'standards'` (checked before the URL).
- Modify: `apps/dashboard/src/components/owner/OwnerPreviewPanel.tsx`: for `'standards'`: heading text `ownerCheck.preview.standardsTitle`, intro `ownerCheck.preview.standardsIntro` ("Your site has many pages, so a one-page prototype would leave most of it out. These are fixes for the pages you have, built from the check."), reason line via the existing `offerReasonsText` with `ownerCheck.preview.standardsReason`, then `<StandardsOfferDetails standards={preview.offer.standards} />`. No redesign button.
- Modify: the five locale files: the three `ownerCheck.preview.standards*` keys.
- Test: `apps/dashboard/src/utils/__tests__/ownerCheck.spec.ts`, a new `apps/dashboard/src/components/__tests__/OwnerPreviewPanel.spec.ts` (createElement, `.spec.ts` — Vitest collects only `.spec.ts`), and the locale completeness test.

- [ ] **Step 1: Failing tests:** `ownerPreviewScreen` returns `'standards'` for READY + offer (even with a url), `'ready'` otherwise; the panel renders the intro, the score "70/100 → 90/100", a Copy button per snippet, the advice for `singleH1`, no iframe and no "Generate redesign" text; every new key exists in all five locales.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS, plus `StandardsOfferView`'s existing spec unchanged.
- [ ] **Step 5:** Commit `feat(REV-302): the owner request page shows the standards offer`.

### Task 5: Gates and repo docs

- [ ] Gates from the repo root: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run test:e2e`.
- [ ] `apps/workers/AGENTS.md`: the REV-124 rule names the owner-preview worker too (complex → standards offer on the request, no slot, no model call). Root `AGENTS.md` §3.2.2 REV-124 bullet: "…and the owner check (REV-302)". README: the owner-check feature line if it describes the prototype.
- [ ] Commit `docs(REV-302): owner check offers standards fixes for complex sites`.
- [ ] Report: changed files, test counts, gate results, every deviation.

The main session runs the live check (a `/check` request for falcodent.pl through to the request page; the captcha needs `TURNSTILE_SECRET_KEY` — if it is not configured locally, the check uses a request created by a test-only script on the throw-away e2e stack, never on `revamp-mongo`) and updates `../Revamp-docs` (spec.md §3.14, blueprint.md, database-expertise.md §4.6, INDEX.md) after the merge.
