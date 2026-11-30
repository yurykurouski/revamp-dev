# REV-254 (E4.1) Public Owner Check Implementation Plan

> **For agentic workers:** Executed by ONE `implementer` agent (Sonnet, `.claude/agents/implementer.md`) task by task, TDD. Steps use checkbox (`- [ ]`) syntax. Report every deviation from this plan.

**Goal:** A business owner, without an account, submits their site URL, niche and city with a Cloudflare Turnstile token. The API starts or reuses the shared platform audit and returns a private `viewToken`. `GET` with that token returns the request status and a deterministic audit summary.

**Architecture:**
- A new platform-owned `OwnerRequest` collection in `@revamp/db` has its own status table in `@revamp/validation`, like lots.
- Public routes are mounted at `/public` with no `requireAuth`. They reuse `requestPlatformAudit` (`apps/api/src/services/lot.service.ts`) for the audit.
- Rate limits reuse the REV-233 fixed-window Redis limiter, generalized to key by IP or domain instead of only by studio.
- The captcha is verified server-side against Turnstile's `siteverify` endpoint.

**Tech Stack:** Express, Zod, Mongoose (mongodb-memory-server tests), Redis (ioredis), Vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-e4-inbound-owner-flow-design.md` §6.1, §9, §10; ticket [REV-254](https://linear.app/revamp-proect/issue/REV-254).

## Global Constraints

- `OwnerRequest` has no `tenantId`; it is never read through `scopeFor()`, and `tenant-guard.spec.ts` must stay green (it guards tenant models only).
- Tokens are stored only as SHA-256 hex (same helper style as `hashInvitationToken`); the raw `viewToken` is returned once, from the POST.
- Every error is `AppError(status, code, message)` with codes in `API_ERROR_CODES`; never `res.status(4xx).json`.
- No stand-ins: without `TURNSTILE_SECRET_KEY` → `503 CAPTCHA_NOT_CONFIGURED`; Turnstile unreachable → `503 CAPTCHA_UNAVAILABLE`; a failed audit is returned as FAILED with its `errorMessage`.
- Every write of `OwnerRequest.status` is an atomic `status: { $in: ownerRequestStatusesInto(to) }` filter.
- Responses never say whether a studio holds a right for the business, or which one (no `contactHold`, no lead/lot fields).
- New env settings (bounds): `TURNSTILE_SECRET_KEY` (optional secret), `PUBLIC_CHECK_RATE_LIMIT` (1–1000, default 5), `PUBLIC_CHECK_RATE_WINDOW_SECONDS` (60–86400, default 3600), `PUBLIC_CHECK_DOMAIN_RATE_LIMIT` (1–100, default 3), `PUBLIC_CHECK_DOMAIN_RATE_WINDOW_SECONDS` (60–604800, default 86400), `OWNER_REQUEST_REPEAT_DAYS` (1–90, default 30), `TRUST_PROXY_HOPS` (0–5, default 0).
- **Deviation from the ticket wording (decided here):** "the same domain within `PUBLIC_CHECK_DOMAIN_REPEAT_HOURS` reuses the existing request" is replaced by a per-domain rate limit (`PUBLIC_CHECK_DOMAIN_RATE_LIMIT` per window). The reason: the raw `viewToken` is never stored, so an old request cannot be handed to a new caller, and handing one person's request to another would leak it. `createPlatformAudit` already reuses a COMPLETED audit, so a repeat check never re-audits. Update the ticket and design §9 in the docs step.

## Review Focus

1. **A URL that normalizes to nothing** (`http://localhost`, an IP, `http://a`) → 400 `VALIDATION_ERROR`, no request, no audit. Test in Task 3.
2. **The audit queue down** (Redis not ready) → 503 `AUDIT_QUEUE_UNAVAILABLE` from `requestPlatformAudit`, and **no** `OwnerRequest` is written. Test in Task 3.
3. **A request past `expiresAt`** read by GET → 404 `OWNER_REQUEST_NOT_FOUND`, and status moves to `EXPIRED`. A CONSENTED request never expires (consent outlives the window). Tests in Tasks 2 and 3.
4. **A business already held by a studio** → the response is byte-for-byte the same shape as for a free business. Test in Task 3 (snapshot of keys).
5. **Behind nginx** all callers share one socket IP → `TRUST_PROXY_HOPS=1` makes `req.ip` the client's. Without it the per-IP limit would throttle everyone together. Test in Task 3 (app setting applied from env).

---

### Task 1: Types, status table and request schemas

**Files:**
- Modify: `packages/shared-types/src/index.ts` (next to `LOT_STATUSES`; error codes inside `API_ERROR_CODES`)
- Create: `packages/validation/src/owner-request.ts`; export from `packages/validation/src/index.ts`
- Test: `packages/validation/__tests__/owner-request.spec.ts`

**Interfaces:**
- Produces (shared-types):
  - `OWNER_REQUEST_STATUSES = ['AUDITING','AUDITED','CONFIRMATION_SENT','CONFIRMED','CONSENTED','WITHDRAWN','FAILED','EXPIRED'] as const`, `type OwnerRequestStatus`
  - `interface IOwnerAuditSummary { status: AuditStatus; scores?: IAuditScores; webVitals?: IWebVitals; measurementErrors: IMeasurementError[]; completedAt?: string; errorMessage?: string }` (use the existing type names for the audit status, vitals and measurement errors in shared-types; check the exact names)
  - `interface IOwnerCheckView { status: OwnerRequestStatus; domain: string; niche: NicheType; city: string; expiresAt: string; audit: IOwnerAuditSummary }`
  - `interface IOwnerCheckCreated extends IOwnerCheckView { viewToken: string }`
  - API error codes: `CAPTCHA_NOT_CONFIGURED`, `CAPTCHA_FAILED`, `CAPTCHA_UNAVAILABLE`, `CHECKS_UNAVAILABLE`, `OWNER_REQUEST_NOT_FOUND`
- Produces (validation): `OWNER_REQUEST_TRANSITIONS`, `canOwnerRequestTransition(from, to)`, `ownerRequestStatusesInto(to)`, `OWNER_REQUEST_EXPIRABLE: readonly OwnerRequestStatus[]` (= `AUDITING`, `AUDITED`, `CONFIRMATION_SENT`, `CONFIRMED`), `CreateOwnerCheckSchema`, `OwnerViewTokenParamsSchema`

Transition table (exact):
```
AUDITING:          [AUDITED, FAILED, EXPIRED]
AUDITED:           [CONFIRMATION_SENT, EXPIRED]
CONFIRMATION_SENT: [CONFIRMED, EXPIRED]
CONFIRMED:         [CONSENTED, EXPIRED]
CONSENTED:         [WITHDRAWN]
WITHDRAWN, FAILED, EXPIRED: []
```

- [ ] **Step 1: Write failing tests** in `owner-request.spec.ts`:
  - every status has an entry, and terminal statuses have none
  - `ownerRequestStatusesInto('EXPIRED')` equals `['AUDITING','AUDITED','CONFIRMATION_SENT','CONFIRMED']` and equals `OWNER_REQUEST_EXPIRABLE`
  - `canOwnerRequestTransition('CONSENTED','EXPIRED') === false`, `canOwnerRequestTransition(undefined,'AUDITED') === false`
  - `CreateOwnerCheckSchema`:
    - accepts `{ url:'https://example.com', niche:'dental', city:'Vilnius', captchaToken:'x' }`
    - rejects `ftp://`, a URL over 2048 characters, an empty or 101-character city, an unknown niche, and an empty or over-2048 `captchaToken`
    - trims the city
  - `OwnerViewTokenParamsSchema` accepts a 43-character base64url string and rejects 42 or 44 characters, `+` and `/`.
- [ ] **Step 2: Run the tests, expect them to fail.** `npx vitest run packages/validation/__tests__/owner-request.spec.ts` → FAIL (module not found).
- [ ] **Step 3: Implement.** `CreateOwnerCheckSchema` reuses the `url`, `niche` and `city` fields of `CreatePlatformAuditSchema` (via `.pick` plus `captchaToken: z.string().trim().min(1).max(2048)`). The view token regex is `^[A-Za-z0-9_-]{43}$`.
- [ ] **Step 4: Run the tests, expect them to pass.** `npm run build --workspace=@revamp/shared-types --workspace=@revamp/validation && npx vitest run packages/validation/__tests__/owner-request.spec.ts` → PASS.
- [ ] **Step 5: Commit** `feat(REV-254): owner request statuses, transitions and check schemas`.

### Task 2: `OwnerRequest` model and its helpers in `@revamp/db`

**Files:**
- Create: `packages/db/src/models/OwnerRequest.model.ts`, `packages/db/src/owner-requests.ts`; export both from `packages/db/src/index.ts`
- Modify: `packages/db/src/data-dictionary.ts` (the new collection; `data-dictionary.spec.ts` enforces it)
- Test: `packages/db/src/__tests__/real-mongo.spec.ts`, new `describe('owner requests (REV-254)')` (the one real-MongoDB file, per `packages/db/AGENTS.md`)

**Interfaces:**
- Consumes: Task 1 types. `@revamp/db` does not import `@revamp/validation`, so callers pass the statuses, as `recordBusinessOptOut` does.
- Model fields:
  - `businessId` (ref Business, required) and `auditId` (ref Audit, required)
  - `domain`, `niche`, `city` (copied for the view)
  - `status` (enum `OWNER_REQUEST_STATUSES`, default `AUDITING`)
  - `viewTokenHash` (unique, 64 hex)
  - `requesterIpHash` (64 hex) and `expiresAt` (required)
  - timestamps
  - Indexes: `{ viewTokenHash: 1 }` unique, `{ businessId: 1, createdAt: -1 }`, `{ status: 1, expiresAt: 1 }`.
  - Later tickets add `confirmation`, `preview` and `consent`. Do not add them now.
- Produces:
  - `hashOwnerToken(token: string): string` (SHA-256 hex) and `generateOwnerToken(): string` (32 random bytes, base64url, 43 characters)
  - `createOwnerRequest(input: { businessId; auditId; domain; niche; city; auditStatus: AuditStatus; requesterIp: string; ttlDays: number; now?: Date }): Promise<{ request: IOwnerRequestDocument; viewToken: string }>`
    - initial status is `AUDITED` when `auditStatus === 'COMPLETED'`, `FAILED` when it is `'FAILED'`, otherwise `AUDITING`
    - `expiresAt = now + ttlDays` days
  - `findOwnerRequestByViewToken(viewToken: string, opts: { expirable: readonly OwnerRequestStatus[]; now?: Date }): Promise<IOwnerRequestDocument | null>`
    - unknown token → null
    - `expiresAt <= now` and the status is in `expirable` → atomically set `EXPIRED` (filter `status: { $in: expirable }`) and return null
    - an `EXPIRED` request → null
  - `syncOwnerRequestWithAudit(requestId, auditStatus: AuditStatus, into: { AUDITED: readonly OwnerRequestStatus[]; FAILED: readonly OwnerRequestStatus[] }): Promise<IOwnerRequestDocument | null>`
    - a COMPLETED audit moves the request to `AUDITED` and a FAILED audit moves it to `FAILED`, each with an atomic `$in` filter
    - returns the current document

- [ ] **Step 1: Write failing tests** in the new `describe`:
  - `createOwnerRequest` returns a 43-character token. Only its hash is stored (`findOne({ viewTokenHash: hashOwnerToken(token) })` finds it, and no field equals the raw token). The initial status follows `auditStatus` for COMPLETED, QUEUED and FAILED. `expiresAt` is `now + 30d` exactly.
  - Two requests for one business both succeed and have different hashes.
  - `findOwnerRequestByViewToken`:
    - an unknown token gives null
    - a valid token gives the document
    - at `now = expiresAt + 1ms` it gives null and the stored status is `EXPIRED`
    - a CONSENTED request past `expiresAt` is still returned (CONSENTED is not in `expirable`)
  - `syncOwnerRequestWithAudit`: AUDITING + COMPLETED → AUDITED; AUDITING + FAILED → FAILED; EXPIRED + COMPLETED stays EXPIRED.
  - A duplicate `viewTokenHash` insert throws E11000.
- [ ] **Step 2: Run the tests, expect them to fail.** `npx vitest run packages/db/src/__tests__/real-mongo.spec.ts -t "owner requests"` → FAIL.
- [ ] **Step 3: Implement** the model and the helpers above. Hash the IP with the same SHA-256 helper.
- [ ] **Step 4: Run the tests, expect them to pass.** Same command, plus `npx vitest run packages/db/src/__tests__/data-dictionary.spec.ts` → PASS.
- [ ] **Step 5: Commit** `feat(REV-254): OwnerRequest model with hashed view tokens and lazy expiry`.

### Task 3: Public check API (captcha, rate limits, routes)

**Files:**
- Modify: `apps/api/src/middlewares/rateLimit.ts`. Add `createKeyedRateLimiter`, and re-express `createTenantRateLimiter` through it with no change in behaviour (the existing `rateLimit.spec.ts` must stay green unchanged).
- Modify: `apps/api/src/config/env.ts` (the settings in Global Constraints) and `apps/api/src/app.ts` (`app.set('trust proxy', env.TRUST_PROXY_HOPS)` when > 0).
- Create: `apps/api/src/services/captcha.ts`, `apps/api/src/services/owner-check.service.ts`, `apps/api/src/routes/public.routes.ts`.
- Modify: `apps/api/src/models/` (re-export `OwnerRequest`, as for other models), `apps/api/src/routes/index.ts` (mount `router.use('/public', createPublicRoutes())` with the other public mounts and a comment), `apps/api/src/routes/__tests__/route-auth.spec.ts` (add `'POST /public/checks'` and `'GET /public/checks/:viewToken'` to `PUBLIC_ROUTES`).
- Test: `apps/api/src/middlewares/__tests__/rateLimit.spec.ts` (new cases), `apps/api/src/services/__tests__/captcha.spec.ts`, `apps/api/src/routes/__tests__/public.routes.spec.ts`.

**Interfaces:**
- Consumes: Task 1 schemas and codes; Task 2 `createOwnerRequest`, `findOwnerRequestByViewToken`, `syncOwnerRequestWithAudit`; existing `requestPlatformAudit(dto)` (pass `businessName` = the normalized domain); `Audit` model.
- Produces:
  - `createKeyedRateLimiter(options: { name; limit; windowSeconds; store: RateLimitStore; key: (req: Request) => string | undefined; unavailable: { code: ApiErrorCode; message: string }; now?; timeoutMs? }): RequestHandler`. Key `rl:<name>:<key>:<windowIndex>`. When `key` returns undefined it calls `next()` without counting. 429 `RATE_LIMITED` with `Retry-After`; a store failure gives a 503 with the given code.
  - `verifyTurnstile(token: string, remoteIp: string | undefined, deps?: { secret?: string; fetch?: typeof fetch; timeoutMs?: number }): Promise<void>`. It POSTs form fields `secret`, `response`, `remoteip` to `https://challenges.cloudflare.com/turnstile/v0/siteverify` with a 5 s timeout.
    - No secret → `AppError(503,'CAPTCHA_NOT_CONFIGURED')`.
    - A network error, a non-2xx answer or a timeout → `AppError(503,'CAPTCHA_UNAVAILABLE')`.
    - `success: false` → `AppError(400,'CAPTCHA_FAILED')`.
  - `createOwnerCheck(dto: CreateOwnerCheck, requesterIp: string): Promise<IOwnerCheckCreated>` and `getOwnerCheck(viewToken: string): Promise<IOwnerCheckView>`. The summary is built only from the audit's `status`, `scores`, `webVitals`, `measurementErrors`, `completedAt` and `errorMessage`.
  - `createPublicRoutes(deps?: { store?: RateLimitStore; verifyCaptcha?: typeof verifyTurnstile; ipLimit?; ipWindowSeconds?; domainLimit?; domainWindowSeconds? }): Router`.

Route order for `POST /checks`:
1. `validateBody(CreateOwnerCheckSchema)`
2. the IP limiter, keyed by `req.ip`
3. `verifyCaptcha(captchaToken, req.ip)`
4. the domain limiter, keyed by `normalizeDomain(new URL(url).hostname)`; undefined for an invalid domain, which the service then rejects with 400
5. `createOwnerCheck` → 201

`GET /checks/:viewToken` → `validateParams` → service → 200. An unknown or expired token gives 404 `OWNER_REQUEST_NOT_FOUND`. A GET on an AUDITING request reads the audit and calls `syncOwnerRequestWithAudit` first.

- [ ] **Step 1: Write failing tests.**
  - `rateLimit.spec.ts`:
    - the keyed limiter counts per key (two IPs do not share a budget)
    - an undefined key passes without a `hit`
    - a store error gives 503 with the given code
  - `captcha.spec.ts`, with an injected `fetch`:
    - success
    - `success:false` → 400 `CAPTCHA_FAILED`
    - a 500 answer and a thrown fetch → 503 `CAPTCHA_UNAVAILABLE`
    - no secret → 503 `CAPTCHA_NOT_CONFIGURED`, and `fetch` is never called
    - the body carries `remoteip`
  - `public.routes.spec.ts`: mock `@revamp/db` writes and `requestPlatformAudit` as the existing route specs do; in-memory store.
    - 201 with `viewToken` and `status:'AUDITING'` for a queued audit
    - 201 with `status:'AUDITED'` and scores for a reused COMPLETED audit
    - 400 for a bad body, and the limiter is not hit
    - 400 for `http://localhost`, and `requestPlatformAudit` is not called
    - 400 `CAPTCHA_FAILED`
    - 503 `CAPTCHA_NOT_CONFIGURED`
    - 429 on the 6th request from one IP (default limit 5), with `Retry-After`
    - 429 on the 4th request for one domain from different IPs
    - 503 `AUDIT_QUEUE_UNAVAILABLE`, and `createOwnerRequest` is not called
    - GET 200 view
    - GET 404 for an unknown token, and for an expired one
    - GET for an AUDITING request whose audit is now COMPLETED returns `AUDITED`
    - **Review Focus 4:** the key sets of the 201 body for a business with a `contactHold` and one without are equal, and no key matches `/hold|right|lead|lot|tenant/i`
  - `app` / env test: with `TRUST_PROXY_HOPS=1`, `app.get('trust proxy')` is 1, and `X-Forwarded-For: 203.0.113.9` makes the limiter key that IP. Use the existing app-level spec pattern (`api.routes.spec.ts`).
  - `route-auth.spec.ts` passes with the two new public routes.
- [ ] **Step 2: Run the tests, expect them to fail.** `npx vitest run apps/api/src/middlewares apps/api/src/services/__tests__/captcha.spec.ts apps/api/src/routes/__tests__/public.routes.spec.ts apps/api/src/routes/__tests__/route-auth.spec.ts` → FAIL.
- [ ] **Step 3: Implement** the interfaces above. The runtime store is `redisRateLimitStore(redisConnection, 500)`. Limiter names are `public-check-ip` and `public-check-domain`. The 503 for the store is `CHECKS_UNAVAILABLE` ("Checks are temporarily unavailable").
- [ ] **Step 4: Run the tests, expect them to pass.** Same command → PASS. Then run `npx vitest run apps/api` → PASS (the tenant guard and the route table included).
- [ ] **Step 5: Commit** `feat(REV-254): public owner check API with Turnstile and per-IP and per-domain limits`.

### Task 4: Settings, docs in this repo, gates, end-to-end check

**Files:**
- Modify: `.env.example` (a REV-254 block with every new setting and its bounds; `TURNSTILE_SECRET_KEY=` empty, with a comment that Cloudflare's test secret `1x0000000000000000000000000000000AA` always passes and `2x0000000000000000000000000000000AA` always fails)
- Modify: `docker-compose.full.yml` (api service: `TRUST_PROXY_HOPS: 1`, since nginx forwards `X-Forwarded-For`), and `deploy/__tests__` if a test pins the api env
- Modify: `README.md` (public owner check: endpoints, settings), `apps/api/AGENTS.md` (public routes: the rule that `/public` responses never reveal holds, rights or studios; the keyed limiter; Turnstile fails closed), `AGENTS.md` §3.2.2 (Turnstile, like Stripe, is a real provider with no stand-in: one line)

- [ ] **Step 1:** Make the edits above.
- [ ] **Step 2: Gates.** Each must be green:
  - `npm run build:packages`
  - `npm run typecheck`
  - `npm run lint` (0 errors, no new warnings)
  - `npm test` (0 failures)
  - `npm run build`
- [ ] **Step 3: End-to-end check on the isolated stack** (memory `email-e2e-isolated-stack`: in-memory replset, spare Redis DB, API on :4100), with `TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA` and the platform-audit worker running:
  - `curl -X POST :4100/api/v1/public/checks` with a real small-business URL → 201 with a token
  - `GET` it until `AUDITED` with scores
  - Repeat with `2x…AA` → 400 `CAPTCHA_FAILED`
  - No secret → 503
  - The 6th POST → 429

  Stop the workers right after. A platform audit makes one Vision call; never run Add lead here. There is no dashboard change in this ticket (REV-259), so no Chrome step; say so in the PR.
- [ ] **Step 4: Commit** `docs(REV-254): public owner check settings and rules`.

## Docs outside this repo (after merge, by the Opus session)

- `../Revamp-docs`:
  - `spec.md`: the two endpoints and DTOs, and the OwnerRequest statuses
  - `blueprint.md`: the `OwnerRequest` schema and the new error codes in §5
  - `milestones.md`: tick what applies
  - then `npm run docs:index`
- REV-254: amend the domain-limit acceptance criterion as decided above. Design §9: the same change.
