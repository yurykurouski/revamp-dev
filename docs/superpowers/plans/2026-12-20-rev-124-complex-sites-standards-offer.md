# REV-124 Complex sites get an SEO and web-standards offer Implementation Plan

> **For agentic workers:** executed by ONE `implementer` agent (Sonnet, `.claude/agents/implementer.md`) task by task, TDD. Steps use checkbox (`- [ ]`) syntax for tracking. Report every deviation from this plan.

**Goal:** A lead whose site the audit classifies as `COMPLEX` gets no automatic redesign MVP. It gets a code-built SEO and web-standards offer (failed checks, a verified `<head>` fix for each where the data allows, a before/after score), reviewed in `LeadReview` as usual, with a "Generate redesign anyway" override. The market shows the offer kind on each lot before purchase.

**Architecture:** The decision is made in exactly one place, the AI worker (`ai.worker.ts`), which every automatic trigger already goes through (audit chain, purchase grant, Add-lead reuse, startup recovery). A pure rule `decideOffer` in `@revamp/validation` turns the audit's `siteComplexity` plus the job's `forceRedesign` into `redesign | standards`. On `standards` the worker builds `IStandardsOffer` by code (`standards-offer.ts`, reusing REV-118's `buildMvpSeo` and the split head-tag builders), verifies each snippet with the audit's own standards reader, stores it as `Lead.offer` and moves the lead `GENERATING → NEEDS_APPROVAL` (an existing edge), with no model call, no MvpProject and no deploy. On `redesign`, `Lead.offer` is written by the deploy worker together with `NEEDS_APPROVAL`, so a failed forced redesign leaves the standards offer in place.

**Tech Stack:** TypeScript, BullMQ, Mongoose (`@revamp/db`), Zod (`@revamp/validation`), happy-dom (`withHtmlDocument`), React 18 + MUI v9 + React Query, i18next (en, ru, be, pl, lt), Vitest.

**Spec:** Linear REV-124 (description and acceptance criteria) plus the user's rulings of 2026-12-20, below.

## Rulings (user, 2026-12-20)

1. Trigger: `siteComplexity.class === 'COMPLEX'`, unchanged classifier. `UNKNOWN`, missing, `SMALL_MULTI_PAGE`, `ONE_PAGE_BROCHURE` keep the redesign. Checked on 2026-12-20 with the audit's own `collectComplexitySignalsInPage` + `classifySiteComplexity`: `https://falcodent.pl/` → `COMPLEX ["internal_pages:32"]`; `https://example.com/` → `ONE_PAGE_BROCHURE`. No new sign, so `SITE_COMPLEXITY_SIGNS` and the classifier do not change.
2. Market: the masked lot (`IMaskedLot`) and the Buy dialog show the offer kind (`offer: 'redesign' | 'standards'`), derived from the lot's audit by the same rule. Price unchanged.
3. Inbound owner flow (owner prototype, REV-256) is out of scope; a follow-up ticket is opened at close.

## Global Constraints

- Strict Grounding: no LLM is called on the standards path; every snippet value comes from the audit (`extractedContent`, `extractedContacts`, brand logo) or the lead (`businessName`, `originalUrl`). A fix without a source is advice only (no snippet), never invented.
- HITL: the lead stops at `NEEDS_APPROVAL`; nothing is queued for sending.
- Every `Lead.status` write is an atomic filter (`status: 'GENERATING'` for this run). No new edge in `LEAD_TRANSITIONS`.
- `Lead.offer` is `Schema.Types.Mixed` in `@revamp/db`, parsed with `LeadOfferSchema` before every write (packages/db/AGENTS.md); its real-MongoDB test goes in the existing real-Mongo test file named there.
- `IMaskedLot` stays a strict allow-list: `offer` is the only new field; the complexity class and reasons never reach the listing.
- Dashboard: theme tokens only, chips with `color=`, every new string in all five locales (`en`, `ru`, `be`, `pl`, `lt`). The default email draft is English (as today).
- Gates of root `AGENTS.md` §4, including `npm run test:e2e` (the change touches the review flow), `npm run format:check`, and the OpenAPI contract test.

## Review Focus

1. A legacy `COMPLEX` lead that already has a redesign MVP (no `Lead.offer`) and the operator presses Regenerate → must stay a redesign, never silently turn into a standards offer. (Task 3 test `keeps redesign on regenerate of a legacy MVP`.)
2. An audit made before REV-118 (no `metaDescription`/`singleH1` in `standardsChecks`, or no `standardsChecks` at all) → unknown checks are neither failed nor fixed, `scoreBefore`/`scoreAfter` absent, no crash. (Task 2 tests `old audit` and `no standards checks`.)
3. A `COMPLEX` site that passes every check → a standards offer with zero fixes; the view says no standards issues were found and still offers "Generate redesign anyway". (Task 2 `all pass`, Task 6 `empty offer`.)
4. A failed forced redesign (model unavailable) → the lead returns to `NEEDS_APPROVAL` with its standards offer intact plus the failure notice. (Task 3 test `forced redesign failure keeps the offer`.)
5. Business name or description containing `<`, `"`, `</script>` → snippets are escaped (`escapeHtml`, JSON-LD `<`) and still pass the reader. (Task 2 test `escapes hostile text`.)

---

### Task 1: Types, schemas and the decision rule

**Files:**
- Modify: `packages/shared-types/src/index.ts` (next to `IStandardsChecks`; `IAiGenerationJobData`; `IDeployJobData`; `ILead`; `IMaskedLot`)
- Modify: `packages/validation/src/index.ts` (`GenerateMvpSchema`, `MaskedLotSchema`, new schemas, `decideOffer`)
- Modify: `packages/validation/src/responses/leads.ts`, `packages/validation/src/responses/lots.ts` (wire schemas)
- Modify: `packages/db/src/models/Lead.model.ts` (`offer: Schema.Types.Mixed` + its validation hook per packages/db/AGENTS.md)
- Test: `packages/validation/__tests__/offer.spec.ts` (new), `packages/validation/__tests__/schemas.property.spec.ts` (add `LeadOfferSchema` strictness property), the db real-Mongo test file

**Interfaces — Produces:**
```ts
// shared-types
export const OFFER_KINDS = ['redesign', 'standards'] as const;
export type OfferKind = (typeof OFFER_KINDS)[number];
export interface IStandardsFix {
  check: StandardsCheck;
  /** `<head>` markup built by code from verified data; absent = advice only */
  snippet?: string;
}
export interface IStandardsOffer {
  checks: Partial<IStandardsChecks>;   // the audit's, as read
  failed: StandardsCheck[];            // checks the audit read as false, in STANDARDS_CHECKS order
  fixes: IStandardsFix[];              // one per failed check
  scoreBefore?: number;                // comparableStandardsScore(checks)
  scoreAfter?: number;                 // scoreBefore + points of fixes with a snippet; absent with scoreBefore
}
export interface ILeadOffer {
  kind: OfferKind;
  /** `complexity:<reason>` for standards (e.g. `complexity:internal_pages:32`); `forced` for an operator's redesign of a COMPLEX site; empty otherwise */
  reasons: string[];
  decidedAt: Date | string;
  standards?: IStandardsOffer;         // present iff kind === 'standards'
}
// ILead.offer?: ILeadOffer;  IAiGenerationJobData.forceRedesign?: boolean;
// IDeployJobData.offer?: ILeadOffer;  IMaskedLot.offer: OfferKind

// validation
export const StandardsOfferSchema, LeadOfferSchema   // .strict(); reasons max 20 items of max 100 chars; snippet max 4000 chars; fixes max STANDARDS_CHECKS.length
export function offerKindFor(cls?: SiteComplexityClass): OfferKind; // 'standards' iff cls === 'COMPLEX'
export function decideOffer(input: {
  complexity?: Pick<ISiteComplexity, 'class' | 'reasons'>;
  forceRedesign?: boolean;
  /** lead.offer?.kind, else 'redesign' when the job regenerates an existing MVP */
  currentKind?: OfferKind;
}): { kind: OfferKind; reasons: string[] };
```
`decideOffer`: `forceRedesign` → `{redesign, complexity COMPLEX ? ['forced'] : []}`; `currentKind === 'redesign'` → redesign; `offerKindFor(class) === 'standards'` → `{standards, reasons.map(r => 'complexity:' + r)}`; else `{redesign, []}`.

- [ ] **Step 1: Write failing tests** in `offer.spec.ts`: `offerKindFor` for each of the four classes and `undefined` (only COMPLEX → standards); `decideOffer` cases: COMPLEX → standards with `['complexity:internal_pages:32']`; COMPLEX + `forceRedesign` → redesign `['forced']`; COMPLEX + `currentKind: 'redesign'` → redesign `[]`; UNKNOWN → redesign; ONE_PAGE_BROCHURE + forceRedesign → redesign `[]`. `LeadOfferSchema`: accepts a full standards offer; rejects an unknown key, a `kind` outside `OFFER_KINDS`, a `check` outside `STANDARDS_CHECKS`, a 4001-char snippet. `GenerateMvpSchema` accepts `forceRedesign: true` and leaves it `undefined` when absent. `MaskedLotSchema` requires `offer`.
- [ ] **Step 2: Run** `npx vitest run packages/validation` from the repo root → the new tests fail.
- [ ] **Step 3: Implement** the types, schemas, `offerKindFor`, `decideOffer`, `forceRedesign` on `GenerateMvpSchema`, `offer` on `MaskedLotSchema` and the two wire schemas (`LeadWireSchema.offer` optional; `MaskedLotWireSchema.offer` required, with `.describe` text naming REV-124), and `offer` on the Lead model (Mixed, parsed with `LeadOfferSchema`).
- [ ] **Step 4: Add** the real-MongoDB test: a lead saved with a valid `offer` round-trips; one with an invalid `offer` is rejected.
- [ ] **Step 5: Run** `npm run build:packages && npx vitest run packages` → PASS.
- [ ] **Step 6: Commit** `feat(REV-124): offer kind types, schemas and decision rule`

### Task 2: The standards offer builder (workers)

**Files:**
- Modify: `apps/workers/src/templates/shared/seo.ts` — split `seoHeadTags` into `metaDescriptionTag(description?)`, `openGraphTags(seo, title, description?)`, `localBusinessJsonLdTag(business)`; `seoHeadTags` composes them and its output stays byte-identical (existing tests prove it).
- Modify: `apps/workers/src/services/mvp-page-publish.ts` — extract `seoContext(lead: PageLead, audit: IAudit): { seo: IMvpSeo; brief: IMvpSourceBrief; contacts }` from `pageContext` and use it there (no behaviour change).
- Create: `apps/workers/src/services/standards-offer.ts`
- Test: `apps/workers/src/services/__tests__/standards-offer.spec.ts`

**Interfaces:**
- Consumes: `IStandardsOffer`, `IStandardsFix`, `StandardsOfferSchema` (Task 1); `buildMvpSeo`, `comparableStandardsScore`, `readStandardsInDocument`, `withHtmlDocument`, `escapeHtml`, `STANDARDS_POINTS`.
- Produces: `export function buildStandardsOffer(lead: PageLead, audit: IAudit): IStandardsOffer` (parsed with `StandardsOfferSchema` before return).

Snippet per failed check (only when the check is `false` in `audit.standardsChecks`):

| check | snippet source | without source |
|---|---|---|
| `https` | none, advice only | — |
| `viewport` | constant `<meta name="viewport" content="width=device-width, initial-scale=1">` | — |
| `title` | `<title>` with escaped `lead.businessName` | advice |
| `metaDescription` | `metaDescriptionTag(seo.description)` | advice |
| `singleH1` | none, advice only (body markup, not `<head>`) | — |
| `favicon` | `<link rel="icon" href>` of `brief.brand.logoUrl` (http/https only) | advice |
| `structuredData` | `localBusinessJsonLdTag(seo.localBusiness)` | advice |
| `openGraph` | `openGraphTags(seo, businessName, seo.description)` | advice |

Each snippet is verified: put it alone in `<!doctype html><html><head>…</head><body></body></html>`, run `readStandardsInDocument` through `withHtmlDocument`; if the check it fixes does not read `true` (for `favicon`, `faviconLink`), drop the snippet (advice only). `scoreAfter = scoreBefore + Σ STANDARDS_POINTS[fix.check]` over fixes with a snippet, only when `scoreBefore` is defined.

- [ ] **Step 1: Write failing tests:** `builds a verified fix for each failed check` (audit failing all 8, with description, logo, contacts, socials → 6 snippets, `https` and `singleH1` advice only, `scoreBefore` 0, `scoreAfter` 70); `JSON-LD carries only audited contacts` (telephone/email/address equal the audit's `extractedContacts`, nothing else); `leaves out a fix without a source` (no description, no paragraphs ≥ 50 chars, no logo → `metaDescription` and `favicon` without snippet); `old audit` (no `metaDescription`/`singleH1` keys → not in `failed`, `scoreBefore`/`scoreAfter` undefined); `no standards checks` (→ `failed: []`, `fixes: []`); `all pass` (→ empty `failed`/`fixes`, `scoreBefore === scoreAfter === 100`); `escapes hostile text` (businessName `A</title><script>x</script>"&` → snippets contain no raw `<script>x`, and still verify). Plus `seo.ts`: existing `seoHeadTags` tests unchanged and passing.
- [ ] **Step 2: Run** `npx vitest run apps/workers/src/services/__tests__/standards-offer.spec.ts` (from repo root, memory: vitest-from-repo-root) → FAIL.
- [ ] **Step 3: Implement** the split, `seoContext`, and `buildStandardsOffer`.
- [ ] **Step 4: Run** `npx vitest run apps/workers/src/services apps/workers/src/templates` → PASS.
- [ ] **Step 5: Commit** `feat(REV-124): build the SEO and standards offer from the audit`

### Task 3: Generation branching (AI and deploy workers)

**Files:**
- Modify: `apps/workers/src/workers/ai.worker.ts`, `apps/workers/src/workers/deploy.worker.ts`
- Test: the existing `apps/workers/src/workers/__tests__/ai.worker*.spec.ts` and `deploy.worker*.spec.ts` (add cases)

**Interfaces:** Consumes `decideOffer`, `LeadOfferSchema` (Task 1), `buildStandardsOffer` (Task 2), `IAiGenerationJobData.forceRedesign`, `IDeployJobData.offer`.

AI worker, after the `GENERATING` claim and before any model call:
`currentKind = lead.offer?.kind ?? (forceRegenerate ? 'redesign' : undefined)`; `decision = decideOffer({ complexity: audit.siteComplexity, forceRedesign, currentKind })`.
- `standards`: `offer = LeadOfferSchema.parse({ kind, reasons, decidedAt: new Date(), standards: buildStandardsOffer(lead, audit) })`; `Lead.findOneAndUpdate(withTenant(tenant, { _id, status: 'GENERATING' }), { $set: { status: 'NEEDS_APPROVAL', offer }, $unset: { generationError: '', generationFailure: '' } })`; no generator, no screenshot, no deploy job; return `{ success: true, leadId, auditId, offer: 'standards' }`; log the reasons.
- `redesign`: unchanged path; `addDeployJob` gets `offer: { kind: 'redesign', reasons, decidedAt }`.
Deploy worker step 6 adds `offer` (parsed with `LeadOfferSchema`) to the `$set` when the job carries one.

- [ ] **Step 1: Write failing tests:** `COMPLEX lead gets a standards offer and no MVP` (generator, `desktopCapture` and `addDeployJob` not called; the lead update filter is `{ _id, status: 'GENERATING', tenantId }` and sets `NEEDS_APPROVAL` + `offer.kind 'standards'` with `complexity:` reasons); `ONE_PAGE_BROCHURE and UNKNOWN still go to the generator` (deploy job carries `offer.kind 'redesign'`, `reasons []`); `forceRedesign generates a redesign of a COMPLEX site` (reasons `['forced']`); `keeps redesign on regenerate of a legacy MVP` (COMPLEX, no `lead.offer`, `forceRegenerate: true` → generator called); `a lead that left GENERATING is not written` (update returns null → warn, no throw); deploy worker `writes the job's offer with NEEDS_APPROVAL` and `writes no offer when the job has none`; `forced redesign failure keeps the offer` (the failure path does not `$unset`/`$set` `offer` — assert on `handleGenerationFailure`'s update).
- [ ] **Step 2: Run** `npx vitest run apps/workers/src/workers` → the new cases fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run apps/workers` → PASS.
- [ ] **Step 5: Commit** `feat(REV-124): complex sites skip the redesign MVP`

### Task 4: API — manual override, lot listing, demo lead

**Files:**
- Modify: `apps/api/src/services/mvp.service.ts` (pass `forceRedesign` from the DTO into `addAiGenerationJob`)
- Modify: `packages/db/src/lots.ts` (`listMaskedLots`: after `$limit` inside the `items` facet, `$lookup` the lot's `auditId` in `audits` projecting only `siteComplexity.class`; `MaskedLotRow.complexityClass?: SiteComplexityClass`)
- Modify: `apps/api/src/services/lot.service.ts` (map `offer: offerKindFor(row.complexityClass)` and drop `complexityClass`, like `origin`; the Buy dialog's lot detail, if it has its own mapper, the same)
- Modify: `packages/db/src/seed/demo-dataset.ts` (one demo lead in `NEEDS_APPROVAL` with `siteComplexity: 'COMPLEX'` and a standards `offer` that passes `LeadOfferSchema`, tagged `demo-seed` like the rest; follow packages/db/AGENTS.md for seed data)
- Modify: `apps/api/src/openapi/` operation for `POST /mvp/generate` if its request schema is listed separately
- Test: `apps/api/src/services/__tests__/mvp.service.spec.ts`, the lots real-Mongo test in `packages/db`, `apps/api/src/services/__tests__/lot.service.spec.ts`, contract test stays green (`apps/api/src/openapi/__tests__/contract.spec.ts`)

- [ ] **Step 1: Write failing tests:** `forwards forceRedesign to the job` (and omits it when false/absent); `listMaskedLots returns the audit's complexity class` (real Mongo: COMPLEX audit → `complexityClass 'COMPLEX'`; a lot whose audit has none → absent); `the listing maps COMPLEX to offer standards and drops the class` (item parses with `MaskedLotSchema`, has no `complexityClass`); demo-dataset test: the standards demo lead's `offer` parses.
- [ ] **Step 2: Run** `npx vitest run apps/api packages/db` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run build:packages && npx vitest run apps/api packages/db` → PASS, contract test included.
- [ ] **Step 5: Commit** `feat(REV-124): redesign override, offer kind on lots, demo lead`

### Task 5: Dashboard — data, chips, override, email draft

**Files:**
- Modify: `apps/dashboard/src/api/leads.ts` (`ILeadItem.offer?: ILeadOffer`, mapped in `mapServerLead`), `apps/dashboard/src/api/mvp.ts` + `hooks/useLeads.ts` (`forceRedesign` in `generateMvp` options and `GenerateMvpVariables`)
- Create: `apps/dashboard/src/components/OfferKindChip.tsx` — shows only for `standards` ("SEO & standards", `color="info"`, tooltip with the reasons in words: `offer.reason.*`)
- Modify: `components/queue/QueueItem.tsx`, `components/LeadsDataGrid.tsx` (chip next to `SiteComplexityChip`), `components/market/LotCard.tsx` and `BuyLotDialog.tsx` (chip when `lot.offer === 'standards'`, with tooltip `market.lot.standardsOfferHint`: the buyer gets SEO and web-standards fixes, not a prototype; "Generate redesign anyway" stays possible)
- Modify: `apps/dashboard/src/utils/emailTemplate.ts` / `hooks/useEmailDraft.ts` — `defaultEmailDraft` for `lead.offer?.kind === 'standards'`: subject and body about the failed checks (English names, one line per failed check from a fixed `STANDARDS_CHECK_EMAIL_LABEL` map), the score before → after when both exist, no `{{demoUrl}}`, no word "redesign", "new website" or "prototype"; signed as today.
- Modify: all five locales (`offer` block, `market.lot.standardsOffer*`)
- Test: `apps/dashboard/src/utils/__tests__/emailTemplate.spec.ts`, `hooks/__tests__/useLeads.spec.ts`, a component spec for `OfferKindChip` (createElement, `.spec.ts` only, memory: vitest-spec-ts-only), the existing i18n key-parity test

- [ ] **Step 1: Write failing tests:** `standards draft lists the failed checks and scores` (3 failed checks → 3 lines; contains `40/100` and `70/100`); `standards draft has no demo link or redesign words` (no `{{demoUrl}}`, regex `/redesign|new website|prototype|demo/i` does not match subject or body); `redesign draft unchanged` (existing snapshot/asserts); `generateMvpRequest sends forceRedesign`; `OfferKindChip renders nothing for redesign or no offer`; lot card shows the chip for `offer: 'standards'`.
- [ ] **Step 2: Run** `npx vitest run apps/dashboard` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run apps/dashboard` → PASS (locale parity included).
- [ ] **Step 5: Commit** `feat(REV-124): offer kind in the queue, list, market and email draft`

### Task 6: Dashboard — the standards offer in the Prototype step

**Files:**
- Create: `apps/dashboard/src/components/leadReview/StandardsOfferView.tsx`
- Modify: `components/leadReview/PrototypeStep.tsx` (render `StandardsOfferView` instead of the preview stage when `lead.offer?.kind === 'standards'`; Design tools and Regenerate hidden), `components/leadReview/steps.ts` / `LeadReview.tsx` (the step tab reads `offer.stepLabel` "SEO & standards" for such a lead)
- Test: `components/leadReview/__tests__/StandardsOfferView.spec.ts`, `PrototypeStep` spec case

`StandardsOfferView` shows: the score `scoreBefore → scoreAfter` (when present, `ScoreChip`), the reason the site was not redesigned (`offer.reason.*` from the `complexity:` codes: `internal_pages` with the count, `ecommerce`, `login`, `app_shell`), one row per failed check with its label (reuse `SeoStandardsCard`'s check labels), the snippet in a monospace block with a Copy button (`navigator.clipboard.writeText`), or the advice text `offer.advice.<check>` when there is no snippet; "No web-standards issues found" for an empty `failed`; and a "Generate redesign anyway" button that calls the generate mutation with `{ auditId, leadId, forceRegenerate: true, forceRedesign: true }`, disabled while the lead is `GENERATING` or a request is pending. When `hasGenerationFailure(lead)`, `MvpGenerationFailure` is shown above the offer.

- [ ] **Step 1: Write failing tests:** `lists each failed check with its snippet or advice`; `copies a snippet`; `shows the empty state`; `Generate redesign anyway sends forceRedesign and forceRegenerate`; `button disabled while GENERATING`; `PrototypeStep shows the offer and no iframe for a standards lead`; `PrototypeStep unchanged for a redesign lead`.
- [ ] **Step 2: Run** `npx vitest run apps/dashboard/src/components/leadReview` → FAIL.
- [ ] **Step 3: Implement** (theme tokens, `color=` chips, strings in five locales).
- [ ] **Step 4: Run** `npx vitest run apps/dashboard` → PASS.
- [ ] **Step 5: Add an e2e read-only check** in `e2e/` (`*.e2e.ts`): open the demo standards lead, the Prototype tab shows "SEO & standards", a fix row and the "Generate redesign anyway" button (not clicked). Find by role and text.
- [ ] **Step 6: Commit** `feat(REV-124): standards offer in the lead review`

### Task 7: Gates, end-to-end check, repo docs

**Files:** `README.md`, `AGENTS.md` (root §3.2 point 2 one line: complex sites get the code-built standards offer, REV-124), `apps/workers/AGENTS.md` (the decision rule lives only in `decideOffer`, made only in `ai.worker.ts`; the standards path calls no model), `apps/dashboard/AGENTS.md` (Prototype step for a standards lead, `OfferKindChip`, lot chip), `packages/db/AGENTS.md` (`Lead.offer` Mixed + `LeadOfferSchema`, the demo lead).

- [ ] **Step 1:** Run every gate of root `AGENTS.md` §4: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run test:e2e`. All green.
- [ ] **Step 2:** End to end in the worktree (memory: worktree-dev-apps-only, run `dev:api`/`dev:workers`/`dev:dashboard`): Add lead `https://falcodent.pl/` → after the audit the lead reaches `NEEDS_APPROVAL` with `offer.kind 'standards'`, no MvpProject, no model call in the worker log; Add lead of a one-page site (`https://example.com/` or another `ONE_PAGE_BROCHURE`) → normal redesign MVP. In Chrome: the queue chip, the Prototype step, the email draft, no new console errors. Do NOT press "Generate redesign anyway" or Approve on real leads (memory: dashboard-store-in-chrome); a write check goes in an uncommitted `e2e/zz-*.e2e.ts` on the throw-away stack (memory: browser-check-temp-e2e-spec), deleted before the gates.
- [ ] **Step 3:** Update the repo docs listed above.
- [ ] **Step 4: Commit** `docs(REV-124): standards offer for complex sites`

Out of this plan (done by the Opus session after merge): `../Revamp-docs` (spec.md lead lifecycle and DTOs, blueprint.md `Lead.offer` and the AI worker branch, AGENTS.md docs, milestones.md, `npm run docs:openapi` + redocly, `npm run docs:index`), the Linear decision-log entry, and the follow-up ticket for the inbound owner page.
