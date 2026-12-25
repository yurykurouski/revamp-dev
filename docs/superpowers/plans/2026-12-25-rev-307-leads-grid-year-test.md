# REV-307: LeadsDataGrid test no longer hard-codes the year — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** "shows the right of each lead" in `apps/dashboard/src/components/__tests__/LeadsDataGrid.spec.ts` passes on any date.

**Architecture:** The test freezes the clock instead of reading the real date, and derives the expected chip text from the date it builds.

**Tech Stack:** Vitest, React 18, happy-dom.

**Spec:** Linear REV-307.

## Global Constraints

- Test-only change: no file outside `apps/dashboard/src/components/__tests__/` changes, except this plan.
- Other year literals in specs were checked: `MvpVersionList.spec.ts:82` uses fixed `createdAt` dates and `container-docs.spec.ts:428` checks README text, so both stay.
- Gates: `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test` (if a test times out under heavy CPU load, run it again alone), `npm run build`.

## Review Focus

1. A date near a year boundary: with the clock frozen at 2026-12-28, "now + 10 days" falls in 2027, and the test must still pass.
2. Fake timers versus React Query or `act` waits in this file: freeze only `Date` (`vi.useFakeTimers({ toFake: ['Date'] })` with `vi.setSystemTime`), so timers and promises still run. Restore them in `afterEach`.

---

### Task 1: Freeze the date and derive the expected year

**Files:**
- Modify: `apps/dashboard/src/components/__tests__/LeadsDataGrid.spec.ts`

- [ ] **Step 1: Prove the bug.** Temporarily set the clock in that test to `2026-12-28T12:00:00Z` (`vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-28T12:00:00Z'))` before `soon` is built). Run `npx vitest run apps/dashboard/src/components/__tests__/LeadsDataGrid.spec.ts`. Expected: FAIL. The chip ends in 2027, and the test expected 2026.
- [ ] **Step 2: Fix the test.** Replace the one test with `it.each(['2026-06-15T12:00:00Z', '2026-12-28T12:00:00Z'])('shows the right of each lead, and nothing for a lead without one (now = %s)', …)`. Freeze `Date` at that instant, build `soon` and `past` from it as today, and assert the first chip with `expect.stringMatching(new RegExp(`^Until .*${new Date(soon).getUTCFullYear()}$`))`. That expects 2026 for June and 2027 for 28 Dec. Keep the other assertions unchanged. Call `vi.useRealTimers()` in `afterEach`.
- [ ] **Step 3: Run** the spec. Expected: PASS for both cases.
- [ ] **Step 4: Run** the gates from Global Constraints. Expected: green.
- [ ] **Step 5: Commit** `fix(REV-307): LeadsDataGrid test freezes the date instead of expecting the year 2026`, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
