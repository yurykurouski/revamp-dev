# REV-255 (E4.2) Owner Address Confirmation Implementation Plan

> **For agentic workers:** Executed by ONE `implementer` agent (Sonnet, `.claude/agents/implementer.md`) task by task, TDD: write each test, **run it and watch it fail**, then implement. Steps use checkbox (`- [ ]`) syntax. Report every deviation.

**Goal:** On an AUDITED owner request, the owner picks an email address that belongs to the business. The platform records a confirmation email with a single-use link in a **simulated** platform outbox. Opening the link moves the request to `CONFIRMED`. The platform admin sees the outbox on the admin page, labelled "Simulated – not delivered".

**Architecture:**
- The API writes the request change and the outbox message in one MongoDB transaction (`@revamp/db` helper). No queue is involved, because nothing is delivered (REV-221's rule, for platform mail).
- Address rules are a pure function in `@revamp/validation`, so REV-259's form can reuse them.
- The admin page gets an "Outbox" tab.

**Tech Stack:** Express, Zod, Mongoose (real-Mongo tests), Redis limiter (REV-254 `createKeyedRateLimiter`), React + MUI v9 + React Query + i18next, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-e4-inbound-owner-flow-design.md` §6.2, §10; ticket [REV-255](https://linear.app/revamp-proect/issue/REV-255). Builds on REV-254 (`apps/api/src/services/owner-check.service.ts`, `packages/db/src/owner-requests.ts`, `apps/api/src/routes/public.routes.ts`).

## Global Constraints

- **Delivery is simulated.**
  - Nothing is sent: no SMTP and no queue.
  - The stored message has `deliveryMode: 'SIMULATED'` (reuse `EMAIL_DELIVERY_MODES`).
  - No API text or UI text may say the email was delivered or "sent to your inbox". The owner response says the message was *recorded*.
- **Tokens and statuses.**
  - Confirmation tokens: `generateOwnerToken()` (32 bytes, base64url). Only `hashOwnerToken(token)` is stored.
  - Lifetime: `OWNER_CONFIRMATION_HOURS` (1–72, default 24).
  - Single use.
  - The raw token appears only in the outbox message's link and text.
  - Every status write is an atomic `status: { $in: ownerRequestStatusesInto(to) }` filter. Never keep a local status list.
- **Responses and errors.**
  - Public responses never reveal studios, holds, rights, leads or lots (REV-254 rule). Errors are `AppError` with codes in `API_ERROR_CODES`.
  - New codes:
    - `OWNER_ADDRESS_NOT_ALLOWED` (400)
    - `OWNER_REQUEST_WRONG_STATE` (409, `details.status`)
    - `OWNER_CONFIRMATION_INVALID` (400): one answer for an unknown, expired, used or wrong-state token.
- **New settings (bounds):**
  - `PUBLIC_APP_URL` (URL, default `http://localhost:5173`): the dashboard origin the link points to.
  - `PLATFORM_EMAIL_FROM` (default `Revamp <no-reply@revampdemo.com>`).
  - `OWNER_CONFIRM_RATE_LIMIT` (1–20, default 3) per `OWNER_CONFIRM_RATE_WINDOW_SECONDS` (3600–604800, default 86400).
  - `OWNER_CONFIRMATION_HOURS` (as above).
- **Link format:** `${PUBLIC_APP_URL}/check/confirm#${token}`. The token sits in the fragment so it never reaches server logs or `Referer`. The page itself is REV-259; until then the token can be posted to the API directly.
- **Address rules.** An address is allowed if, case-insensitively after trimming, it equals the audit's `extractedContacts.email`, **or** its domain is the business domain or a subdomain of it.
  - Compare after `normalizeDomain` on both sides.
  - `evil-example.com` and `example.com.evil.net` are **not** allowed for `example.com`.
  - The address must also pass Zod's email check (max 254).
- **Repeat sends.** A new confirmation for the same request (another address, or a resend) replaces the previous token: the old link stops working. It is allowed from `AUDITED` and from `CONFIRMATION_SENT` through a new self-edge `CONFIRMATION_SENT → CONFIRMATION_SENT` in the table.
- **Rate limits.**
  - `POST …/confirmations` is limited per request (key `req:<requestId>`) and per address (key `addr:<hmac of lowercased address>`, the same HMAC key as `requesterIpHash`), plus the REV-254 per-IP limiter.
  - `POST /public/confirm` uses the per-IP view limiter.
- The dashboard uses theme tokens only, all strings in five locales (`en`, `ru`, `be`, `pl`, `lt`), and tests in `.spec.ts` with `createElement` (Vitest ignores `.spec.tsx`).

## Review Focus

1. **A stale link after a resend.** Owner sends to A, then to B; the token of A gives `OWNER_CONFIRMATION_INVALID` and the request stays `CONFIRMATION_SENT`. Test in Task 2.
2. **Two confirms racing on one token.** Exactly one moves the request to `CONFIRMED`; the other gets `OWNER_CONFIRMATION_INVALID`. This holds because the status write is atomic and the filter is on `confirmation.tokenHash` + `confirmedAt` absent. Test in Task 2 (`Promise.all`).
3. **A request still `AUDITING` whose audit just finished.** `POST …/confirmations` syncs with the audit first (as `getOwnerCheck` does), then accepts. A FAILED or EXPIRED request gets 409 `OWNER_REQUEST_WRONG_STATE`. Test in Task 3.
4. **Address look-alikes.** Cases: `x@sub.example.com` allowed; `x@example.com.evil.net`, `x@evil-example.com` and `x@EXAMPLE.COM ` (allowed, trimmed and lowercased) handled; a site email at another domain (`clinic@gmail.com` found on the site) allowed. Test in Task 1.
5. **A request expired after the email was recorded.** Confirming after `expiresAt` gives `OWNER_CONFIRMATION_INVALID`, even with a token that is still inside its 24 h. Test in Task 2.

---

### Task 1: Types, address rule, status edge, schemas

**Files:**
- Modify: `packages/shared-types/src/index.ts` (section 14, REV-254)
- Modify: `packages/validation/src/owner-request.ts`
- Modify: `packages/validation/src/index.ts` (schemas that pick from existing ones go here, as in REV-254)
- Test: `packages/validation/__tests__/owner-request.spec.ts`

**Interfaces — Produces:**
- shared-types:
  - the three error codes
  - `type PlatformEmailKind = 'OWNER_CONFIRMATION'` and `PLATFORM_EMAIL_KINDS = ['OWNER_CONFIRMATION'] as const`
  - `interface IPlatformEmailView { id: string; kind: PlatformEmailKind; deliveryMode: EmailDeliveryMode; from: string; to: string; subject: string; text: string; html: string; createdAt: string }`
  - `IOwnerCheckView` gains:
    - `contactOptions?: { siteEmail?: string; domain: string }` (present from `AUDITED` on)
    - `confirmation?: { email: string; expiresAt: string; confirmedAt?: string }`
  - `interface IOwnerConfirmationRecorded { status: 'CONFIRMATION_SENT'; confirmation: { email: string; expiresAt: string } }`
- validation:
  - the table gains `CONFIRMATION_SENT: [CONFIRMATION_SENT, CONFIRMED, EXPIRED]`
  - `isOwnerAddressAllowed(email: string, businessDomain: string, siteEmail?: string): boolean`
  - `CreateOwnerConfirmationSchema = z.object({ email: z.string().trim().toLowerCase().email().max(254) })`
  - `ConfirmOwnerAddressSchema = z.object({ token: <the 43-char base64url regex from OwnerViewTokenParamsSchema> })`

- [ ] **Step 1: Write failing tests.**
  - The table: `ownerRequestStatusesInto('CONFIRMATION_SENT')` equals `['AUDITED','CONFIRMATION_SENT']`, and `ownerRequestStatusesInto('CONFIRMED')` equals `['CONFIRMATION_SENT']`.
  - `isOwnerAddressAllowed`: every case in Review Focus 4, plus `''`, and a `siteEmail` that is `undefined`.
  - Both schemas: valid and invalid input, and trimming and lowercasing.
- [ ] **Step 2:** `npx vitest run packages/validation/__tests__/owner-request.spec.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** `npm run build --workspace=@revamp/shared-types --workspace=@revamp/validation && npx vitest run packages/validation/__tests__/owner-request.spec.ts` → PASS.
- [ ] **Step 5: Commit** `feat(REV-255): owner address rule, confirmation schemas and resend edge`.

### Task 2: `PlatformEmail` model and the confirmation helpers in `@revamp/db`

**Files:**
- Create: `packages/db/src/models/PlatformEmail.model.ts`
- Modify: `packages/db/src/models/OwnerRequest.model.ts` (`confirmation` subdocument)
- Modify: `packages/db/src/owner-requests.ts`, `packages/db/src/index.ts`, `packages/db/src/data-dictionary.ts`, `packages/db/src/__tests__/data-dictionary.spec.ts`
- Test: `packages/db/src/__tests__/real-mongo.spec.ts`, new `describe('owner address confirmation (REV-255)')`

**Interfaces:**
- `PlatformEmail` (platform-owned, no `tenantId`):
  - `kind` (enum `PLATFORM_EMAIL_KINDS`), `deliveryMode` (enum `EMAIL_DELIVERY_MODES`, required)
  - `from`, `to`, `subject`, `text`, `html` (required; `html` and `text` up to 20000 characters)
  - `ownerRequestId` (ref OwnerRequest)
  - `createdAt` (timestamps, `createdAt` only)
  - Index `{ createdAt: -1 }`.
  - Append-only is **not** required; the message holds a raw token. When the token is replaced or used, the message stays as history; the link simply stops working.
- `OwnerRequest.confirmation`:
  - `email` (lowercased, max 254), `tokenHash` (64 hex), `expiresAt`, `sentAt`, `confirmedAt?`
  - New sparse unique index `{ 'confirmation.tokenHash': 1 }`.
- Produces:
  - `recordOwnerConfirmation(input: { requestId; email; message: { from; subject; text: (token: string) => string; html: (token: string) => string }; ttlHours: number; into: readonly OwnerRequestStatus[]; now?: Date }): Promise<{ request: IOwnerRequestDocument; email: IPlatformEmailDocument } | null>`
    - one transaction
    - generates the token, sets `confirmation` (replacing any previous one) and status `CONFIRMATION_SENT` with filter `{ _id, status: { $in: into }, expiresAt: { $gt: now } }`
    - inserts the `PlatformEmail` with the text and html built from the token
    - returns `null` when the filter matched nothing; the caller decides 409
  - `confirmOwnerAddress(token: string, opts: { into: readonly OwnerRequestStatus[]; now?: Date }): Promise<IOwnerRequestDocument | null>`
    - atomic `findOneAndUpdate`, filter `{ 'confirmation.tokenHash': hash, 'confirmation.confirmedAt': { $exists: false }, 'confirmation.expiresAt': { $gt: now }, expiresAt: { $gt: now }, status: { $in: into } }`
    - sets `status: 'CONFIRMED'` and `confirmation.confirmedAt`
    - returns `null` otherwise
  - `listPlatformEmails({ page, limit }): Promise<{ items: IPlatformEmailDocument[]; total: number }>`, newest first.

- [ ] **Step 1: Write failing tests** (real Mongo):
  - Record from AUDITED: the status becomes `CONFIRMATION_SENT`, `tokenHash` is stored, and the message `text` contains the raw token while no `OwnerRequest` field does.
  - A resend replaces the hash, and the old token's confirm gives null (Review Focus 1).
  - Record from AUDITING, CONFIRMED or expired gives null.
  - Confirm with the right token gives `CONFIRMED` with `confirmedAt`.
  - Confirming the same token twice: the second gives null.
  - Two racing confirms with `Promise.all`: exactly one non-null (Review Focus 2).
  - Confirm after `confirmation.expiresAt` gives null.
  - Confirm after the request's `expiresAt` gives null (Review Focus 5).
  - `listPlatformEmails` returns newest first, paged.
- [ ] **Step 2:** `npx vitest run packages/db/src/__tests__/real-mongo.spec.ts -t "owner address confirmation"` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Same command, plus `npx vitest run packages/db/src/__tests__/data-dictionary.spec.ts` → PASS.
- [ ] **Step 5: Commit** `feat(REV-255): platform outbox and single-use owner confirmation in @revamp/db`.

### Task 3: Public confirmation API, email text, admin outbox API

**Files:**
- Create: `apps/api/src/services/owner-confirmation.service.ts`, `apps/api/src/services/owner-confirmation-email.ts`
- Modify: `apps/api/src/services/owner-check.service.ts` (`contactOptions` and `confirmation` in the view), `apps/api/src/routes/public.routes.ts`, `apps/api/src/routes/admin.routes.ts`, `apps/api/src/config/env.ts`, `apps/api/src/models/` (re-export `PlatformEmail`), `apps/api/src/routes/__tests__/route-auth.spec.ts` (add `'POST /public/checks/:viewToken/confirmations'` and `'POST /public/confirm'`), `tenant-isolation.spec.ts` (classify the new routes)
- Test: `apps/api/src/services/__tests__/owner-confirmation-email.spec.ts`, `apps/api/src/routes/__tests__/public.routes.spec.ts` (new block), `apps/api/src/routes/__tests__/admin.routes.spec.ts` (new block)

**Interfaces:**
- Consumes: Task 1 (`isOwnerAddressAllowed`, schemas, codes); Task 2 (`recordOwnerConfirmation`, `confirmOwnerAddress`, `listPlatformEmails`); REV-254 (`findOwnerRequestByViewToken`, `syncOwnerRequestWithAudit`, `createKeyedRateLimiter`, `rateLimitIpKey`, the HMAC key helper).
- Produces:
  - `renderOwnerConfirmationEmail(input: { link: string; domain: string; expiresAt: Date }): { subject: string; text: string; html: string }`, English only (localized later if REV-259 asks).
    - Subject: `Confirm your address for ${domain}`.
    - The text names the platform (Revamp), says the link confirms the reader speaks for `${domain}` and opens their prototype, says that nothing is shared with any studio until they agree on the next page, gives the expiry time, and says to ignore the email if they did not ask.
    - The HTML is the same content with `domain` HTML-escaped and one link.
  - `requestOwnerConfirmation(viewToken: string, dto: { email: string }): Promise<IOwnerConfirmationRecorded>`:
    1. find the request (404 `OWNER_REQUEST_NOT_FOUND` as in REV-254)
    2. sync with the audit if AUDITING
    3. the status must be in `ownerRequestStatusesInto('CONFIRMATION_SENT')`, else 409 `OWNER_REQUEST_WRONG_STATE` with `details.status`
    4. the address must pass `isOwnerAddressAllowed(email, request.domain, audit.extractedContacts?.email)`, else 400
    5. `recordOwnerConfirmation`; a null result → 409 with the re-read status
  - `confirmOwnerAddressByToken(token: string): Promise<{ status: 'CONFIRMED' }>`; null → 400 `OWNER_CONFIRMATION_INVALID`.
  - Routes:
    - `POST /public/checks/:viewToken/confirmations` → `validateParams`, `validateBody`, per-IP limiter (`public-check-ip`), then per-request (`owner-confirm-req`) and per-address (`owner-confirm-addr`) limiters, then 201.
    - `POST /public/confirm` → `validateBody`, per-IP view limiter, then 200.
    - `GET /admin/platform-emails?page&limit` (admin mount, `AdminLotsQuerySchema`-style query with page and limit only) → `{ items: IPlatformEmailView[], total }`.

- [ ] **Step 1: Write failing tests.**
  - Email renderer:
    - the subject is exact
    - the text contains the link and the domain
    - the HTML escapes `<script>` in a domain-like input
    - no rendered text matches `/delivered|sent to your inbox/i`
  - Routes (real in-memory Mongo, as REV-254's spec does):
    - 201 for a site email and for a domain address
    - 400 `OWNER_ADDRESS_NOT_ALLOWED` for a look-alike
    - 409 `OWNER_REQUEST_WRONG_STATE` for FAILED
    - AUDITING with a completed audit → 201 (Review Focus 3)
    - 404 for an unknown token
    - the 4th confirmation for one request → 429, and the 4th for one address across requests → 429
    - the outbox row exists with `SIMULATED`, and its link is `${PUBLIC_APP_URL}/check/confirm#<token>`
    - `POST /public/confirm` with that token → 200 `CONFIRMED`; again → 400 `OWNER_CONFIRMATION_INVALID`
    - the GET view after confirmation shows `confirmation.confirmedAt` and no raw token anywhere
    - the GET view of an AUDITED request shows `contactOptions`
  - Admin: 200 list for an admin, 403 for a non-admin studio owner, 401 signed out; items newest first.
  - `route-auth.spec.ts` and `tenant-isolation.spec.ts` pass.
- [ ] **Step 2:** `npx vitest run apps/api/src/services/__tests__/owner-confirmation-email.spec.ts apps/api/src/routes/__tests__/public.routes.spec.ts apps/api/src/routes/__tests__/admin.routes.spec.ts apps/api/src/routes/__tests__/route-auth.spec.ts apps/api/src/routes/__tests__/tenant-isolation.spec.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Same command, then `npx vitest run apps/api` → PASS.
- [ ] **Step 5: Commit** `feat(REV-255): owner address confirmation API and admin platform outbox`.

### Task 4: Admin "Outbox" tab in the dashboard

**Files:**
- Modify: `apps/dashboard/src/api/admin.ts` (`listPlatformEmails(page, limit)`), `apps/dashboard/src/hooks/useAdmin.ts` (`usePlatformEmails({ page, limit })`), `apps/dashboard/src/pages/AdminPage.tsx` (add `'outbox'` to `TABS` after `'scans'`)
- Create: `apps/dashboard/src/components/admin/PlatformOutboxTab.tsx`
- Modify: `apps/dashboard/src/i18n/locales/{en,ru,be,pl,lt}.ts` (`admin.tabs.outbox`, `admin.outbox.*`)
- Test: `apps/dashboard/src/components/admin/__tests__/PlatformOutboxTab.spec.ts`, `apps/dashboard/src/api/__tests__/` (the request), and the i18n key-parity test that already exists

**Behaviour:**
- A table: date (`formatDateTime`), to, subject, kind, and a `Chip` "Simulated – not delivered" on every row (`admin.outbox.simulated`).
- `Pagination` at 20 per page.
- Clicking a row opens a `Dialog` with the **text** body in a `<Box component="pre">` (no HTML rendering, so no injection surface) and a "Copy link" button (`navigator.clipboard.writeText` of the first `https?://` URL in the text).
- Empty, loading (`Skeleton`) and error (`Alert` with `marketErrorMessage`) states.
- The tab note says plainly that delivery is simulated, as `simulatedNote` does for studios.

- [ ] **Step 1: Write failing tests** (`.spec.ts`, `createElement`, mocked hook as in `SimulationTab.spec.ts`):
  - rows render with the simulated chip
  - the empty state
  - the error state
  - clicking a row shows the text in a `pre` and no HTML element from `html`
  - copy-link calls the clipboard with the URL
  - the API module calls `GET /admin/platform-emails?page=1&limit=20`
- [ ] **Step 2:** `npx vitest run apps/dashboard/src/components/admin/__tests__/PlatformOutboxTab.spec.ts` → FAIL.
- [ ] **Step 3: Implement.** Theme tokens only, no hex colours.
- [ ] **Step 4:** Same, plus `npx vitest run apps/dashboard` → PASS (the i18n parity test included).
- [ ] **Step 5: Commit** `feat(REV-255): admin outbox tab for simulated platform emails`.

### Task 5: Settings, docs in this repo, gates

- [ ] **Step 1: Docs.**
  - `.env.example`: a REV-255 block with the four settings and their bounds.
  - `README.md`: the endpoints and the admin Outbox tab.
  - `apps/api/AGENTS.md`: the platform outbox is the only platform-sent mail and is simulated; owner confirmation tokens are single-use and hashed; the address rule lives in `@revamp/validation`.
  - `apps/dashboard/AGENTS.md`: the admin Outbox tab renders text only.
  - `packages/db/AGENTS.md`: `PlatformEmail` and the `confirmation` subdocument.
- [ ] **Step 2: Gates**, all green:
  - `npm run build:packages`
  - `npm run typecheck`
  - `npm run lint` (0 errors, no new warnings)
  - `npm test`
  - `npm run build`
- [ ] **Step 3: Commit** `docs(REV-255): owner address confirmation settings and rules`.
- **Do not** run the end-to-end or Chrome check; the Opus session does both after your report.

## After the implementer (Opus session)

- **End to end on the isolated stack** (in-memory replset :27118, Redis DB 13, API :4100, Vite :5174, `PUBLIC_APP_URL=http://localhost:5174`). Workers run only to finish one audit, then stop. Steps:
  1. check
  2. AUDITED
  3. confirmation to a domain address
  4. read the message in the admin Outbox tab in Chrome as a `PLATFORM_ADMIN_EMAILS` user
  5. POST the token
  6. CONFIRMED
  7. refusals
- One Opus review, then the PR, merge, `npm test` on main, and docs in `../Revamp-docs`:
  - `spec.md` §3.14
  - `blueprint.md` §5.11 and the error codes
  - `database-expertise.md`: `platformemails`, the `ownerrequests.confirmation` fields, indexes and personal data (the confirmed address is stored in plain text because REV-257 needs it; say so)
  - then `npm run docs:index`
