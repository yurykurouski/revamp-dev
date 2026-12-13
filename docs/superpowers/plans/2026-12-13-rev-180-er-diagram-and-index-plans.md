# REV-180: full ER diagram, every index proven by `explain`, and the normalization decision

Ticket: [REV-180](https://linear.app/revamp-proect/issue/REV-180/create-er-diagram-and-document-indexes-for-the-database). Branch `ymorpheus/rev-180-er-diagram-and-index-docs`, worktree `../Revamp-dev-rev180`.

## Where we are

Most of the database documentation already exists in `../Revamp-docs/database-expertise.md`:

- §2 covers "why MongoDB";
- §5 has a Mermaid ER diagram;
- §6 has an index table, including the indexes no query uses;
- §7 covers keys and constraints;
- §12 is the compliance table.

`blueprint.md` §4 has a field-level ER diagram. What the ticket still needs:

1. **The ER diagram in §5 is incomplete.**
   - Six collections are missing: `contactrights`, `suppressedaddresses`, `ownerrequests`, `platformemails`, `rightrefunds` and `schemamigrations`.
   - At least 15 reference fields are missing: `LotReservation.rightId/userId/leadId/businessId/auditId`, `Lot.ownerRequestId`, `Lead.ownerRequestId`, `Business.contactHold.rightId/tenantId`, `PlatformScan.requestedBy`, `Interest.createdBy`, `ContactRight.*`, `OwnerRequest.*`, `RightRefund.*`, `PlatformEmail.ownerRequestId`.
   - Nothing checks that the diagram stays in step with the models.
2. **The §6 index table has drifted from the code.** Missing indexes:
   - `leads`: `{ tenantId, onePageBrochure, createdAt }` and `{ tenantId, status }`;
   - `{ tenantId: 1 }` on `mvpprojects`, `emailcampaigns` and `analyticsevents`;
   - `lotreservations` `{ rightId }` (sparse);
   - `ownerrequests` `{ businessId, 'preview.status', 'preview.readyAt' }`.

   The `analyticsevents` row says "все восемь", but there are nine. Nothing checks that the table stays in step either.
3. **No index is checked with `explain`,** apart from two lead indexes in `real-mongo.spec.ts`.
4. **There is no written decision on how the normalization criterion applies to a document database,** or on whether the ledger needs a relational store.
5. **The criterion "Supervisor confirms how the criterion applies" is a human step.** This ticket writes the decision text, and the user takes it to the supervisor (see "Open item").

Declared indexes, from `schema.indexes()` on `main` (214ddb0): 79 across 21 models. `organizations` and `schemamigrations` have only `_id`.

## Decisions

- **The ledger stays in MongoDB; no relational store is added.** `ledgerentries` is append-only. Each money event is one document written inside the same transaction as the state change it records:
  - reservations and payments since REV-234;
  - refunds since REV-258.

  Double writes are refused by the unique and partial-unique indexes `stripeEventId`, `{reservationId, type}` and `partial_refund_once`. A second database would add a two-store consistency problem (no shared transaction) to solve one the current design does not have. The written decision goes in a new `database-expertise.md` §2.1.
- **Normalization criterion: a new §2.1, "Нормализация в документной базе".** It states:
  1. **1NF:** every field is atomic, or a typed subdocument or array validated by its schema. `Mixed` fields go through Zod (§4.6). There are no comma-joined lists.
  2. **2NF and 3NF:** every collection has a single-field key (`_id`) and its own entity, and references are `ObjectId` fields (§7).
  3. **Deliberate denormalizations, each with its reason and how it is kept consistent:**
     - `Lead` copies the business's name, domain, niche and city. The studio's view stays stable when the shared business changes, and the list sorts and filters without a join.
     - `Lot` copies `niche` and `city` for the masked listing.
     - `Business.contactHold` mirrors the active `ContactRight`. It is written in the same transaction as the right.
     - The `tenantId` on lead children belongs to their lead and is written by the code that creates them (packages/db AGENTS).
     - Embedded audit sub-reports are read whole, which is why they are embedded (§2).
  4. **Embed versus reference:** data is embedded when it is read only with its parent and is bounded. It is referenced when it grows without bound (`analyticsevents`), has its own life cycle (`emailcampaigns`), or is shared across studios (`businesses`, `audits`).
- **One source for the index list, and checks that it doesn't drift.**
  - The models stay the only place indexes are declared ("schemas remain only in `packages/db`"; this ticket changes no schema).
  - Docs check (§6): every model index appears in §6 with its collection.
  - Docs check (§5): every model and every reference field appears in the §5 diagram.
  - Test: every model index is either the winning plan of a cataloged query under `explain`, or listed as a constraint-only or unqueried index with a reason.
- **No index is added or removed.** Dropping the unqueried `analyticsevents` and `audits.status` indexes would change production. §6 lists them honestly, as today.

## Changes

### 1. `packages/db/src/data-dictionary.ts`: two more checks, used by the existing script

This is dev tooling: no app imports it, and it stays unexported from `index.ts`.

- **`modelIndexes(): Record<string, { key: Record<string, 1 | -1>; options: object }[]>`,** per collection name, from `model.schema.indexes()` for the same model list `modelFieldPaths` uses. Move that list to one `const MODELS` array so both functions share it.
- **`indexKeyText(key)`** renders `{ tenantId: 1, status: 1 }` in a normalized form: no spaces and no quotes, keeping key order. Example: `{tenantId:1,status:1}`, `{confirmation.tokenHash:1}`.
- **`undocumentedIndexes(markdown, indexes = modelIndexes())`** returns `collection { key }` strings for indexes §6 doesn't list.
  - It finds §6 as the heading line that starts with `## 6.`, up to the next `## `.
  - For each table row whose first cell names the collection in backticks, it normalizes every backtick span matching `^\{.*\}$` in the same row the same way, by stripping spaces and `'"`.
  - An index counts as documented when its normalized key appears in a row of its own collection, in this order of keys.
- **`undiagrammedReferences(markdown, models = MODELS)`** checks the first ```` ```mermaid ```` block after the heading that starts with `## 5.`. It returns:
  - `Model` for every model name not present as an entity (a word at a line start before `||`, `}o`, `|o` or `o|`, or in an entity block `Name {`);
  - `Model.path -> Ref` for every schema path whose options carry `ref`, walking nested schemas such as `contactHold.rightId` the same way `schemaPaths` does. Such a path counts when a relationship line names both entities, in either order, and its label in quotes contains the path, or its last segment.
  - Self references count too (`OwnerRequest.reusedFromRequestId -> OwnerRequest`).
- **`scripts/check-data-dictionary.ts`** runs all three checks on the same file and prints one section each: `[Dictionary]`, `[Indexes]` and `[ER diagram]`. It exits 1 if any check fails, keeps the same command (`npm run docs:check-dictionary`), and updates its header comment.
- **Tests in `packages/db/src/__tests__/data-dictionary.spec.ts`,** pure with no database:
  - each check on a small inline Markdown (missing index, wrong collection, reordered key reported, nested ref, self ref, missing entity);
  - `modelIndexes()` returns 79 indexes over 21 collections, with `leads` having 11;
  - one test that every ref in the real models resolves to a model in `MODELS`, so a typo in `ref` fails it.

### 2. `packages/db/src/__tests__/real-mongo.spec.ts`: new `describe('index plans (REV-180)')`

This follows the rule in packages/db AGENTS: real-MongoDB tests go in this one file, with no new server.

- **Setup:**
  - Connect with `dbName: 'revamp-index-plans-test'` and call `init()` on every model in `MODELS`. Import `MODELS` from `../data-dictionary.js`, exporting it there.
  - Seed each queried collection with about 200 raw documents through `Model.collection.insertMany`, which skips validation because only planning matters. Vary the fields the catalog filters on: several studios, all statuses, two niches and cities, spread dates.
  - Add a few documents per partial or sparse index that match its condition, so the planner has competing candidates and the trial runs pick for real.
- **Catalog:** a `const PLANS` array in the test file, one entry per query the code runs. Each entry has:
  - `model`;
  - `filter`, `sort?`, `limit?` and `project?`;
  - `index`, the expected index name, for example `tenantId_1_status_1`;
  - `source`, a string naming the function or route whose query it mirrors, for example `'findActiveContactRight (contact-rights.ts)'`.

  The implementer takes each filter and sort from the code, not from the docs. Use `rg` for the model's `.find(` / `.findOne(` / `.findOneAndUpdate(` / `.countDocuments(` / `.aggregate([{ $match` calls. `$or` imports are cataloged once per branch only when the code issues them as one query: check the winning plan has an `OR` stage with an `IXSCAN` per branch, listing the expected indexes in `index` as an array.
- **Assertion per entry:** `explain('executionStats')`, then only the winning plan counts:
  - it contains an `IXSCAN` with `indexName` equal to the expected one, or each of them for `$or`;
  - it has no `COLLSCAN`;
  - if there is a `sort`, it has no `"stage":"SORT"`.

  Name each test `` `${collection}: ${source}` `` with `it.each`, so a failure points at the query.
- **Constraint-only and unqueried indexes:** `const NOT_QUERIED: { collection; index; reason }[]`.
  - **Constraint indexes** carry the name of the existing real-Mongo test that proves the constraint (E11000 race tests already exist for them):
    - `lotreservations` `lotId_1` (PENDING);
    - `ledgerentries` `reservationId_1_type_1` and `partial_refund_once`;
    - `platformscans` `niche_1_cityKey_1` (active);
    - `lots` `businessId_1` (live);
    - `leads` `tenantId_1_businessId_1`;
    - `memberships` `userId_1_organizationId_1`, if no query uses it;
    - and any other unique index the code never filters on.
  - **Unqueried indexes** are the ones §6 already lists: `leads.contactEmail_1`, `audits.status_1`, `mvpprojects.auditId_1`, `emailcampaigns.recipientEmail_1`, `emailcampaigns.status_1`, and the `analyticsevents` indexes (whatever the code check finds unread).
- **Coverage guard test:** the set of index names from `Model.collection.indexes()` across all models, minus `_id_`, must equal the `index` values in `PLANS` plus `NOT_QUERIED`. Adding an index without a query or a reason fails it, and so does a stale entry.
- **Report, opt-in:** when `process.env.REVAMP_EXPLAIN_REPORT` is set to a file path, `afterAll` writes a Markdown table there. Each row has collection, index, source, `nReturned`, `totalKeysExamined`, `totalDocsExamined` and whether a SORT stage appeared. Without the variable nothing is written. The table goes into the docs as evidence. Don't commit a generated file.
- **Keep the existing two lead explain tests.** If they duplicate catalog entries, leave them; it is not worth the churn.
- **If a cataloged query does not win with its intended index:**
  - Try adjusting the seed distribution once, for a realistic selectivity.
  - If it still loses, **don't change any schema or query**. Record it in the report, as below, and add it to `NOT_QUERIED` with `reason: 'planner prefers <other>: see report'`.
  - That is a finding for Opus review, not something to fix in this ticket.

### 3. Docs in this repo

- **`packages/db/AGENTS.md`:**
  - one line under the real-Mongo bullet: a new index needs a `PLANS` entry or a `NOT_QUERIED` reason in `index plans (REV-180)`, and a row in `database-expertise.md` §6, checked by `npm run docs:check-dictionary`;
  - a new reference field needs an edge in §5.
- **`README.md`:** wherever `docs:check-dictionary` is described (find it with `rg`), say it now also checks indexes and the ER diagram.

### 4. Docs in `../Revamp-docs` (Opus writes these during review, not the implementer)

- **`database-expertise.md`:**
  - **§2.1:** the normalization and ledger decision above.
  - **§5:** the ER diagram rewritten with all 21 collections, every reference field as a labeled edge, and crow's-foot cardinalities from `required` and the unique or partial indexes (`||--o|` for the unique lead children and `||--o{` otherwise; optional refs on the child side use `o|`).
    - The diagram is grouped and commented by area: studios, the lead pipeline, the shared business, the market and purchase, the owner flow, and the migration journal as a standalone entity.
    - A short legend explains the notation.
  - **§6:** add the missing rows and fix the `analyticsevents` row so each key is a backtick `{…}`. Add a column "План (`explain`)" with the index the planner chose and the keys/docs examined from the report, and a paragraph on how the check works (the test, the guard and the opt-in report).
  - **§12:** add "Нормализация" and update the "Логическая схема" and "Индексы" rows.
  - **§7:** the list of foreign keys gains the missing fields.
- **`blueprint.md` §4:** add the collections and edges its diagram lacks, or point to `database-expertise.md` §5 as the full one and keep only the field-level detail. Decide by size when editing.
- Run `npm run docs:check-dictionary` (all three checks green), then `npm run docs:index` from Revamp-dev.

## Steps for the implementer (Sonnet)

1. Part 1 and its tests: `npx vitest run --project unit packages/db/src/__tests__/data-dictionary.spec.ts`.
2. Part 2: run only the new describe while working, with `npx vitest run packages/db/src/__tests__/real-mongo.spec.ts -t "index plans"`. Then run the whole file once.
3. Generate the report into the scratchpad: `REVAMP_EXPLAIN_REPORT=<scratchpad>/explain.md npx vitest run packages/db/src/__tests__/real-mongo.spec.ts -t "index plans"`. Include its path in the hand-back.
4. Part 3.
5. Run `npm run docs:check-dictionary` against the current docs. It is expected to fail on the missing indexes and edges. Paste its output in the hand-back; Opus fixes the docs.
6. Gates: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 warnings), `npm test`, `npm run build`.
7. Commits: `test(REV-180): …` and `feat(REV-180): …` (tooling), ending with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

**Rules:**
- Foreground or background Bash only, never Monitor.
- Kill only your own PIDs.
- No `git stash`.
- Don't touch the `revamp-mongo` container or any dev database: `mongodb-memory-server` only.
- No schema, index or runtime-code change.
- Report every deviation from this plan.

## Verification (Opus)

- All gates green.
- The guard test fails when I add a throwaway index to a model locally, then I revert it.
- The report shows every cataloged query on its index, with no SORT stage where a sort is given.
- `docs:check-dictionary` is green after the docs edit, and fails if I remove one §6 row or one §5 edge.
- Mermaid renders on GitHub: check the docs commit page.
- There is no runtime change, so there is nothing to check in Chrome. The CI coverage job runs the new tests.

## Open item for the user

The criterion "Supervisor confirms how the criterion applies to MongoDB" needs your supervisor.
- This ticket delivers the written decision (§2.1) and the evidence.
- I'll leave that one box unticked and the ticket In Review until you say it is confirmed, unless you tell me to close it on the written decision.
