# REV-272: Prettier format check — implementation plan

> **For agentic workers:** execute task by task, TDD where a test exists. Run every command from the worktree root `/Users/yurykurouski/code/ehu/Revamp-dev-rev272`. Use foreground/background Bash, never Monitor. Kill only processes you started.

**Ticket:** [REV-272](https://linear.app/revamp-proect/issue/REV-272) — CI: add a Prettier format check (script, gate step and a clean tree).
**Branch:** `ymorpheus/rev-272-prettier-format-check` (worktree `../Revamp-dev-rev272`, already `npm install`ed).

**Goal:** `npm run format:check` passes on `main`, and a badly formatted file fails the `Gates` job.

## Facts measured before planning (2026-12-12)

- `prettier@3.9.7` is a root devDependency, `.prettierrc` exists (`semi`, `singleQuote`, `trailingComma: all`, `tabWidth: 2`, `printWidth: 100`). No `.prettierignore`, no `format*` script, no CI step.
- `prettier --check .` (ignoring dist, coverage, node_modules, `.claude/`, lockfile) flags **853 files**: 623 `.ts`, 90 `.tsx`, 94 `.md`, 16 `.mjs`, 12 `.js`, 9 `.yml`, 4 `.json`, 4 `.html`.
- Trial: formatting the Markdown files broke about 20 tests in `deploy/__tests__/` (`container-docs.spec.ts`, `cicd-docs.spec.ts` and others). They parse README tables and match exact row text, and Prettier pads every table cell.
- `eslint.config.js` has no stylistic rules (only `no-unused-vars`, `no-explicit-any`, `no-console`), so ESLint and Prettier cannot conflict.
- No open PRs (`gh pr list` is empty), so the mass reformat conflicts with no other branch.

## Rulings (made in this plan; the implementer does not revisit them)

1. **Markdown is not formatted** (`*.md` in `.prettierignore`). The docs are prose checked by doc tests that match exact table rows; padding 94 files would rewrite every table and break those tests for no gain. Cost if wrong: Markdown can be added later in its own ticket together with the doc tests.
2. **Test fixtures are not formatted**: `**/__tests__/fixtures/` and `**/__snapshots__/`. They are recorded model answers, HTML pages and snapshots that tests compare as they are.
3. **Not formatted either**: `package-lock.json` (npm writes it), `**/dist/`, `**/coverage/`, `**/node_modules/`, `.claude/` (worktrees, agent files), `ba/output/` if it exists, and binary or generated assets Prettier does not parse anyway. `ba/` sources (`*.js`) **are** formatted: they are code.
4. **No `eslint-config-prettier`**: there is no stylistic ESLint rule to turn off. A new dependency only when a conflict exists.
5. **Order in CI:** `Format check` (`npm run format:check`) runs right after `npm audit` and before Playwright install and `build:packages`. It needs no build, takes seconds, and fails a badly formatted PR before the slow steps. That is "before Lint" as the ticket asks.
6. **The mass reformat is its own commit** `style(REV-272): format the tree with Prettier`, with no other change in it, and its hash goes into a new `.git-blame-ignore-revs` file (next commit) so `git blame` skips it. Note in README how to enable it (`git config blame.ignoreRevsFile .git-blame-ignore-revs`); GitHub reads the file on its own.
7. **No pre-commit hook / lint-staged**: not asked for; the gate is the check.

## Task 1: failing tests for the CI step and the scripts

File: `deploy/__tests__/ci-workflow.spec.ts`.

1. In the test `runs the audit gate (REV-262) right after install, then the gates in order: ...` insert `'npm run format:check'` after `'npm audit --audit-level=high'` in the expected list, and add "format check (REV-272)" to the test title.
2. Add a test `runs Prettier as the format check, with no write flag (REV-272)`:
   - reads the root `package.json`; `scripts['format:check']` equals `prettier --check .`; `scripts.format` equals `prettier --write .`;
   - the `Gates` step whose `run` is `npm run format:check` is named `Format check`;
   - its index is before the step `npm run lint` and before the Playwright install step.
3. Add a test `ignores what must not be reformatted (REV-272)`: `.prettierignore` exists and its non-empty, non-comment lines include `*.md`, `package-lock.json`, `**/__tests__/fixtures/`, `**/__snapshots__/`, `**/dist/`, `**/coverage/`, `.claude/`.

Run `npx vitest run deploy/__tests__/ci-workflow.spec.ts` → **red** (show the failure). Do not commit yet.

## Task 2: scripts, ignore file, CI step

1. Root `package.json` `scripts`, next to `lint`: `"format": "prettier --write ."`, `"format:check": "prettier --check ."`.
2. New `.prettierignore` (comments say why, one line each):
   ```
   # REV-272: what Prettier must not rewrite
   # build output and installs
   **/dist/
   **/coverage/
   **/node_modules/
   **/.vite/
   # written by npm
   package-lock.json
   # worktrees and agent files of other sessions
   .claude/
   # prose checked by doc tests that match exact table rows
   *.md
   # recorded answers, pages and snapshots that tests compare as they are
   **/__tests__/fixtures/
   **/__snapshots__/
   ```
   Then run `npx prettier --check . 2>&1 | grep '^\[warn\]' | grep -v '\.\(ts\|tsx\|js\|mjs\|yml\|yaml\|json\|html\|css\)$'` and look at anything left that is neither code nor config; if a file is generated (written by a script) add it with a comment and list it under Plan deviations.
3. `.github/workflows/ci.yml`, job `gates`, right after the `Audit dependencies` step:
   ```yaml
         # REV-272: Prettier, before the slow steps; `npm run format` fixes it locally
         - name: Format check
           run: npm run format:check
   ```
4. `npx vitest run deploy/__tests__/ci-workflow.spec.ts` → **green**. Commit `ci(REV-272): add the Prettier format check script, ignore file and Gates step`.

## Task 3: format the tree (its own commit)

1. `npm run format`. Then `git status --short | grep -v '^ M'` must be empty (Prettier only modifies; no new or deleted files).
2. `git diff --stat | tail -1`, record the numbers for the report. Spot-check that no `.md`, fixture or lockfile appears in `git diff --name-only`.
3. Run the gates on the formatted tree **before committing**: `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`. Formatting can only change whitespace, quotes, parentheses and line breaks, but some tests read source files as text (`*-guard.spec.ts`, `route-auth.spec.ts`, `boundaries.spec.ts`, `ledger-static.spec.ts`, `redis-status-guard.spec.ts`, `interest-isolation.spec.ts`, `deploy/__tests__/deployment.spec.ts`, `scripts/__tests__/*`). If one fails:
   - fix the **test's** pattern so it no longer depends on line breaks or spacing (e.g. allow `\s*` between tokens), keep what it guards unchanged, and prove the fixed test still fails on the violation it guards (temporarily add the violation, see red, remove it);
   - never add a source file to `.prettierignore` to keep a test green, and never hand-edit formatted code back;
   - list each such test under Plan deviations.
   If `lint` shows new warnings (e.g. a moved `eslint-disable-next-line` comment that no longer sits on the line before its target), fix by moving the comment to the right line, not by disabling the rule.
4. Commit the formatting only: `style(REV-272): format the tree with Prettier` (test fixes from step 3 go in a separate commit `test(REV-272): make source-reading tests independent of line breaks`, made **before** the style commit so the style commit holds formatting only; use `git add -p` or stage the test files first).
5. New file `.git-blame-ignore-revs`:
   ```
   # REV-272: the one-time Prettier reformat; `git config blame.ignoreRevsFile .git-blame-ignore-revs`
   <full hash of the style commit>
   ```
   Commit `chore(REV-272): skip the Prettier reformat in git blame`.
6. `npm run format:check` → exit 0.

## Task 4: prove the acceptance criterion locally

1. `printf 'export const x = {a:1,b:2}\n' > apps/api/src/zz-badly-formatted.ts && npm run format:check; echo "exit=$?"` → must print `[warn] apps/api/src/zz-badly-formatted.ts` and `exit=1`. Delete the file. Record the output for the report.
2. Do **not** push; the Opus session pushes and repeats this check in CI (a throw-away commit on the PR that must turn `Gates` red at the `Format check` step, then reverted).

## Task 5: docs in this repository

1. `README.md`:
   - scripts table (around line 205): add rows `npm run format` (Prettier, rewrites files) and `npm run format:check` (Prettier check, the CI gate), next to `npm run lint`;
   - the mermaid gates chart (around line 746): add `format` between `audit` and `build:packages`;
   - the Gates paragraph (around line 768): add `npm run format:check` (REV-272: `.prettierignore` leaves out Markdown, fixtures, snapshots, the lockfile and build output) after the audit;
   - criterion table row `CI: format check` (around line 822): `Done` | `.github/workflows/ci.yml`, `.prettierrc`, `.prettierignore`, `package.json` | `npm run format:check`; the `Format check` step of `Gates`. Keep the row name exactly `CI: format check` (`cicd-docs.spec.ts` looks for it); run `npx vitest run deploy/__tests__` afterwards;
   - one sentence on `.git-blame-ignore-revs` and the `git config` line, in the Development or Contributing section next to the scripts.
2. Root `AGENTS.md` §4 "Gates" bullet: insert `npm run format:check` (REV-272; `npm run format` fixes it) after `npm audit --audit-level=high (REV-262)`.
3. `docs/agents/ticket-pipeline.md` §4.3 step 3 list: new bullet after the audit bullet: `npm run format:check` (REV-272: Prettier; run `npm run format` to fix, never add a source file to `.prettierignore`). §5 checklist: new item `Formatting is clean: npm run format:check (REV-272).`
4. `.claude/agents/implementer.md`: if it lists the gates, add `npm run format:check` there too.
5. `npx vitest run deploy/__tests__ scripts/__tests__` → green. Commit `docs(REV-272): document the format gate`.

## Task 6: final gates

Run, in order, and report each result: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors; warning count no higher than `origin/main`'s: measure it with `npx eslint . | tail -1` on the commit before Task 1, `git log --format=%H -1 origin/main`, in a temporary `git worktree add`, removed afterwards; never `git stash`), `npm test`, `npm run build`. No dashboard behavior changes, so no Chrome e2e is needed. Say so in the report.

## Report

Commits, the diff stat of the style commit, the Task 4 output, every gate result, Plan deviations (tests fixed, files added to `.prettierignore`), and `Docs to update` in `../Revamp-docs` (expected: `milestones.md` CI/CD item if one lists a format check; none otherwise).

## Opus steps after the implementer (not for the implementer)

- Review the whole branch: the style commit holds formatting only (`git show --stat`, spot `git diff -w` of a few files), the ignore list matches the rulings, no source file ignored.
- Push, open the PR, push a throw-away misformatted commit, see `Gates` fail at `Format check`, revert, see it green.
- Merge per the pipeline; after the merge tell the user that any local branch made before it needs `npm run format` after merging `main`.
- `../Revamp-docs`: `milestones.md` / CI/CD criterion text if it lists the format check as missing; `npm run docs:index`.
