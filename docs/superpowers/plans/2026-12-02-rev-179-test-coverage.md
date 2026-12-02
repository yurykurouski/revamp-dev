# REV-179 plan: measure and enforce 70% coverage

Stacked on REV-262 (vitest version). Baseline on `e1c7ec9`, v8, nothing excluded but `__tests__`: lines 91.4, branches 84.9,
functions 88.1, statements 90.5. Per workspace lines/branches: api 87.1/83.4, dashboard 94.8/88.2, workers 88.2/81.7,
db 98.6/86.9, shared-types 100/95.5, validation 99.3/98.4. All above 70, so no test is needed only to reach the threshold.

## Decisions
* Files never imported by a test count as 0 % (`coverage.include` covers all sources). Exclusions are kept minimal:
  `**/__tests__/**`, `**/*.d.ts`, test-only helpers (`packages/db/src/testing/**`), `apps/workers/src/**/*.page.ts`
  only if their code runs solely inside Chromium where v8 cannot see it (verify; state reason in a comment).
  CLI scripts and entry points stay in: the number is honest without excluding them.
* Thresholds: global AND per workspace, lines/branches/functions/statements 70, through glob keys in
  `coverage.thresholds` (`'apps/api/src/**': {...}` etc.). A glob key does not replace the global one.
* `npm test` stays coverage-free for speed. New `test:coverage` = `vitest run --coverage`; it runs the same tests, so
  CI runs `npm run test:coverage` INSTEAD of `npm test` (never the suite twice).

## Steps (tests first)
1. `scripts/__tests__/coverage-config.spec.ts`: importing `vitest.config.ts` gives provider v8, every workspace folder
   under `apps/` and `packages/` present on disk has a threshold glob with all four metrics >= 70, reporters include
   `text`, `html`, `json-summary`, and `package.json` has `test:coverage`; `@vitest/coverage-v8` and `vitest`
   resolve to the same version.
2. `npm i -D @vitest/coverage-v8` at the installed vitest version; config; `coverage/` in `.gitignore`, ESLint ignores
   and `.dockerignore` (check each).
3. `scripts/coverage-summary.mjs` (plain Node): reads `coverage/coverage-summary.json`, prints a per-workspace Markdown
   table plus total; appends to `$GITHUB_STEP_SUMMARY` when set; exits non-zero with a readable message when the file
   is missing. Pure function in `scripts/lib/coverage-summary.mjs`, spec in `scripts/__tests__/`. Script
   `coverage:summary`.
4. `deploy/__tests__/ci-workflow.spec.ts`: ordered commands use `npm run test:coverage` in place of `npm test`; a step
   uploads `coverage/` with `actions/upload-artifact` (`if: always()`, `if-no-files-found` tolerant), and a step runs
   `npm run coverage:summary` (`if: always()` must not mask a failed install: guard with file existence). Fix the
   Playwright-before-tests assertion too. Then the workflow. Keep `permissions: contents: read`.
5. README: CI status badge (`actions/workflows/ci.yml/badge.svg?branch=main`) and a static coverage figure
   (shields.io static badge with the measured line coverage, dated in text); scripts table; CI/CD section.
   `AGENTS.md` §4 and `docs/agents/ticket-pipeline.md`: the test gate in CI also enforces coverage; local
   `npm test` remains, `npm run test:coverage` for the figure.
6. Verify: `npm run test:coverage` exits 0; temporarily set one threshold to 99 and see it exit non-zero; revert. Report
   the measured table. All five gates.
Known flake REV-240 (health/redis status) is not part of this ticket.
