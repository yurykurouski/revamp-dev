# REV-298: country rules for marketing email before approval (Poland, Lithuania)

Ticket: [REV-298](https://linear.app/revamp-proect/issue/REV-298/apply-per-country-email-marketing-rules-before-approval-poland)
Branch: `ymorpheus/rev-298-country-email-rules`

## Step 0 (Opus, before the implementer starts): confirm the law

Revamp-docs `privacy.md` §6 marks points as not confirmed. Before implementing, Opus fetches the official texts and records the result in `privacy.md` §6:
* Poland, Prawo komunikacji elektronicznej (Dz.U. 2024 poz. 1221) art. 398 on isap.sejm.gov.pl: prior consent for direct marketing by email; does it cover legal persons (expected: yes, all end users)?
* Lithuania, Elektroninių ryšių įstatymas art. 81 on e-seimas.lrs.lt: consent for natural persons, opt-out for legal persons, the existing-customer exception, and the effective date of the current wording (22 April or 1 July 2026).
If the official text contradicts the rule table below, Opus updates this plan and asks the user before implementation.

## Rule table (`packages/validation/src/email-marketing-rules.ts`, one place, tested)

| Country | Without owner consent | With owner consent (inbound) |
|---|---|---|
| `PL` | refused: `409 MARKETING_CONSENT_REQUIRED` | allowed |
| `LT` | allowed only when the operator confirms the business is a legal person (not a sole trader); the confirmation is stored | allowed |
| other / unknown | allowed (GDPR legitimate interest + opt-out); the review shows "country not checked" | allowed |

"Owner consent" means the lead's business has a `CONSENTED` owner request linked to this studio's right (REV-257); find the exact link in the code (`contactrights.source === 'INBOUND'` / `ownerRequestId`).

## Changes

1. **Country of a lead**, deterministic, no model: a new `Lead.countryCode` (ISO 3166-1 alpha-2, optional) set at creation in this order: the discovery result's country (Nominatim/Overpass/Google Places give it; store it at import), the address the audit extracted (country name or postal format only if unambiguous), the domain's ccTLD (`.pl`, `.lt`, …; generic TLDs give nothing). A backfill script for existing leads (same order; `--apply` flag; skips nothing but writes only `countryCode`). Schema in `packages/db`, type in shared-types, data dictionary.
2. **Approval check** in `OutreachService.approve` (REV-64 service): evaluate the rule before the transaction; `PL` without consent → `AppError(409, MARKETING_CONSENT_REQUIRED)` (new code in `API_ERROR_CODES` and blueprint §5); `LT` without consent → requires `recipientIsLegalPerson: true` in the approve body (Zod), stored on the campaign (`EmailCampaign.legalBasis = { rule, country, recipientIsLegalPerson?, consentRequestId? }`), otherwise `409 LEGAL_PERSON_CONFIRMATION_REQUIRED`. Test sends (to the studio's own address) are not affected.
3. **Dashboard review**: the Approve area shows the lead's country and the rule: PL without consent → Approve disabled with the reason; LT → a required checkbox "This business is a company, not a sole trader"; unknown → a quiet note. i18n in five locales; component tests; `ReviewActionBar` flow through `useReviewActions` (dashboard AGENTS.md rules).
4. **Demo data and e2e**: check the countries of `demo-seed` leads; e2e specs never click Approve, but if a spec asserts Approve is enabled for a Polish demo lead, give that lead an inbound consent in the seed or a non-PL country, and keep the dataset rules of `packages/db/AGENTS.md`.
5. OpenAPI (approve body, new error codes), contract test, README (approval section), `apps/api/AGENTS.md`. Revamp-docs (Opus, after merge): `privacy.md` §6 enforcement, gap 6 → done; `spec.md` approve endpoint.

## Tests

Rule table (each country × consent × confirmation), country derivation (each source and precedence, generic TLD → none), backfill (dry run and `--apply`), approve service and route (PL refused, PL with consent allowed, LT needs confirmation and stores it, unknown allowed), dashboard panel states.

## Verification

All gates, `npm run test:e2e`, Opus browser check on the e2e stack (review of a PL lead without consent, an LT lead, an unknown-country lead; no real Approve click outside a temporary e2e spec).
