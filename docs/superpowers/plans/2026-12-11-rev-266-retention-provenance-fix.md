# REV-266 follow-up: one manifest per base tag, and retention that never breaks a kept tag

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (one `implementer` agent runs the whole plan). Steps use checkbox (`- [ ]`) syntax.

Planner: Opus. Implementer: Sonnet. Date: 2026-12-11. Branch: `ymorpheus/rev-266-retention-provenance-fix` (worktree `../Revamp-dev-rev266b`), from `main` at `fb4405f`. Ticket: REV-266 (still In Review; this is its retention work, and Linear has no room for a new ticket).

**Goal:** Every base image pushed to GHCR is one package version, and the `Image retention` job keeps whole tags even while older three-manifest versions are still in the registry.

**Spec:** REV-266 AC "CI retains the last N image versions in GHCR", plus the findings of the first `main` runs (`48579526086`, `48588828941`).

## Facts (2026-12-11, read with `gh api` on the packages)

1. `node scripts/docker-images.mjs base --push` runs `docker build` without `--provenance=false`. On the GitHub runner, BuildKit then pushes an image index plus two untagged child manifests (the image and the provenance attestation). `revamp-node-base` holds 7 versions: `alpine-edafbd1ab71e` and `bookworm-edafbd1ab71e`, each with 2 untagged children, plus one orphan from the denied first push.
2. `actions/delete-package-versions@v5` with `min-versions-to-keep` counts **versions**, untagged children included, sorted by date. With `4` for the base, it would keep `bookworm-…` and its 2 children plus the `alpine-…` index, then delete the alpine children, which breaks `alpine-edafbd1ab71e`. CI's next `docker-image://` reuse of that base would fail.
3. The app packages were pushed with 3 versions per tag before REV-266 (`--provenance=false` arrived with it) and with 1 since. `min-versions-to-keep: 10` happened to cut between tags on 2026-12-10. The next releases (1 version each) move the cut into an old three-version tag.
4. Retention failed on `revamp-node-base` with "delete version API failed. Package not found": the repo lacks the *Admin* role on that package. The owner grants it in the package settings **after** this fix is merged. That step is not code.

## Rulings

- **R1.** `--provenance=false` goes on the base build in push mode only. Local base images never reach a registry. The app images already have it.
- **R2.** Count versions so a kept tag always keeps its children while three-version tags exist: `min-versions-to-keep` **30** for each app (at least 10 releases) and **12** for `revamp-node-base` (at least 4 tags). Once every old version has aged out, these numbers simply keep more single-manifest tags; that is harmless (public packages, no storage cost). The comment in `ci.yml` says why the numbers are 3× the intended tag count.
- **R3.** No change to `deploy.sh` (the server keeps the current and previous release locally, independent of GHCR).

## Review Focus

1. **A future edit drops `--provenance=false` from either build** (base or apps). Tests pin both, and the retention numbers' comment names the dependency.
2. **The retention numbers drift back to the tag count.** A test asserts the exact values `30` and `12`.

---

### Task 1: `--provenance=false` on the base push, retention by 3× tags

**Files:**
- Modify: `scripts/lib/docker-images.mjs` (`ensureBase`: the push-mode args add `'--provenance=false'` next to the `--label`; update the function comment)
- Modify: `.github/workflows/ci.yml` (`image-retention`: `min-versions-to-keep: ${{ matrix.package == 'revamp-node-base' && 12 || 30 }}`; the header comment line for `image-retention`; the step comment)
- Modify: `README.md` (the two places that say "10 versions … 4 of `revamp-node-base`", lines ~405 and ~500: give the new numbers and the reason in one clause; mention the base is pushed with `--provenance=false`)
- Test: `scripts/__tests__/docker-images.spec.ts`, `deploy/__tests__/ci-workflow.spec.ts`

- [ ] **Step 1: Write the failing tests.**
  - `docker-images.spec.ts`, in "with --push builds a missing base…": the build args contain `--provenance=false`. In "locally builds a missing base…": the args do **not** contain `--provenance=false` (R1).
  - `ci-workflow.spec.ts`, retention test: replace the `toContain('4')` and `toContain('10')` checks with an exact match of `"${{ matrix.package == 'revamp-node-base' && 12 || 30 }}"`. In the images test: the app build line still contains `--provenance=false` (it does today; keep the assertion explicit).
- [ ] **Step 2:** Run `npx vitest run scripts/__tests__/docker-images.spec.ts deploy/__tests__/ci-workflow.spec.ts`. Expected: the new assertions fail.
- [ ] **Step 3:** Make the code, workflow and README changes above.
- [ ] **Step 4:** Run the same specs plus `deploy/__tests__/container-docs.spec.ts`. Expected: pass.
- [ ] **Step 5: Gates:**
  - `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.
  - Under heavy machine load, a 10 s timeout in an unrelated spec is known. Rerun that file alone and report it.
  - No Docker or Chrome check is needed: nothing a user runs or sees changes. The push path only runs on `main`.
- [ ] **Step 6:** Commit `fix(REV-266): push the base with one manifest per tag; retention keeps whole tags`.

## After the merge (main session)

1. Watch the `main` run. The base hash is unchanged, so `Images` reuses `alpine-/bookworm-edafbd1ab71e` from GHCR. Check that this reuse works with the three-version tags (it should: BuildKit resolves the index). Check `Deploy` and production `/api/v1/health`.
2. Ask the owner to give `revamp-dev` *Admin* on `revamp-node-base` (*Package settings* → *Manage Actions access*), then re-run `Image retention`. Expected: no base version is deleted yet, because 7 is under 12.
3. Check that every tag of `revamp-api`, `revamp-workers` and `revamp-dashboard` still has its children (`gh api …/versions`).
