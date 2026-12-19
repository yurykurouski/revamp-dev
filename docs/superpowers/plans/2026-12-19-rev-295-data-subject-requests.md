# REV-295: data-subject requests: find, export and erase a person's data

Ticket: [REV-295](https://linear.app/revamp-proect/issue/REV-295/data-subject-requests-erase-or-anonymise-a-lead-export-a-persons-data)
Branch: `ymorpheus/rev-295-data-subject-requests`

## Goal

A platform administrator answers an access, portability or erasure request in minutes instead of by hand in MongoDB. Every action is recorded. The opt-out keeps working after an erasure.

## Design

### 1. One erase/anonymise module in `@revamp/db` (`packages/db/src/privacy/`)

Used by the API now, by the retention sweep (REV-294) and the restore re-apply (REV-299) later, so it lives in the shared package.

* `findSubjectData({ email?, domain? })`: returns, per collection, the matching records with their ids: `users` (by email), `leads` (contactEmail, extractedContacts, `recipientEmail` of campaigns, domain), `audits` / `mvpprojects` / `emailcampaigns` / `analyticsevents` of those leads, `ownerrequests` (confirmation and consent email, domain), `businesses` (domain), `suppressedaddresses` (by the same hash the suppression uses: compute it, never store the raw query), `interests`, `invitations` (email), `contactrights` / `lots` / `lotreservations` / `ledgerentries` linked to those businesses or users (listed, never erased). Read the models and their indexes first; match emails case-insensitively the same way the code normalises them.
* `exportSubjectData(found)`: plain JSON of the personal fields (no password hashes, token hashes, Stripe secrets), with collection names and ids.
* `eraseLead(scope-free leadId)`: in one transaction: delete the lead, its audits, MVP project, campaign (with outbox) and analytics events; return the storage keys to delete (MVP pages, screenshots, outreach images: find every bucket/prefix a lead writes to in the workers). Storage deletion runs after the commit and is idempotent; a failure is logged and retried by the caller, never rolls back the DB.
* `anonymiseBusiness(businessId)`: clear contact fields (email, phone, owner name, extracted contacts, address if it is a sole trader's? keep the business name and domain because the registry and the opt-out need them); keep `optedOutAt`.
* `eraseOwnerRequest(id)`: delete the request and its platform emails and its prototype files, except when its consent is linked to a live right or lot: then only the email fields are replaced by the suppression hash and the request is marked erased (decide with the code; report).
* `anonymiseUser(userId)`: refuse (`409`) when the user is the only owner of a studio with other members or live reservations; otherwise remove memberships, set email to `erased-<id>@invalid.local`, drop name and password hash, so sign-in fails and old tokens are refused (check `requireAuth` reloads the user). Records the user created keep the id only.
* **Never** delete: `ledgerentries`, `lotreservations` amounts, `rightrefunds` (accounting, 5 years), the suppression entry. Ledger rows keep ids only (verify they hold no email).
* Every function writes one `privacyrequests` record (new model in `packages/db`, schema rules of `packages/db/AGENTS.md`): `{ kind: 'lookup'|'export'|'erase', subjectHash (HMAC of the normalised email/domain, never the raw value), actorUserId, counts per collection, ids erased, createdAt, completedAt, error? }`. REV-299 reads it to re-apply erasures after a restore.

### 2. API (platform admin only)

Under the existing admin router and `requirePlatformAdmin`: `POST /admin/privacy/lookup { email? | domain? }` (exactly one; Zod in `@revamp/validation`), `POST /admin/privacy/export` (same body; returns the JSON as a download), `POST /admin/privacy/erase { email? | domain?, confirm: '<the same value>' }`. Errors through `AppError` and new `API_ERROR_CODES` only where needed (e.g. `PRIVACY_ERASE_BLOCKED` with details). OpenAPI operations, response schemas and contract-test calls (lookup and export on demo data; erase on a throw-away record created in the test).

### 3. Dashboard

A "Privacy requests" section on the existing admin page: one input (email or domain), Look up → counts per collection, Export (downloads JSON), Erase behind a dialog that asks to type the value again and lists what stays (suppression, accounting). Theme tokens, i18n in five locales, component test per `apps/dashboard/AGENTS.md`.

## Tests

* `packages/db` real-MongoDB spec: find by email and by domain across collections; export omits secrets; `eraseLead` removes exactly the lead's records and returns storage keys; ledger and suppression untouched; a second erase is a no-op; `anonymiseUser` blocks the sole owner with members; sign-in refused afterwards; the `privacyrequests` record holds a hash, never the raw value.
* API route tests: 403 for non-admins (route-auth guard spec), validation, the confirm mismatch, export content-type.
* Tenant isolation: the module is platform-level by design; add it to the `tenant-guard.spec.ts` allow-list with a reason, and assert the API never reaches it outside `requirePlatformAdmin`.

## Docs

README (admin section), `apps/api/AGENTS.md`, `packages/db/AGENTS.md` (the privacy module and `privacyrequests`). Revamp-docs (Opus, after merge): `privacy.md` §5 (process: manual → tool), §2 inventory row for `privacyrequests`, gap 4 → done; `database-expertise.md` data dictionary.

## Verification

All gates, `npm run test:e2e` (admin page changed), and an Opus browser check on the throw-away e2e stack (lookup and export on demo data; erase only on a record created for the check).
