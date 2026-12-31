# Upgrade ws and js-yaml Implementation Plan (REV-316)

**Goal:** `npm audit --audit-level=high` passes again, so PRs can merge.

**Architecture:** A lockfile-only upgrade. Both parents already allow the fixed versions, so no `package.json` changes.

**Spec:** [REV-316](https://linear.app/revamp-proect/issue/REV-316)

## Global Constraints

- Only `node_modules/ws` (8.23.1 → 8.23.4) and `node_modules/js-yaml` (4.3.2 → 4.3.3) change version in `package-lock.json`.
- No override, no allowlist, no `npm audit fix`: it also moves packages this ticket leaves alone.
- No new test: the audit gate itself is the check, and it fails before the change.

### Task 1: Upgrade the two packages

**Files:** Modify `package-lock.json`.

- [ ] **Step 1:** Run `npm audit --audit-level=high`. Expected: exit 1, `ws` and `js-yaml` listed as high.
- [ ] **Step 2:** Run `npm update ws js-yaml --package-lock-only --ignore-scripts --no-audit`.
- [ ] **Step 3:** Run `git diff --stat` and `git diff package-lock.json`. Expected: one file, only the `version`, `resolved` and `integrity` lines of the two packages.
- [ ] **Step 4:** Run `npm ci`, then `npm ls ws js-yaml`. Expected: 8.23.4 and 4.3.3.
- [ ] **Step 5:** Run the gates: `npm audit --audit-level=high`, `format:check`, `build:packages`, `typecheck`, `lint`, `npm test`, `npm run build`, `test:e2e`. Expected: all exit 0.
- [ ] **Step 6:** Commit `fix(REV-316): upgrade ws and js-yaml past their high advisories`.

**Docs:** none. README and AGENTS.md name neither version.
