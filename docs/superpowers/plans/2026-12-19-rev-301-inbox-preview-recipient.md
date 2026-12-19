# REV-301: the inbox preview shows the real recipient (plan)

Ticket: [REV-301](https://linear.app/revamp-proect/issue/REV-301). Branch `ymorpheus/rev-301-inbox-preview-recipient`.

## Cause

`apps/dashboard/src/components/EmailDraftEditor.tsx` (~line 198) renders
`To: {lead.phone || 'Business owner'} <info@{lead.domain}>`. The API already returns the lead's `contactEmail`, `ownerName`
and `tags` (`packages/validation/src/responses/leads.ts`), but `mapServerLead` (`apps/dashboard/src/api/leads.ts`) drops
them, so the dashboard cannot show the real recipient. Approval sends to `Lead.contactEmail`
(`OutreachService.approve`: `recipientEmail: existing.contactEmail`).

## Changes (dashboard only; no API change)

1. `ILeadItem` gains `contactEmail?: string`, `ownerName?: string` and `emailGuessed: boolean`
   (`tags` includes `EMAIL_GUESSED_TAG` from `@revamp/shared-types`: the address is an `info@<domain>` guess the audit
   replaces). `mapServerLead` fills them. Update any test helper that builds an `ILeadItem` (`makeLead` in
   `renderHelpers.ts` and others the typechecker finds).
2. A small pure helper (e.g. `utils/emailRecipient.ts`): `recipientOf(lead) → { name, address } | null`:
   `address` = `lead.contactEmail` (trimmed; absent or empty → `null`); `name` = `ownerName` (trimmed) else
   `businessName`. Never the phone number, never a constructed address.
3. `EmailDraftEditor` "To" line:
   * with an address: `To: <name> <address>`;
   * when `emailGuessed`: the same line plus a quiet caption "Guessed address: replaced when the audit finds one"
     (the guess is what the API would send to today, so the preview shows it, flagged);
   * no address: "To: no contact email. Add one before approval" in the warning text color (approval answers
     `409 NO_CONTACT_EMAIL`).
   Theme tokens only (dashboard AGENTS.md); five locales (`email.noRecipient`, `email.guessedRecipient`); remove
   `email.businessOwner` if it becomes unused (and from every locale; the locale-parity test must pass).
4. Tests (`.spec.ts`, `createElement`):
   * `emailRecipient.spec.ts`: owner name wins; business name fallback; whitespace-only owner name; no address;
     the phone number is never used.
   * `EmailDraftEditor.spec.ts`: the three rendered states (owner name, business name, no address) and the guessed
     caption; the text `info@<domain>` never appears when `contactEmail` differs.
   * `leads` mapping test: `contactEmail`, `ownerName`, `emailGuessed` mapped from a server lead.
5. No doc change expected beyond a README line if the review section describes the preview (check).

## Verification

All gates; `npm run test:e2e` (dashboard change). Browser check on the e2e stack (temporary spec, deleted before the
gates): the demo lead's email step shows `To: Demo Fitness Club <info@fitness-club.test>` (or the seeded owner name if
the demo lead has one), no phone number, no page errors.
