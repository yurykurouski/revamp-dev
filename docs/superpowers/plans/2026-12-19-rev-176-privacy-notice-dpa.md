# REV-176: Privacy Notice, Data Processing Agreement and the final owner consent text

Ticket: [REV-176](https://linear.app/revamp-proect/issue/REV-176/write-privacy-notice-and-data-processing-agreement)
Branch: `ymorpheus/rev-176-privacy-notice-dpa`

## Decisions (user, 2026-12-19)

* **Scope: documents + product.** Write the Privacy Notice and the DPA; publish the notice as a public page linked from the owner pages, the consent panel, the sign-in pages and both email footers; replace the draft owner consent text with a final `v3` in all five app languages. Enforcing new retention in code (TTLs, anonymisation, salt) is **not** in this ticket: the documents state each period honestly as *enforced* or *planned*, and the planned ones become follow-up tickets.
* **Countries:** Poland and Lithuania (the EU markets in the fixtures). Belarus and Russia are noted as out of scope for outreach.
* **Controller identity:** placeholders only: `[Operator legal name]`, `[Operator address]`, `[privacy contact email]`. No personal name, address or email anywhere in the repository.
* **Language:** English for the documents. The consent text `v3` is in en, pl, lt, be, ru (machine-assisted translations, flagged for native and legal review in the docs).
* **Not legal advice.** Every document starts with a short notice that it is a diploma-project draft that a lawyer must review before a real launch.

## Facts the documents must match (verify each in code before writing it; correct the plan, not the facts)

* Data subjects and data (see Revamp-docs `database-expertise.md` §4.6 data dictionary and §11 personal data, `ba-expertise.md` GDPR section, README owner sections):
  * **Business contacts** found by discovery (OSM Nominatim/Overpass) or Add lead and extracted by deterministic code from the public website: business name, address, `contactEmail`, `contactPhone`/`phoneE164`, `ownerName`, `extractedContacts`, site content, screenshots, audit results. A sole trader's contact identifies a natural person.
  * **Email recipients**: tracking events (`analyticsevents`: open, click, pageview, dwell, unsubscribe, …) with `ipHash` (SHA-256 of IP + `IP_SALT`, never the raw IP) and raw `userAgent`.
  * **Owners using the public check** (`ownerrequests`): confirmed email, consent record (exact text, version, time, address, HMAC of the IP), withdrawal token hash, owner prototype.
  * **Studio users**: email, name, scrypt password hash, role, invitations (token hash), interests (`interests`), lot reservations and ledger (Stripe ids and amounts; no card data).
  * **Platform-wide registry** (`businesses`, opt-out / suppression list) shared by all studios so an opt-out applies to every studio.
  * **Logs** (Loki in production via the monitoring profile; check its retention config) and the worker log line that prints the recipient address, if it still exists.
* Processors / recipients to list (check each is really called and from where): hosting (Hetzner, Germany, REV-211), Stripe (test mode; payments), Cloudflare Turnstile (public check captcha), the LLM providers actually supported (`LLM_PROVIDERS`: Anthropic, OpenAI, Google; and the local Claude CLI which also calls Anthropic). State exactly what goes to the model: page text, screenshots and design data of the public website; contacts are replaced by placeholders in the generated page, but a screenshot or page text can still show a published phone or email. OSM Nominatim/Overpass receive search areas, not personal data. Email delivery is simulated (REV-221): no email provider today; say so.
* Existing rights mechanisms: one-click unsubscribe (`List-Unsubscribe`, RFC 8058) that opts the business out for every studio; `UNSUBSCRIBED` is terminal; owner consent withdrawal link from the confirmation email (REV-258) with pro-rata refund to the studio; HITL: no email leaves without operator approval; no automated decision with legal effect.
* Known gaps (from `database-expertise.md` §11; re-check each): default `IP_SALT` fallback in code and missing from `.env.example`; recipient address in a worker log; no TTL on `analyticsevents`; no "anonymise / erase a lead" operation; `revamp_read` sees contacts unmasked.

## Part A: documents

### A1. Revamp-dev `docs/legal/privacy-notice.md` (new; the canonical public text)

Header: title, `Version 1.0`, `Effective 2026-12-19`, the not-legal-advice notice. Sections:

1. Who we are and how to contact us (placeholders), and that each studio is a separate controller for its own outreach.
2. Whose data and where it comes from (Art. 13 and 14 GDPR): the subject groups above, and the public sources.
3. What we use it for and the lawful basis (one table: purpose → data → basis):
   * studio prospecting of businesses: **legitimate interest, Art. 6(1)(f)**, with a short balancing summary (public business data, B2B, HITL, opt-out everywhere), and the national e-marketing rules of A4 on top;
   * owner request and consent to be contacted by one studio: **consent, Art. 6(1)(a)**;
   * studio accounts, lots and payments: **contract, Art. 6(1)(b)**; accounting records: **legal obligation, Art. 6(1)(c)**;
   * security, abuse prevention (captcha, rate limits, hashed IPs): **legitimate interest**;
   * keeping the suppression list so an opt-out holds: **legal obligation / legitimate interest**.
4. Who receives it (processors and their country; transfers outside the EEA with the safeguard: EU-US Data Privacy Framework or Standard Contractual Clauses).
5. How long we keep it: the retention table from A3 (only the periods, not the enforcement column).
6. Your rights (access, rectification, erasure, restriction, objection incl. the absolute right to object to direct marketing, portability, withdraw consent, complaint to the supervisory authority: UODO (Poland), VDAI (Lithuania)), and how to use them (privacy contact; the unsubscribe link; the withdrawal link).
7. Automated processing: model-assisted audits and page drafts; a person reviews and approves every email; no decision with legal or similarly significant effect.
8. Cookies and storage: what the dashboard and public pages store (check: sign-in token, language, theme in `localStorage`; Turnstile on the check page); no advertising trackers. Tracking pixel and click redirects in outreach emails.
9. Security measures (short; the full list is DPA Annex II).
10. Changes to this notice and version history.

Keep the Markdown simple (headings, paragraphs, bullet lists, tables, links, bold) because the dashboard renders it (B1).

### A2. Revamp-dev `docs/legal/dpa.md` (new): Data Processing Agreement between the platform and a studio

* Roles: for the studio's workspace (its leads, audits, MVPs, campaigns, outbox, events of its campaigns) the **studio is the controller and the platform the processor**. For the platform-wide registry and suppression list, the owner check and consent flow, the market (lots, demand) and platform accounts, the **platform is an independent controller** (say why: it decides purposes and means). Not joint controllers; explain briefly.
* Clauses mirroring Art. 28(3) GDPR: subject matter and duration; processing only on documented instructions; confidentiality; Art. 32 security; sub-processors (general authorisation, list in Annex III, notice before a change, right to object); assistance with data-subject requests and DPIAs; personal data breach notice without undue delay and at most **48 hours** after becoming aware; deletion or return at the end (export on request, deletion within **30 days**, except the suppression entry and accounting records); audits and information; liability and governing law as placeholders.
* Annex I: processing details (subjects, categories, purposes, duration). Annex II: technical and organisational measures that really exist (tenant isolation `scopeFor`, least-privilege MongoDB users, scrypt passwords, hashed tokens, hashed/HMAC IPs, TLS, files on a separate host, read-only containers with dropped capabilities, image scanning, backups if any (check), HITL approval, model never sees contacts in the generated page). Annex III: sub-processors (as in A1 §4).

### A3. Revamp-docs `privacy.md` (new, English; the internal working document)

1. Purpose and links to the two public documents (GitHub URLs of `docs/legal/*.md` on main).
2. **Data inventory** table, one row per collection or store: data, subjects, source, purpose, lawful basis, retention, deletion mechanism, **enforced in code?** (yes, with the mechanism / no, follow-up ticket).
3. Roles (summary of A2) with a small diagram in text or a table.
4. **Retention schedule** (proposed values; mark each enforced or planned):

   | Data | Period |
   |---|---|
   | Lead contacts and audits of a studio | while the studio keeps the lead, at most 24 months after the last activity; immediately unusable after opt-out |
   | Tracking events | 12 months |
   | Owner request never confirmed | until its confirmation link expires (`OWNER_CONFIRMATION_HOURS`) plus 30 days |
   | Consent record | while the consent is active, then 3 years after withdrawal or end (proof of consent) |
   | Suppression / opt-out entry | indefinitely, minimal data (needed to honour the opt-out) |
   | Studio user account | until deletion, then 30 days |
   | Payment and ledger records | 5 years from the end of the financial year (accounting law) |
   | Owner prototype | until withdrawal or the existing sweep deletes it |
   | Logs | the configured Loki retention (state the real value) |

5. **Opt-out and consent withdrawal process**: step by step for the recipient (unsubscribe), the owner (withdrawal link), a data-subject request by email (manual today: who does what, within one month), and what each step changes in the data (statuses, suppression, rights ended, refunds).
6. **Marketing email rules: Poland and Lithuania** (research with official sources; cite article numbers and links):
   * Poland: GDPR plus the Electronic Communications Law (Prawo komunikacji elektronicznej, in force 10 Nov 2024), which took over the prior-consent rules of the former Act on Providing Electronic Services (art. 10) and the Telecommunications Law (art. 172). Verify the article number (expected art. 398) and whether prior consent applies to legal persons and sole traders (expected: to all end users, so cold B2B email to Polish businesses needs prior consent). State the consequence for Revamp: outbound to Polish businesses only after consent; the inbound owner flow is the compliant channel.
   * Lithuania: GDPR plus the Law on Electronic Communications (Elektroninių ryšių įstatymas), art. 69 (verify): prior consent for direct marketing by email, the existing-customer exception, and whether it covers legal persons; supervisory authorities (VDAI for personal data, RRT for e-communications).
   * A short note that Belarus and Russia are out of scope, and that every new market needs this review.
   * The not-legal-advice notice and "to review with a lawyer before launch".
7. Known gaps and follow-ups (the re-checked list above), each with the follow-up ticket number once created.
8. Consent text history: v1, v2 (drafts), v3 (final, five languages, machine-assisted translations to review by native speakers).

Also in Revamp-docs: `database-expertise.md` §11: add a pointer to `privacy.md` and fix any line the re-check proved wrong; `ba-expertise.md`: the R3 row and constraint C2 point to `privacy.md` for the PL/LT findings; `README.md` of the docs repo / `AGENTS.md` docs map if they list documents; regenerate `INDEX.md` with `npm run docs:index` from Revamp-dev. (I, Opus, commit Revamp-docs after the merge; the implementer prepares the edits in the docs repo but does not commit or push there.)

### A4. The thesis (`ba/content/sections.js`)

* In the personal-data paragraph (around line 770) and risk R3 / constraint C2: add one or two sentences on the Privacy Notice, the DPA roles (studio controller, platform processor for the workspace and controller for the registry), the retention schedule and the PL/LT finding.
* Add an appendix listing the two documents (title, version, location) with a short summary of the roles and lawful bases. Follow how the existing appendices are declared in `sections.js`.
* Run `npm run build` in `ba/` (the docx is not committed) and check it builds; report the output.

## Part B: product

### B1. Public privacy page

* Route `ROUTES.privacy = '/privacy'` (public, no sign-in), page `PrivacyPage` lazy-loaded like the other public pages, inside `PublicPageShell`.
* Content: `docs/legal/privacy-notice.md` imported with Vite `?raw` (check `tsconfig`/`vite-env.d.ts` support `*.md?raw`; add the module declaration if needed) and rendered by a small renderer `components/legal/MarkdownDocument.tsx` that turns the supported subset (headings h1–h3, paragraphs, bullet lists, tables, links, bold, inline code) into MUI elements. Never `dangerouslySetInnerHTML`; links: only `http(s)` and `mailto:`, external ones with `rel="noopener noreferrer" target="_blank"`; anything unsupported renders as plain text. Theme tokens only.
* The page is English. In the other four languages a one-line note above it (i18n key, translated) says the notice is published in English.
* Tests: the renderer (each element type, link filtering, unsupported syntax as text, no HTML injection: `<script>` in the source shows as text), the page renders the notice's title and version and every `##` heading of the file, the note appears in `pl` and not in `en`, route reachable without a session.

### B2. Links to the notice

* `PublicPageShell`: a footer link "Privacy notice" on every public owner page (check, request, confirm, withdraw) and the privacy page itself (not a link to itself: plain text or hidden there).
* `AuthPage` (sign-in, register) and `InvitePage`: the same link under the form.
* `OwnerConsentPanel`: a link to the notice next to the consent text.
* Owner confirmation email (`apps/api/src/services/owner-confirmation-email.ts`): a footer line with `${PUBLIC_APP_URL}/privacy` in text and HTML.
* Outreach email (`apps/workers/src/services/email.service.ts` footer): one line naming that the email was prepared with Revamp and linking the platform notice. The workers have no `PUBLIC_APP_URL` today: add it to the workers env schema (same default as the API, `http://localhost:5173`), `.env.example`, the compose files and the production env that pass app settings (follow how `PUBLIC_API_URL` reaches the workers), and the README env table. Keep the studio as the named sender.
* Tests for each: the link text and the exact URL in rendered pages and in both emails (text and HTML).
* i18n: new keys in all five locales (`legal.privacyLink`, `legal.englishOnlyNote`, …); `locales.spec.ts` must stay green.

### B3. Owner consent text v3

* `packages/shared-types`: `OWNER_CONSENT_TEXT_VERSIONS = ['v1', 'v2', 'v3']`, `OWNER_CONSENT_TEXT_VERSION = 'v3'`. v1 and v2 stay as stored drafts (`draft: true`, `pendingTicket` removed or kept; they are historical, say so in their comment). v3 is final: `draft: false`, one text per language of `OPERATOR_LOCALES`, each with the `{email}` placeholder. Change the `OWNER_CONSENT_TEXTS` shape so v1/v2 keep their single English text and v3 maps language → text (or add a `textFor(version, language)` helper; keep `renderOwnerConsentText(version, email, language = 'en')` working for old callers).
* v3 wording (English master; translate faithfully into pl, lt, be, ru):
  > I speak for this business and I ask Revamp to pass my request to one web design studio. Exactly one studio may contact me, only at {email}, about a new website, and it will give its name in its first email. Revamp processes my data as described in its privacy notice. I can withdraw this consent at any time with the withdrawal link in Revamp's confirmation email to that address; after that no studio will contact me through Revamp.
* API: `GET /public/checks/:viewToken` takes an optional `lang` query (validated against `OPERATOR_LOCALES`, default `en`) and returns `consentOffer { textVersion, language, text }`. `POST …/consent` body `{ accepted: true, textVersion, language? }` (default `en`); the stored consent gets the exact rendered text and a new `consent.language` field. Keep the existing checks (`OWNER_CONSENT_TEXT_OUTDATED` for v1/v2 now).
* `packages/validation`: the query and body schemas; `packages/db` `OwnerRequest` schema: `consent.language` (enum `OPERATOR_LOCALES`, optional so stored v1/v2 consents stay valid); the Mixed/strict rules of `packages/db/AGENTS.md` apply. OpenAPI registry and the contract test updated; regenerate `openapi.yaml` the usual way (never edit it by hand).
* Dashboard: `OwnerRequestPage` / `OwnerConsentPanel` request the view with the current language and send `textVersion` and `language` back; when the language changes, refetch so the shown text matches what is sent.
* Tests: shared-types (v3 final for every language, placeholder present in each, v1/v2 unchanged), validation (lang and body), API service and route (language default, each language stored exactly, outdated v2 → 409), db schema (language enum, old records valid), dashboard panel (shows the text for the current language, sends it back), the contract test.
* Docs: README owner consent paragraph (the text is final, v3, five languages), `packages/db` data dictionary line via Revamp-docs `database-expertise.md` (`consent.textVersion` v1/v2/v3, `consent.language`).

## Verification

* Gates: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 warnings), `npm test`, `npm run build`, and `npm run test:e2e` (public pages and the consent flow change).
* Browser check (Opus): `/privacy` in en and pl, the footer links, the consent panel text in two languages.
* Grep the branch for any real personal name, address or email in the new documents: only placeholders.

## Follow-up tickets (Opus creates them after the merge)

1. TTL / sweep for `analyticsevents` (12 months) and the other planned retention periods.
2. Data-subject request tooling: erase or anonymise a lead and its audits, MVP and campaign; export a subject's data.
3. Require a random `IP_SALT` in production (no code default) and add it to `.env.example`.
4. Mask the recipient address in the worker log (if still present).
5. Native and legal review of the v3 translations and of the documents before a real launch.
