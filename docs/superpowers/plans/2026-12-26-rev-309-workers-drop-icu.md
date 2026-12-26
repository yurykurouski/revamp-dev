# REV-309: the workers image drops libicu72 and libxml2 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The workers image gets back the headroom it needs under its 1000 MB budget (927.1 MB on amd64 in CI today) by purging `libicu72` and `libxml2`, which nothing in the image loads since REV-305.

**Architecture:** Two more package names in the existing REV-305 `dpkg --purge --force-depends` command in `apps/workers/Dockerfile`, each with a comment. The existing Dockerfile test pins the list, and the README "Image size budgets (REV-305)" section records the removal and the new figures.

**Tech Stack:** Dockerfile (Debian bookworm, Playwright headless shell), Vitest deploy tests, `npm run docker:size` / `docker:scan`.

**Spec:** Linear REV-309. Its predecessor plan `docs/superpowers/plans/2026-12-26-rev-305-image-size-budget.md` describes the in-image checks; reuse that procedure.

## Facts measured during planning (26 Dec 2026, in `revamp-workers:test`, arm64, pre-REV-305 package set)

- `libicu72` is 36266 KB installed; `libxml2` is 1826 KB.
- `apt-cache rdepends --installed libicu72`: only `libxml2`.
- `apt-cache rdepends --installed libxml2`: `libllvm15` (purged by REV-305) and `zlib1g`. The `zlib1g` entry must be explained: it is a reverse relation that is not a dependency, such as Breaks. Confirm it with `apt-cache showpkg libxml2` / `dpkg -s zlib1g`.
- An `ldd` sweep over every `*.so*`, `*.node` and executable under `/ms-playwright`, `/usr/local/bin/node`, `/app/node_modules`, `/usr/lib` and `/usr/bin` found that **no file outside Mesa's `dri/` drivers links `libicu*` or `libxml2`**, and REV-305 already removes those drivers.
- Node has its own ICU: `process.versions.icu` = `78.3`, `Intl.Segmenter` exists, and `Intl.DateTimeFormat('ja', { dateStyle: 'full' })` formats correctly. Chromium carries its own ICU data.

## Global Constraints

- Purge only `libicu72` and `libxml2`, in the **same** `dpkg --purge --force-depends` command as REV-305, so the layer never holds them. Add one Dockerfile comment line per package. No `apt-get` after the purge (AGENTS.md §3.1.1).
- Do not remove fonts or anything else without a new ticket. If the sweep in the new image shows another package is now unused, report it; do not remove it.
- Budgets unchanged (`IMAGE_SIZE_BUDGETS_MB`).
- Build under your own tags (`revamp-workers:rev309`, `revamp-workers:rev309-before`, base `bookworm-rev309`); never move `:local`/`:test`/`bookworm-local`; remove your tags at the end. No `docker image prune -a` / `builder prune -a`.
- Do not run `npm run stack:test` locally (it rebuilds the shared `:test` images); CI runs it.

## Review Focus

1. **Something loads ICU or libxml2 at run time with `dlopen`:** `ldd` would not show it, so the browser checks are the real proof. The image must audit pages exactly as before.
   - *Test:* the Step 3 REV-305 check set, compared byte for byte with the image built before the change.
2. **Node's Intl stays intact:** dates, numbers and segmentation in `ru`, `de`, `ja` and `ar` must be the same as before.
   - *Test:* Step 3(b) diffs the JSON output of both images.
3. **amd64 is the production architecture:** the closure there may differ from arm64.
   - *Test:* the CI `docker:size` table must show workers at least 30 MB below 927.1 MB, and the `Stack test` smoke run (a real audit path) must pass.
4. **`dpkg --purge` of a package that is not installed:** this is fine. dpkg warns and exits 0, as REV-305's list already relied on for amd64-only gaps. Nothing needs adding.
5. **Broken-dependency leftovers:** any package still installed that depends on the two, apart from those purged in the same command. Expected: none.
   - *Test:* Step 3(a) runs `dpkg --audit` / `apt-get check` in the new image. Report its output; the only broken entries allowed are those REV-305 already documented (`libglx-mesa0`). This is read-only, not an install.

---

### Task 1: Purge, verify, document

**Files:**
- Modify: `apps/workers/Dockerfile` (two names in the purge command, two comment lines)
- Modify: `deploy/__tests__/deployment.spec.ts` (the expected purge list near line 128: add `libicu72`, `libxml2`)
- Modify: `README.md` ("Image size budgets (REV-305)": the removal bullet, the before/after table and the amd64 sentence; and the workers figure in the image table / Images paragraph)

- [ ] **Step 1: Failing test.** Add `libicu72` and `libxml2` to the expected purge list in `deployment.spec.ts`. Run `npx vitest run deploy/__tests__/deployment.spec.ts`. Expected: FAIL, because the list differs.
- [ ] **Step 2: Dockerfile.** Append `libxml2 libicu72` to the purge command, with these comments:
  - `libxml2`: XML parser, only for libllvm15.
  - `libicu72`: Unicode/ICU data, only for libxml2; node and the headless shell carry their own ICU.

  Run the test again. Expected: PASS.
- [ ] **Step 3: Build and check.** First build `rev309-before` from `origin/main` and `rev309` from the branch, both from the same base build. Then run the REV-305 check procedure on both and compare:
  - (a) In the new image:
    - `ldd` sweep (same paths as in Facts): no `not found` and no link to a removed library;
    - `dpkg -l | grep -E 'libicu|libxml2'`: empty;
    - `dpkg --audit` output reported.
  - (b) Node Intl: run in both images and diff the output, which must be identical:
    `node -p "JSON.stringify(['ru','de','ja','ar'].map(l=>[new Intl.DateTimeFormat(l,{dateStyle:'full',timeZone:'UTC'}).format(0),new Intl.NumberFormat(l).format(1234567.891),[...new Intl.Segmenter(l,{granularity:'word'}).segment('Hello мир 日本語')].length]))"`
  - (c) Browser: the multi-script page (Latin, Cyrillic, CJK, Hebrew, Arabic, Thai, emoji) gives byte-identical desktop and mobile screenshots in both images. axe reports the same violations, LCP is read, the WebGL triangle draws, and the browser's stderr has no library errors.
  - (d) `sharp` loads and encodes WebP.
  - (e) `npm run docker:scan -- --only revamp-workers --tag rev309` passes.
  - (f) `npm run docker:size -- --tag rev309`: retag the `:test` api/dashboard as `rev309` for the run, then remove those tags. Record the workers figure for both images.
- [ ] **Step 4: README.**
  - Add `libxml2` and `libicu72` (with sizes) to the "What was removed" bullet list.
  - Add a REV-309 column or row to the before/after table with the arm64 export-sum figures, and keep the REV-305 figures.
  - Mark the amd64 sentence "updated after CI": the main session fills in the CI figure.

  Then run `npx vitest run deploy/__tests__/container-docs.spec.ts`. Expected: PASS.
- [ ] **Step 5: Gates.** Run on Node 22: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`. Under heavy load, use `--maxWorkers=3 --testTimeout=30000 --hookTimeout=60000` for `npm test`, and say so.
- [ ] **Step 6: Commit.** Subject: `feat(REV-309): the workers image drops libicu72 and libxml2, which nothing loads since REV-305`, with the Co-Authored-By trailer.

### After the merge (main session)

- Fill in the CI amd64 figure from the PR's `docker:size` table in the README before merging.
- Check the deploy and health.
- Update the docs repo `containerization-expertise.md` "Размер образов" row with the new figure, then run `npm run docs:index`.
