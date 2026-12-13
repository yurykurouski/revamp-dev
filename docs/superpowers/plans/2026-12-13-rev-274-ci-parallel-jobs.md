# REV-274: parallel CI jobs, build output artifact, Docker layer cache

Ticket: [REV-274](https://linear.app/revamp-proect/issue/REV-274/ci-split-the-one-gates-job-into-parallel-lint-typecheck-test-and-build)
Branch: `ymorpheus/rev-274-ci-parallel-jobs` (worktree `../Revamp-dev-rev274`)

## Goal

The one `Gates` job (about 20 steps, 5 to 8 minutes) becomes four parallel jobs and a final `Gates` job that only collects their results, so:

- the run graph shows the stages (checks, tests, build) as separate boxes;
- a failing stage is visible by name on the PR;
- the required status check is still called `Gates`, so the ruleset (29407808, REV-275) needs no change;
- the build output is kept as an artifact;
- the Images job reuses Docker layers between runs.

**Baseline** (last eight runs):

| Job | Time |
|---|---|
| Gates | 5 to 8 min |
| Stack test | 3 to 5 min, in parallel |
| Images on main | 2 to 5 min |

## Design

### Jobs before Images

| Job id | Name | Steps (each starts with checkout and setup-node with the npm cache) |
|---|---|---|
| `checks` | `Audit, format, lint, typecheck` | `npm ci`, `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint:ci`, Lint summary, Upload lint report |
| `test` | `Test` | Cache MongoDB test binary, `npm ci`, Install Playwright Chromium, `npm run build:packages`, `npm run test:coverage`, Test summary, Coverage summary, Upload test report, Upload coverage report |
| `build` | `Build` | `npm ci`, `npm run build:packages`, `npm run build`, Upload build output |
| `stack-test` | `Stack test` | unchanged |
| `gates` | `Gates` | collects the results (below) |

This gives four jobs before Images: Audit/format/lint/typecheck, Test, Build and Stack test, plus Gates.

The audit and format stay in the `checks` job. They take seconds, and a job of their own would cost another `npm ci` (about 40 s of runner time) for nothing; the job name says what it holds. The ticket's own list ("Lint + format + typecheck … plus the audit") is met.

**Shared install.** Each job runs `npm ci` with the setup-node npm cache. There is no `node_modules` artifact or cache between jobs: restoring about 1 GB is no faster than `npm ci` from the cache, and it is a known source of stale-install bugs.

**MongoDB binary.** `MONGOMS_DOWNLOAD_DIR` and the binary cache move to the `test` job only. `checks` and `build` set `MONGOMS_DISABLE_POSTINSTALL: '1'` at job level, so their `npm ci` does not download MongoDB.

**Playwright.** Only the `test` job installs Chromium.

### Final `Gates` job

```yaml
gates:
  name: Gates
  needs: [checks, test, build]
  if: always()
  runs-on: ubuntu-latest
  timeout-minutes: 5
  steps:
    - name: All gate jobs passed
      env:
        RESULTS: ${{ toJSON(needs) }}
      run: node scripts/gate-results.mjs
```

`if: always()` is required. Without it, a failed job makes `Gates` **skipped**, and GitHub counts a skipped required check as passing, so a PR with a failing test could merge.

**`scripts/gate-results.mjs`** is plain Node with no dependencies. Its logic lives in `scripts/lib/gate-results.mjs`:

- `evaluateGateResults(needs)` returns `{ ok, lines }`. It is `ok` only when every job's `result` is `success`; `failure`, `cancelled` and `skipped` all fail, and an empty object fails too.
- The CLI prints one line per job (`checks: success`), writes the same as a small table to `$GITHUB_STEP_SUMMARY` when that is set, and exits 0 or 1.
- Bad or missing JSON exits 2.

The script comes from the repository, so the job starts with `actions/checkout@v5` and `actions/setup-node@v5` (`node-version: 22`, no cache, no `npm ci`).

`images.needs` stays `[gates, stack-test]`. `Stack test` stays a separate required check, not a dependency of `Gates`, so the two checks keep reporting independently, as the ruleset expects.

### Build output artifact

The `build` job uploads one artifact:

```yaml
- name: Upload build output
  uses: actions/upload-artifact@v4
  with:
    name: build-output
    path: |
      apps/api/dist
      apps/workers/dist
      apps/dashboard/dist
    if-no-files-found: error
    retention-days: 14
```

- `if-no-files-found: error` makes a build that writes nothing fail the job.
- The implementer checks that the three `dist` folders are the real output paths (`npm run build` locally) and that the artifact is a few MB, not hundreds. If source maps make it large, keep them: they are the debugging value of the artifact.
- Nothing downloads it. The deploy still uses the GHCR images, which are built from source inside Docker. The artifact is for inspection and the criterion.

### Docker layer cache in Images

`docker compose build` uses the default `docker` driver, which cannot export to the GitHub Actions cache. The Images job therefore changes to Buildx bake with the `gha` cache.

1. `docker/setup-buildx-action@v3` with `use: false`. This adds a `docker-container` builder without making it the default, so `scripts/docker-images.mjs base` keeps using the default builder exactly as now. The base step is not changed.
2. `docker/bake-action@v6`:
   - `source: .` and `files: docker-compose.prod.yml`;
   - `targets: api,workers,dashboard`;
   - `builder: ${{ steps.buildx.outputs.name }}`;
   - `push: true`, `provenance: false` (one manifest per tag, as now);
   - `set: *.cache-from=type=gha,scope=images-*.target*` and `*.cache-to=type=gha,mode=max,scope=…`, with **one scope per target** so the three images do not overwrite each other's cache. The implementer writes the three explicit `api.cache-from=…` lines if the wildcard scope form is not accepted.
   - `pull: true`, the same as `--pull` now.

   The bake action exposes the Actions cache token to Buildx itself.
3. `IMAGE_TAG` and `ENV_FILE: .env.production.example` stay in the step env, because compose interpolation reads them. `REVAMP_BASE_ALPINE` and `REVAMP_BASE_BOOKWORM` come from `$GITHUB_ENV`, as now.
4. The base images are referenced as `docker-image://ghcr.io/…`, and the base step pushes them, so the container builder resolves them from the registry.

   **Risk:** when a base hash is new, the base step builds and pushes it in the same run. Bake then pulls it from GHCR, which works because the push happens first.
5. **Cache size.** The Actions cache holds 10 GB per repository, with the oldest entries evicted first. `mode=max` for three images is about 1 to 2 GB. The Trivy DB cache (about 600 MB compressed) and the npm and MongoDB caches fit as well.

The `Stack test` job keeps `docker compose build` with no cache. It is not in the ticket, and its `:test` images are built under a random project name. A follow-up can add it if Images shows a real gain.

### DEPLOY_USER (only if the user approves it with this plan)

Move `DEPLOY_USER` from a production-environment secret to a production-environment variable.

1. Create it with `gh variable set DEPLOY_USER --env production --body deploy`, then confirm it (the value is a user name, not a secret).
2. Change the workflow to `DEPLOY_USER: ${{ vars.DEPLOY_USER }}`.
3. After the merge's deploy passes, delete the secret: `gh secret delete DEPLOY_USER --env production`.
4. Update the README "Secrets and settings" table (kind: variable) and `ci-workflow.spec.ts`, which lists the secret references.

**Why:** GitHub masks every secret value in logs, so `deployed` prints as `***ed` in the deploy log and summary.

**Order matters.** The variable is set before the merge, so the deploy after the merge reads it. The secret is deleted only after that deploy passes, so nothing is ever unset. Opus does steps 1 and 3; the implementer only edits the workflow, the test and the README.

## Tests

### `deploy/__tests__/ci-workflow.spec.ts`

The existing assertions read `wf.jobs.gates.steps`. Rewrite them against the new jobs, keeping every guarantee:

- the order inside `checks`: install, audit, format check, build:packages, typecheck, lint:ci; the format check runs before lint;
- the lint summary and report, with `always()` and `if-no-files-found: ignore`;
- `test` runs `npm run test:coverage` and never `npm test`, with the test and coverage summaries and uploads (`always()`), the MongoDB binary cache before `npm ci`, `MONGOMS_DOWNLOAD_DIR` equal to the cache path, the key containing the pinned version, and Playwright installed before the tests;
- `build` runs build:packages then build, and uploads `build-output` with three `dist` paths, `if-no-files-found: error` and 14 days;
- `checks` and `build` set `MONGOMS_DISABLE_POSTINSTALL`, and neither installs Playwright;
- every one of `checks`, `test` and `build` has no `if` (each runs on every trigger, as `gates` did);
- no gate command (audit, format:check, build:packages, typecheck, lint:ci, test:coverage, build) appears in more than one of these jobs, except build:packages, which each needs;
- the `gates` job:
  - name `Gates`;
  - `needs` exactly `[checks, test, build]`;
  - `if: always()`;
  - one step running `scripts/gate-results.mjs` with `RESULTS: ${{ toJSON(needs) }}`;
  - no `npm ci` and no extra permissions;
- `images.needs` is still `[gates, stack-test]`;
- Images:
  - setup-buildx has `use: false`;
  - the bake step pushes `api`, `workers` and `dashboard` from `docker-compose.prod.yml` with `provenance: false`, gha `cache-from` and `cache-to` (`mode=max`) and per-target scopes;
  - no `docker compose build` is left in Images;
  - the base step is unchanged;
- the job names are unique, and exactly one job is named `Gates`;
- the Stack test, retention and deploy assertions are unchanged.

### `scripts/__tests__/gate-results.spec.ts` (new)

- **Pass:** all three jobs succeed.
- **Fail:** one `failure`, one `cancelled`, one `skipped`, and an empty object. Each failure output names the job.
- **The CLI, run with `spawnSync`:**
  - exits 0 or 1 for those cases;
  - exits 2 on bad JSON or a missing `RESULTS`;
  - when `GITHUB_STEP_SUMMARY` points at a temp file, writes a table naming each job.

### `deploy/__tests__/cicd-docs.spec.ts`

- The `dist` artifact row now says `build-output`, `Build`, 14 days and `REV-274` (no longer "Not done").
- The Stages section names the four jobs and says `Gates` only collects their results.

## Docs (in this PR)

- **README CI/CD:**
  - **mermaid graph:** the `Gates` subgraph becomes three parallel boxes and a `Gates` collector.
  - **Stages:**
    - one bullet per job, saying why they are split (parallel, the failing stage visible by name, wall time);
    - why `Gates` runs with `always()`;
    - the bake and `gha` cache in Images, and why the base step keeps the default builder.
  - **Artifacts table:** `build-output` row; the `coverage-report`, `test-report` and `lint-report` rows now name their job (`Test`, `Audit, format, lint, typecheck`).
  - **Job summaries row:** add the `Gates` results table.
- **Header comment of `ci.yml`:** describe the new jobs.
- **`docs/agents/ticket-pipeline.md` §4.3 step 3:** "the required `Gates` check" now collects the parallel jobs. One sentence.
- **Root `AGENTS.md`:** no change. It only names the `Gates` check, which stays.

Docs in `../Revamp-docs` are updated by Opus after the merge. `testing-expertise.md` or `blueprint.md`, wherever the CI jobs are described; the implementer does not touch that repository.

## Implementer rules

- Work only in `/Users/yurykurouski/code/ehu/Revamp-dev-rev274`, on this branch, and commit as `feat(REV-274): …` / `test(REV-274): …` / `docs(REV-274): …`.
- Run `npm ci` once in the worktree (never in the main checkout).
- Use foreground or background Bash only, never Monitor, and kill only your own PIDs.
- Never `git stash`, never touch `revamp-mongo`, never push, and never touch Linear or GitHub settings.
- Validate `ci.yml` locally:
  - the spec parses it;
  - also run `npx --yes @action-validator/cli .github/workflows/ci.yml` if it installs cleanly, or report that it did not.
- Gates before reporting:
  - `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`;
  - `npm run lint` (0 errors, 9 warnings);
  - `npm test` (0 failures), `npm run build`.
- Report every deviation from this plan, and the size of the three `dist` folders.

## Opus steps after the implementer

1. Review the diff and re-run every gate.
2. If DEPLOY_USER was approved, set the variable (step 1 above).
3. Push and open the PR.
4. **Prove the acceptance criteria in CI:**
   - **Graph:** the PR run shows `Audit, format, lint, typecheck`, `Test`, `Build`, `Stack test` and `Gates`, which is at least four jobs before Images.
   - **Failure:** push a throwaway commit to the PR that breaks one test, and confirm `Test` fails, `Gates` fails (not skipped) and the PR is blocked. Then revert it.
   - **Time:** the PR run's wall time compared with the 5 to 7 min baseline. Expect about the Test job's length plus about 30 s.
   - **Artifact:** `build-output` is present on the run.
5. Merge.
   - **First main run:** Images works with bake, the deploy passes and health reports the new release.
   - **Second main run** (the docs or next merge): Images shows `CACHED` layers and a shorter time than the first.
   - If DEPLOY_USER was approved: the deploy log shows `outcome=deployed` unmasked. Then delete the secret.
6. Update `../Revamp-docs` and `INDEX.md`, comment on the ticket, close it and remove the worktree.
