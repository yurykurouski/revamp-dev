# REV-305: image size budgets, enforced in CI, and a workers image back under 1 GB — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Each app image has a size budget kept in one file. `npm run docker:size` reports and enforces the budgets, and CI fails a PR that pushes an image over its budget. The workers image, which is at 1.02 GB today (`revamp-workers:test`, built 17 Dec 2026, arm64), goes back under the criterion's 1 GB with room to spare.

**Architecture:** A small plain-Node module (`scripts/lib/docker-size.mjs`) with pure functions, plus a CLI (`scripts/docker-size.mjs`) that reads `docker image inspect` and runs right after `npm run stack:test` in CI's `Stack test` job, on the `:test` images that job just built. The workers runner stage drops what headless Chromium does not load: the software OpenGL stack, the sharp builds for other C libraries, and ffmpeg.

**Tech Stack:** Node ESM (no dependencies), Vitest, Docker, GitHub Actions.

**Spec:** Linear REV-305. Measurements of `revamp-workers:test` (arm64, `du -sm` inside the image and `dpkg-query` sizes):
- Image layers: playwright and apt layer 636 MB, `node_modules` 137 MB (170 MB on disk), Node base 142 MB.
- Packages:
  - libllvm15 107 MB, libz3-4 22 MB and libgl1-mesa-dri 23 MB: Mesa's software GL, pulled in as Chromium dependencies.
  - libicu72 36 MB, needed.
  - Fonts 63 MB (wqy 17, unifont 15, ipafont 12, noto emoji 11, freefont 7): kept, see below.
- `/ms-playwright`: chromium_headless_shell 266 MB, needed; ffmpeg 4 MB, not needed (Playwright uses it only to record video).
- `node_modules/@img`: `sharp-libvips-linuxmusl-arm64` 19 MB, `sharp-linuxmusl-arm64` 1 MB and `sharp-wasm32` 9 MB are not used on glibc, while `sharp-libvips-linux-arm64` 18 MB is the one that is used. On amd64 the names say `x64`.

## Global Constraints

- **Budgets** (decimal MB, as `docker image ls` prints them, so 1 MB = 1,000,000 bytes):
  - `revamp-api` 300
  - `revamp-workers` 1000 (the criterion's limit)
  - `revamp-dashboard` 100
- **Warning:** the check emits a GitHub `::warning::` when an image's headroom is under 10 % of its budget, and fails only when the image is over budget.
- **Size source:** `docker image inspect --format '{{.Size}}' <ref>`. Check once, on Docker Desktop (containerd image store), that it agrees with `docker image ls` within 1 %. If it doesn't, use the `docker image ls --format '{{.Size}}'` text with a parser, and record which source you used.
- **Fonts stay.** They render sites in scripts the audit meets, and screenshot fidelity matters more than 63 MB. The README lists dropping the CJK fonts as a further option only.
- **Removing packages** from the workers image: after Playwright's `install --with-deps`, in the same `RUN` layer, use `dpkg --purge --force-depends` with exact package names. Find every package that only the removed ones need with `apt-cache rdepends --installed` and list it explicitly, never with a glob. Run no `apt-get` after it, because apt would try to fix the broken dependencies. Comment every removed package with why it is safe.
- **No change to runtime code** in `apps/` or `packages/`.
- Docker:
  - Use only your own build tags (`revamp-workers:rev305`) and your own compose projects.
  - Never stop or remove `revamp-mongo`, `revamp-redis`, `revamp-minio`, `revamp-stack` or images other sessions use. Delete only the images you built.
  - The machine is often under heavy load, so give builds time and do not stop them early. A cold workers build takes several minutes.
- Gates: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`. Use Node 22, and use foreground or background Bash only, never Monitor. Stop only processes you started. Re-run a file that timed out under load on its own.

## Review Focus

1. **amd64 versus arm64:** CI builds amd64 and sizes there differ. The check must print every image's size in the job summary, so the first PR run shows the real CI figures. The README records both architectures after that run (the main session fills in the CI figure).
2. **A missing image** (for example, `stack:test` failed before building): the check fails with a message naming the image and the command to build it. It never reports a pass.
3. **Chromium after the removal:** the audit must still launch the headless shell, screenshot a page, run axe and read web vitals. Verified in the built image (Task 2, Step 4), not only on the host.
4. **A removed library that Chromium loads lazily** (GL through `--use-angle=swiftshader`, used for WebGL pages): load a page with a WebGL canvas and check there is no crash and no `GPU process` fatal in stderr.
5. **The Trivy scan of the slimmer image:** `npm run docker:scan -- --only revamp-workers --tag rev305` still passes (no new finding, and no ignore that now points at nothing).

---

### Task 1: The size check and its CI step

**Files:**
- Create: `scripts/lib/docker-size.mjs`, `scripts/docker-size.mjs`, `scripts/__tests__/docker-size.spec.ts`
- Modify: `package.json` (`"docker:size": "node scripts/docker-size.mjs"`), `.github/workflows/ci.yml` (`Stack test` job), `deploy/__tests__/ci-workflow.spec.ts`

**Interfaces (`scripts/lib/docker-size.mjs`):**
- `IMAGE_SIZE_BUDGETS_MB = { 'revamp-api': 300, 'revamp-workers': 1000, 'revamp-dashboard': 100 }`
- `WARN_HEADROOM = 0.1`
- `checkImageSizes(sizes: Record<string, number | null>, budgets = IMAGE_SIZE_BUDGETS_MB): Array<{ repository, sizeMb: number | null, budgetMb, headroomMb: number | null, status: 'ok' | 'warn' | 'over' | 'missing' }>`. `sizes` maps a repository to its size in bytes, or `null` when the image is missing. `sizeMb` is rounded to 0.1.
- `formatSizeTable(rows): string` returns a Markdown table: Image | Size (MB) | Budget (MB) | Headroom (MB) | Status.
- `exitCode(rows): 0 | 1` returns 1 when a row is `over` or `missing`.

**CLI (`scripts/docker-size.mjs`):** `--tag <tag>` (default `local`). It reads each `<repository>:<tag>` through `docker image inspect`; a failed inspect counts as missing. It prints the table and appends it to `$GITHUB_STEP_SUMMARY` when that is set. It prints `::warning::<repo> is within 10 % of its budget` or `::error::<repo> is over its budget (<size> MB > <budget> MB)`, and for a missing image `<repo>:<tag> not found: build it with npm run docker:build (or npm run stack:test for :test)`. It exits with `exitCode`.

- [ ] **Step 1: Write the failing tests** in `docker-size.spec.ts`:
  - `marks an image over its budget`: `checkImageSizes({ 'revamp-workers': 1_020_000_000, … })` gives workers `over` with `headroomMb` `-20`, and `exitCode` 1.
  - `warns within 10 % of the budget`: workers at 950 MB gives `warn`, and `exitCode` 0.
  - `a missing image fails` (Review Focus 2): `null` gives `missing`, and `exitCode` 1.
  - `ok well under budget`: api at 216 MB gives `ok` with headroom 84.
  - `formats the table`: the header row and one row per budget, in budget order.
  - `budgets are the documented values`: `IMAGE_SIZE_BUDGETS_MB` deep-equals the Global Constraints values.
  - In `ci-workflow.spec.ts`, `checks image sizes right after stack:test (REV-305)`: in `jobs['stack-test'].steps`, the step whose `run` is `npm run docker:size -- --tag test` comes directly after the `npm run stack:test` step, has no `continue-on-error` and comes before the scan. Also `rootScripts()['docker:size'] === 'node scripts/docker-size.mjs'`.
- [ ] **Step 2: Run** `npx vitest run scripts/__tests__/docker-size.spec.ts deploy/__tests__/ci-workflow.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the module and the CLI, the package script, and the CI step `- name: Check image sizes against their budgets (REV-305)` with `run: npm run docker:size -- --tag test`, placed after the stack:test step. The step needs no `npm ci`, because the CLI is plain Node.
- [ ] **Step 4: Run** the specs. Expected: PASS. Then run `npm run docker:size -- --tag test` on this machine. Expected: exit 1, workers `over` (1.02 GB). Record the output, and the comparison between `docker image inspect` and `docker image ls`.
- [ ] **Step 5: Commit** `feat(REV-305): npm run docker:size checks every app image against its budget, in CI after stack:test`, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

### Task 2: A slimmer workers image

**Files:** `apps/workers/Dockerfile` (runner stage), and `deploy/__tests__/deployment.spec.ts` (or the spec that already pins the workers Dockerfile, so find it with `git grep -l "only-shell"`).

- [ ] **Step 1: Write the failing test.** The workers Dockerfile's runner `RUN` layer purges `libllvm15`, `libz3-4` and `libgl1-mesa-dri`, plus any packages that only these needed, by exact name. It removes `/ms-playwright/ffmpeg-*`. It removes the `@img` packages whose name has `linuxmusl` or `wasm32`, as a `find`/`rm` over `node_modules/@img` that matches those two words only. And it runs no `apt-get` after the purge.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Change the Dockerfile.** In the existing runner `RUN`, after the Playwright install:
  - `dpkg --purge --force-depends <exact list>`, where the list comes from `apt-cache rdepends --installed` run inside a build of the current image. Print it once and keep the names, never a glob.
  - `rm -rf /ms-playwright/ffmpeg-*`
  - `find /app/node_modules/@img -maxdepth 1 \( -name '*linuxmusl*' -o -name '*wasm32*' \) -exec rm -rf {} +`
  - One comment per removal with why it is safe: headless shell rendering uses SwiftShader or ANGLE in-process, not Mesa; ffmpeg is used only for video recording, which the audit never uses; the musl and wasm builds of sharp are never loaded on glibc.

  The `rm` of the sharp builds must sit in the same layer as the `COPY` of `node_modules`, or it saves nothing. If it does not, move the `find` into the `prod-deps` stage after `npm prune`. That stage runs on the bookworm base, so the same names apply.
- [ ] **Step 4: Build and verify in the image** (Review Focus 3, 4 and 5):
  - Build: `docker build -f apps/workers/Dockerfile --build-context base=docker-image://revamp-node-base:bookworm-local -t revamp-workers:rev305 .` (use the base tag the current stack uses, from `docker image ls revamp-node-base`), then run `docker image ls revamp-workers`. Expected: `rev305` is at least 120 MB smaller than `test`, and under 900 MB on arm64.
  - Write a throw-away script in the scratchpad that, inside `docker run --rm --entrypoint node -v <script>:/check.mjs:ro revamp-workers:rev305 /check.mjs`, launches `chromium` through `playwright` with the same launch options as `apps/workers/src/services/browser.service.ts` (read them, don't guess). It then:
    1. takes a screenshot of a `data:` page with Latin, Cyrillic, CJK and emoji text;
    2. runs axe-core on it the way `audit` does;
    3. reads LCP through a `PerformanceObserver`;
    4. loads a page with a WebGL canvas that draws one triangle.
  - Expected: no exception, no `GPU process` fatal in stderr, and a screenshot whose PNG is pixel-equal to the same script run on `revamp-workers:test`. Compare with `sharp`, which is in the image, or by hash. Also check that `import('sharp')` loads in `rev305`.
  - Run `npm run docker:scan -- --only revamp-workers --tag rev305`. Expected: pass.
  - Run `npm run docker:size -- --tag rev305`. It needs all three images under that tag, so `docker tag` the existing `revamp-api:test` and `revamp-dashboard:test` as `:rev305` for the check, and remove those tags afterwards. Expected: exit 0.
- [ ] **Step 5:** Run `npx vitest run deploy`. Expected: PASS. Remove your `rev305` images.
- [ ] **Step 6: Commit** `feat(REV-305): the workers image drops Mesa's software GL, ffmpeg and the unused sharp builds`.

### Task 3: Docs

**Files:** `README.md` (the image table in "Images", the criteria row "Image size limits" and a new subsection "Image size budgets (REV-305)" under Containers), `deploy/__tests__/container-docs.spec.ts`.

- [ ] **Step 1: Write the failing doc check.** The README subsection names each budget with the same value as `IMAGE_SIZE_BUDGETS_MB`, which the test imports, and names `npm run docker:size`. The criteria row "Image size limits" says `Done`.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Write the subsection:**
  - the budgets and the 10 % warning;
  - where the check runs (CI's `Stack test`, after the build) and how to run it locally;
  - the workers breakdown before and after, as a table from the measurements in the Spec plus your new figures;
  - what was removed and why it is safe, with the Task 2 verification;
  - further options, not done, with their cost: CJK fonts 29 MB and unifont 15 MB, with the rendering trade-off;
  - how to raise a budget on purpose: change `IMAGE_SIZE_BUDGETS_MB`, say why in the PR, and update this table.

  Then update the image-size figures elsewhere in the README (search `979`, `1.02 GB`) to the new arm64 figure, labelled arm64. Leave a `CI (amd64): see the job summary` note that the main session replaces after the first CI run.
- [ ] **Step 4: Run** `npx vitest run deploy` and `npm run format:check`, then all the gates. Expected: green.
- [ ] **Step 5: Commit** `docs(REV-305): image size budgets and the workers breakdown`.

Report: deviations, the exact purge list and how you found it, before and after sizes, the verification output (screenshot parity, WebGL, axe, LCP, sharp, scan) and the gate results.
