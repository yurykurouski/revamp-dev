# REV-263: OpenAPI — document every E4 operation missing from the specification

Planner: Opus. Implementer: Sonnet (`implementer` agent). Date: 2026-12-10.

## 1. Goal

When the ticket was written, `api-docs/reference/openapi.yaml` (in `../Revamp-docs`) described 61 operations and the API had 66. E4 kept growing after that (REV-256 to REV-259). The real gap today is **10 operations**, not 5, and **18 error codes**, not just the E4 ones.

The job:
- Describe all 10 missing operations.
- Bring the error-code list in line with `API_ERROR_CODES`.
- Regenerate the request schemas, the bundled spec and the HTML page.
- Add a check that compares the API routes with the spec.
- Update the figures in the docs.

No API behavior changes. The only code change in Revamp-dev is the opt-in route-vs-spec check (§5) and one stale test comment.

## 2. Facts taken from the code (2026-12-10, `main` at e63e245)

### 2.1 Route count

The routes were counted from `apps/api/src/routes/*.ts` and the mounts in `routes/index.ts`. `GET /track/open/:token.gif` and `GET /track/open/:token` are one route registered with an array of two paths, so they count as **one** operation.

| Mount | Ops | | Mount | Ops |
|---|---|---|---|---|
| health | 1 | | discovery | 4 |
| auth | 3 | | admin | **11** |
| invitations | 3 | | lots | 3 |
| organization | 5 | | reservations | 2 |
| organization/sender | 1 | | payments | 1 |
| leads | 4 | | interests | 3 |
| audits | 2 | | track | 6 |
| mvp | 7 | | **public** | **9** |
| outreach | 6 | | | |

**Total: 71 operations.** The spec has 61 operations on 55 paths, with 13 public ones and 14 tags. After this ticket it should have **71 operations on 65 paths, 22 public operations and 15 tags**.

`GET /metrics` (in `app.ts`, outside `/api/v1`, scraped by Prometheus) stays **out of** the spec on purpose. Say so in the README (§4.7).

### 2.2 The 10 missing operations

All `/public/*` routes are mounted without `requireAuth` (`routes/index.ts`). In the spec they are `security: []`.

Rate limiters (`apps/api/src/routes/public.routes.ts`, defaults from `apps/api/src/config/env.ts`). Each limiter sets `RateLimit-Limit` and `RateLimit-Remaining` on every answer it lets through. When the limit is hit it answers `429 RATE_LIMITED` with a `Retry-After` header and `details.retryAfterSeconds`. If Redis fails or takes longer than 500 ms, it answers `503 CHECKS_UNAVAILABLE` (it fails closed).

| Limiter | Key | Default | Used by |
|---|---|---|---|
| `public-check-ip` (ipLimiter) | IP | 5 per 3600 s (`PUBLIC_CHECK_RATE_LIMIT`, `PUBLIC_CHECK_RATE_WINDOW_SECONDS`) | POST /checks, POST confirmations, POST preview/retry, POST consent. **One shared budget.** |
| `public-check-domain` | the site's domain | 3 per 86400 s (`PUBLIC_CHECK_DOMAIN_RATE_LIMIT`, `..._WINDOW_SECONDS`) | POST /checks, after the captcha |
| `public-view-ip` (viewLimiter) | IP | 120 per 3600 s (`PUBLIC_VIEW_RATE_LIMIT`) | GET /captcha, GET /checks/{viewToken}, POST /confirm |
| `owner-withdrawal-ip` | IP | 120 per 3600 s (same env vars, separate budget) | POST /withdrawals/lookup, POST /withdrawals |
| `owner-confirm-req` and `owner-confirm-addr` | hash of the view token, and HMAC of the address | 3 per 86400 s (`OWNER_CONFIRM_RATE_LIMIT`, `OWNER_CONFIRM_RATE_WINDOW_SECONDS`) | POST confirmations. These only count attempts that passed the state check and the address rule. |

Validation runs **before** the limiters on every route, so a `400` does not use up the budget. A bad body, query or path param answers `400 VALIDATION_ERROR` (the shared `ValidationError` response).

**Tokens.** `viewToken`, the confirmation token and the withdrawal token are all `^[A-Za-z0-9_-]{43}$` (32 random bytes as base64url). Add one new path parameter `ViewToken` (`name: viewToken`) to `components/parameters`.

#### 1. `POST /public/checks` (REV-254). operationId `createOwnerCheck`

Public. The Turnstile captcha token is in the body.

- **Body:** `requests.yaml#/CreateOwnerCheck` = `{ url, niche, city, captchaToken }`. `url` is http(s), up to 2048 characters. `city` is 1–100 characters. `captchaToken` is 1–2048 characters. The schema is not strict.
- **Order of steps:** body → ipLimiter → captcha → domainLimiter → service.
- **Service rules:** only the site's origin is kept (`ownerSiteOrigin`). The port must be 80, 443 or none. No user info is allowed. The host name must resolve only to public addresses.
- **201:** `{ success, data: OwnerCheckCreated }`, which is `IOwnerCheckView` plus `viewToken`. The raw `viewToken` is returned **only once**; only its hash is stored.

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Zod failure, or "The URL is not valid", or "The site address could not be found" (DNS lookup failed or found nothing) |
| 400 | `CAPTCHA_FAILED` | "The captcha could not be verified" |
| 429 | `RATE_LIMITED` | Per-IP or per-domain limit |
| 503 | `CAPTCHA_NOT_CONFIGURED` | No `TURNSTILE_SECRET_KEY`. The captcha is never skipped. |
| 503 | `CAPTCHA_UNAVAILABLE` | Turnstile could not be reached |
| 503 | `CHECKS_UNAVAILABLE` | The limiter store is down |
| 503 | `AUDIT_QUEUE_UNAVAILABLE` | "The audit could not be queued; try again". No request is written, and the audit id is **not** in `details`. |

#### 2. `GET /public/captcha` (REV-259). operationId `getOwnerCaptchaConfig`

Public; viewLimiter.

- **200:** `{ data: { siteKey } }` (`IOwnerCaptchaConfig`).
- **503 `CAPTCHA_NOT_CONFIGURED`:** "Checks are not available", returned when the site key **or** the secret is missing.
- **429** and **503 `CHECKS_UNAVAILABLE`** from the limiter.

#### 3. `GET /public/checks/{viewToken}` (REV-254 to REV-259). operationId `getOwnerCheck`

Public. The view token is the credential. Uses viewLimiter.

- **200:** `OwnerCheckView`.
- **400:** malformed token.
- **404 `OWNER_REQUEST_NOT_FOUND`:** "Check not found". An unknown token and an expired one get the same answer.
- **429**, and **503 `CHECKS_UNAVAILABLE`**.

#### 4. `POST /public/checks/{viewToken}/confirmations` (REV-255). operationId `requestOwnerConfirmation`

Public.

- **Body:** `requests.yaml#/CreateOwnerConfirmation` = `{ email }`. The address is normalized: trimmed, lowercased, and the domain converted to punycode. Anything that is not a plain address is `400`.
- **Order:** params → body → ipLimiter → service (state check, address rule) → per-request and per-address limiters → write.
- **201:** `{ data: { status: 'CONFIRMATION_SENT', confirmation: { email, expiresAt } } }` (`IOwnerConfirmationRecorded`). The message is **recorded in the simulated platform outbox, not delivered** (REV-221 exception; say so in the description).
- A repeat from `CONFIRMATION_SENT` is a resend: a new token replaces the old one.

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Bad body or token |
| 400 | `OWNER_ADDRESS_NOT_ALLOWED` | "This address does not belong to the business". Allowed: the address found on the site, or an address at the business domain or a subdomain of it. Free-mail domains (`FREE_MAIL_DOMAINS`) never count as the business domain. |
| 404 | `OWNER_REQUEST_NOT_FOUND` | |
| 409 | `OWNER_REQUEST_WRONG_STATE` | "This check cannot take a confirmation now", `details.status`. Allowed from `AUDITED` and `CONFIRMATION_SENT`. |
| 429 | `RATE_LIMITED` | |
| 503 | `CHECKS_UNAVAILABLE` | |

#### 5. `POST /public/checks/{viewToken}/preview/retry` (REV-256). operationId `retryOwnerPreview`

Public. No body. Uses ipLimiter.

- **202:** `{ data: OwnerPreviewView }` (the preview is now `QUEUED`).

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Bad token |
| 404 | `OWNER_REQUEST_NOT_FOUND` | |
| 409 | `OWNER_PREVIEW_RETRY_LIMIT` | `details.attempts`. 3 generations at most (`OWNER_PREVIEW_MAX_ATTEMPTS`). |
| 409 | `OWNER_PREVIEW_NOT_RETRYABLE` | `details.status`. There are no `details` when the request is `WITHDRAWN`. Only a `FAILED` preview can be retried, and never a `demo_data` failure. A second call while `QUEUED` also gets 409. |
| 429 | `RATE_LIMITED` | |
| 503 | `OWNER_PREVIEW_QUEUE_UNAVAILABLE` | "The prototype could not be queued. Try again in a moment." The attempt is not counted. |
| 503 | `CHECKS_UNAVAILABLE` | |

#### 6. `POST /public/checks/{viewToken}/consent` (REV-257, text v2 from REV-259). operationId `consentToOwnerCheck`

Public. Uses ipLimiter. No captcha.

- **Body:** `requests.yaml#/OwnerConsent` = `{ accepted: true, textVersion: 'v1' | 'v2' }`. The schema is strict, so an unknown field is `400`.
- **200:** `{ data: OwnerCheckView }`. The answer is the same whatever the consent did. It never names a lot, a right or a studio. A repeat on `CONSENTED` is the same `200`.

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | |
| 404 | `OWNER_REQUEST_NOT_FOUND` | |
| 409 | `OWNER_CONSENT_NOT_ALLOWED` | `details.status`. Consent is allowed only from `CONFIRMED`. |
| 409 | `OWNER_CONSENT_TEXT_OUTDATED` | "The consent text changed; read the current one", `details.textVersion` = the current version (`v2`) |
| 409 | `OWNER_CONSENT_UNAVAILABLE` | "This check cannot be offered to a studio" |
| 429 | `RATE_LIMITED` | |
| 503 | `CHECKS_UNAVAILABLE` | |

#### 7. `POST /public/withdrawals/lookup` (REV-258). operationId `lookupOwnerWithdrawal`

Public. Uses the withdrawal limiter.

- **Body:** `requests.yaml#/OwnerWithdrawalToken` = `{ token }`, strict.
- **Answers to watch for:** the token is in the body, **not the path**, so it never reaches access logs (REV-259). **The view token cannot withdraw**: the body accepts only the token from the emailed link (`/check/withdraw#<token>`).
- **200:** `{ data: OwnerWithdrawalView }` = `{ state: CONSENTED | WITHDRAWN | NOT_CONSENTED, domain, consentedAt?, withdrawnAt? }`.
- **Errors:** `400 VALIDATION_ERROR`; `400 OWNER_WITHDRAWAL_INVALID` ("This withdrawal link is not valid": an unknown or replaced token, one answer for both); `429`; `503 CHECKS_UNAVAILABLE`.

#### 8. `POST /public/withdrawals` (REV-258). operationId `withdrawOwnerConsent`

Same body and limiter as #7.

- **200:** `OwnerWithdrawalView` with `state: WITHDRAWN`. A repeat is the same `200` and writes nothing.
- **Errors:** same as #7, plus **409 `OWNER_WITHDRAWAL_NOT_ALLOWED`** ("This request has no consent to withdraw", `details.status`).
- **Description:** the answer never says whether a right ended, a refund was written or a lot was withdrawn.

#### 9. `POST /public/confirm` (REV-255). operationId `confirmOwnerAddress`

Public; viewLimiter.

- **Body:** `requests.yaml#/ConfirmOwnerAddress` = `{ token }`. Not strict.
- **200:** `{ data: { status: 'CONFIRMED' } }`. It also queues the owner's prototype; a queue failure never fails the confirmation.
- **Errors:** `400 VALIDATION_ERROR`; `400 OWNER_CONFIRMATION_INVALID` ("This confirmation link is not valid": unknown, expired, already used or wrong state, one answer for all); `429`; `503 CHECKS_UNAVAILABLE`.

#### 10. `GET /admin/platform-emails` (REV-255). operationId `listPlatformEmails`

Requires `bearerAuth`, behind `requireAuth` and `requirePlatformAdmin` (copy the wording of the other `/admin` operations).

- **Query:** `AdminPlatformEmailsQuery` = `page` (≥1, default 1) and `limit` (1–100, default 20). Write the params inline, the way `listScans` does.
- **200:** `{ success, data: PlatformEmail[], pagination: Pagination }`. Newest first.
- `PlatformEmail` = `{ id, kind: OWNER_CONFIRMATION, deliveryMode: SIMULATED, from, to, subject, text, createdAt }`. Text only; no HTML is returned.
- **Description:** the known risk that the raw confirmation and withdrawal links are readable here (spec.md 3.14.10).
- **Errors:** `400`, `401 Unauthenticated`, `403 Forbidden`.

### 2.3 New response schemas (`components/schemas`)

Each schema mirrors one interface in `packages/shared-types/src/index.ts`. Add a "Mirrors `IX`" line to each, as the existing schemas do.

- `OwnerRequestStatus`: enum `AUDITING, AUDITED, CONFIRMATION_SENT, CONFIRMED, CONSENTED, WITHDRAWN, FAILED, EXPIRED`.
- `OwnerAuditSummary` (`IOwnerAuditSummary`): `status` (the audit enum), `scores?`, `webVitals?`, `measurementErrors`, `completedAt?`, `errorMessage?`. For scores and web vitals, reuse or `$ref` the shapes inside `Audit`. Turn them into named components if they are inline today.
- `OwnerPreviewView` (`IOwnerPreviewView`): `status` enum `QUEUED, WAITING, GENERATING, READY, FAILED, DELETED`, `url?` (only while READY), `waitingUntil?`, `attempts`, `canRetry`, `message?`.
- `OwnerCheckView` (`IOwnerCheckView`): `status, domain, niche ($ref Niche), city, expiresAt, audit`, and the optional `contactOptions {siteEmail?, domain}`, `confirmation {email, expiresAt, confirmedAt?}`, `preview`, `consentOffer {textVersion, text}`, `canConsent`, `consent {at, textVersion, email, text, withdrawnAt?}`, `canWithdraw`. Describe when each optional field is present, using the comments in the interface.
- `OwnerCheckCreated`: `allOf: [OwnerCheckView, {viewToken}]`.
- `OwnerCaptchaConfig`, `OwnerConfirmationRecorded`, `OwnerWithdrawalView`, `PlatformEmail`.

### 2.4 Error codes

`API_ERROR_CODES` has **91** codes. The spec's `ApiErrorCode` has **73**. All 18 missing codes must be added, in the same order as `API_ERROR_CODES`:

`REGISTRATION_CLOSED, AUTH_UNAVAILABLE, CAPTCHA_NOT_CONFIGURED, CAPTCHA_FAILED, CAPTCHA_UNAVAILABLE, CHECKS_UNAVAILABLE, OWNER_REQUEST_NOT_FOUND, OWNER_ADDRESS_NOT_ALLOWED, OWNER_REQUEST_WRONG_STATE, OWNER_CONFIRMATION_INVALID, OWNER_PREVIEW_NOT_RETRYABLE, OWNER_PREVIEW_RETRY_LIMIT, OWNER_PREVIEW_QUEUE_UNAVAILABLE, OWNER_CONSENT_NOT_ALLOWED, OWNER_CONSENT_TEXT_OUTDATED, OWNER_CONSENT_UNAVAILABLE, OWNER_WITHDRAWAL_INVALID, OWNER_WITHDRAWAL_NOT_ALLOWED`

`guides/errors.md` is missing 16 of these. Everything except `REGISTRATION_CLOSED` and `AUTH_UNAVAILABLE` is missing there.

`REGISTRATION_CLOSED` and `AUTH_UNAVAILABLE` come from REV-211's auth limiter. Neither is in the spec. Also add the missing responses to the existing auth operations (code in `apps/api/src/routes/auth.routes.ts`):

- `POST /auth/register`: `403 REGISTRATION_CLOSED` ("Sign-up is by invitation only"), `429 RATE_LIMITED` (5 per 3600 s, `AUTH_REGISTER_RATE_*`), `503 AUTH_UNAVAILABLE` (fails closed).
- `POST /auth/login`: `429 RATE_LIMITED` (20 per 300 s, `AUTH_LOGIN_RATE_*`). It fails open: a store failure is logged, not refused.

Read the limiter code before writing these, and confirm the order of the middlewares.

## 3. Prerequisites (do these first)

1. Work in the ticket's worktree on branch `ymorpheus/rev-263-openapi-e4-operations`, cut from an up-to-date `main`.
2. **zod 4 in `node_modules`.** The generator loads the zod that `packages/validation/dist` resolves to. On 2026-12-10 the main checkout's `node_modules` still had **zod 3.25.76**, but `package.json` asks for `^4.6.7` (REV-262). `npm ls zod` marks it `invalid`. With zod 3, the generator crashes with `z.toJSONSchema is not a function`.
   - In the worktree, run `npm install`. Do **not** run `npm ci` in the main checkout while the dev stack runs.
   - Then run `npm run build:packages`.
   - Check: `node -p "require('module').createRequire(process.cwd()+'/packages/validation/dist/index.js')('zod/package.json').version"` must print `4.x`.
3. **Redocly baseline.** In `../Revamp-docs/api-docs/reference`, run `npx @redocly/cli@1 lint openapi.yaml` once **before** editing, and write down any existing warnings. The end state must have 0 errors and no new warnings.
4. Read the `api-docs/README.md` "Conventions" section. Follow it for operation ids, schema names and examples: the Smile Dental Clinic story, `.example` / `.test` domains, never a real person's data or a real secret. Example tokens are 43 characters, e.g. `q3Vb8kX0aZ1yW2cD4eF5gH6iJ7kL8mN9oP0qR1sT2uV`. Count them.

## 4. Changes in `../Revamp-docs` (commit `docs(REV-263): …`, push to `main`)

### 4.1 `api-docs/tools/generate-request-schemas.mjs`

Append these to `NAMES`, keeping the existing line style:

```
'CreateOwnerCheckSchema', 'OwnerViewTokenParamsSchema', 'CreateOwnerConfirmationSchema', 'OwnerConsentSchema',
'OwnerWithdrawalTokenSchema', 'ConfirmOwnerAddressSchema', 'AdminPlatformEmailsQuerySchema',
```

That makes 40 schemas, up from 33. Things to know about the conversion:

- `CreateOwnerConfirmation.email` is a `transform`. With `io: 'input'` it converts to `type: string`. Add no format; the API normalizes the address.
- `OwnerConsent.accepted` is `z.literal(true)` → `enum: [true]`.
- `OwnerConsent` and `OwnerWithdrawalToken` are strict → `additionalProperties: false`.
- If any schema throws "produced an empty schema", stop and report. Do not hand-edit `requests.yaml`.

Also fix the header comment and README step 2. Both still say `zod-to-json-schema@3.23.5` is needed; with zod 4 only `js-yaml@4` is. Document the run command that needs no install in the docs repo (verified to load js-yaml):

```bash
cd ../Revamp-docs/api-docs
NODE_PATH=<Revamp-dev worktree>/node_modules node tools/generate-request-schemas.mjs \
  <Revamp-dev worktree>/packages/validation/dist/index.js schemas/requests.yaml
# expect: "40 request schemas written to schemas/requests.yaml"
```

Do not run `npm i --prefix tools …` inside the docs repo: it would leave an untracked `node_modules` and `package.json` there. Check with `git diff --stat schemas/requests.yaml`: only the 7 new keys should be added. If other schemas changed, report it. That means the committed file was stale, and the change is still correct to commit.

### 4.2 `api-docs/reference/openapi.yaml`

- `info.version` `2.12.0` → `2.13.0` (additive).
- `info.description`: one bullet saying that `/public/*` is the owner check, needs no account, and is rate limited.
- New tag after `Tracking`: `name: Owner check`, description "A business owner's public check of their own site, address confirmation, consent and withdrawal; no account (REV-254 to REV-259)".
- Ten new paths (§2.2):
  - Put the 9 `/public/*` paths after the `/track/*` block.
  - Put `/admin/platform-emails` next to `/admin/scans`.
  - Each has `tags`, `operationId`, `summary`, `description` (state "Public;" and which token is the credential, and the limiter with its env var and default), `security: []` on the public ones, parameters, `requestBody` with a `$ref` to `../schemas/requests.yaml#/<Name>` and an `example`, and every response from §2.2.
  - Give at least one example per 2xx response and one per distinct 4xx code. Copy the messages word for word from the code.
- `components/parameters`: `ViewToken` (pattern `^[A-Za-z0-9_-]{43}$`).
- `components/responses`, reused by the public operations:
  - `PublicRateLimited` (429 with the `Retry-After` header and the `RateLimitLimit` and `RateLimitRemaining` headers). Reword the existing header descriptions from "per studio" to neutral wording, or add `RateLimitLimitIp`. Pick one.
  - `ChecksUnavailable` (503).
  - `OwnerRequestNotFound` (404).
- `components/schemas`: the schemas in §2.3. Add the 18 codes to `ApiErrorCode` (§2.4).
- `/auth/register` and `/auth/login`: the responses in §2.4.

### 4.3 Lint, bundle, HTML

```bash
cd ../Revamp-docs/api-docs/reference
npx @redocly/cli@1 lint openapi.yaml
npx @redocly/cli@1 bundle openapi.yaml -o openapi.bundled.yaml
npx @redocly/cli@1 build-docs openapi.bundled.yaml -o index.html
```

- Lint must report 0 errors and no warning beyond the baseline. The recommended ruleset checks every example against its schema, so wrong examples fail here.
- Open `index.html` in Chrome. Check that the "Owner check" group shows 9 operations, that the Admin group has `listPlatformEmails`, and that the console has no errors.

### 4.4 `api-docs/guides/errors.md`

Add two sections, in the same table format as the rest: code | status | cause and recovery, with the shape of `details`.

- **"Public owner check (REV-254 to REV-259)"**: `CAPTCHA_*`, `CHECKS_UNAVAILABLE`, `OWNER_REQUEST_*`, `OWNER_ADDRESS_NOT_ALLOWED`, `OWNER_CONFIRMATION_INVALID`, `OWNER_PREVIEW_*`.
- **"Owner consent and withdrawal (REV-257, REV-258)"**: `OWNER_CONSENT_*`, `OWNER_WITHDRAWAL_*`.

### 4.5 Other guides

The current text has gone stale. These changes are in scope because the new operations make the stale text wrong:

- `guides/authentication.md` › Public routes: add a row for the 9 `/public/*` routes. Why they are public: the captcha, the view token, the confirmation token and the withdrawal token are the credentials. The token goes in the body for confirm and withdraw.
- `guides/authentication.md` › Security notes: replace "Rate limiting is not implemented yet".
- `guides/concepts.md` › Rate limits: replace "**Not implemented.**" with the real limiters.
  - Studio listing: REV-233.
  - Auth: REV-211.
  - Public check: the table in §2.2 of this plan.
  - Add the rule that limiters fail closed (`503`), except sign-in, which fails open.
- `examples/revamp.http`: optional. Add `GET /public/captcha` and `GET /public/checks/{{viewToken}}` only if the file has a matching section style; otherwise skip and say so in the report.

### 4.6 `api-docs/CHANGELOG.md`

New top entry `## [2.13.0] — 2026-12-10`.

- **Added:** each of the 10 operations, one line each with its ticket (REV-254, REV-255, REV-256, REV-257, REV-258, REV-259). The 18 error codes. The new schemas.
- **Changed:** `/auth/register` and `/auth/login` now document their 403, 429 and 503 answers (REV-211). Make clear this is documentation only and that the API was unchanged by REV-263.

### 4.7 Figures

| File | Now | New |
|---|---|---|
| `api-docs/README.md` (line 39) | "58 operations on 53 paths in 14 groups (…), 12 of them public" | "71 operations on 65 paths in 15 groups (… Owner check …), 22 of them public", plus a note that `GET /metrics` is outside `/api/v1` and not in the reference |
| `api-docs/README.md` (lines 30, 55) | "46 codes" | "91 codes" |
| `api-docs/README.md` Maintenance step 2 | zod-to-json-schema | the `NODE_PATH` command (§4.1) |
| `api-docs/README.md` Maintenance | — | new step: `npm run docs:check-openapi` in Revamp-dev (§5) |
| `api-docs/README.md` Known gaps | "No rate limiting" row | remove it (limits exist) |
| `api-docs/README.md` Known gaps | "No hosted docs site" row | update only if wrong after REV-211; otherwise leave it |
| `api-documentation-expertise.md` line 11 | "39 операций на 36 путях, 10 групп, 12 публичных маршрутов" | "71 операция на 65 путях, 15 групп, 22 публичные операции" |
| `api-documentation-expertise.md` lines 19, 30, 51, 91 | "46 кодов" | "91 код" |
| `api-documentation-expertise.md` line 83 | "Все 39 маршрутов" | "Все 71 операция" |
| `api-documentation-expertise.md` line 30 | "проверено скриптом при подготовке" | name the check `npm run docs:check-openapi` (§5) |
| `backend-expertise.md` line 20 | "66 операций в 17 файлах маршрутов" | "71 операция в 17 файлах маршрутов" (17 `*.routes.ts` files, unchanged) |
| `backend-expertise.md` line 109 | "61 операция из 66; не описаны пять…" | "все 71 операция" |
| `backend-expertise.md` line 115 | "81 код" | "91 код" |
| `backend-expertise.md` line 196 | the "five E4 operations not described" risk | remove it |
| `backend-expertise.md` line 217 | "Есть, с пробелом … 61 операция из 66" | "Есть … 71 операция" |
| `backend-expertise.md` line 235 | recommendation 3 ("описать пять новых операций E4") | remove it and renumber, or mark it done |

Use `grep -n` to find each line again; the line numbers will move. Also grep both expertise files and `api-docs/` for `61`, `66`, `46`, `73`, `81` and "пять", so no old figure is left.

### 4.8 INDEX

`npm run docs:index` (run from Revamp-dev) indexes only `blueprint.md`, `spec.md`, `research.md`, `milestones.md`, `AGENTS.md` and `database-expertise.md`. None of these changes here, so `npm run docs:check-index` should pass without a rewrite. Run it. If it reports a difference, run `npm run docs:index` and commit `INDEX.md` too.

## 5. Route-vs-spec check (Revamp-dev)

### Decision

Add an **opt-in** Vitest check plus a **CI-run unit test** of its pure logic. Do **not** add an always-on test that reads `../Revamp-docs`.

Why:
- CI checks out only Revamp-dev, so `../Revamp-docs` is not there.
- Worktrees live at `.claude/worktrees/<name>`, where `../Revamp-docs` does not resolve either.
- An always-on test would block code PRs. The pipeline updates docs **after** merge, so a new route's PR would fail its own gates until the docs step ran.

This follows the existing pattern: `docs:check-dictionary` and `docs:check-index` also check the docs repo on demand and are not run in CI.

### Files

1. **`apps/api/src/routes/__tests__/openapi-operations.ts`** (new, pure, no I/O)
   - `specOperations(doc: unknown): string[]`: from a parsed OpenAPI document, return `METHOD /path` for every `get|post|put|patch|delete` under `paths`.
   - `apiOperation(route: string): string`: turn an Express route into spec form (`:name` → `{name}`).
   - `OPERATION_ALIASES = { 'GET /track/open/{token}': 'GET /track/open/{token}.gif' }`, with a comment that one handler is registered for both paths.
   - `compareOperations(routes: string[], spec: string[]): { missing: string[]; extra: string[] }`:
     - Map the routes through `apiOperation` and the aliases, then dedupe.
     - Compare with path-parameter **names masked** (`{x}` → `{}`), so a name like `{id}` vs `{viewToken}` cannot cause a false failure.
     - Return both directions, sorted.
2. **`apps/api/src/routes/__tests__/openapi-operations.spec.ts`** (new; runs in `npm test` and CI). Fixtures only:
   - It parses a small inline YAML with the `yaml` package (already a root devDependency).
   - The alias collapses `/track/open/:token` and `.gif` into one.
   - A missing route and an extra spec operation are both reported.
   - Masked parameter names match.
   - Non-method keys under a path (`parameters`, `summary`) are ignored.
   - The output is sorted.
3. **`apps/api/src/routes/__tests__/route-auth.spec.ts`**: add, at the end, a block that uses the file's existing `vi.mock` setup (hoisted, file-level), so no mocks are copied:
   ```ts
   const OPENAPI_SPEC = process.env['REVAMP_OPENAPI_SPEC'];
   describe.runIf(OPENAPI_SPEC)('the OpenAPI reference describes every API route (REV-263)', () => {
     it('has no missing or extra operation', () => {
       const spec = specOperations(parse(fs.readFileSync(path.resolve(OPENAPI_SPEC!), 'utf8')));
       expect(compareOperations(listApiRoutes(createApp()), spec)).toEqual({ missing: [], extra: [] });
     });
   });
   ```
   Also fix the stale comment above `'POST /public/withdrawals/lookup'`. It says "the withdrawal token (link) or the view token (request page)". Since REV-259 only the emailed link's token is accepted, so change it to "the withdrawal token of the emailed link is the credential (never the view token)".
4. **Root `package.json`**, a new script next to `docs:check-dictionary`:
   `"docs:check-openapi": "REVAMP_OPENAPI_SPEC=../Revamp-docs/api-docs/reference/openapi.yaml vitest run --project unit apps/api/src/routes/__tests__/route-auth.spec.ts"`
   - The path is resolved from the repo root, where npm runs scripts.
   - In a worktree, run it with an absolute path instead: `REVAMP_OPENAPI_SPEC=/Users/…/Revamp-docs/api-docs/reference/openapi.yaml npx vitest run --project unit apps/api/src/routes/__tests__/route-auth.spec.ts`.
   - Always run vitest from the repo root.
5. **Docs in Revamp-dev:**
   - `README.md`: add `docs:check-openapi` wherever the `docs:*` scripts are listed.
   - `apps/api/AGENTS.md`: one line: "a new or changed route also updates `../Revamp-docs/api-docs/reference/openapi.yaml` in the docs step; `npm run docs:check-openapi` must pass".
   - Root `AGENTS.md` needs no change.

**Expected results:**
- Before the docs change, `npm run docs:check-openapi` lists exactly the 10 operations in §2.2 as `missing`, and `extra: []`. Run it first: it is the baseline proof for AC5.
- After the docs change, it passes.

## 6. Order of work and commits

1. **Revamp-dev**, branch `ymorpheus/rev-263-openapi-e4-operations`:
   - Commit 1: this plan (`docs(REV-263): plan for the OpenAPI E4 operations`).
   - Commit 2: §5 (`feat(REV-263): opt-in check that the OpenAPI reference covers every API route`).
   - Run `npm run docs:check-openapi` against the **unchanged** docs and save the "10 missing" output for the PR.
2. **Revamp-docs** (§4), in this order:
   - generator → `requests.yaml` → `openapi.yaml` → lint, bundle, html → `errors.md` and guides → CHANGELOG → figures → `docs:check-index`.
   - Commit `docs(REV-263): document the ten E4 operations, 18 error codes, rate limits; regenerate request schemas, bundle and reference page`.
   - The commit includes `openapi.yaml`, `openapi.bundled.yaml`, `index.html`, `schemas/requests.yaml`, `tools/generate-request-schemas.mjs` and the md files.
   - Push only at the pipeline's docs step (after the Revamp-dev PR merges). If the user prefers, push earlier; the docs repo has no gates.
3. `npm run docs:check-openapi` passes (AC5).
4. **Gates in Revamp-dev:** `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`. No runtime behavior changes, so there is no app or Chrome end-to-end check of the API. The Chrome check is the Redoc page (§4.3).
5. **PR:**
   - Body: `Fixes REV-263`, then Problem / Changes / Verification.
   - Verification includes the before and after output of `docs:check-openapi`, the lint result, the generator line ("40 request schemas written"), and the code count check (§7).
   - Merge, then add the docs commit link to the ticket, then mark it Done.

## 7. Verification checklist (maps to the acceptance criteria)

- **AC1:** 10 operations with parameters, bodies, responses, examples, error codes and auth. 9 have `security: []`. `listPlatformEmails` uses bearer auth plus platform admin.
- **AC2:** `NAMES` has 7 new entries; `requests.yaml` was regenerated with zod 4 and reports 40 schemas.
- **AC3:** run this from Revamp-dev. It must print `91 91 [] []`:
  ```bash
  node -e "
  const fs=require('fs');const s=fs.readFileSync('packages/shared-types/src/index.ts','utf8');
  const codes=[...s.match(/export const API_ERROR_CODES = \[([\s\S]*?)\] as const/)[1].matchAll(/'([A-Z_]+)'/g)].map(m=>m[1]);
  const spec=fs.readFileSync('../Revamp-docs/api-docs/reference/openapi.yaml','utf8');
  const en=[...spec.match(/ApiErrorCode:[\s\S]*?enum:\n((?:\s+- [A-Z_]+\n)+)/)[1].matchAll(/- ([A-Z_]+)/g)].map(m=>m[1]);
  const g=fs.readFileSync('../Revamp-docs/api-docs/guides/errors.md','utf8');
  console.log(codes.length,en.length,codes.filter(c=>!en.includes(c)),codes.filter(c=>!g.includes('\`'+c+'\`')));"
  ```
- **AC4:** lint is clean against the baseline; `openapi.bundled.yaml` and `index.html` were rebuilt and are committed.
- **AC5:** `npm run docs:check-openapi` is green. The alias counts as one operation.
- **AC6:** the CHANGELOG has the 2.13.0 entry; the figures in §4.7 are updated in `api-documentation-expertise.md` and `backend-expertise.md` (and `api-docs/README.md`).

## 8. Risks

- **Stale `node_modules` (zod 3.25.76).** The generator fails, or someone hand-edits `requests.yaml`. Mitigation: prerequisite §3.2. Never hand-edit.
- **Example validation.** Redocly checks examples against their schemas. A `$ref` to `requests.yaml` with a pattern means example tokens must be exactly 43 characters from `[A-Za-z0-9_-]`.
- **Shared header components.** The existing `RateLimitLimit` header says "per studio". Reusing it for per-IP limits would be wrong; reword it or add new headers (§4.2).
- **Regenerating may change other schemas.** zod 4's output could differ from the committed `requests.yaml` if it was made before REV-262. Review the diff and accept it, since the generator is the source of truth. Mention it in the CHANGELOG only if a request contract visibly changed.
- **`describe.runIf` in `route-auth.spec.ts`.** It must not change how the existing tests run. Without the env var it is reported as skipped, which is fine. Keep `createApp()` inside the `it` so it does not build when skipped.
- **Concurrent sessions.** Other sessions may edit `../Revamp-docs` at the same time. Run `git pull --rebase` in the docs repo before committing. Never stash speculatively (the stash is shared across worktrees).
- **Scope creep.** Do not touch `spec.md` or `blueprint.md`. Both already describe the E4 endpoints and codes; this ticket is the developer API reference only.
