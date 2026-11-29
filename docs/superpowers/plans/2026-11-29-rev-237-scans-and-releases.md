# REV-237 (E3.7): Scan on demand and release lots at published times — Implementation Plan

> **For agentic workers:** executed by the `implementer` agent (Sonnet), whole plan in one run, TDD (write each test, run it, see it fail, then implement). Steps use checkbox (`- [ ]`) syntax.

**Goal:** When enough distinct studios want a niche in a city, or a platform admin asks, the platform discovers businesses there, audits each once and turns the audited ones into lots that open at the next fixed, published release time for every studio at once.

**Architecture:** A `PlatformScan` record (platform-owned, `@revamp/db`) drives a `platform-scan` job on the existing `discovery-queue`. The job runs the existing `runDiscovery` with no studio, keeps candidates with a site whose pre-assessment verdict is `good` or `maybe`, and for each eligible business calls `createPlatformAudit` and queues the existing `platform-audit` job carrying `scanId`. When such a platform audit completes, the platform-audit processor creates the lot (`createLot`, price from `priceFromAudit`) and opens it with `releaseAt` = the next release slot. Release slots come from one pure function in `@revamp/validation` (`nextReleaseTimes`), used by the scan, the admin open route and the new `GET /lots/releases`. The demand trigger runs after a studio adds an interest.

**Tech Stack:** TypeScript, BullMQ, Mongoose, Zod, Vitest, mongodb-memory-server.

**Spec:** Linear REV-237 acceptance criteria; Business Analysis US12 ("a scan is queued only when the threshold is met or the platform operator schedules it; every lot is purchasable by all tenants from its published release time; release times are fixed and published; a business audit is computed once and reused"), US11 (interests are only a demand signal, no head start). Read first: root `AGENTS.md`, the three area `AGENTS.md` files (Lots, Platform audit, Interests, Masked listings, Discovery).

## Global Constraints

- §3.2.2 / REV-45: no made-up businesses; only what discovery returns. Audits are the existing deterministic audit.
- The scan creates no lead, no right and no email (HITL untouched).
- `demo-seed`: a business that has any lead tagged `DEMO_SEED_TAG` is skipped by scans (root §3.1.1 rule for new automatic jobs).
- A platform scan job and its platform audits carry no `tenantId` (the written exception from REV-232); they write only `PlatformScan`, `Business`, `Audit`, `Lot` and studio-less token events.
- Interests stay a demand signal: the scan trigger reads only the aggregate count through `apps/api/src/data/interest-demand.ts`; nothing in listing, reservation or purchase reads interests (the REV-236 isolation test must keep passing; add the scan service to its allow-list only if it imports the demand module, never the model).
- Cost control: each platform audit makes one Vision call. A scan audits at most `SCAN_MAX_BUSINESSES` businesses.

## Decisions (fixed here)

**Settings (API and workers env, one Zod schema `scanSettingsFromEnv` in `@revamp/validation`):** `SCAN_DEMAND_THRESHOLD` (int 1–100, default **3** distinct studios), `SCAN_REPEAT_DAYS` (int 1–90, default **7**: no new scan of the same niche + city within this window after the last one started), `SCAN_MAX_BUSINESSES` (int 1–100, default **10**), `SCAN_PROVIDER` (`osm` | `google`, default `osm`), `LOT_RELEASE_HOURS_UTC` (comma list of distinct ints 0–23, default **`9,17`**), `LOT_RELEASE_MIN_LEAD_MINUTES` (int 0–1440, default **60**: a lot opens at the first slot at least this far ahead, so the studio that triggered the scan has no head start).

**Release slots (`packages/validation/src/lot-release.ts`):** `nextReleaseTimes({ now, hoursUtc, count, minLeadMinutes }): Date[]` — the next `count` instants at minute 0 of each listed UTC hour, each ≥ `now + minLeadMinutes`, ascending. `isReleaseSlot(date, hoursUtc)`: minute, second and ms are 0 and the UTC hour is listed.

**`GET /lots/releases`** (every studio member, mounted under the existing `/lots`; not rate limited by the listing limiter): `200 { data: { hoursUtc: number[], next: string[] } }` with the next 6 slots (`minLeadMinutes: 0`). Published = this endpoint plus the docs.

**Admin open (`POST /admin/lots/:id/open`):** `releaseAt` omitted → the next slot (`minLeadMinutes: 0`); given → must satisfy `isReleaseSlot` and be ≥ now, else `400 RELEASE_TIME_NOT_ALLOWED` (new code). Existing tests that open with "now" are updated.

**`PlatformScan` (`packages/db/src/models/PlatformScan.model.ts`):** `niche`, `city` (display), `cityKey` (`normalizeCityKey`), `trigger` (`'demand' | 'admin'`), `requestedBy?` (admin user id), `demandStudios?` (count at trigger time), `status` (`SCAN_STATUSES = ['QUEUED','RUNNING','DONE','FAILED']`), `counts` (`found`, `eligible`, `audited` (queued), `skipped`, `lots`), `error?`, `startedAt?`, `finishedAt?`, timestamps. Partial unique `{ niche, cityKey }` where `status ∈ {QUEUED, RUNNING}` (one active scan per area); index `{ niche: 1, cityKey: 1, createdAt: -1 }`. Status table `SCAN_TRANSITIONS`: `QUEUED → RUNNING | FAILED`, `RUNNING → DONE | FAILED`; finals.

**`requestScan({ niche, city, trigger, requestedBy?, demandStudios?, now, repeatDays })` (`packages/db/src/scans.ts`):** refuses with `ScanError('SCAN_ALREADY_ACTIVE')` (E11000 on the partial index) or `ScanError('SCAN_TOO_RECENT', { availableAt })` when a scan of the same `{ niche, cityKey }` was created within `repeatDays` (admin requests bypass `SCAN_TOO_RECENT`, not `SCAN_ALREADY_ACTIVE`). Returns the QUEUED scan.

**Demand trigger (`apps/api/src/services/scan.service.ts`):** after `POST /interests` returns 201 (never blocking or failing it: errors are logged), `maybeTriggerDemandScan(niche, cityKey, city)`: count distinct studios with `interest-demand.ts`'s new `demandFor(niche, cityKey)`; `< SCAN_DEMAND_THRESHOLD` → nothing; else `requestScan(trigger 'demand')`; `SCAN_ALREADY_ACTIVE`/`SCAN_TOO_RECENT` → nothing; created → `addPlatformScanJob({ scanId })` (job id `scan-<scanId>`, 5 s timeout; failure → scan `FAILED` with `error 'Could not queue the scan'`). The studio's response is unchanged and never mentions a scan (interests give no head start and reveal nothing).

**Admin:** `POST /admin/scans` `CreateScanSchema { niche, city }` → `requestScan(trigger 'admin')` + queue → `201 { data: scan }`; `409 SCAN_ALREADY_ACTIVE`; `GET /admin/scans` (`status?`, `page`, `limit ≤ 100`) newest first; new codes `SCAN_ALREADY_ACTIVE`, `SCAN_TOO_RECENT`, `RELEASE_TIME_NOT_ALLOWED`.

**Job `platform-scan` (`apps/workers/src/workers/platform-scan.ts`, dispatched by job name on the discovery worker; payload `IPlatformScanJobData { scanId }`, attempts 2):** CAS scan `QUEUED → RUNNING` (`startedAt`); no match → return. `runDiscovery({ provider: SCAN_PROVIDER, niche, location: city, limit: SCAN_MAX_BUSINESSES * 3 })` with no `tenantId`. Keep candidates with a `domain` and `assessment.outcome === 'assessed'` and `verdict ∈ {good, maybe}`, in discovery order, at most `SCAN_MAX_BUSINESSES`. For each: skip (counted in `skipped`) when the business exists and is opted out, held or cooling down, has a live lot, or has a lead tagged `demo-seed`; else `createPlatformAudit({ domain, originalUrl: website, businessName: name, niche, city })` → if `queued`, add `platform-audit` with `{ ..., scanId }` (job id `platform-audit-<auditId>`); if it returned a COMPLETED audit, create the lot right away (same function as below). Then scan `DONE` with counts. A thrown error on the last attempt → `FAILED` with a sanitized `error`. Discovery errors that are permanent (the discovery worker's `PERMANENT_ERRORS`) → `FAILED` without retry.

**Lot from a scan (`createScanLot(auditId, scanId, now)` in `apps/workers/src/services/scan-lot.ts`):** load the audit and business; `priceFromAudit(audit, lotPriceSettings)` (`lotPriceSettingsFromEnv` added to the workers env); `need === null` → skip (`skipped += 1`); `createLot` (refusals → `skipped += 1`); then `transitionLot(id, 'OPEN', { allowedFrom: ['DRAFT'], set: { releaseAt: nextReleaseTimes({ now, hoursUtc, count: 1, minLeadMinutes })[0] } })`; `lots += 1` (`$inc` on the scan, so concurrent audits count correctly). Called from `processPlatformAudit` after a COMPLETED write when `job.data.scanId` is set; a FAILED platform audit increments `skipped`. `IPlatformAuditJobData` gains `scanId?: string`.

**Listing and reservation:** unchanged — they already require `releaseAt <= now`, so a scan lot is invisible and unbuyable before its slot.

## Review Focus

1. **Threshold boundary:** two studios interested → no scan; the third studio's interest (any spelling of the city) → one scan; a fourth → none (active); after the scan is DONE, a fifth within 7 days → none; an admin scan in that window → allowed. Real-MongoDB API test with the queue double.
2. **Slots:** `now` 08:59:30 UTC, hours `[9,17]`, lead 60 → first slot 17:00 the same day; lead 0 → 09:00; `now` exactly 17:00:00 with lead 0 → 17:00; hours `[23]` at 23:30 → next day 23:00; DST is irrelevant (UTC). `isReleaseSlot` refuses 09:00:01.
3. **Before the slot:** a scan lot with `releaseAt` in the future is absent from `GET /lots` and `POST /lots/:id/reserve` answers `409 LOT_NOT_AVAILABLE`; at the slot it is listed and reservable. Real-MongoDB.
4. **Audit reuse and skips:** a business with a COMPLETED audit is not audited again (no platform-audit job) and gets its lot directly; a held, opted-out, live-lot or demo-seed business is skipped and counted. Worker test.
5. **No head start and no leak:** the interest response that triggers a scan is byte-identical in shape to one that doesn't; nothing in the studio API exposes scans; the REV-236 isolation test still passes.

---

### Task 1: Settings, slots, schemas, types
**Files:** `packages/shared-types/src/index.ts` (scan statuses, `IPlatformScanJobData`, `IPlatformAuditJobData.scanId?`, codes, `IReleaseSchedule`), `packages/validation/src/lot-release.ts`, `packages/validation/src/scans.ts` (`scanSettingsFromEnv`, `SCAN_TRANSITIONS`, `CreateScanSchema` — in `index.ts` if it needs `NicheEnumSchema`, `AdminScansQuerySchema`), tests `lot-release.spec.ts`, `scans.spec.ts`.
- [ ] Failing tests: Review Focus 2; settings bounds and defaults; `LOT_RELEASE_HOURS_UTC` `'9,9'`, `'24'`, `''`→default, `' 9 , 17 '`→[9,17] → implement → pass → `npm run build:packages` → commit `feat(REV-237): release slots, scan settings and types`.

### Task 2: db
**Files:** `PlatformScan.model.ts`, `packages/db/src/scans.ts` (`requestScan`, `ScanError`, `startScan`, `finishScan`, `failScan`, `incrementScanCounts`), `index.ts`, `data-dictionary.ts`, re-exports; tests in `real-mongo.spec.ts` (`describe('platform scans (REV-237)')`).
- [ ] Failing tests: one active scan per area (concurrent `requestScan` ×5 → one), `SCAN_TOO_RECENT` with `availableAt`, admin bypass, case/spacing variants of the city share the area, transitions → implement → pass → commit `feat(REV-237): platform scans in @revamp/db`.

### Task 3: Workers
**Files:** `apps/workers/src/workers/platform-scan.ts`, `apps/workers/src/services/scan-lot.ts`, `apps/workers/src/workers/discovery.worker.ts` (dispatch), `apps/workers/src/workers/platform-audit.ts` (lot after COMPLETED when `scanId`), `apps/workers/src/config/env.ts` (scan and lot-price settings), tests `platform-scan.spec.ts`, `scan-lot.spec.ts`, `platform-audit.spec.ts`.
- [ ] Failing tests: Review Focus 4; verdict filter (`poor` and failed assessments dropped); cap at `SCAN_MAX_BUSINESSES`; scan lot opens at the next slot with lead time; unpriceable audit → skipped; FAILED audit → skipped; permanent discovery error → FAILED without retry; a retried scan job after DONE does nothing → implement → pass → commit `feat(REV-237): scan an area and open its lots at the next release slot`.

### Task 4: API
**Files:** `apps/api/src/services/scan.service.ts`, `apps/api/src/data/interest-demand.ts` (`demandFor`), `apps/api/src/services/interest.service.ts` (call the trigger after 201, fire-and-forget with logged errors), `apps/api/src/routes/admin.routes.ts` (scans, open slot rule), `apps/api/src/routes/lot.routes.ts` (`GET /releases` before `/:id` routes), `apps/api/src/queues/discovery.queue.ts` (`addPlatformScanJob`), `apps/api/src/config/env.ts`, `route-auth.spec.ts`, `tenant-isolation.spec.ts` (`/lots/releases` and `/admin/scans` in `NO_TENANT_DATA`), the REV-236 isolation spec allow-list if needed, tests `scan.routes.spec.ts` (own replset).
- [ ] Failing tests: Review Focus 1, 3 (API part), 5; `GET /lots/releases` shape and viewer access; admin scans 201/409/list/403; admin open with a non-slot → 400, without `releaseAt` → next slot → implement → pass → `.env.example` + README rows → commit `feat(REV-237): demand-triggered and admin scans, published release times`.

### Task 5: Area rules
- [ ] `packages/db/AGENTS.md` (PlatformScan, one active per area, repeat window), `apps/api/AGENTS.md` (trigger after interest create, never blocking, never revealed; release slots; admin open rule), `apps/workers/AGENTS.md` (scan job, verdict filter, cap, demo-seed skip, lot at next slot). Commit `docs(REV-237): area rules for scans and releases`.

### Task 6: Gates and end-to-end
- [ ] Gates: `build:packages`, `typecheck`, `lint` (0 errors, 8 warnings), `npm test`, `npm run build`, `docs:check-dictionary` (report).
- [ ] E2E on an **isolated** stack (in-memory replset :27118, an empty Redis DB, not 7; API :4100 with `PLATFORM_ADMIN_EMAILS`, `SCAN_DEMAND_THRESHOLD=2`, `SCAN_MAX_BUSINESSES=1` — **at most one Vision call** for the whole run — `LOT_RELEASE_MIN_LEAD_MINUTES=0` and `LOT_RELEASE_HOURS_UTC` set to the next full UTC hour so the slot is reachable; workers from the worktree on the isolated DB with only the discovery and audit workers started from a scratch script, never the AI/deploy/email workers). Two studios save `dental` interests in a real city (e.g. `Vilnius`) → one scan QUEUED → RUNNING → DONE with counts; one platform audit COMPLETED; one lot OPEN with `releaseAt` = the next slot; `GET /lots` before the slot → not listed (k=… set `LOT_LISTING_MIN_GROUP=1` for the run); `GET /lots/releases` shows the slot. A third interest → no second scan. Admin `POST /admin/scans` for the same area → 409 while… (after DONE: 201 is allowed for admin; show it is created, then stop the workers before it runs). Paste outputs; note the Overpass/OSM response time. Stop everything by port/PID; flush only your Redis DB.

## Docs to update (Opus session, after merge)
`database-expertise.md` (`platformscans`), `blueprint.md` (scan job, release slots, admin and lots routes, codes, a scan sequence), `spec.md` §3.12 scans and releases, `research.md` ADR 25 "Scans follow demand; lots open at fixed UTC slots with a lead time", OpenAPI 2.10.0 + CHANGELOG + request schemas, `npm run docs:index`.
