# REV-300: record the legal and native-speaker review (plan)

Ticket: [REV-300](https://linear.app/revamp-proect/issue/REV-300). The operator confirmed on 2026-12-19:

* the lawyer and native-speaker review approved consent text v3 (en, pl, lt, be, ru), the Privacy Notice and the DPA **as they are**: no wording change, so **no consent v4**;
* the open legal points are confirmed as written: Polish Art. 398, Lithuanian Art. 81 (prior consent for natural persons incl. sole traders; legal persons with an easy refusal), and the transfer safeguards of the providers (EU-US Data Privacy Framework or Standard Contractual Clauses);
* the "draft, not legal advice" banner is removed;
* the operator placeholders stay until a real launch.

## Steps

1. `docs/legal/privacy-notice.md`: remove the draft banner; replace it with one line "Reviewed by a lawyer on 2026-12-19." Remove the sentence "These points are summarised from secondary sources and still need a lawyer's confirmation." Bump to **Version 1.4** with a history row "Reviewed by a lawyer and native speakers; draft notice removed; no change to what is processed". Keep the placeholders.
2. `docs/legal/dpa.md`: same banner change (add a version or date line only if the document has one). In Annex III / the sub-processor table, replace "safeguard to be confirmed: …" / "Safeguard to be confirmed" with "EU-US Data Privacy Framework or Standard Contractual Clauses in the provider's data processing terms" (Stripe and Cloudflare: also "United States").
3. `packages/shared-types/src/index.ts`: the comment over `OWNER_CONSENT_TEXTS_V3` says the translations were reviewed by native speakers and a lawyer on 2026-12-19; any later wording change is a new version (v4), never an edit of v3. **No text change** in the consent strings (a test must keep v3 byte-identical: add one if none pins it, e.g. a hash of each language).
4. Dashboard: `PrivacyPage.spec.ts` asserts /not legal advice/; change it to assert the banner is gone and the review line is shown. Check the i18n strings and the `/privacy` page for any other "draft" wording.
5. `ba/content/sections.js` (line ~950 and the legal tab): say the documents were reviewed by a lawyer; keep the placeholders sentence. Rebuild the BA docx only if the repo has a script whose output is committed (report what you did).
6. README / AGENTS.md: any "draft" or "must be reviewed" wording about the legal documents or consent v3 updated.
7. Tests and gates as usual; `test:e2e` (the /privacy page changes).

Revamp-docs (Opus, after merge): `privacy.md` header banner, §6 points marked confirmed, gaps 9 and 10 closed; consent text history v3 "reviewed".
