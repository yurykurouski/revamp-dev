# REV-276: external smoke check after deploy, deploy summary, migration step — implementation plan

> **For agentic workers:** TDD strictly (each new test red first, shown). Work only in `/Users/yurykurouski/code/ehu/Revamp-dev-rev276`. Run `npm install --no-audit --no-fund --ignore-scripts` once (never `npm ci`). Foreground/background Bash, never Monitor. Kill only your own processes, never `git stash`. Run `npm run format` before each commit. Do not push, open PRs, run `docker`, `docker compose`, `ssh` or `npm run stack:test`, or touch Linear or GitHub settings. Read `packages/db/AGENTS.md` before Task 1.

**Ticket:** [REV-276](https://linear.app/revamp-proect/issue/REV-276), "CD: external smoke check after deploy, and run the database migration step in the pipeline".
**Branch:** `ymorpheus/rev-276-deploy-smoke-migrate`

**Acceptance criteria:** a deploy whose public URL is down fails the job; the summary shows the release, the previous release and the rollback result.

## Facts

- `deploy/deploy.sh` (312 lines) does the following, in order:
  1. checks `.env.production`;
  2. prepares the secrets;
  3. pulls the `IMAGE_TAG` images (`git rev-parse --short=12 HEAD`);
  4. runs `init-cert.sh`;
  5. runs `compose up -d --no-build --remove-orphans` and restarts nginx;
  6. probes `http://localhost:4000/api/v1/health` **inside** `revamp-prod-api` (`HEALTH_RETRIES` × `HEALTH_RETRY_DELAY`);
  7. if the probe fails, rolls back to `.release/current` (`PREVIOUS_TAG`) and exits 1;
  8. otherwise records `.release/current` and `.release/previous`.

  Nothing it prints can be read by a machine, and nothing checks the site through nginx and TLS.
- The `deploy` job in `.github/workflows/ci.yml` does not check out the repository. It SSHes to the server and runs `cd …; git fetch; git merge --ff-only $GITHUB_SHA; ./deploy/deploy.sh --skip-pull --registry-login-stdin`. `deploy/ssh-gate.sh` allows exactly that command.
- `GET /api/v1/health` (`apps/api/src/routes/health.routes.ts`) returns `{ status, timestamp, services }` and has no release. The public URL `https://<DASHBOARD_HOST>/api/v1/health` reaches it through nginx (`location /api/v1/`). Today it returns `{"status":"ok",…}`.
- The `api` service in `docker-compose.prod.yml` (about line 194) uses image tag `${IMAGE_TAG:-local}` and sets `environment:` (`TRUST_PROXY_HOPS`, the secrets anchor).
- `apps/api/tsconfig.json` compiles `src/**`, so `src/scripts/*.ts` ship in the image as `apps/api/dist/scripts/*.js`. The image's command is `node apps/api/dist/index.js`.
- The existing `migrate:*`, `backfill:*` and `repair:*` scripts are one-time conversions for databases made before a given ticket. Each is dry-run first or needs judgment: `migrate:tenants` picks an organization, `migrate:unique-lead-children` needs the workers stopped, and several refuse on conflicts. The API and workers warn at startup while one is due (`checkTenantLinks`, `checkContactRights`, `checkLeadChildIndexes`, `checkBusinessLinks`). Production's database was created on 2026-12-02 with the current schema, after all of them, so none of them applies to it.
- The `deploy.sh` tests in `deploy/__tests__/deployment.spec.ts` (`describe('run against a fake docker')`, around line 1717) put a fake `docker` on `PATH`. It logs `"<IMAGE_TAG>|<config>|<args>|stdin=…"` and fails `<tag>:<cmd>` pairs listed in `FAIL_ON`. Compose sub-commands are detected for `pull|up|restart|logs`; `exec` is the probe.
- Mongoose `autoIndex` is on, so the apps build missing indexes in the background when they start.

## Rulings (final)

1. **The health response names the release.** `GET /api/v1/health` adds `release: process.env.RELEASE || 'unknown'`. In `docker-compose.prod.yml`, `api.environment` gets `RELEASE: ${IMAGE_TAG:-local}`. The tag is the public commit hash of a public repository, so it is not a secret.
2. **Machine-readable deploy lines.** `deploy.sh` prints lines of the form `DEPLOY_RESULT key=value`, one per key. The keys are:
   - `host` (`DASHBOARD_HOST`), printed after the preflight;
   - `release` (`IMAGE_TAG`) and `previous` (`PREVIOUS_TAG` or `none`), printed once known;
   - `migrations` (`applied:<n>`, `none` or `failed`), printed after the migration step;
   - `outcome`, printed at the end on every path: `deployed`, `rolled_back` (the previous release is healthy again), `rollback_failed`, `failed_no_previous`, or `failed_before_switch` (a preflight, pull or migration failure, where the running release was never touched).

   Exactly one `outcome` line is printed per run, including on `exit 1`. Use a small `result()` helper and an `EXIT` trap that prints `outcome=failed_before_switch` when nothing else printed one. The trap must keep the existing `cleanup`.
3. **Automatic migration step, before the switch.**
   - **Registry.** A small registry lives in `@revamp/db`, in `packages/db/src/migrations.ts`, with a new model `SchemaMigration` (collection `schemamigrations`). Each record is `{ _id: <migration id, string>, appliedAt: Date, release: string }`, with `versionKey: false` and no timestamps. `MIGRATIONS` is an ordered array of `{ id, description, up: () => Promise<string> }`.
   - **`runMigrations({ apply, release })`.** It returns `{ pending: string[], applied: { id, note }[] }`. It runs the pending migrations in array order, one at a time. After each one it records the migration by inserting `{ _id }`. On a duplicate key (E11000) it treats the migration as already applied and continues. When an `up` throws, it stops and rethrows without recording that migration. A dry run (`apply: false`) lists the pending migrations and writes nothing.
   - **The first migration** is `2026-12-13-create-indexes`. It calls `Model.createIndexes()` for every model registered on the default connection (`mongoose.modelNames()`) and returns a note such as `indexes checked for 31 models`. It is additive and idempotent: `createIndexes` never drops or changes an index. It moves index builds before the switch instead of leaving them to the apps' background `autoIndex`.
   - **The CLI** is `apps/api/src/scripts/migrate.ts`, with the npm script `migrate` in `@revamp/api`, run with `tsx`. It runs a dry run by default; `--apply` writes. `--release <tag>` names the release. It connects with `env.MONGODB_URI` as `revamp_app` and prints `[Migrate] <redacted uri>`, then one line per migration, then `[Migrate] applied <n>` or `[Migrate] pending <n>`. It exits 1 on an error.
   - **In `deploy.sh`**, after `init-cert.sh` and **before** `compose up`, the migration runs with the new release's image:

     `"${COMPOSE[@]}" run --rm --no-TTY api node apps/api/dist/scripts/migrate.js --apply --release "${IMAGE_TAG}"`

     `compose run` starts the data services the API depends on if they are not running, and uses the api service's env file and secrets. On a failure the script logs an error, prints `DEPLOY_RESULT migrations=failed` and the `failed_before_switch` outcome, and exits 1. Nothing is switched, so the old release keeps running.
   - **The rule** goes in `packages/db/AGENTS.md`, a new bullet in "Schemas, indexes and validation":
     - a schema or data change that the new release needs becomes a registry migration;
     - a migration must be **expand-only** (add fields, indexes or collections; never remove or rename what the running release reads), because it runs while the old release still serves and a rollback goes back to the old code on the migrated data;
     - it must be idempotent;
     - removals wait for a later release;
     - a migration that needs judgment stays a hand-run script.

     The old scripts stay as they are; the README says why they are not in the registry (see the facts above).
4. **External smoke check.**
   - A new plain-Node script `scripts/smoke-check.mjs <url> <expected-release>`, with its logic in `scripts/lib/smoke-check.mjs`, does a `GET` of the URL with `fetch` and a 10 s timeout per try.
   - It retries up to `SMOKE_RETRIES` times (default 12) with `SMOKE_DELAY_MS` between tries (default 5000).
   - It passes only on HTTP 200, a JSON body with `status: 'ok'`, and `release` equal to the expected release.
   - It prints one line per try (`try 3/12: 502` or `try 3/12: release abc instead of def`) and exits 0 or 1.
5. **Deploy summary.**
   - `scripts/deploy-summary.mjs <log file>`, with its logic in `scripts/lib/deploy-summary.mjs`, parses the `DEPLOY_RESULT` lines, plus an optional `SMOKE_RESULT pass|fail` line the job appends.
   - It writes this Markdown to `$GITHUB_STEP_SUMMARY` and the log:

     ```
     ### Deploy
     | Release | Previous | Migrations | Outcome | Public check |
     |---|---|---|---|---|
     | `r` | `p` | … | … | … |
     ```

     Each outcome gets a plain sentence below the table:
     - `rolled_back`: `Rolled back: release <previous> is running again.`
     - `rollback_failed`: `Rollback failed: the previous release is not healthy either.`
     - `failed_before_switch`: `Failed before the switch: release <previous> was not touched.`
     - `failed_no_previous`: `Failed, and there was no previous release to go back to.`
   - A missing log or missing lines give `| (unknown) |` cells and exit 0. The summary never fails the job: the deploy step and the smoke check do.
6. **The `deploy` job.**
   - Add `actions/checkout@v4` and `actions/setup-node@v4`, with the same Node version as the other jobs, as the first steps.
   - In the `Deploy with deploy/deploy.sh` step, start with `set -o pipefail` and pipe the SSH command to `tee "$RUNNER_TEMP/deploy.log"`.
   - Add a step `Public smoke check`. It runs `if: steps.settings.outputs.configured == 'true'` (so it is skipped when the deploy step failed) and reads `host` from the log:

     ```
     host=$(sed -n 's/^DEPLOY_RESULT host=//p' "$RUNNER_TEMP/deploy.log" | tail -n1)
     ```

     It then runs `node scripts/smoke-check.mjs "https://$host/api/v1/health" "${GITHUB_SHA::12}"`. It appends `SMOKE_RESULT pass` or `SMOKE_RESULT fail` to the log and exits with the check's code. With an empty `host` it fails.
   - Add a step `Deploy summary` with `if: always() && steps.settings.outputs.configured == 'true'` that runs `node scripts/deploy-summary.mjs "$RUNNER_TEMP/deploy.log"`.
   - Keep `Remove SSH key` last.
7. **Out of scope (stated in the README):** zero-downtime deploys and blue/green or canary releases. `deploy.sh` recreates the containers in place, with a short gap. The job does not show the certificate's first-run steps.

## Task 1: migration registry in `@revamp/db` (TDD, real MongoDB)

1. Add tests to `packages/db/src/__tests__/real-mongo.spec.ts`, in a new `describe('schema migrations (REV-276)')` block. Give each test an explicit `30_000` timeout. Each test uses its own `migrations` argument, so that `runMigrations({ apply, release, migrations })` can take a test registry (defaulting to `MIGRATIONS`). The tests:
   - **Dry run:** lists every pending id in order and writes nothing.
   - **Apply:** runs `up` in order and records `{ _id, release, appliedAt }`. A second apply runs nothing and returns `pending: []`.
   - **Failure:** when the second `up` throws, the first is recorded, the second is not, the third did not run, and the error is rethrown.
   - **Already recorded:** a migration recorded before (insert the record first) is skipped.
   - **`2026-12-13-create-indexes`:** drop a secondary index of a real model (e.g. `leads` `{ tenantId: 1, status: 1 }`), run the migration, and the index exists again. Use the model's actual index list to choose it.
2. Run red, implement `packages/db/src/models/schema-migration.ts` and `packages/db/src/migrations.ts`, and export `runMigrations`, `MIGRATIONS` and `SchemaMigration` from the package index. Run green.
3. Commit `feat(REV-276): ordered, recorded schema migrations in @revamp/db`.

## Task 2: CLI and health release (TDD)

1. `apps/api/src/scripts/__tests__/migrate.spec.ts`. Follow the existing script tests in that folder for mocking `@revamp/db` and mongoose. Make `main` exportable with arguments, if the other scripts' pattern does that. The tests:
   - with no flags, `runMigrations` is called with `apply: false`;
   - with `--apply --release abc`, it is called with `apply: true, release: 'abc'`;
   - `--release` without a value fails;
   - the log line uses `redactMongoUri`;
   - an error from `runMigrations` sets exit code 1.
2. Health tests in the existing health route spec (find it with `grep -rl "api/v1/health\|/health" apps/api/src/routes/__tests__`): `release` equals `process.env.RELEASE` when it is set, and `'unknown'` when it is not.
3. Run red, implement `apps/api/src/scripts/migrate.ts` and the npm script, and change `health.routes.ts`. Run green.
4. Commit `feat(REV-276): migrate CLI and the release in the health response`.

## Task 3: smoke check and deploy summary scripts (TDD)

1. `scripts/__tests__/smoke-check.spec.ts`, using a local `http.createServer` on port 0 with `SMOKE_DELAY_MS=0`. The cases:
   - 200 with the right release passes on the first try;
   - two 502s and then 200 passes on try 3;
   - a wrong release on every try fails after `SMOKE_RETRIES` tries, and the output names the release;
   - a refused connection (a closed port) fails;
   - a CLI run (`execFileSync`) with bad arguments exits 2 with a usage line.
2. `scripts/__tests__/deploy-summary.spec.ts`, with log text fixtures:
   - each of the five outcomes renders its sentence;
   - the table holds the release, the previous release, the migrations and the `SMOKE_RESULT`;
   - a missing log gives `(unknown)` cells and exit 0;
   - the CLI appends to a temporary `GITHUB_STEP_SUMMARY`.
3. Run red, implement, run green.
4. Commit `feat(REV-276): public smoke check and deploy summary scripts`.

## Task 4: `deploy.sh` (TDD with the fake docker)

1. Extend the fake `docker` in the test: add `run` to the detected compose sub-commands (`pull|up|restart|logs|run`), so that `FAIL_ON` can name `newtag:compose-run`.
2. New tests in `describe('run against a fake docker')`:
   - **Success:** the log has a `compose … run --rm --no-TTY api node apps/api/dist/scripts/migrate.js --apply --release newtag` call **before** the `up -d` call, and stdout holds these lines:
     - `DEPLOY_RESULT host=app.example.com`
     - `DEPLOY_RESULT release=newtag`
     - `DEPLOY_RESULT previous=oldtag`
     - `DEPLOY_RESULT migrations=applied`, either as a prefix or as `none`: let the fake `docker run` print `[Migrate] applied 0`, and choose and document how `deploy.sh` derives `applied:<n>` or `none` from that line
     - `DEPLOY_RESULT outcome=deployed`
   - **Migration fails** (`FAIL_ON newtag:compose-run`): exit 1; no `up -d` and no `restart nginx` call; `.release/current` still `oldtag`; `migrations=failed`; `outcome=failed_before_switch`.
   - **Probe fails, rollback succeeds** (the existing rollback setup): `outcome=rolled_back` and `previous=oldtag`.
   - **Rollback fails** (the probe fails for both tags): `outcome=rollback_failed`.
   - **No previous release:** `outcome=failed_no_previous`.
   - **Preflight fails** (e.g. a missing `JWT_SECRET`): exit 1 and `outcome=failed_before_switch`, with exactly one `outcome` line in every test.
3. A compose test: `docker-compose.prod.yml` `api.environment.RELEASE` is `${IMAGE_TAG:-local}`. Use the existing YAML loading in `deployment.spec.ts`.
4. Run red, implement in `deploy.sh` and the compose file, run green. Run `npx vitest run deploy/__tests__`.
5. Commit `feat(REV-276): deploy.sh runs migrations before the switch and reports its result`.

## Task 5: the `deploy` job (TDD on `ci-workflow.spec.ts`)

1. New test `checks the public URL after deploy and writes the deploy summary (REV-276)`. In the `deploy` job:
   - the checkout and setup-node steps come first;
   - the deploy step's `run` contains `set -o pipefail` and `tee "$RUNNER_TEMP/deploy.log"`;
   - a `Public smoke check` step comes after it and runs `node scripts/smoke-check.mjs` with `/api/v1/health` and `GITHUB_SHA::12`;
   - a `Deploy summary` step has `always()` in its `if` and runs `node scripts/deploy-summary.mjs`;
   - `Remove SSH key` is still the last step and still `if: always()`.

   Check that no other existing test pins the deploy job's steps; if one does, update it.
2. `deploy/ssh-gate.sh` is unchanged, because the remote command is unchanged. Assert that in the test: the deploy step's remote command string still matches what the gate's tests expect.
3. Run red, change `ci.yml`, run green.
4. Commit `ci(REV-276): public smoke check and deploy summary in the Deploy job`.

## Task 6: docs in this repository

1. `README.md`, CI/CD section:
   - **Deploy job:** describe the public smoke check (the URL, the retries, and the release must match the commit), the summary table, and the outcomes.
   - **Migrations:** the step runs before the switch using the new image. Describe the registry (`schemamigrations`), the expand-only rule, and why the old `migrate:*` scripts stay hand-run (production was created after them).
   - **Criterion rows (keep the names):**
     - `Automatic database migration in CD`: Done | `deploy/deploy.sh`, `packages/db/src/migrations.ts` | `DEPLOY_RESULT migrations=` in the Deploy log and summary.
     - `Zero downtime deploy` and `Blue/Green or canary` stay Not done; check that the wording is still true.
     - If there is a row for the smoke/health check after deploy or for rollback, add the public check and the summary to it.
   - **Scripts table:** `npm run migrate --workspace=@revamp/api` (dry run, `-- --apply`).
   - Run `npx vitest run deploy/__tests__`.
2. `packages/db/AGENTS.md`: the rule from ruling 3.
3. `apps/api/AGENTS.md`, if it lists the repair and migrate scripts: add `migrate`.
4. Commit `docs(REV-276): migrations in CD, public smoke check and deploy summary`.

## Task 7: gates

Run, in order, and report each result: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 warnings), `npm test`, `npm run build`. Then run `node apps/api/dist/scripts/migrate.js --help`, or with no Mongo reachable, to confirm the file exists in the build output. It may fail to connect; that is fine, just report it.

## Report

Commits, gate results, Plan deviations, and Docs to update in `../Revamp-docs`. Expected: the `database-expertise.md` data dictionary gets `SchemaMigration` (`npm run docs:check-dictionary`), and the CD sections of the docs.

## Opus steps after the implementer

- Review, re-run gates, push and open the PR. The `Stack test` job proves the compose file still works with `RELEASE`.
- Merge (the ruleset needs green checks and an up-to-date branch).
- On the `main` run:
  - `Deploy` must run the migration (`2026-12-13-create-indexes` applied on production);
  - the public smoke check must pass with the new release;
  - the summary table must show the release, the previous release, `deployed` and `pass`.
- **Acceptance criterion "a deploy whose public URL is down fails the job":** proven by the `smoke-check` tests (a 502 or a wrong release fails) and by the job wiring test. Taking production down on purpose is not done. A second proof without harm: run `node scripts/smoke-check.mjs https://<host>/api/v1/health wrongrelease` with `SMOKE_RETRIES=2` against production. It must exit 1 naming the release.
- Docs in `../Revamp-docs`: data dictionary, CD sections, then `npm run docs:index`.
- Close the ticket.
