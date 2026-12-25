# REV-304: a bare `docker compose up` starts the whole system with only Docker — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On a clean clone with only Docker installed, `docker compose up -d --build --wait` in the repository root builds and starts the whole system (MongoDB, Redis, MinIO, API, workers, dashboard), with no `.env`, no `.stack-secrets/` and no Node on the host.

**Architecture:** The root default compose file becomes the container stack: `docker-compose.full.yml` is renamed to `docker-compose.yml`, and today's dev infrastructure file `docker-compose.yml` is renamed to `docker-compose.dev.yml`. A new one-shot service `secrets-init` (a plain Node script run on the API image) writes every stack secret into a named volume `stack_secrets` on first start. It takes a value from a seed directory when one is there (`.stack-secrets/`, written by `npm run stack:up` and `npm run stack:test`) and generates any value that is missing. The volume, once complete, is never rewritten. The apps, `mongo-init`, MinIO, `minio-init` and Grafana read their secrets as files from that volume, each from a directory only its own user can read. Compose no longer needs a single `${...:?}` value, and `.env` becomes optional.

**Tech Stack:** Docker Compose v2 (`env_file` with `required: false` needs 2.24+; local is v5.4), plain Node ESM scripts (no dependencies), Vitest.

**Spec:** Linear REV-304 (https://linear.app/revamp-proect/issue/REV-304); the review it answers is `Containerization-feedback.md` in the main checkout (criteria A2.1, A2.2).

## Global Constraints

- Dev infrastructure still starts only through `npm run setup`, `npm run dev` or `npm run docker:up` (root AGENTS.md §3.1.1); its compose project name stays as it is today (derived from the checkout folder: no `name:` is added), so the existing dev volumes and `revamp-mongo` are kept.
- The stack's project stays `revamp-stack` (`name:` in the file); its volumes (`mongo_data`, `mongo_config`, `redis_data`, `minio_data`, …) keep their names.
- Every container: `no-new-privileges`, `cap_drop: [ALL]`, only commented `cap_add`, `read_only` with tmpfs where it writes (§3.1.1). `secrets-init` is a new service and follows the same rule; its `cap_add` gets a comment and a README container-table row.
- No new third-party image: `secrets-init` runs on `revamp-api:${IMAGE_TAG:-local}`, which the stack already builds.
- Data service images stay defined only in `docker/compose/data-services.yml` (REV-268).
- No secret value in a container's environment, a log line or a compose file. Log only file names. A MongoDB URI is logged only through `redactMongoUri`, but this script never logs one.
- Files in the secrets volume are mode `0400`, and each consumer directory is mode `0500`, owned by the uid of the service that reads it.
- Do not touch `docker-compose.prod.yml` behaviour or `deploy/*.sh` (prod keeps its host secret files). Renamed comments inside them are fine.
- Historic plans under `docs/superpowers/plans/` are never edited by the rename sweep.
- Gates before the PR: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, plus `npm run stack:test` (this ticket changes the stack). Docker Desktop must be running (`open -a Docker`, wait for `docker info`).
- Implementer tooling: foreground or background Bash only, never Monitor. Stop only processes you started.

## Review Focus

1. **A bare `docker compose down -v` hint now deletes the stack, not the dev data.** Every message, README line and script that tells the user to run a compose command against the dev infrastructure must name `-f docker-compose.dev.yml`. Pinned by the Task 1 test that scans `scripts/**/*.mjs` and `package.json` for `docker compose` without `-f`.
2. **The stack after a `.env` change or a seed written later.** If a complete volume exists, the seed is ignored and the volume's values are kept. `secrets-init` logs `kept`, and `stack:up` prints how to read the Grafana password from the volume, not from `.env`. Pinned by the Task 2 test `keeps a complete volume and ignores the seed`.
3. **An existing `revamp-stack` whose MongoDB volume was set up with the `.env` passwords, started for the first time with a bare `docker compose up`:** the new secrets volume is empty, and the stale `.stack-secrets/` holds no MongoDB passwords, so new passwords are generated and `mongo-init` exits 2. Expected: the existing exit-2 message, plus a README line saying to run `npm run stack:up` once, which seeds the volume from `.env`. Pinned by the README check in Task 5 and the live check in Task 4.
4. **The dev `.env` values leaking into the stack:** `.env` holds the dev `S3_ACCESS_KEY=minioadmin`, `MONGODB_URI` and `JWT_SECRET`. The stack must blank every secret variable it reads from a file (`S3_ACCESS_KEY` too, which is new), or `loadFileSecrets` skips the file. Pinned by the Task 3 test `blanks every *_FILE variable`.
5. **A seed value with a trailing newline or an empty seed file:** the newline is stripped, and an empty file counts as missing and is generated. Pinned by Task 2 tests.

---

### Task 1: Rename the compose files and point every caller at the right one

**Files:**
- Rename: `docker-compose.yml` → `docker-compose.dev.yml` (`git mv`, first)
- Rename: `docker-compose.full.yml` → `docker-compose.yml` (`git mv`, second)
- Modify: `package.json` (`docker:down`, `docker:logs`, `stack:down`, `stack:logs`), `scripts/lib/dev-stack.mjs` (every `docker compose` call and hint), `scripts/docker-images.mjs`, `scripts/stack-up.mjs`, `scripts/lib/stack-test.mjs` (`TEST_COMPOSE_FILES`), `docker-compose.debug.yml` and `docker-compose.test.yml` (header comments), the comments in `docker-compose.prod.yml`, `docker/compose/data-services.yml`, `docker/base/Dockerfile`, `docker/loki/Dockerfile`, `deploy/**` configs, and `.env.example`
- Modify tests: `deploy/__tests__/deployment.spec.ts`, `deploy/__tests__/container-docs.spec.ts`, `scripts/__tests__/stack-test.spec.ts`, `scripts/__tests__/stack-metrics.spec.ts`, `scripts/__tests__/dev-stack.spec.ts`
- Test (new case): `deploy/__tests__/deployment.spec.ts`

**Interfaces:**
- Produces: `DEV_COMPOSE_FILE = 'docker-compose.dev.yml'` and `devCompose(...args: string[]): string[]`, which returns `['compose', '-f', DEV_COMPOSE_FILE, ...args]`, both exported from `scripts/lib/dev-stack.mjs`. `TEST_COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.test.yml']`.

- [ ] **Step 1: Write the failing test** in `deployment.spec.ts`, `describe('Compose file names (REV-304)')`:
  - `it('the root default file is the whole system')`: `docker-compose.yml` parses, `name === 'revamp-stack'`, and it has services `api`, `workers` and `dashboard`.
  - `it('the dev infrastructure lives in docker-compose.dev.yml')`: it has `mongo`, `redis` and `minio`, no `api`, and no top-level `name`.
  - `it('no script runs the dev infrastructure through the default file')`: for every `scripts/**/*.mjs` file (excluding `__tests__`) and every `package.json` script value, each `docker compose <up|down|logs|run|exec|ps>` call, in a string or as an argument array `'compose', '<verb>'`, also names `-f`; `devCompose(` counts as naming it. The text of the hints is covered by the same rule.
- [ ] **Step 2: Run it:** `npx vitest run deploy/__tests__/deployment.spec.ts -t "REV-304"`. Expected: FAIL.
- [ ] **Step 3: Do the two `git mv` calls in that order, then sweep the references.** First replace `docker-compose.yml` with `docker-compose.dev.yml`, then `docker-compose.full.yml` with `docker-compose.yml`, in every tracked file except `docs/superpowers/plans/**`, `*.md` (docs are Task 5) and `Containerization-feedback.md`. Read each hit: a phrase such as "dev infrastructure in docker-compose.yml" must still be true afterwards. In `dev-stack.mjs`, route every compose call through `devCompose(...)` (`up -d --wait`, `run --rm minio-init`, `exec -T … mongo`, and the hints `docker compose -f docker-compose.dev.yml down -v`, `… logs mongo`, `… run --rm minio-init`). Set `package.json` `docker:down`/`docker:logs` to `docker compose -f docker-compose.dev.yml down` / `logs -f`, and `stack:down`/`stack:logs` to `-f docker-compose.yml`. Keep `stack:down`'s debug file and `--profile monitoring`.
- [ ] **Step 4: Update the existing tests** that read the old names (the paths listed above, including `resolvedService('docker-compose.yml', …)` dev cases, which become `docker-compose.dev.yml`), then run `npx vitest run deploy scripts/__tests__`. Expected: PASS.
- [ ] **Step 5: Render check.** Run `docker compose -f docker-compose.dev.yml config` and `docker compose -p revamp-stack -f docker-compose.yml config` with a `.env` holding the stack values (the main checkout's `.env`, read through `--env-file ../Revamp-dev/.env`, never printed). Diff both against the same renders of `origin/main`'s `docker-compose.yml` and `docker-compose.full.yml`, made in a second worktree (`git worktree add /private/tmp/claude-501/s/886151841504/scratchpad/main-render origin/main`, removed afterwards). Expected: identical apart from file paths in labels.
- [ ] **Step 6: Commit** `refactor(REV-304): the root docker-compose.yml is the whole system, the dev infrastructure moves to docker-compose.dev.yml`.

### Task 2: `secrets-init`, the script that fills the secrets volume

**Files:**
- Create: `scripts/stack-secrets-init.mjs` (entry point, run inside the container)
- Create: `scripts/lib/stack-secrets.mjs` (pure plan and file writer)
- Modify: `scripts/lib/dev-stack.mjs` (move `stackMongoUri` into `stack-secrets.mjs`, re-export it from dev-stack so existing imports keep working)
- Test: `scripts/__tests__/stack-secrets.spec.ts`

**Interfaces:**
- Produces (in `scripts/lib/stack-secrets.mjs`):
  - `SEED_NAMES = ['jwt_secret','mongo_root_password','mongo_app_password','mongo_read_password','mongo_admin_password','s3_access_key','s3_secret_key','grafana_admin_password']`
  - `SECRET_BYTES = { jwt_secret: 48, s3_access_key: 9, grafana_admin_password: 24 }`, default 18 for every other name
  - `CONSUMERS = { app: 1000, mongo: 0, minio: 65532, grafana: 472 }` (uid; the gid equals the uid)
  - `planStackSecrets(seed: Record<string,string>, random: (bytes:number)=>string): { files: Array<{ path: string, content: string, uid: number }>, generated: string[] }`. Paths are relative to the volume:
    - `app/jwt_secret`, `app/mongodb_uri` (= `stackMongoUri(mongo_app_password)`), `app/s3_access_key`, `app/s3_secret_key`
    - `mongo/root_password`, `mongo/app_password`, `mongo/read_password`, `mongo/admin_password`
    - `minio/root_user` (= s3_access_key), `minio/root_password` (= s3_secret_key)
    - `grafana/admin_password`
    - `generated` lists the seed names that were missing or empty.
  - `readSeed(dir: string): Record<string,string>`: reads each `SEED_NAMES` file that exists, strips one trailing `\r?\n`, and skips empty values. A missing directory returns `{}`.
  - `fillStackSecrets({ volume: string, seedDir: string, random?, chown?: (path, uid, gid) => void }): { status: 'kept' | 'written', generated: string[] }`: when `<volume>/.complete` exists it returns `kept` and touches nothing. Otherwise it removes every entry of the volume, writes each file with mode `0400`, chowns files and then directories (mode `0500`) to the consumer uid, and writes `.complete` (root, `0400`) last. `chown` defaults to `fs.chownSync`; tests pass a recorder.
  - `stackMongoUri(appPassword)`: moved here unchanged.
- `scripts/stack-secrets-init.mjs`: `fillStackSecrets({ volume: '/secrets', seedDir: '/seed' })`, then prints one line, `secrets-init: kept the existing secrets` or `secrets-init: wrote the stack secrets (generated: a, b)`, or `(generated: none)`. On an error it prints the message and exits 1. It never prints a value.

- [ ] **Step 1: Write the failing tests** in `stack-secrets.spec.ts` (tmp dirs under `os.tmpdir()`, `random = (n) => 'r'.repeat(n)`):
  - `generates every value when the seed is empty`: `generated` equals `SEED_NAMES`, `jwt_secret` has 48 `r`s, `app/mongodb_uri` equals `stackMongoUri('r'.repeat(18))`, and there are 11 files.
  - `takes seed values and generates only the missing ones`: with seed `{ mongo_app_password: 'p' }`, `mongo/app_password` is `p`, `app/mongodb_uri` contains `revamp_app:p@`, and `generated` does not contain `mongo_app_password`.
  - `readSeed strips one trailing newline and skips empty files` (Review Focus 5): `'abc\n'` → `abc`, `''` → absent, missing dir → `{}`.
  - `writes 0400 files and 0500 directories owned by each consumer`: `fillStackSecrets` with the chown recorder. Each `app/*` is chowned to 1000, `minio/*` to 65532, `grafana/*` to 472 and `mongo/*` to 0. `fs.statSync(...).mode & 0o777` is `0o400` for files and `0o500` for dirs, and `.complete` exists.
  - `keeps a complete volume and ignores the seed` (Review Focus 2): a second call with a different seed returns `kept`, and the file contents are unchanged.
  - `rewrites an incomplete volume`: a volume holding `app/jwt_secret` but no `.complete` is cleared and written again.
  - `never prints a value`: run `stack-secrets-init.mjs` logic through a spawned `node` with env pointing the volume and seed at tmp dirs. Add the env overrides `STACK_SECRETS_VOLUME` and `STACK_SECRETS_SEED_DIR`, read only by the entry script, with defaults `/secrets` and `/seed`. Assert stdout contains no seed value. Pass a no-op chown hook through `STACK_SECRETS_SKIP_CHOWN=1`, because the test does not run as root.
- [ ] **Step 2: Run** `npx vitest run scripts/__tests__/stack-secrets.spec.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** both files. Plain Node, no dependencies, and import `randomToken` from `./random-token.mjs`. Restore the directory write bit before removing an old entry (`0500` dirs). Confirm the uids before you rely on them: `docker run --rm --entrypoint id grafana/grafana:13.3.3` (expect 472), and the Chainguard MinIO digest from `data-services.yml` (expect 65532). The API, workers and smoke images run as `node` (1000). If one differs, use the measured value and report it.
- [ ] **Step 4: Run** the spec, then `npx vitest run scripts/__tests__/stack-test.spec.ts scripts/__tests__/dev-stack.spec.ts scripts/__tests__/log-guard.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(REV-304): secrets-init writes the stack's secrets into a volume, from a seed or generated`.

### Task 3: Wire the stack to the secrets volume; `.env` optional; seeds from `stack:up` and `stack:test`

**Files:**
- Modify: `docker-compose.yml` (the former full file), `docker-compose.test.yml`
- Modify: `scripts/lib/dev-stack.mjs` (`writeStackSecretFiles`), `scripts/stack-up.mjs`, `scripts/lib/stack-test.mjs` (`buildTestEnv` split), `scripts/stack-test.mjs`
- Test: `deploy/__tests__/deployment.spec.ts`, `scripts/__tests__/dev-stack.spec.ts`, `scripts/__tests__/stack-test.spec.ts`

**Interfaces:**
- Consumes: the volume layout from Task 2 (mounted read-only at `/run/stack-secrets`).
- Produces:
  - `writeStackSecretFiles(root, env, dir = <root>/.stack-secrets): string[]` writes the seed files named in `SEED_NAMES`: `jwt_secret` ← `JWT_SECRET`, `mongo_*_password` ← `MONGO_*_PASSWORD`, `s3_access_key` ← `STACK_S3_ACCESS_KEY`, `s3_secret_key` ← `STACK_S3_SECRET_KEY`, and `grafana_admin_password` ← `STACK_GRAFANA_ADMIN_PASSWORD` when present. Every value except Grafana's is required, as today. It removes a leftover `mongodb_uri` file.
  - `buildTestSecrets(random): Record<string,string>` (the values: `JWT_SECRET`, the four `MONGO_*_PASSWORD`, `STACK_S3_ACCESS_KEY` (9 bytes), `STACK_S3_SECRET_KEY`) and `buildTestEnv({ dir, apiPort, dashboardPort, baseHash })`, which now holds only `STACK_API_PORT`, `STACK_DASHBOARD_PORT`, `IMAGE_TAG: 'test'`, `STACK_SECRETS_SEED: dir` and `REVAMP_BASE_HASH`. No secret goes into the env file.

Compose changes in `docker-compose.yml`:
- New service `secrets-init`: `image: revamp-api:${IMAGE_TAG:-local}`, `<<: *hardening`, `user: '0:0'`, `cap_add: [CHOWN, DAC_OVERRIDE, FOWNER]` with a comment (CHOWN hands each directory to its reader; DAC_OVERRIDE reads the host seed directory, which is mode 700 and owned by the host user, and clears an incomplete volume whose directories other users own; FOWNER sets modes on files it has already handed over), `read_only: true`, `network_mode: none`, `restart: 'no'`, `entrypoint: ['node', '/revamp-scripts/stack-secrets-init.mjs']`, and volumes `./scripts:/revamp-scripts:ro`, `stack_secrets:/secrets` and `${STACK_SECRETS_SEED:-./docker/compose/no-seed}:/seed:ro`. The default is a tracked, empty directory (create `docker/compose/no-seed/.gitkeep`): a missing bind source would be created by Docker as root on a Linux host, and a root-owned `.stack-secrets/` would then break `npm run stack:up`. `stack:up` sets `STACK_SECRETS_SEED=./.stack-secrets` in the environment of its compose call, and `stack:test` sets it to its temp dir. Add the `logging` anchor and limits `{ cpus: '0.25', memory: 64m }`.
- `mongo-init`, `minio`, `minio-init`, `api`, `workers` and `grafana` get `depends_on: secrets-init: service_completed_successfully` and `stack_secrets:/run/stack-secrets:ro`. Keep their existing `depends_on`.
- `mongo-init`: the prod-style `/bin/sh -c` entrypoint with `export MONGO_ROOT_PASSWORD="$$(cat /run/stack-secrets/mongo/root_password)"` and so on for all four, then `exec mongosh --quiet --norc /revamp-scripts/ensure-ready.js`. Remove its `environment` block.
- `minio`: the prod-style wrapper exporting `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` from `/run/stack-secrets/minio/root_user|root_password`, then `exec minio server /data --console-address ":9001"`. Read the prod file's `minio` entrypoint and copy its form. `minio-init` reads the same two files into its `mc alias set` call.
- `x-app-environment`: `S3_ACCESS_KEY: ''`, `S3_ACCESS_KEY_FILE`, `JWT_SECRET_FILE`, `MONGODB_URI_FILE` and `S3_SECRET_KEY_FILE` all under `/run/stack-secrets/app/`. Remove the `STACK_*` interpolations.
- `env_file: [{ path: .env, required: false }]` on `api` and `workers`.
- `grafana`: `GF_SECURITY_ADMIN_PASSWORD__FILE: /run/stack-secrets/grafana/admin_password`. Remove `secrets:` from every service and the top-level `secrets:` block, and add `stack_secrets:` to `volumes:`.
- Header comment: `docker compose up -d --build --wait` is the one-command start, Docker only; `npm run stack:up` is the helper that also seeds from `.env`.

`docker-compose.test.yml`: remove the `secrets:` blocks, give `smoke` `S3_ACCESS_KEY: ''` plus the four `*_FILE` paths under `/run/stack-secrets/app/` and the read-only volume, add `depends_on` on `secrets-init`, add the tmpfs `stack_secrets` volume, and replace `REVAMP_TEST_SECRETS_DIR` with `STACK_SECRETS_SEED`. Update the header comment.

`scripts/stack-up.mjs`: keep the `.env` preparation and `writeStackSecretFiles`. Change the Grafana line to `password: docker compose exec grafana cat /run/stack-secrets/grafana/admin_password`, and update the hint to `docker compose logs`.

- [ ] **Step 1: Write the failing tests** in `deployment.spec.ts`, `describe('Docker-only start (REV-304)')`:
  - `has no required interpolation`: the raw text of `docker-compose.yml` matches no `/\$\{[^}]*:\?/`.
  - `reads .env only if present`: `api.env_file` and `workers.env_file` equal `[{ path: '.env', required: false }]`.
  - `blanks every *_FILE variable` (Review Focus 4): for each `X_FILE` key in the resolved `api`/`workers` environment, `X` is present and `''`, and the path starts with `/run/stack-secrets/app/`.
  - `secrets-init is hardened and runs first`: `cap_add` sorted equals `['CHOWN','DAC_OVERRIDE','FOWNER']`, `read_only`, `network_mode: 'none'`, and `user: '0:0'`. Every one of `mongo-init`, `minio`, `minio-init`, `api`, `workers` and `grafana` depends on it with `service_completed_successfully` and mounts `stack_secrets` read-only.
  - `no host secret files`: the file has no top-level `secrets`, and no service lists `secrets`.
  - In `dev-stack.spec.ts`: `writeStackSecretFiles` writes the eight seed names (seven without Grafana), and throws without `MONGO_ROOT_PASSWORD`. In `stack-test.spec.ts`: the `buildTestEnv` result has no key matching `/PASSWORD|SECRET|S3_ACCESS/`.
- [ ] **Step 2: Run** `npx vitest run deploy scripts/__tests__`. Expected: the new cases FAIL.
- [ ] **Step 3: Implement** the compose, script and test-override changes above. Update the existing deployment and container-docs assertions that pinned the old `secrets:`/`${STACK_*:?}` form, and say why in each changed assertion's name or comment.
- [ ] **Step 4: Run** `npx vitest run deploy scripts/__tests__`, then `docker compose -f docker-compose.yml config -q` with `--env-file /dev/null` from a directory that has no `.env`. Expected: PASS, and `config` exits 0.
- [ ] **Step 5: Commit** `feat(REV-304): the stack reads its secrets from the secrets volume; .env is optional`.

### Task 4: Live verification (no commit unless a fix is needed)

Use project names of your own. Never `revamp-stack` and never the dev project, because other sessions use them.

- [ ] **Step 1: Clean clone, Docker only.** `git clone --no-local <worktree> /private/tmp/claude-501/s/886151841504/scratchpad/clean` (check that there is no `.env` and no `.stack-secrets`), then `cd` into it and run `STACK_API_PORT=<free> STACK_DASHBOARD_PORT=<free> docker compose -p revamp-cleancheck up -d --build --wait`. Expected: exit 0, and every service healthy in `docker compose -p revamp-cleancheck ps`. `curl -s localhost:<api>/api/v1/health` answers ok, `curl -sI localhost:<dash>/` answers 200, and the `secrets-init` logs show `generated:` with all eight names.
- [ ] **Step 2: No secret in the environment.** For each container: `docker inspect --format '{{json .Config.Env}}'` contains none of the generated values. Read one value with `docker compose -p revamp-cleancheck exec api cat /run/stack-secrets/app/jwt_secret` into a shell variable, compare it in the shell, and never print it. `exec api cat /run/stack-secrets/mongo/root_password` must fail with Permission denied.
- [ ] **Step 3: Restart keeps everything.** `down` (without `-v`), then `up -d --wait` again: `secrets-init` logs `kept`, `mongo-init` exits 0, and health is ok. Then `down -v` and remove the clone.
- [ ] **Step 4: The helpers.** In the worktree: `npm run stack:test` (expected: PASS and the project removed), and `npm run stack:up` on a fresh project. Use `COMPOSE_PROJECT_NAME` only if `stack:up` honours it. Otherwise run it only if no `revamp-stack` exists (`docker ps -a --filter label=com.docker.compose.project=revamp-stack`), and if one exists, skip and report. Expected: healthy. Then run `npm run stack:down`.
- [ ] **Step 5: Dev path.** Run `npm run docker:up` in the worktree only if `revamp-mongo` belongs to this checkout's project. Otherwise check that `docker compose -f docker-compose.dev.yml config -q` exits 0, check that `dev-stack.spec` passes, and report the skip (memory: worktrees clash on `revamp-mongo`).
- [ ] **Step 6:** If a step needed a fix, commit it as `fix(REV-304): …` with a test that fails first.

### Task 5: Docs

**Files:** `README.md`, `AGENTS.md`, `apps/*/AGENTS.md` and `packages/db/AGENTS.md` where they name a compose file, `.env.example`, and the README checks in `deploy/__tests__/container-docs.spec.ts`.

- [ ] **Step 1: Write the failing doc checks** in `container-docs.spec.ts`:
  - The README's `## Quick start` section contains `docker compose up -d --build --wait` before its first `npm run setup`.
  - The README no longer contains `no Node toolchain on the host beyond the script itself`.
  - The criteria rows "docker-compose.yml for local deployment" and "All services start with one command" name `docker-compose.yml` and `docker compose up`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Write the docs:**
  - Quick start opens with "Run it (only Docker needed)": the clone, `docker compose up -d --build --wait`, the dashboard at `http://localhost:8080` and the API health URL. Then: register a studio in the dashboard; without LLM keys in `.env` the audit and generation steps show their errors, and nothing is mocked. Then "Develop (Node 20+ and Docker)" with the existing `setup`/`dev` text.
  - In the README, apply the rename sweep (as in Task 1) to all prose. Fix the `stack:up` paragraph ("Without the helper"). Describe the secrets volume (layout, `kept` rule, how to read the Grafana password, `docker compose down -v` deletes the secrets too), and add the Review Focus 3 line about an older stack. Add a `secrets-init` row to the container table (user root, caps with reasons, read-only, no network), update the "Compose files" bullet, and update the criteria table rows.
  - `AGENTS.md` §3.1 tree and §3.1.1: `docker-compose.yml` is the whole system (`docker compose up` or `npm run stack:up`), `docker-compose.dev.yml` is the dev infrastructure (only through setup/dev/`docker:up`), and the plain `docker compose up` rule is rewritten to match. Change the `extends` sentence to name dev/full/prod by their new files.
  - `.env.example`: fix the two comments (146, 153), and state that the stack needs no `.env`.
- [ ] **Step 4: Run** `npx vitest run deploy` and `npm run format:check`. Expected: PASS.
- [ ] **Step 5: Run every gate** from Global Constraints. Expected: all green.
- [ ] **Step 6: Commit** `docs(REV-304): Docker-only start in Quick start; compose file names; the secrets volume`.

Report to the main session: every deviation from this plan, every skipped live check with the reason, and the gate output summary. `../Revamp-docs` (blueprint Docker topology) is updated by the main session after the merge.
