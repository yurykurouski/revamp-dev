# REV-285: fix the outbox list plan and drop indexes no query reads

Ticket: [REV-285](https://linear.app/revamp-proect/issue/REV-285/database-indexes-fix-the-outbox-list-plan-and-drop-indexes-no-query) (Improvement, follow-up of REV-180). Branch `ymorpheus/rev-285-index-cleanup`, worktree `../Revamp-dev-rev285`.

## Where we are

- The REV-180 guard (`real-mongo.spec.ts`, `index plans (REV-180)`) lists every index in `PLANS` (a real query, winning under `explain`) or `NOT_QUERIED` (with a reason). There are 75 indexes after REV-241.
- **Indexes are created automatically.** Mongoose `autoIndex` is on: every app builds the indexes its models declare when it connects. It never drops an index, so an index the schema stops declaring stays in MongoDB until something drops it.
- **Migrations run before the switch.** Production schema changes go through `MIGRATIONS` (`packages/db/src/migrations.ts`, REV-276). CD runs them with the new image before it switches (`deploy.sh` → `migrate.js --apply`). The output is `tee`d into the Deploy job's log.
- **Migrations are expand-only.** Removals wait for a later release, because the old release still runs during the migration and a rollback returns to old code.

## Decisions

**The work ships as two PRs and two releases, both under this ticket**, as the ticket's acceptance criterion and the expand-only rule require.

- **PR A (release A):** add the outbox index (with a migration that builds it) and stop declaring the dropped indexes. Nothing is dropped yet. Release A's code no longer declares them, so its `autoIndex` won't rebuild them.
- **PR B (release B, after A is deployed and healthy):** a migration drops them by name and reports any drift between the database and the models.

### The outbox list

- Add `PlatformEmailSchema.index({ createdAt: -1, _id: -1 })`. `listOutbox` keeps its stable sort with `_id` as the tie-break. Changing the sort to `createdAt` alone would make pages unstable.
- The old `{ createdAt: -1 }` is a prefix of the new index and has no other reader. Stop declaring it in A, and drop it in B.
- Migration `2026-12-14-platform-email-outbox-index` (in A): `PlatformEmail.createIndexes()`. It builds the index before release A serves. `autoIndex` would also build it, but the ticket wants production indexes to change only through the registry.
- In the guard, `platformemails` moves from `NOT_QUERIED` to `PLANS`: the `listOutbox` query with its sort, expected IXSCAN on `createdAt_-1__id_-1` and no SORT stage.

### Each unread index, decided individually

| Collection | Index | Decision | Why |
|---|---|---|---|
| `analyticsevents` | `leadId_1`, `campaignId_1`, `mvpProjectId_1`, `trackingToken_1`, `eventType_1`, `timestamp_1`, `trackingToken_1_eventType_1`, `leadId_1_timestamp_-1` | **Drop all 8** | The collection is only written: tracking and the audit workers create events, and nothing reads them. `scope.events` only creates. The only read is the one-time `migrate:tenants` count, which filters on the missing `tenantId` (served by `tenantId_1`, kept). This is the fastest-growing collection, so these 8 cost the most on writes. A future engagement screen adds the one compound index it needs. |
| `leads` | `niche_1` | **Drop** | It loses to `tenantId_1_onePageBrochure_-1_createdAt_-1`, because every list is studio-scoped and sorted. |
| `leads` | `onePageBrochure_-1_createdAt_-1` | **Drop** | No unscoped lead list exists; the tenant compound covers the sort. |
| `leads` | `contactEmail_1` | **Drop** | The search is a case-insensitive regex that no index serves. The implementer confirms no equality query on `contactEmail` exists; if one does, keep it and move it to `PLANS`. |
| `audits` | `status_1` | **Drop** | Every audit read names a lead or a business. |
| `mvpprojects` | `auditId_1` | **Drop** | No query filters on `auditId`. |
| `emailcampaigns` | `status_1`, `recipientEmail_1` | **Drop both** | Sweeps and repairs read by lead; nothing filters on the recipient. |
| `contactrights` | `businessId_1_expiresAt_-1` | **Drop** | Every read is by `_id`, by lead, or scoped `{ tenantId, businessId }`. The cross-studio hold is on the business (`contactHold`), not looked up here. |
| `lots` | `auditId_1` | **Drop** | No query filters on `auditId`. |
| `ledgerentries` | `tenantId_1_createdAt_-1` | **Drop** | `scope.ledger` has no reader. A studio payments screen would add it back with its query. |
| `ledgerentries` | `reservationId_1_createdAt_1` | **Keep, move to `PLANS`** | Since REV-241, `refund-retries.ts` (`refundingWithEntries`) reads the refund entries of the REFUNDING reservations: `{ reservationId: { $in }, type: { $in } }`, sorted by `createdAt, _id`. The implementer confirms it wins under `explain`. If another index wins, report it; that would be a finding, not a silent drop. |
| `rightrefunds` | `tenantId_1_createdAt_-1` | **Drop** | No studio-facing list of refunds exists. |
| `platformemails` | `createdAt_-1` | **Drop** | Replaced by `createdAt_-1__id_-1`. |

That is 20 drops and 1 new index: 75 → 56.

**Before stopping a declaration, the implementer checks each field.** A search for queries filtering on it, including `scope.*` repositories, `$in`, aggregations and sorts, must find nothing that an index would serve. Any surprise keeps the index, moves it to `PLANS` and is reported.

### `leads { tenantId, businessId }`: keep it as a constraint only

- It is unique and partial (`tenantId: { $type: 'objectId' }`). The planner can't infer the condition from an equality, so lookups run on `businessId_1`, which is selective (one business has few leads).
- Dropping the `$type` condition would mean dropping and recreating a unique index on production. That is a risky change for no measurable gain: the lookup is already an IXSCAN on a highly selective key.
- The decision goes into `database-expertise.md` §6 (and stays in `NOT_QUERIED` with its reason and probe): **constraint only, by design; revisit only if `businessId_1` stops being selective.**

### The drop migration (PR B)

- `2026-12-1x-drop-unread-indexes` (dated when B is written) calls `collection.dropIndex(name)` for each of the 20 names.
  - "Index not found" (code 27) and "namespace not found" (code 26) count as done, so the migration is idempotent and safe on a fresh database.
  - Any other error throws, which stops the deploy before the switch.
- **Its note shows the drift.** It reports the indexes it dropped, then compares every registered model's declared indexes (`Model.schema.indexes()` plus `_id_` and the field-level `index`/`unique` options) with `collection.indexes()`. It prints `extra: …` and `missing: …` per collection, or `indexes match the models`.
  - The Deploy job log then shows that `getIndexes()` matches the models. That is the evidence for the ticket's production criterion, read without a shell on the server.
  - The comparison is by key pattern and name, as a small pure helper in `@revamp/db` with unit tests.
- Dev databases get the same migration through `npm run migrate --workspace=@revamp/api -- --apply`. The shared `revamp-mongo` is not touched by this work: verify on a throw-away replica set.

## Changes

### PR A

1. **`packages/db/src/models/*.model.ts`:** remove the 20 declarations: the field-level `index: true` on the analytics fields, `niche`, `contactEmail`, audit `status`, mvp `auditId`, campaign `status` and `recipientEmail`, lot `auditId`; and the `Schema.index(…)` calls listed above. Add the platform email compound. Keep every field and every other index.
2. **`packages/db/src/migrations.ts`:** add the `2026-12-14-platform-email-outbox-index` entry.
3. **`real-mongo.spec.ts`:**
   - `PLANS`: add the outbox list and `ledgerentries reservationId_1_createdAt_1` (the REV-241 read).
   - `NOT_QUERIED`: remove the dropped entries, and keep `tenantId_1_businessId_1` with its decision in the reason.
   - A migrations test: the new entry is idempotent and builds the index.
4. **`data-dictionary.spec.ts`:** set the index count to the new total.
5. **`packages/db/AGENTS.md`:** one line saying unread indexes are dropped in a later release by a registry migration, never by hand, and that the drop migration reports drift.

### PR B (after A is deployed)

1. **`migrations.ts`:** the drop migration.
2. **New `packages/db/src/index-drift.ts`:** the pure comparison plus a reader of one collection's actual indexes.
3. **Tests:**
   - Unit tests of the comparison: extra, missing, match, and field-level indexes.
   - Real-Mongo tests: the drop migration drops the 20 when present, is a no-op when absent, never drops a declared one, and its note says the indexes match afterwards.
4. **README:** the migrations or database section mentions the drift note.

## Docs in `../Revamp-docs` (Opus)

- **`database-expertise.md`:**
  - §6: remove the 20 rows and add the outbox row.
  - §6.1: add the plan rows for the outbox and `reservationId_1_createdAt_1`.
  - The constraint-index paragraph (~748) and the uniqueness list: the `leads { tenantId, businessId }` decision.
  - §4.x field tables only if they mention "indexed" on a dropped field.
- **`blueprint.md`:** the schema snippets drop `index: true` where they show it, and the release-B note goes under migrations.
- Run `npm run docs:check-dictionary` and `npm run docs:index`.

## Steps for the implementer (Sonnet), PR A only

1. Write the guard changes and the migration test first (red), then the model changes.
2. Check every index against the code as described under "Decisions", and report each one checked with the search used.
3. Run `REVAMP_EXPLAIN_REPORT=<scratchpad file> npx vitest run packages/db/src/__tests__/real-mongo.spec.ts -t "index plans"`, and report the outbox and ledger rows.
4. Gates: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 warnings), `npm test`, `npm run build`. `docs:check-dictionary` fails until Opus updates the docs; report it.
5. Commit `feat(REV-285): …` with the Sonnet co-author line. Don't push.

**Rules:**
- Foreground or background Bash only, never Monitor. Kill only your own PIDs.
- No `git stash`, and no `npm ci` in the main checkout.
- Don't touch `revamp-mongo`.
- Don't read `.env`.
- Report every deviation.

PR B gets its own short implementer run after release A is live.

## Verification (Opus)

- **A:**
  - All gates are green.
  - The explain report shows IXSCAN with no SORT for the outbox.
  - A throw-away replica set started from main's models has the 75 indexes. After the new code and migration it has 76 (the 20 are not dropped yet).
  - After deploy, the Deploy log shows the migration applied, and health is green.
- **B:**
  - On a throw-away replica set with the 76 indexes, the migration drops the 20, leaves 56, and notes "indexes match the models". Run twice, it does nothing.
  - After deploy, the Deploy log shows the same note from production, and health is green.
- No UI change, so no Chrome check.

## Out of scope

- The in-memory sort of `findActiveContactRight` (`memorySort: true` in `PLANS`). It is noted in §6.1; a separate ticket if wanted.
- New indexes for screens that don't exist.
- Changing the `leads { tenantId, businessId }` index.
