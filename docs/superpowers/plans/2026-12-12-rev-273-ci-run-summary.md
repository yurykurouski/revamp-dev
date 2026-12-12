# REV-273: test count and lint result in the CI run summary — implementation plan

> **For agentic workers:** execute task by task, TDD strictly (run each new test red first and show it). Work only in `/Users/yurykurouski/code/ehu/Revamp-dev-rev273` (dependencies installed; never `npm ci`). Foreground/background Bash, never Monitor; kill only processes you started; never `git stash`. Run vitest from the worktree root. Do not push or touch Linear.

**Ticket:** [REV-273](https://linear.app/revamp-proect/issue/REV-273/ci-show-the-number-of-tests-and-the-lint-result-in-the-run-summary)
**Branch:** `ymorpheus/rev-273-ci-run-summary`

**Goal:** a `Gates` run page shows "N tests passed" and "0 errors, M warnings" without opening the logs; the test and lint reports are uploaded as artifacts also when the run fails; failed test names appear in the summary.

## Facts measured before planning

- One `vitest run --coverage` runs both projects (`unit`, then `browser`), so one JSON report holds every test. Vitest 5.1.2's `json` reporter writes a Jest-style object: top level `numTotalTests`, `numPassedTests`, `numFailedTests`, `numPendingTests` (skipped), `numTodoTests`, `numTotalTestSuites`, `startTime`, `success`, and `testResults[]`. Each entry has `name` (absolute path), `status` (`passed` / `failed`), `message` (a file-level error, e.g. a failing `beforeAll`, with possibly no failed assertion), `startTime`, `endTime`, and `assertionResults[]` (`fullName`, `title`, `ancestorTitles`, `status`: `passed` / `failed` / `skipped` / `pending` / `todo`, `duration`, `failureMessages[]`).
- `--reporter=default --reporter=json --outputFile.json=<file>` keeps the normal log and writes the file.
- ESLint 9 `--format json --output-file <file>` writes `[{ filePath (absolute), messages: [{ ruleId, severity (1 warn, 2 error), message, line, column }], errorCount, warningCount, fatalErrorCount }]` and still exits 1 on errors. Today: 865 files, 0 errors, 9 warnings.
- The existing REV-179 pattern to copy: `scripts/lib/coverage-summary.mjs` (pure functions, plain Node, no dependencies), `scripts/coverage-summary.mjs` (CLI: prints Markdown, appends to `$GITHUB_STEP_SUMMARY`), `scripts/__tests__/coverage-summary.spec.ts`, and the CI step `Coverage summary` with `if: ${{ always() && hashFiles('coverage/coverage-summary.json') != '' }}`.
- `deploy/__tests__/ci-workflow.spec.ts` pins the ordered `npm` commands of `Gates`; `deploy/__tests__/cicd-docs.spec.ts` checks the README criterion table rows by name.

## Rulings (final)

1. **Reports live in `reports/`**: `reports/vitest.json` and `reports/eslint.json`. `reports/` is added to `.gitignore` and `.prettierignore` (a local run must not make `format:check` fail).
2. **Tests:** `test:coverage` becomes `vitest run --coverage --reporter=default --reporter=json --outputFile.json=reports/vitest.json`. `npm test` is unchanged. One run, no second test pass.
3. **Lint:** a new script `lint:ci` = `eslint . --format json --output-file reports/eslint.json`. CI's `Lint` step runs it instead of `npm run lint`, so ESLint runs once. Its exit code still fails the job on an error. Warnings still do not fail it, as today. The human-readable problems move to the `Lint summary` step's log output. Locally, `npm run lint` stays the gate.
4. **Summary scripts:** two plain-Node pairs on the coverage pattern: `scripts/lib/test-summary.mjs` + `scripts/test-summary.mjs`, and `scripts/lib/lint-summary.mjs` + `scripts/lint-summary.mjs`. npm scripts `test:summary` and `lint:summary`. Each prints its Markdown to the log and appends it to `$GITHUB_STEP_SUMMARY` when set. Each exits 1 with a readable message (an `…SummaryError`) only when its report is missing or not valid JSON, never because tests or lint failed: the step that ran them already failed the job.
5. **Summary content.** The exact strings are fixed here so the tests can pin them.
   - Test heading `### Tests`. Totals line: `**{passed} tests passed**, {failed} failed, {skipped} skipped, {todo} todo, in {files} files ({duration})`. `files` is `testResults.length`. `duration` is `max(endTime) − startTime`, shown as `m min s s` when ≥ 60 s, else `s.s s`.
   - Then `#### Failed tests ({n})` when any test or file failed. One bullet per failed assertion: `` `{relative file}` › {fullName}: {first non-empty line of failureMessages[0], max 200 chars} ``. Then one bullet per failed file that has no failed assertion: `` `{relative file}`: {first line of message, max 200 chars} ``. At most 30 bullets, then `…and {k} more`.
   - Then `#### Slowest files`: a table `| File | Time |` with the 5 slowest by `endTime − startTime`.
   - Lint heading `### Lint`. Line: `**{errors} errors, {warnings} warnings** in {files} files`. `files` is the number of linted files; `fatalErrorCount` counts as errors.
   - Then a table `| Rule | Errors | Warnings |` of up to 10 rules sorted by total count (a `null` ruleId shows as `(parse error)`). Then `#### Problems`, one bullet per problem with errors first: `` `{relative file}:{line}:{column}` {error|warning} {message} ({ruleId}) ``. At most 50, then `…and {k} more`. Neither part is shown when there are no problems.
   - Paths are relative to the repository root. In every free text inserted into Markdown, the characters `|`, `` ` ``, `<` and `>` are escaped (`\|`, `` \` ``, `&lt;`, `&gt;`), and newlines are replaced by a space.
6. **Artifacts:** `test-report` (`reports/vitest.json`) and `lint-report` (`reports/eslint.json`), with `if: always()`, `if-no-files-found: ignore` and `retention-days: 14`, like `coverage-report`.
7. **Step order in `Gates`** (only these change): … `Typecheck` → `Lint` (`npm run lint:ci`) → `Lint summary` (`if: ${{ always() && hashFiles('reports/eslint.json') != '' }}`, `npm run lint:summary`) → `Upload lint report` → `Test with coverage` → `Test summary` (`if: ${{ always() && hashFiles('reports/vitest.json') != '' }}`, `npm run test:summary`) → `Coverage summary` → `Upload test report` → `Upload coverage report` → `Build`.

## Task 1: test summary library (TDD)

New `scripts/__tests__/test-summary.spec.ts` (the `.spec.ts` suffix is required; `.tsx` is skipped). It imports from `../lib/test-summary.mjs`, using `import.meta` and `path` like `coverage-summary.spec.ts`. Fixtures are built in the test as small objects shaped like the facts above, with absolute paths under a fake root `/repo`.

Tests:
1. `summarizeTests(report, rootDir)` returns totals `{ passed, failed, skipped, todo, files, durationMs }` from the top-level counts and the file times.
2. A failed assertion yields a failure `{ file: 'apps/api/x.spec.ts', name: fullName, reason: first non-empty line }`. A failed file with no failed assertion (`message: 'Hook timed out…'`) yields `{ file, name: null, reason }`. A passed file yields nothing.
3. Slowest: the 5 largest `endTime − startTime`, in descending order.
4. `renderTestMarkdown`: the totals line exactly as in ruling 5 (`**5 tests passed**, 1 failed, 2 skipped, 0 todo, in 3 files (1.5 s)`). The duration format covers `1.5 s` and `2 min 5 s`. A `Failed tests` section appears only when there are failures. The 30-bullet cap ends with `…and 5 more` (35 failures). A `|` in a test name is escaped, and a multi-line reason keeps only its first line, truncated to 200 chars.
5. `readReport(file)` throws `TestSummaryError` with `not found` for a missing file and `not valid JSON` for a broken one (use `os.tmpdir()` + `fs.mkdtempSync`, cleaned up in `afterEach`).

Red, then implement `scripts/lib/test-summary.mjs`, exporting `TestSummaryError`, `readReport`, `summarizeTests`, `renderTestMarkdown` and a shared `escapeMd`. Put `escapeMd` and `formatDuration` in that file and import `escapeMd` from it in the lint lib. Green. Commit `feat(REV-273): summarize the Vitest JSON report as Markdown`.

## Task 2: lint summary library (TDD)

New `scripts/__tests__/lint-summary.spec.ts`, for `../lib/lint-summary.mjs`:
1. `summarizeLint(results, rootDir)` returns `{ errors, warnings, files, rules: [{ rule, errors, warnings }], problems: [{ file, line, column, severity: 'error'|'warning', rule, message }] }`. `fatalErrorCount` is included in errors. Rules are sorted by total count, descending, then by name. Problems list errors first, then by file and line.
2. `renderLintMarkdown`: the exact line `**0 errors, 9 warnings** in 865 files` for a clean run, with no rule table and no problems list when there are no problems. With problems, it shows the rule table (max 10) and bullets as in ruling 5, with the 50 cap and `…and k more`. A `null` rule shows as `(parse error)`.
3. `readLintReport` errors as in Task 1 (`LintSummaryError`).

Red, implement, green. Commit `feat(REV-273): summarize the ESLint JSON report as Markdown`.

## Task 3: CLIs, npm scripts, ignore files

1. `scripts/test-summary.mjs` and `scripts/lint-summary.mjs`, shaped exactly like `scripts/coverage-summary.mjs`. Each reads `reports/vitest.json` or `reports/eslint.json` from the repository root, prints the Markdown, appends it to `GITHUB_STEP_SUMMARY` when set, and on the lib's `…SummaryError` prints the message and exits 1. The lint CLI also prints one plain line per problem to the log (`file:line:column  error|warning  message  rule`), so the log stays readable without stylish output.
2. Add a CLI test to each spec. It runs the CLI with `execFileSync(process.execPath, [cli], { cwd: tmpRoot, env: { ...process.env, GITHUB_STEP_SUMMARY: tmpFile } })`. **The CLI resolves the report path relative to the repository root, as the coverage CLI does**, so the test must not overwrite the real `reports/`. Give each CLI an optional first argument, the report path, defaulting to the root path. Pass a temp fixture path in the test, and check that stdout and the summary file contain the totals line. A second case: a missing report gives exit code 1 and the `not found` message.
3. `package.json` scripts:
   - `"test:coverage": "vitest run --coverage --reporter=default --reporter=json --outputFile.json=reports/vitest.json"`
   - `"lint:ci": "eslint . --format json --output-file reports/eslint.json"`
   - `"test:summary": "node scripts/test-summary.mjs"`
   - `"lint:summary": "node scripts/lint-summary.mjs"`
4. `.gitignore`: add `reports/` (comment `# REV-273: CI test and lint reports`). `.prettierignore`: add `reports/` with the same comment.
5. Commit `feat(REV-273): test and lint summary commands`.

## Task 4: CI workflow (TDD on `deploy/__tests__/ci-workflow.spec.ts`)

1. Update the ordered-commands test: replace `'npm run lint'` with `'npm run lint:ci', 'npm run lint:summary'`, and insert `'npm run test:summary'` after `'npm run test:coverage'` (before `'npm run coverage:summary'`). Name REV-273 in the title.
2. New test `writes the test count and the lint result to the run summary and uploads both reports even when the job fails (REV-273)`:
   - The `Lint summary` and `Test summary` steps have `if` containing `always()` and `hashFiles('reports/eslint.json')` or `hashFiles('reports/vitest.json')`.
   - There are two `actions/upload-artifact@` steps, named `lint-report` and `test-report`, with `if` containing `always()`, `path` `reports/eslint.json` and `reports/vitest.json`, and `if-no-files-found: ignore`.
   - The upload of `lint-report` comes after `Lint` and before `Test with coverage`. The `test-report` upload comes after `Test with coverage`.
   - `package.json` `test:coverage` contains `--reporter=json` and `--outputFile.json=reports/vitest.json`. `lint:ci` contains `--format json` and `--output-file reports/eslint.json`.
3. Check whether any other test in the file still asserts `npm run lint` in `Gates`, and update it.
4. Red, then edit `.github/workflows/ci.yml` per ruling 7. Each new step gets a one-line `# REV-273: …` comment. Green. Commit `ci(REV-273): test and lint reports in the run summary and as artifacts`.

## Task 5: local proof

1. `npm run lint:ci; echo $?` gives `0`. Then `GITHUB_STEP_SUMMARY=$(mktemp) npm run lint:summary` shows `**0 errors, 9 warnings** in N files` and the 9 problem lines. Paste the output.
2. `npm run test:coverage`, then `npm run test:summary`. Paste the totals line and the slowest files.
3. Failure path: add a temporary `scripts/__tests__/zz-fail.spec.ts` with one failing `expect(1).toBe(2)` and run `npx vitest run scripts/__tests__/zz-fail.spec.ts --reporter=json --outputFile.json=reports/vitest.json; npm run test:summary`. The `Failed tests (1)` section must name it. Delete the file and run `rm -rf reports`.
4. `npm run format:check` passes, and `git status` shows no `reports/`.

## Task 6: docs in this repository

1. `README.md`:
   - In the scripts table, add rows for `lint:ci`, `lint:summary` and `test:summary`, and update the `test:coverage` row (it now also writes `reports/vitest.json`).
   - In the Gates paragraph (CI/CD section), add: `Lint` writes `reports/eslint.json`; the summary shows `Tests` (count, failed test names, slowest files) and `Lint` (errors, warnings, top rules); the artifacts are `test-report`, `lint-report` and `coverage-report`, also on failure.
   - Criterion row `Reports the number of tests and linter results`: `Done` | `scripts/test-summary.mjs`, `scripts/lint-summary.mjs`, `.github/workflows/ci.yml` | open the summary of a `Gates` run: `Tests` and `Lint` sections. Keep the row name exactly, and run `npx vitest run deploy/__tests__`.
2. Root `AGENTS.md` §4 needs no change; local gates are unchanged.
3. Commit `docs(REV-273): document the test and lint run summary`.

## Task 7: gates

In order, reporting each result: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, still 9 warnings), `npm test`, `npm run build`. No dashboard change, so no Chrome check.

## Report

Commits, outputs of Task 5, gate results, Plan deviations, Docs to update in `../Revamp-docs` (expected: `testing`/CI sections that say the summary has coverage only, if any).

## Opus steps after the implementer

- Review the branch, re-run gates.
- Push and open the PR. On the green run, confirm from the step logs (`gh run view --log`) that `Test summary` printed `N tests passed` and `Lint summary` printed `0 errors, 9 warnings`, and list the run's artifacts (`gh api repos/{owner}/{repo}/actions/runs/<id>/artifacts`): `test-report`, `lint-report`, `coverage-report`. Screenshot the run page summary if a signed-in browser is available.
- Push a throw-away failing test. The run must fail, the summary log must name the test, and `test-report` must still be uploaded. Then revert.
- Merge, check main CI, deploy and health, update docs, close the ticket.
