# REV-268: A test-environment compose file with a smoke run, and one shared definition of the data services

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task (one `implementer` agent runs the whole plan, root `AGENTS.md` §4). Steps use checkbox (`- [ ]`) syntax for tracking.

Planner: Opus. Implementer: Sonnet (`implementer` agent). Date: 2026-12-10. Branch: `ymorpheus/rev-268-test-compose-and-shared-base` (worktree `../Revamp-dev-rev268`).

> **Start only after REV-266 is merged.** REV-266 adds the `base-alpine` / `base-bookworm` build services and `additional_contexts` to `docker-compose.full.yml` and `docker-compose.prod.yml`. First step of this plan: `git rebase origin/main` (the branch holds only this plan), then re-read both compose files. Everything below applies on top of REV-266, and the test stack inherits its base services unchanged.

**Goal:** `npm run stack:test` builds the full stack under a throw-away project with generated credentials, runs a one-shot smoke container (health, sign-up, seed, sign-in, a served demo page, the dashboard) and removes everything, locally and as a CI job that blocks the PR. The image tags and common settings of MongoDB, Redis and MinIO are defined once and extended by dev, full and prod. The README compares dev, test and prod.

**Architecture:**
- `docker-compose.test.yml` is an override on top of `docker-compose.full.yml`. It uses `!reset` to drop the root `.env` (no LLM keys reach the test stack), points the Docker secrets at a per-run temp directory, puts the data volumes on tmpfs, and adds a `smoke` service in profile `smoke`.
- `scripts/stack-test.mjs` (logic in `scripts/lib/stack-test.mjs`, plain Node, no dependencies) generates the env file and secrets, then runs `up --build --wait`, then `run --rm smoke`, then always `down -v`.
- `docker/compose/data-services.yml` holds what dev, full and prod share for the six data services. Each environment `extends` it. The rendered `docker compose config` of every environment must be identical before and after.

**Tech Stack:** Docker Compose v2 (`extends`, `!reset`/`!override`, profiles, tmpfs volumes), plain Node ESM, Vitest, GitHub Actions.

**Spec:** Linear [REV-268](https://linear.app/revamp-proect/issue/REV-268/containers-maximum-level-a-separate-test-environment-compose-file-with) and the criterion PDF "Containerization" (maximum level, Extended Configuration: separate compose files for dev/test/prod, override files).

## Global Constraints

- The test stack never touches `revamp-stack` (the user's full stack), `revamp-mongo` or the dev data. Its own project is `revamp-test-<6 hex>`, its own images are `revamp-*:test`, and its own secrets live in a temp dir. The root `.env` and `.stack-secrets/` are never read or written by it.
- **No real secret and no LLM call in the test stack:** no `env_file` on any app service of the test stack. The generated env file holds no `*_API_KEY`. The smoke test adds no lead (no audit, no generation). Seeded leads carry `demo-seed`, which the workers' recovery skips (REV-204).
- Published ports: only the API and the dashboard, on `127.0.0.1` and on free host ports the script picks. Everything else publishes nothing (as in full).
- The refactor into `data-services.yml` must not change any rendered config. That matters most for `docker-compose.prod.yml`, which runs the live server through `deploy/deploy.sh`.
- Paths inside an extended file resolve relative to **that** file (`docker/compose/`). Keep every relative path (`./scripts/mongo`, volumes with `./`) in the environment files, not in the shared file.
- Gates: `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, plus `npm run stack:test` locally.

## Facts established while planning (2026-12-10, `main` at 114ce8a)

1. `!override` on `env_file` removes the base file's `.env` from a service, and a top-level `secrets.<name>.file` in an override replaces the base path. A top-level `name:` in an override wins. Checked on this machine's Compose (v5.4.0).
2. The seed logic is exported by `@revamp/db` (`buildDemoDataset`, `seedDemoDataset`, `assertLocalSeedTarget`, `DEMO_OWNER_EMAIL`, `DEMO_OWNER_PASSWORD`). `assertLocalSeedTarget` accepts the host `mongo` and refuses `NODE_ENV=production`. The page upload in `scripts/db-seed.ts` uses `@aws-sdk/client-s3`, which only the **workers** image ships, so the smoke container runs on `revamp-workers:${IMAGE_TAG}`.
3. Sign-up is `POST /api/v1/auth/register` with `{ email, password (10–128), organizationName }`, open while `REGISTRATION_MODE=open` (the default). Sign-in is `POST /api/v1/auth/login`.
4. The three environment files share six data services, but each differs in details. Prod adds `--wiredTigerCacheSizeGB 0.25` and reads its passwords from secret files. Dev sets `container_name`, publishes ports and has `minioadmin` fallbacks. Full sets CPU limits and `unless-stopped`. What is truly common: the image references (mongo ×3, redis ×3, the MinIO digest ×9 lines), the MinIO and Redis healthcheck tests, the `minio-volume` entrypoint and user, the data volume targets, and the mongod keyFile start-up (dev and full verbatim; prod adds one flag).
5. The README says today: "There is no separate test file: the automated tests need no containers."

## Rulings

- **R1. Share through `extends`, not `include`.** `include` cannot be overridden per environment. Common parts go in `docker/compose/data-services.yml`. `depends_on`, `network_mode: service:…`, `container_name`, ports, networks, secrets, limits, restart, logging and every relative path stay in the environment files. If wrong: inline the services again; the config-equivalence check (Task 1) shows any drift.
- **R2. Prod's mongo `command` stays in prod** (it adds the cache flag), so only dev and full take the shared `command`. Prod still extends the image, the healthcheck and the volumes.
- **R3. The smoke container uses the workers image** (fact 2) with the script bind-mounted at `/app/scripts/stack-smoke.mjs`, so `@revamp/db` and the AWS SDK resolve from `/app/node_modules`. No new image.
- **R4. The test dashboard is built with the default `VITE_API_URL` (`http://localhost:4000/api/v1`),** not with the random port. A per-run build argument would rebuild the dashboard every run and share no layers with `stack:up`. The test stack's dashboard is checked only for serving `/`.
- **R5. `images` needs `stack-test` too,** so `main` deploys only images whose stack passed the smoke run. Making `Stack test` a *required* status check is a GitHub branch-protection change. The main session makes it after the merge, with the user's OK; the implementer does not.

## Review Focus

1. **The root `.env` leaks into the test stack** through an `env_file` or through compose's own interpolation. The script always passes `--env-file <tmp>/test.env`, and a Vitest check asserts `env_file: !reset []` on api and workers. In the end-to-end run (Task 4), `docker compose … config` of the test stack must show no `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `GEMINI_API_KEY`, even with those set in the root `.env`.
2. **A failed or interrupted run leaves containers, volumes or the temp dir behind.** `down -v --remove-orphans` and the temp dir removal run in `finally` and on SIGINT/SIGTERM. A unit test with a fake runner asserts `down` after a failing `up`, after a failing smoke, and on a signal.
3. **The smoke run passes without testing anything,** for example when steps run before the services are ready or a non-2xx is ignored. Each step asserts its status code and one body fact, and a failing step exits 1 with its name. A unit test feeds a 500 and expects the step name in the error.
4. **Two sessions run `stack:test` at once** and collide on the project, ports or image tag. Each run gets a random project id and its own free ports. Both runs build the shared `revamp-*:test` tag from the same commit, so they don't conflict.
5. **The refactor changes production** (a lost `restart: always`, a dropped secret, a changed command). Task 1 diffs the rendered `docker compose config` of dev, full, full+debug and prod before and after. It must be empty.

---

### Task 1: One shared definition of the data services, proven equal

**Files:**
- Create: `docker/compose/data-services.yml`
- Modify: `docker-compose.yml`, `docker-compose.full.yml`, `docker-compose.prod.yml`
- Test: `deploy/__tests__/deployment.spec.ts` (new `describe('Shared data services (REV-268)')`)

**Interfaces:** Produces the service names `mongo`, `mongo-init`, `redis`, `minio-volume`, `minio` and `minio-init` in `docker/compose/data-services.yml`. Each environment file uses `extends: { file: docker/compose/data-services.yml, service: <name> }`.

- [ ] **Step 1: Capture the "before" configs** from the rebased branch, before any edit, into the scratchpad:
  - `docker compose -f docker-compose.yml config --format json`
  - `docker compose --env-file <fixture> -f docker-compose.full.yml config --format json`, and the same with `-f docker-compose.debug.yml` added. The fixture env file is in the scratchpad and holds dummy values for every `${…:?}` the full file requires.
  - `ENV_FILE=.env.production.example docker compose -f docker-compose.prod.yml config --format json`
  - Pipe each through `node -e` to sort keys. Create empty secret files if config insists on them, then delete them afterwards.
- [ ] **Step 2: Write the failing tests:**
  - `docker/compose/data-services.yml` exists and defines the six services.
  - In each environment file, every one of those six services has `extends.file === 'docker/compose/data-services.yml'` and **no** `image:` key. The image is defined once, which REV-270's pinning relies on.
  - The shared file holds no relative path (no value that starts with `./`), no `container_name`, no `ports`, no `depends_on`, no `network_mode: service:` and no `secrets`.
  - Update existing assertions that read `image:` from an environment file (for example "pins the images", the MinIO digest checks under REV-244, "Image versions"). They should read the shared file instead, or the merged result. Keep the meaning of each check.
- [ ] **Step 3:** Run `npx vitest run deploy/__tests__/deployment.spec.ts`. Expected: the new cases fail.
- [ ] **Step 4:** Write `data-services.yml` per fact 4 and R1/R2 (with a header comment: what it is, that only `extends` reads it, the relative-path rule). Change the three files to extend it.
- [ ] **Step 5:** Render the "after" configs with the same commands and `diff` each against "before". **Expected: no difference.** If one appears, fix the files, not the diff. Then run the spec (expected: pass).
- [ ] **Step 6:** Commit `refactor(REV-268): one shared definition of the data services for dev, full and prod`.

### Task 2: `docker-compose.test.yml` and the smoke script

**Files:**
- Create: `docker-compose.test.yml`, `scripts/stack-smoke.mjs`
- Test: `deploy/__tests__/deployment.spec.ts` (new `describe('Test stack (docker-compose.test.yml, REV-268)')`), `scripts/__tests__/stack-smoke.spec.ts`

**Interfaces:**
- Consumes from the environment (set by Task 3): `REVAMP_TEST_SECRETS_DIR`, `STACK_API_PORT`, `STACK_DASHBOARD_PORT`, `IMAGE_TAG=test`, and every `${…:?}` the full file needs.
- `scripts/stack-smoke.mjs` exports `runSmoke({ fetch, seed, log, apiUrl, dashboardUrl, s3PublicUrl, email, password })`. It returns `void` and throws `Error('<step>: <reason>')` on the first failure. A main block wires the real `fetch`, the real seed (via `@revamp/db` and `@aws-sdk/client-s3`) and `process.exit(1)` on error.

`docker-compose.test.yml` (header comment: what it is, how to run it, that only `npm run stack:test` should start it):
- `name: revamp-test`. The script overrides it with `-p`.
- `api`, `workers`: `env_file: !reset []`. `environment` adds `REGISTRATION_MODE: open`, plus anything the env schemas (`apps/api/src/config/env.ts`, the workers' equivalent) require without a default. Find these by starting the stack.
- `dashboard`: no change (R4).
- Top-level `secrets`: `jwt_secret`, `mongodb_uri` and `s3_secret_key` get `file: ${REVAMP_TEST_SECRETS_DIR:?Run npm run stack:test}/<name>`.
- Top-level `volumes`: `mongo_data`, `mongo_config`, `redis_data` and `minio_data` get `driver_opts: { type: tmpfs, device: tmpfs }`.
- `smoke` service:
  - `image: revamp-workers:${IMAGE_TAG:-test}`, `profiles: [smoke]`, `restart: "no"`.
  - `networks: [frontend, backend]`; `secrets: [mongodb_uri, s3_secret_key]`.
  - `environment`: `NODE_ENV: test`, `MONGODB_URI_FILE`, `S3_ENDPOINT: http://minio:9000`, `S3_ACCESS_KEY: ${STACK_S3_ACCESS_KEY}`, `S3_SECRET_KEY_FILE`, `SMOKE_API_URL: http://api:4000/api/v1`, `SMOKE_DASHBOARD_URL: http://dashboard:8080/`.
  - `volumes: ["./scripts/stack-smoke.mjs:/app/scripts/stack-smoke.mjs:ro"]`, `entrypoint: ["node", "scripts/stack-smoke.mjs"]`.
  - `depends_on` api, workers and dashboard with `service_healthy`.
  - Limits `{ cpus: "0.5", memory: 256m }`; logging as the other services.

Smoke steps, in order (each logs `[smoke] ok <step>`):
1. `health`: `GET {api}/health` → 200.
2. `register`: `POST {api}/auth/register` with `smoke-<random>@example.test`, a random 24-char password and `organizationName: 'Smoke test studio'` → 201. Read the token the way `apps/dashboard/src/api` does.
3. `isolation`: `GET {api}/leads` with that token → 200 and zero leads. Run it after step 4 as well: a new studio must not see the seeded studio's leads.
4. `seed`: `assertLocalSeedTarget(uri, 'test')`; upload the demo pages; `mongoose.connect`; `seedDemoDataset(ds, { reset: false })`. At least one lead must be inserted (fresh tmpfs). Use the same S3 calls as `scripts/db-seed.ts uploadPages`; keep them in this file, about 15 lines.
5. `isolation` again for the smoke studio, still zero.
6. `login`: `POST {api}/auth/login` as `DEMO_OWNER_EMAIL` / `DEMO_OWNER_PASSWORD` → 200, then `GET {api}/leads` → as many leads as the demo organization has in `ds`.
7. `demo-page`: `GET http://minio:9000/revamp-demos/v/<first page slug>/index.html` → 200 and `text/html`. This proves the bucket policy from `minio-init`.
8. `dashboard`: `GET {dashboard}` → 200 with `<div id="root">` (or whatever `apps/dashboard/index.html` mounts).

- [ ] **Step 1: Write the failing tests:**
  - `stack-smoke.spec.ts` with a fake `fetch` and `seed`:
    - All steps pass → the log has the 8 step names in order.
    - `health` answers 503 → throws `/^health: /`.
    - `isolation` finds 1 lead → throws `/^isolation: /`.
    - `seed` inserting 0 leads → throws `/^seed: /` (**Review Focus 3**).
  - `deployment.spec.ts` (parse with `yaml`; `!reset` and `!override` need a custom-tag option on `parse`, for example `customTags` that map them to plain values):
    - api and workers have `env_file` reset (**Review Focus 1**).
    - `smoke` is in profile `smoke`, on the workers image, mounts the script read-only, and has no `ports`.
    - No service in the test file has `ports`.
    - The four volumes are tmpfs.
    - The three secrets point under `${REVAMP_TEST_SECRETS_DIR`.
    - The file text contains no `_API_KEY`.
- [ ] **Step 2:** Run both specs. Expected: they fail.
- [ ] **Step 3:** Write the two files.
- [ ] **Step 4:** Run both specs. Expected: they pass.
- [ ] **Step 5:** Commit `feat(REV-268): test-environment compose override and the smoke run`.

### Task 3: `npm run stack:test`

**Files:**
- Create: `scripts/lib/stack-test.mjs`, `scripts/stack-test.mjs`
- Modify: `scripts/lib/dev-stack.mjs` (`writeStackSecretFiles(root, env, dir = path.join(root, STACK_SECRETS_DIR))`: the optional target dir; existing callers unchanged), `package.json` (`"stack:test": "node scripts/stack-test.mjs"`)
- Test: `scripts/__tests__/stack-test.spec.ts`, `scripts/__tests__/dev-stack.spec.ts` (the new `dir` argument)

**Interfaces:**
```js
export const TEST_COMPOSE_FILES = ['docker-compose.full.yml', 'docker-compose.test.yml'];
export function testProjectName(random = () => crypto.randomBytes(3).toString('hex')) /* 'revamp-test-<6 hex>' */;
export async function freePort() /* : Promise<number> — listen on 127.0.0.1:0, read the port, close */;
/** The interpolation env for one run: MONGO_{ROOT,APP,READ,ADMIN}_PASSWORD, STACK_S3_ACCESS_KEY, STACK_S3_SECRET_KEY,
 *  JWT_SECRET (48 random bytes, base64url), MONGODB_URI (mongoUri('revamp_app', appPassword) pointed at mongo:27017 with
 *  directConnection, the same form stack:up writes), STACK_API_PORT, STACK_DASHBOARD_PORT, IMAGE_TAG=test,
 *  REVAMP_TEST_SECRETS_DIR=<dir>. Never a *_API_KEY. */
export function buildTestEnv({ dir, apiPort, dashboardPort }, random) /* : Record<string,string> */;
export function composeArgs(project, envFile) /* ['compose','-p',project,'--env-file',envFile,'-f',…TEST_COMPOSE_FILES] */;
/** up -d --build --wait → run --rm smoke → (on failure) logs --tail 200 → always down -v --remove-orphans; returns the exit code */
export function runStackTest({ root, project, envFile }, run) /* : number */;
```
- `scripts/stack-test.mjs`:
  1. `checkDocker()`.
  2. Create a temp dir with `fs.mkdtempSync(os.tmpdir()/revamp-stack-test-)` and mode 700.
  3. Pick the ports, `buildTestEnv`, write `test.env` (mode 600), and `writeStackSecretFiles(root, env, dir)`.
  4. `runStackTest`. On SIGINT/SIGTERM: `down -v --remove-orphans`, then exit 130.
  5. `finally`: `fs.rmSync(dir, { recursive: true, force: true })`.
  6. Exit with the code from `runStackTest`. Log the project name and how long the run took.
- Check how `stack-up.mjs` builds the MongoDB URI for the full stack, and use the same form, so the test stack exercises the real path.

- [ ] **Step 1: Write the failing tests** (fake `run` recording calls):
  - `testProjectName` matches `/^revamp-test-[0-9a-f]{6}$/`.
  - `buildTestEnv` has every key above, no key matching `/_API_KEY$/`, `IMAGE_TAG === 'test'`, and two different random passwords in two calls.
  - `composeArgs` passes `--env-file` and both files in order.
  - `runStackTest` happy path: calls `up … --wait`, then `run --rm smoke`, then `down -v --remove-orphans`; returns 0.
  - `up` fails → no `run`, calls `logs`, calls `down`; returns non-zero (**Review Focus 2**).
  - Smoke fails → calls `logs`, calls `down`; returns the smoke's code.
  - `freePort` returns a port that `isPortInUse` reports free after close.
  - `writeStackSecretFiles` with a `dir` writes there and not into `.stack-secrets`.
- [ ] **Step 2:** Run `npx vitest run scripts/__tests__/stack-test.spec.ts scripts/__tests__/dev-stack.spec.ts`. Expected: they fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the specs. Expected: they pass.
- [ ] **Step 5:** Commit `feat(REV-268): npm run stack:test builds, smoke-tests and removes the test stack`.

### Task 4: Run it for real, CI job, docs

**Files:**
- Modify: `.github/workflows/ci.yml`, `README.md` (Containers: "Compose files" bullet, a new "Environments: dev, test, prod" table, the scripts table, the CI/CD section), root `AGENTS.md` (§3.1 tree: `docker-compose.test.yml`, `docker/compose/`; §3.1.1: one bullet on `npm run stack:test`, which uses its own project and never touches `revamp-stack` or `revamp-mongo`)
- Test: `deploy/__tests__/ci-workflow.spec.ts`, `deploy/__tests__/container-docs.spec.ts`

- [ ] **Step 1: End to end, locally.** First check `docker ps` and leave any running `revamp-stack` alone. Then:
  - Run `npm run stack:test`. Expected: all 8 smoke steps `ok`, exit 0. Afterwards `docker ps -a`, `docker volume ls` and `docker network ls` show nothing named `revamp-test-*`, and the temp dir is gone.
  - Break it once on purpose: set `SMOKE_API_URL` to a wrong port in a scratch copy of the test file, or stop `api` from another terminal. Expected: exit 1, the step name printed, and still nothing left behind.
  - Press Ctrl+C during `up`. Expected: the cleanup runs.
  - **Review Focus 1:** with a dummy `ANTHROPIC_API_KEY=sk-dummy` in the worktree's root `.env`, `docker compose -p x --env-file <a test.env> -f docker-compose.full.yml -f docker-compose.test.yml config` must not contain `sk-dummy`. Remove the dummy afterwards.
  - Write down how long the run took.
- [ ] **Step 2: Write the failing CI and doc tests:**
  - `ci-workflow.spec.ts`: a job `stack-test` named `Stack test` runs on the same triggers as `gates` (no `if`). It has `timeout-minutes` ≤ 40, sets up Node 22, and runs `npm run stack:test`. `images.needs` contains both `gates` and `stack-test` (R5). The job has no `packages: write` and reads no secret.
  - `container-docs.spec.ts`:
    - The section no longer contains `There is no separate test file`.
    - It contains `docker-compose.test.yml`, `npm run stack:test` and `docker/compose/data-services.yml`.
    - It has a table whose header row contains `dev`, `test` and `prod`.
- [ ] **Step 3:** Run both specs. Expected: they fail.
- [ ] **Step 4:** Add the CI job and update `images.needs`. Write the README:
  - The Compose files bullet: the four files plus the shared one, and what each is for.
  - Environments table, with rows: file(s), project name, how to start it, published ports, volumes (named / tmpfs), secrets source, LLM keys (from `.env` / none / `.env.production`), limits, restart policy, logging, images (built / built `:test` / pulled from GHCR).
  - Why the data services are shared through `extends` and what stays per environment (R1).
  - `stack:test` in the scripts table, with the measured duration.
  - The `Stack test` job in CI/CD, and that it blocks the PR once it is a required check (R5).
- [ ] **Step 5:** Run `npx vitest run deploy/__tests__`. Expected: pass.
- [ ] **Step 6: All gates:** `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`. Also run `npm run stack:up` once to confirm the full stack still starts healthy after the refactor. Use a separate project and ports if another session's stack is up. Sign in to the dashboard in Chrome; no console errors.
- [ ] **Step 7:** Commit `ci(REV-268): run the test stack in CI; docs: dev, test and prod compared`.

## Acceptance criteria → where they are met

| AC | Task |
|---|---|
| `npm run stack:test` builds, starts, smoke-tests and removes the test stack on its own project, leaving `revamp-mongo` and dev data untouched | 2, 3, 4 step 1 |
| `docker compose -f docker-compose.full.yml -f docker-compose.test.yml config` is valid and a Vitest check parses it | 2 (parse), 4 step 1 (config) |
| README compares dev, test and prod; "no separate test file" gone | 4 |
| CI job runs the smoke test; failure blocks the PR | 4 (job, `images.needs`); required check after the merge (R5) |
| No real secret or LLM call in the test stack | 2 (`!reset`), 3 (`buildTestEnv`), 4 step 1 (config check) |
| Shared definitions in one base file the environments extend | 1 (with config-equivalence proof) |

## After the merge (main session, not the implementer)

- Watch the first `Stack test` run on `main` and the `Deploy` job, and check production `/api/v1/health`. The prod compose file changed shape (Task 1), even though its rendered config did not.
- With the user's OK, add `Stack test` to the required status checks of `main` (`gh api -X PATCH repos/yurykurouski/Revamp-dev/branches/main/protection/required_status_checks` with `Gates` and `Stack test`).

## Out of scope

The hardening of these services (REV-270: grace periods, `cap_drop`, patch-pinned tags; Task 1 makes the pin a one-place change), Loki and cAdvisor (REV-269), image scanning (REV-267), the criterion table (REV-264).
