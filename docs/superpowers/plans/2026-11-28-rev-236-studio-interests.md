# REV-236 (E3.6): Studio interests in a niche and a city — Implementation Plan

> **For agentic workers:** executed by the `implementer` agent (Sonnet), whole plan in one run, TDD (write each test, run it, see it fail, then implement). Steps use checkbox (`- [ ]`) syntax.

**Goal:** A studio saves, lists and deletes private interests (niche + city); platform admins see demand per niche and city as counts of distinct studios, never naming one.

**Architecture:** `Interest` is a tenant-owned collection in `@revamp/db` with a normalized `cityKey` and a unique `{ tenantId, niche, cityKey }` index. The API reaches it only through `req.tenant.interests` (a new repository in `data/tenant-scope.ts`, guarded by `tenant-guard`); the one cross-studio read, the demand aggregate, lives in `apps/api/src/data/interest-demand.ts` and returns counts only. Nothing in listings, lots or purchases reads interests.

**Tech Stack:** TypeScript, Express, Mongoose, Zod, Vitest, mongodb-memory-server.

**Spec:** Linear REV-236; Business Analysis US11 ("A tenant can create, list and delete interests; an interest gives no right, priority or reserved lot; other tenants never see it; demand per niche and area is available to the platform in aggregate without naming tenants"); REV-171 decisions (area = city). Read first: root `AGENTS.md` §3.2 (esp. §3.2.10), `apps/api/AGENTS.md` (Tenant scope), `packages/db/AGENTS.md`.

## Global Constraints

- §3.2.10: tenant-owned → only through `req.tenant` / `scopeFor`; another studio's interest answers the same 404 as a missing one; add `Interest` to `GUARDED` in `apps/api/src/__tests__/tenant-guard.ts` so a direct query elsewhere fails the guard.
- §3.2.4 Zod for body, params and query; §3.2.9 `AppError` + `API_ERROR_CODES`.
- §3.2.7 schema only in `packages/db`, re-exported from `apps/api/src/models/`.
- Roles: `GET` for every member; `POST`/`DELETE` need the writer role (owner, operator) via the existing `requireWriter` mount.
- Interests change nothing elsewhere: no import of `Interest` in lot, listing, lead or outreach code (a test asserts it, see Review Focus 4).

## Decisions (fixed here)

**Model `Interest` (`packages/db/src/models/Interest.model.ts`):** `tenantId` (ObjectId → Organization, required), `niche` (enum as `Business.niche`, required), `city` (String, required, trimmed, 1–100: the display spelling the studio typed), `cityKey` (String, required: `normalizeCityKey(city)`), `createdBy` (ObjectId → User, required), timestamps. Indexes: unique `{ tenantId: 1, niche: 1, cityKey: 1 }`; `{ niche: 1, cityKey: 1 }` for the demand aggregate.

**`normalizeCityKey(city: string): string`** in `@revamp/validation`: `city.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en')`. So `' Vilnius '`, `'VILNIUS'`, `'vilnius'` share a key; diacritics are kept (`'Kaunas'` ≠ `'Kaūnas'`). REV-237 matches lots to interests with the same function.

**Limit:** at most `MAX_INTERESTS_PER_STUDIO = 50` (constant in shared-types). The 51st → `409 INTEREST_LIMIT_REACHED`.

**Duplicate:** same studio, niche and `cityKey` → `409 INTEREST_ALREADY_EXISTS` with `details.interestId` (the studio's own id; it names nothing of another studio). Decided by the unique index (E11000), not a pre-read, so two concurrent posts give one 201 and one 409.

**Types (`@revamp/shared-types`):** `IInterest { id: string; niche: NicheType; city: string; createdAt: string }` (the API view; no `tenantId`, `cityKey` or `createdBy`); `IInterestDemand { niche: NicheType; city: string; studios: number }`; error codes `INTEREST_NOT_FOUND`, `INTEREST_ALREADY_EXISTS`, `INTEREST_LIMIT_REACHED`.

**Schemas (`@revamp/validation`, in `index.ts` next to `NicheEnumSchema` to avoid the cycle):** `CreateInterestSchema = z.object({ niche: NicheEnumSchema, city: z.string().trim().min(1).max(100) }).strict()`; `InterestIdParamsSchema` (ObjectId string); `InterestDemandQuerySchema = z.object({ niche: optionalQueryParam(NicheEnumSchema), minStudios: optionalQueryParam(z.coerce.number().int().min(1).max(1000)) })` (default `minStudios` 1).

**Routes** (`apps/api/src/routes/interest.routes.ts`, service `apps/api/src/services/interest.service.ts`, mounted `router.use('/interests', requireAuth, requireWriter, interestRoutes)`):
- `GET /interests` → `200 { success: true, data: IInterest[] }`, newest first, all of the studio's (≤ 50, no paging).
- `POST /interests` `CreateInterestSchema` → count the studio's interests first (≥ 50 → `409 INTEREST_LIMIT_REACHED`), then `req.tenant.interests.create({ niche, city, cityKey, createdBy: req.auth.userId })` → `201 { data: IInterest }`; E11000 → read the existing one in the scope by `{ niche, cityKey }` → `409 INTEREST_ALREADY_EXISTS { interestId }`.
- `DELETE /interests/:id` → `req.tenant.interests.deleteOne({ _id })`; `deletedCount 0` → `404 INTEREST_NOT_FOUND` (missing and another studio's look the same) → `200 { success: true }`.
- `GET /admin/demand` (in `admin.routes.ts`, behind `requirePlatformAdmin`) `InterestDemandQuerySchema` → `listInterestDemand({ niche?, minStudios })` from `apps/api/src/data/interest-demand.ts`: `Interest.aggregate([ $match niche?, $group { _id: { niche, cityKey }, studios: { $addToSet: '$tenantId' }, city: { $first: '$city' } }, $project { niche: '$_id.niche', city: 1, studios: { $size: '$studios' } }, $match { studios: { $gte: minStudios } }, $sort { studios: -1, niche: 1, city: 1 } ])` with `$sort { createdAt: 1 }` before the group so `city` is the oldest spelling. The result rows are exactly `IInterestDemand` (no ids). `200 { data: IInterestDemand[] }`.

**Tenant scope:** `TenantScope.interests: Repository<IInterestDocument>`; `GUARDED` gains `'Interest'`; `interest-demand.ts` is inside `src/data/`, so the guard allows it.

## Review Focus

1. **Two concurrent POSTs of the same interest** (`'Vilnius'` and `'vilnius '`): one 201, one 409 with the first one's id. Real-MongoDB route test with `Promise.all`.
2. **Another studio's id on DELETE**: 404 `INTEREST_NOT_FOUND`, and the other studio's interest still exists. Also an invalid id → 400. In `tenant-isolation.spec.ts` (TENANT_OWNED, wrong-studio test).
3. **Demand never leaks a studio:** the response body contains no organization id, user id or interest id (assert none of the seeded ids appears in `JSON.stringify(body)`); two interests of one studio in one city count as 1; a non-admin gets 403.
4. **No influence elsewhere:** a static test (`apps/api/src/__tests__/interest-isolation.spec.ts`) greps `apps/api/src`, `apps/workers/src` and `packages/db/src` for imports of the Interest model and fails if any file outside `models/Interest.model.ts`, `data/tenant-scope.ts`, `data/interest-demand.ts`, `services/interest.service.ts`, `routes/interest.routes.ts`, `packages/db/src/index.ts`, `packages/db/src/data-dictionary.ts`, the re-export and test files imports it.
5. **The limit under race:** not guaranteed exact (count then insert); document in `apps/api/AGENTS.md` that 50 is a soft cap (two concurrent posts at 49 may give 51). Test only the sequential case.

---

### Task 1: Types, schemas, `normalizeCityKey`

**Files:** `packages/shared-types/src/index.ts`; `packages/validation/src/index.ts`; tests `packages/validation/__tests__/interests.spec.ts`.

- [ ] **Failing tests:** `normalizeCityKey`: `' Vilnius '`→`'vilnius'`, `'NEW  YORK'`→`'new york'`, `'Kaūnas'` keeps `ū`, NFC: `'Kaūnas'` equals `'Kaūnas'` key (build the decomposed string by concatenation, not a `\u` escape in the tool input). `CreateInterestSchema`: valid; trims city; rejects empty city, 101 chars, unknown niche, extra key. `InterestDemandQuerySchema`: default `minStudios` absent → handled as 1 by the caller; `0` and `1001` rejected; `''` → absent.
- [ ] Run `npx vitest run packages/validation` → FAIL; implement; → PASS; `npm run build:packages`.
- [ ] Commit `feat(REV-236): interest types, schemas and the city key`.

### Task 2: `Interest` model

**Files:** create `packages/db/src/models/Interest.model.ts`; modify `packages/db/src/index.ts`, `packages/db/src/data-dictionary.ts` (add the model to the list), `apps/api/src/models/Interest.model.ts` (re-export); tests in `packages/db/src/__tests__/real-mongo.spec.ts` (`describe('interests (REV-236)')`) and `packages/db/src/__tests__/models.spec.ts` (required fields, enum).

- [ ] **Failing tests:** the unique index refuses a second `{ tenantId, niche, cityKey }` and allows the same pair for another studio; required fields; niche enum.
- [ ] Run `npx vitest run packages/db` → FAIL; implement; → PASS.
- [ ] Commit `feat(REV-236): Interest model with a unique key per studio`.

### Task 3: API

**Files:** `apps/api/src/data/tenant-scope.ts`, `apps/api/src/__tests__/tenant-guard.ts`, create `apps/api/src/data/interest-demand.ts`, `apps/api/src/services/interest.service.ts`, `apps/api/src/routes/interest.routes.ts`; modify `apps/api/src/routes/index.ts`, `apps/api/src/routes/admin.routes.ts`; tests `apps/api/src/routes/__tests__/interest.routes.spec.ts` (own in-memory replset with a 60 s `afterAll`, like `admin.routes.spec.ts`), `apps/api/src/__tests__/interest-isolation.spec.ts`, and updates to `tenant-isolation.spec.ts` (`/interests` routes in `TENANT_OWNED` with wrong-studio tests; `/admin/demand` in `NO_TENANT_DATA`), `route-auth.spec.ts` (viewer 403 on POST/DELETE is covered by its walker; check it passes), `admin.routes.spec.ts` (demand).

- [ ] **Failing tests:** list (only own, newest first, the `IInterest` keys exactly); create 201; 400s (body, params); duplicate 409 with `interestId`; Review Focus 1; limit 409 at the 51st; delete 200 then 404 on repeat; Review Focus 2 and 3; viewer: GET 200, POST/DELETE 403; demand with `niche` and `minStudios` filters, sort order, the oldest spelling as `city`; Review Focus 4.
- [ ] Run `npx vitest run apps/api` → FAIL; implement; → PASS.
- [ ] Commit `feat(REV-236): studio interests and platform demand`.

### Task 4: Area rules

- [ ] `apps/api/AGENTS.md` Tenant scope: `interests` is studio-owned (`req.tenant.interests`), the demand aggregate is the only cross-studio read and returns counts only; soft cap 50; interests influence nothing (the isolation test). `packages/db/AGENTS.md`: the Interest model and `cityKey` (`normalizeCityKey`, reused by REV-237).
- [ ] Commit `docs(REV-236): area rules for interests`.

### Task 5: Gates and end-to-end

- [ ] `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 8 warnings as main), `npm test`, `npm run build`, `npm run docs:check-dictionary` (report the new `interests.*` fields it lists; the Opus session documents them).
- [ ] E2E, API only, isolated stack: in-memory replset on :27118 from the worktree's `node_modules`, a Redis DB whose `DBSIZE` is 0 (try 11, then 12…; never one with keys; FLUSHDB it after), API from the worktree on `PORT=4100` with `PLATFORM_ADMIN_EMAILS=<your admin test email>`. **No workers.** Register an admin and two studios; studio A posts `dental/Vilnius` and `dental/ vilnius ` (409) and `auto/Kaunas`; studio B posts `dental/VILNIUS`; B deletes A's id (404); A lists (2); admin `GET /admin/demand` → `dental/Vilnius studios 2`, `auto/Kaunas studios 1`; `?minStudios=2` → only dental. Paste the responses. Stop the API and Mongo by port.

## Docs to update (Opus session, after merge)

`database-expertise.md` (§4.16 `interests`, indexes, keys), `blueprint.md` (collection, §5 routes, codes), `spec.md` §3.10 (interests), OpenAPI 2.7.0 + CHANGELOG + request schemas, `npm run docs:index`. No ADR (no new architectural choice beyond the existing tenant scope).
