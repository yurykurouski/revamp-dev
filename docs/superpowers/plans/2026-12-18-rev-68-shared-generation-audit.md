# REV-68: one implementation of the generation-audit rule, in `@revamp/db`

- **Ticket:** [REV-68](https://linear.app/revamp-proect/issue/REV-68/share-findgenerationaudit-between-the-api-and-the-workers-through) (Improvement).
- **Branch:** `ymorpheus/rev-68-shared-generation-audit`.
- **Worktree:** `../Revamp-dev-rev68`.

## Findings (Opus, 18 December 2026)

### Two `findGenerationAudit` functions

**`apps/workers/src/services/audit-lookup.ts`, `findGenerationAudit(leadId, auditId?)`:**
- loads the lead's `businessId`;
- returns the given audit if it is COMPLETED and is the lead's own or its business's (`auditBelongsToLead`);
- otherwise returns `findAuditForLead(lead, { completedOnly: true })`.

It's used by `ai.worker.ts`, `deploy.worker.ts` and `mvp-page.worker.ts`. Each of their specs mocks `../../services/audit-lookup.js`.

**`apps/api/src/services/audit-lookup.ts`, `findGenerationAudit(scope, auditOrLeadId, leadId?)`:** this one also works out **which lead** is meant, through the studio's `TenantScope`, in three branches:
1. **A named lead (REV-208):** use that lead, with the given audit if it's COMPLETED and belongs, else the lead's completed audit.
2. **An id that is a lead:** use that lead's completed audit.
3. **An audit id alone:**
   - find the studio's leads that read it (`scope.leads.find({$or: …}).limit(2)`);
   - exactly one reader is required, otherwise null;
   - then use the audit if it's COMPLETED, else that lead's newest completed one.

### What can be shared

The lead resolution must stay in the API. Under REV-209, the API reaches `Lead` only through `scope` (`tenant-guard.spec.ts` fails otherwise), and `@revamp/db` knows nothing about `TenantScope`.

What both apps repeat is the REV-55 rule **once the lead is known**:

> The given audit if it is COMPLETED and belongs to the lead or its business; otherwise the lead's newest COMPLETED audit, else its business's.

All three API branches end in exactly this rule:
- in branch 3 the audit belongs to the lead by construction, since the lead was found as its reader;
- in branch 2 there is no given audit.

The workers' function is this rule plus loading the lead.

So one implementation of the rule goes into `@revamp/db`, plus the lead-id convenience the workers need. The API keeps only its tenant-scoped resolution of the lead and delegates the rule. This is the reading of the acceptance criterion "app-level copies removed": the workers' file goes, and the API's file keeps only what cannot leave the API.

## Changes

### 1. `packages/db/src/audit-for-lead.ts`

Export `LeadRef` (today a local type) and add:

```ts
/**
 * The audit to generate an MVP from for a known lead (REV-55, REV-208): the given audit when it is COMPLETED and is the
 * lead's own or one of its business, otherwise the lead's newest COMPLETED audit, else its business's. A failed or
 * unfinished audit has no site content to build from. Shared by the API (after it resolves the lead in the studio's
 * scope) and the workers (REV-68).
 */
export async function findGenerationAuditForLead(lead: LeadRef, auditId?: string | Types.ObjectId): Promise<IAuditDocument | null>

/** The same for a lead id (the workers' jobs carry ids): the lead's business is read first. A missing lead has no business. */
export async function findGenerationAudit(leadId: string, auditId?: string): Promise<IAuditDocument | null>
```

- **The body:** the workers' current logic, moved as is.
  - Guard `auditId` with `mongoose.isValidObjectId`.
  - `findGenerationAudit` reads `Lead.findById(leadId, { businessId: 1 }).lean()` from `./models/Lead.model.js`, then calls `findGenerationAuditForLead({ _id: leadId, businessId: lead?.businessId }, auditId)`.
- **Export:** `index.ts` already does `export * from './audit-for-lead.js'`. Check that nothing else in `@revamp/db` already exports a `findGenerationAudit` or `LeadRef`.

### 2. Workers

- Delete `apps/workers/src/services/audit-lookup.ts` and its spec.
- The three workers import `findGenerationAudit` from `@revamp/db`.
- Their specs (`ai.worker.spec.ts`, `deploy-page.spec.ts`, `mvp-page.worker.spec.ts`) currently mock `../../services/audit-lookup.js`. Switch them to mocking only that function from `@revamp/db`:

  ```ts
  vi.mock('@revamp/db', async (orig) => ({ ...(await orig<typeof import('@revamp/db')>()), findGenerationAudit: vi.fn() }));
  ```

  If a spec already mocks `@revamp/db`, add `findGenerationAudit: vi.fn()` to that factory instead. Keep every behavioral assertion unchanged.

### 3. API: `apps/api/src/services/audit-lookup.ts` keeps the resolution, delegates the rule

- **Branch 1 (named lead):** `const audit = await findGenerationAuditForLead(named, auditOrLeadId !== leadId ? auditOrLeadId : undefined)`. Same result as today, because the given audit is checked against `named` inside.
- **Branch 2 (an id that is a lead):** `findGenerationAuditForLead(asLead)`.
- **Branch 3 (an audit id alone):** after the single-reader check, `findGenerationAuditForLead(lead, exact._id)`.
  - When `exact` is COMPLETED it belongs to `lead` (the lead was found as its reader), so the rule returns it.
  - Otherwise the rule returns the lead's newest completed audit, as today.
  - This adds one `Audit.exists` query on this branch only (older clients); acceptable. Mention it in the report.
- **Imports:** `findGenerationAuditForLead` comes from `@revamp/db`, or through `../models/Audit.model.js` if that re-export is how the API reaches db helpers; follow what the file does today for `findAuditForLead`. Remove imports that become unused.
- **The comment block:** keep it, and say the rule itself lives in `@revamp/db` (REV-68) while this function resolves the lead in the studio's scope.

### 4. Tests

- **`packages/db/src/__tests__/real-mongo.spec.ts`**, new `describe('findGenerationAudit (REV-55, REV-208, REV-68)')`, on the real in-memory MongoDB. Port every case of the workers' spec as real data:
  - the given completed audit of the lead is used;
  - the given audit of its business is used;
  - a given failed audit → the newest completed;
  - a given audit of neither the lead nor its business → fall back;
  - a missing given audit → fall back;
  - an invalid id → fall back without error;
  - a lead that took another studio's audit gets its business's completed audit;
  - a lead without a business gets its own audits only;
  - no completed audit → null;
  - a missing lead → null, or its own audits by id, per the current behavior. Pin what the moved code does today.

  Add one case for `findGenerationAuditForLead` with a lead object directly. Follow the file's existing setup and cleanup conventions.
- **The API's `audit-lookup.spec.ts`:** today it mocks `../models/Audit.model.js` (`Audit.findById`, `findAuditForLead`, `auditBelongsToLead`).
  - Mock `findGenerationAuditForLead` instead, and keep `Audit.findById` mocked for branch 3's reader lookup.
  - Every existing test keeps its name and its expected `{ audit, lead }` or `null`. Where a test asserted the rule itself (for example "takes the newest completed audit for a failed audit's lead"), assert instead that the rule was called with the right lead and audit id, and return the mocked result.
  - The rule's behavior is covered by the db tests above.
  - The cases about **which lead** (shared audits, several readers, no reader, the named lead, a lead id in the audit position, a non-ObjectId) must keep their full assertions.
- **The three worker specs:** unchanged except the mock source.

### 5. Docs inside the repo

- **`packages/db/AGENTS.md`:** if it lists shared query helpers (for example `findAuditForLead`), add `findGenerationAudit` / `findGenerationAuditForLead` (REV-68) there.
- **`apps/api/AGENTS.md`, `apps/workers/AGENTS.md`:** fix any line naming the old `services/audit-lookup.ts` of the workers. Use `grep -rn "audit-lookup\|findGenerationAudit" AGENTS.md apps/*/AGENTS.md packages/*/AGENTS.md README.md`.

## Verification

1. Run the db, API and worker specs touched above.
2. `grep -rn "services/audit-lookup" apps/workers` finds nothing.
3. `tenant-guard.spec.ts` still passes: the API reaches `Lead` only through `scope`.
4. **Gates, all from the worktree root:**
   - `npm audit --audit-level=high`;
   - `npm run format:check`;
   - `npm run build:packages`;
   - `npm run typecheck`;
   - `npm run lint` (0 errors, 9 warnings);
   - `npm test`;
   - `npm run build`;
   - `npm run test:e2e`, because the API's generation route is touched. It needs `revamp-redis` running; check with `docker ps` and never start or stop it.
5. **Commit:** `refactor(REV-68): one generation-audit rule in @revamp/db, used by the API and the workers`, with the Sonnet co-author line.

## Hard rules for the implementer

- Work only in `../Revamp-dev-rev68` on this branch. Never `git stash`. Never `npm ci` in the main checkout (in the worktree it's fine if `node_modules` is missing). Never read `.env`.
- Never touch `revamp-mongo`, `revamp-stack` or the dev data. The real-Mongo tests use their own in-memory server.
- Use foreground or background Bash only, never Monitor. Kill only the PIDs you started.
- Temp files go in `/private/tmp/claude-501/s/294128955918/scratchpad/rev68-impl`.
- If a behavior of either function would change (beyond the one extra query on API branch 3), stop and report.
- Don't push and don't touch Linear. Report every deviation from this plan.
