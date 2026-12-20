# REV-303: Lead review survives an MVP whose speed was not measured — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Prototype step renders when the published MVP's `performance` has no `webVitals`, and the stored shape, the type and the Zod schema agree that `webVitals` may be absent.

**Architecture:** `measureMvpPerformance` (workers) stores `webVitals: {}` when the page reported nothing; the API's JSON answer drops the empty object (Mongoose `toJSON` minimize), so the dashboard gets `performance` without `webVitals` and `summarizeMvpChanges` throws on the destructure. Make `webVitals` optional everywhere it is declared, stop writing `{}`, and read it with a fallback in the dashboard. No migration: old records with `{}` read the same as records without the key.

**Tech Stack:** TypeScript, Zod (`@revamp/validation`), Vitest, React (dashboard).

**Spec:** Linear REV-303 (Problem / Expected / Acceptance criteria). Background: REV-119 (MVP speed), REV-100 (a failed measurement leaves its value out).

## Global Constraints

- A failed measurement is never replaced by a stand-in value (REV-100): no default LCP/CLS, no `0`.
- A `score` still requires an LCP (the existing `.refine` stays, reading `webVitals?.lcp`).
- No change to the Mongoose schema of `MvpProject` (`performance` stays Mixed) and no migration.
- Branch `ymorpheus/rev-303-mvp-performance-without-web-vitals` (worktree `../Revamp-dev-rev303`); commits `fix(REV-303): …`.

## Review Focus

1. A record with `webVitals: {cls}` only (no LCP, `NO_LCP_ENTRY`) still shows CLS and the error — unchanged behaviour, covered by the existing test; keep it green.
2. A record with neither `webVitals` nor `error` (impossible by the worker, possible in old data): the performance card shows host and time only, no crash — Task 2 test.
3. `score` present but `webVitals` absent must still be refused by the schema — Task 1 test.

---

### Task 1: Optional `webVitals` in the type, the schema and the worker

**Files:**
- Modify: `packages/shared-types/src/index.ts` (`IMvpPerformance`, ~line 326): `webVitals?: IWebVitals;` with a doc line "Absent when the page reported no value (see `error`)".
- Modify: `packages/validation/src/index.ts` (`MvpPerformanceSchema`, ~line 1152): `webVitals: z.object({...}).optional()`; refine becomes `score === undefined || webVitals?.lcp !== undefined`.
- Modify: `apps/workers/src/services/mvp-performance.ts` catch branch (~line 49): return `{ ...base, error }` without `webVitals`.
- Test: `packages/validation/__tests__/mvp-performance-schema.spec.ts` (new), `apps/workers/src/services/__tests__/mvp-performance.spec.ts`.

- [ ] **Step 1: Failing tests**
  - New schema spec, `describe('MvpPerformanceSchema (REV-303)')`:
    - `it('accepts a failed measurement without webVitals')`: `{ host: 'demo.example', measuredAt: '2026-10-10T12:00:00.000Z', error: 'navigation timeout' }` → `success === true`.
    - `it('still refuses a score without an LCP')`: same plus `score: 80` → `success === false`; and with `webVitals: { cls: 0.1 }, score: 80` → `false`.
    - `it('accepts a full measurement')`: `webVitals: { lcp: 1400, cls: 0.02 }, score: 95` → `true`.
  - Worker spec, test `'never throws: a failed load is stored with its error and no values'`: replace `expect(result.webVitals).toEqual({})` with `expect(result).not.toHaveProperty('webVitals')`.
- [ ] **Step 2:** `npx vitest run packages/validation/__tests__/mvp-performance-schema.spec.ts apps/workers/src/services/__tests__/mvp-performance.spec.ts` (from the repo root) → the "without webVitals" case and the worker assertion FAIL.
- [ ] **Step 3:** Make the three changes above; `npm run build:packages`.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `fix(REV-303): webVitals is optional in the MVP's performance; a failed measurement stores none`.

### Task 2: The dashboard reads a performance without `webVitals`

**Files:**
- Modify: `apps/dashboard/src/utils/mvpChanges.ts:69`: `const { lcp, cls } = measured.webVitals ?? {};`
- Test: `apps/dashboard/src/utils/__tests__/mvpChanges.spec.ts`, `apps/dashboard/src/components/__tests__/MvpChangeSummary.spec.ts`.

- [ ] **Step 1: Failing tests**
  - `mvpChanges.spec.ts`, in the performance test (next to the `failed` case): `summarizeMvpChanges(mvp({ performance: { host: 'demo.example', measuredAt: '2026-10-10T12:00:00.000Z', error: 'BLOCKED_ADDRESS' } }), audit({ lcpSeconds: 3.2 }))!.performance` equals `{ host: 'demo.example', measuredAt: '2026-10-10T12:00:00.000Z', error: 'BLOCKED_ADDRESS' }`; and without `error` equals `{ host, measuredAt }`.
  - `MvpChangeSummary.spec.ts`: new `it('says why the speed was not measured when the answer has no webVitals')` — the existing "says why" render without the `webVitals` key; expect text contains `'speed was not measured: navigation timeout'`.
- [ ] **Step 2:** `npx vitest run apps/dashboard/src/utils/__tests__/mvpChanges.spec.ts apps/dashboard/src/components/__tests__/MvpChangeSummary.spec.ts` → FAIL with `Cannot destructure property 'lcp'`.
- [ ] **Step 3:** The one-line change.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `fix(REV-303): the Prototype step renders an MVP whose speed was not measured`.

### Task 3: Gates and docs

- [ ] All gates from the repo root: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run test:e2e`. Fix any typecheck fallout of the optional field (other readers of `IMvpPerformance.webVitals`; today only `mvpChanges.ts`).
- [ ] No docs change in this repo (README/AGENTS do not describe the shape). `../Revamp-docs` is updated by the main session after merge (blueprint.md `performance?` block: `webVitals?`).
- [ ] Report: changed files, test counts, gate results, deviations.

The Chrome check (example.com lead `6b2814754e5cb60331264981`, Prototype step) is run by the main session.
