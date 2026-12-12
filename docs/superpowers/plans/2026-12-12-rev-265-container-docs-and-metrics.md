# REV-265 Per-container description and measured metrics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The README describes every container's key environment variables and healthcheck, and holds a dated, reproducible metrics table (per-image cold and warm build time, sizes before and after REV-217, cold start, idle and under-audit usage), produced by a new `npm run stack:metrics`.

**Architecture:** A plain-Node script (no dependencies, like `stack:test`) in two files: `scripts/lib/stack-metrics.mjs` (parsing, summarizing, formatting, the build-measurement orchestration with an injected runner) and `scripts/stack-metrics.mjs` (wires it to docker, git and the file system). Builds run in `git archive` copies of `HEAD` and of the commit before REV-217, each image on a fresh buildx builder of its own. Runtime figures come from the throw-away test stack (`docker-compose.full.yml` + `docker-compose.test.yml`, a random `revamp-metrics-<hex>` project), with `docker stats` sampled idle and during one real audit. The script prints a Markdown report; the README copies its tables.

**Tech Stack:** Node 22 ESM (`.mjs`), Docker Compose v2 / buildx, Vitest.

**Spec:** Linear REV-265 (below, verbatim where it pins values).

> Expected: the container table gains columns for the key environment variables and the healthcheck (command, interval, start period) of each container. A "Metrics" subsection with a table: build time per image (cold cache and warm cache), size before and after optimization per image (the "before" built from the commit before REV-217), cold start of the whole stack from empty volumes, and memory/CPU at runtime idle and during one audit (`docker stats`). Each figure has the date, machine and the command that produced it. A script (`npm run stack:metrics`) repeats the measurement.
>
> AC: every container in `docker-compose.full.yml` and `docker-compose.prod.yml` has its env variables and healthcheck in the README · build time cold and warm, per image, measured and in the README · size before and after for api, workers and dashboard · cold start time and runtime usage idle and under an audit · the measuring script exists, is documented, and a test checks its output parsing · `container-docs.spec.ts` checks that each service of the compose file has a row with a healthcheck cell.

## Facts established while planning (12 Dec 2026)

1. **"Before" commit:** the first REV-217 commit is `983c3b2`; its parent is `ece9e8f` (merge of #131, 22 Nov 2026). At `ece9e8f` the three Dockerfiles exist (`apps/{api,workers,dashboard}/Dockerfile`, build context the repo root, `COPY package*.json` …), there is no `.dockerignore` and no `docker-compose.full.yml`. So "before" builds use `docker buildx build -f apps/<app>/Dockerfile .` directly, not compose.
2. **Sizes:** `docker image inspect -f '{{.Size}}'` gives bytes equal to what `docker images` shows (checked: `revamp-api:test` 216043567 = "216MB"). Today's local images differ from the README: dashboard 84.6 MB (README 59.8 MB), workers 1.02 GB (README 979 MB). The new measurement replaces the figures in the image table, the `**Images (REV-217)**` paragraph and the sizes note; the REV-266 "Measured" table under Layer caching stays as dated history.
3. **Isolated builders work with compose:** REV-266 measured with `BUILDX_BUILDER=<own builder> docker compose … build` and its own `IMAGE_TAG`; the user's default builder cache is never pruned or used.
4. **The test override needs no `.env`:** `docker-compose.test.yml` resets `env_file` (CI runs `stack:test` from a fresh checkout). `buildTestEnv`, `composeArgs`, `freePorts` (`scripts/lib/stack-test.mjs`) and `writeStackSecretFiles` (`scripts/lib/dev-stack.mjs`) build a run's env file and secret files. Its volumes are tmpfs, so "empty volumes" here means empty tmpfs volumes: the README says so.
5. **One audit in the test stack:** no model key reaches the test stack, so no paid call is possible. The audit (`measureSite`, `apps/workers/src/services/site-audit.ts`) runs Chromium first (`browserService.captureFullAudit`: page load, screenshots, axe, web vitals), compresses screenshots with sharp, uploads them, then asks the design critique, which has no model. The lead ends `AUDITED` (fallback critique, not scored) or `AUDIT_FAILED`; an `AUDITED` lead chains to generation, which fails at the copy step without a key. Either way the Chromium part, the heavy one, runs in full. The script records the final status and the README states what ran.
6. **Adding a lead:** `POST /api/v1/leads` (`requireAuth`, `requireWriter`) with `CreateLeadSchema` (`businessName` 2–100 chars, `originalUrl` URL). A studio from `POST /api/v1/auth/register` (`{ email, password, organizationName }` → `data.token`; open in the test override) is its owner. Read the response shape and the lead's status route from `apps/api/src/routes/lead.routes.ts` and its controller before writing the client code.
7. **`docker stats --no-stream --format '{{json .}}'`** prints one JSON object per container: `Name` (`<project>-<service>-<n>`), `CPUPerc` (`"59.88%"`), `MemUsage` (`"159.1MiB / 7.651GiB"`, binary units; the limit side is the container limit when one is set).
8. **Healthchecks live in three places:** the app Dockerfiles (`HEALTHCHECK` in `apps/api` 15s/start 20s, `apps/workers` 30s/start 90s, `apps/dashboard` 15s/no start period), `docker/compose/data-services.yml` (the `test` of redis and minio) and the compose files (intervals, start periods, overrides: prod api start 40s, prod mongo start 30s, prod redis 10s with `REDISCLI_AUTH`, …). Full-stack services: mongo, mongo-init, redis, minio-volume, minio, minio-init, base-alpine, base-bookworm, api, workers, dashboard, prometheus, docker-socket-proxy, cadvisor, loki, alloy, grafana. Production: mongo, mongo-init, redis, minio-volume, minio, minio-init, api, workers, dashboard, nginx, certbot. `base-alpine` and `base-bookworm` are build-only (`scale: 0`) and never run a container.
9. Machine for the figures: Apple M1 Pro, 16 GB; Docker Desktop 29.7.2 (8 CPUs, 7.65 GiB given to Docker), Compose v5.4.0. The script reads these itself; do not hardcode them.

## Global Constraints

- The script never touches `revamp-stack`, `revamp-mongo`, the dev data, the `:local`/`:test`/`:rev*` images or the user's default builder: project `revamp-metrics-<6 hex>`, images `revamp-<app>:metrics` and `revamp-metrics-before-<app>:ece9e8f`, builders `revamp-metrics-<6 hex>-<image>`. Never `docker builder prune -a`, never `docker image rm -f`, never `docker system prune`.
- It always cleans up, also on failure and on Ctrl+C/SIGTERM (the pattern of `scripts/stack-test.mjs`): `compose down -v --remove-orphans`, every builder it created (`docker buildx rm`), its temp directories, and its images (`docker image rm` without `-f`) unless `--keep-images`.
- No model or email-provider key reaches the measured stack (the test override's `env_file: !reset []`); the script never reads the root `.env`.
- Plain Node, no dependencies; logic in `scripts/lib/`, tested with a fake runner, like `stack-test`.
- A failed step (build, `up --wait`, audit timeout, a network error from Docker Hub) makes the run exit non-zero and names the step; it never prints a figure for a step that failed.
- Units: image sizes in decimal MB/GB as `docker images` shows them; memory in MiB as `docker stats` shows it; times in seconds.
- Gates of AGENTS.md §4 (audit, build:packages, typecheck, lint, test, build) all green.

## Review Focus

1. **A run interrupted half-way** (Ctrl+C during a cold build or during the audit) leaves no builder, project, volume or `:metrics` image behind → test: the build orchestration removes the builder when the build fails; manual check in Task 3.
2. **A build that fails** (Docker Hub 504, an old `npm ci` that no longer resolves) is reported as failed with the image named, never as a number → test in Task 1.
3. **`docker stats` lines of other containers** (the user's `revamp-mongo`, another session's stack) never enter the figures → test: `parseStatsLine` returns `null` for a name outside the project.
4. **A `MemUsage` in kB, B, GiB or GB**, and `CPUPerc` above 100 % (several cores) parse correctly → tests in Task 1.
5. **A compose change without a README change** (a new service, a changed interval or start period) fails `container-docs.spec.ts` → tests in Task 2.

---

### Task 1: Measurement library and its tests

**Files:**
- Create: `scripts/lib/stack-metrics.mjs`
- Test: `scripts/__tests__/stack-metrics.spec.ts`

**Interfaces:**
- Consumes: nothing from other tasks.
- Produces (all exported from `scripts/lib/stack-metrics.mjs`):
  - `BEFORE_COMMIT = 'ece9e8f'`
  - `APP_IMAGES = [{ image: 'revamp-api', service: 'api', flavor: 'alpine', warmFile: 'apps/api/src/index.ts' }, { image: 'revamp-workers', service: 'workers', flavor: 'bookworm', warmFile: 'apps/workers/src/index.ts' }, { image: 'revamp-dashboard', service: 'dashboard', flavor: 'alpine', warmFile: 'apps/dashboard/src/main.tsx' }]`
  - `parseByteSize(text: string): number` — bytes; accepts `B`, `kB`/`KB`, `MB`, `GB`, `KiB`, `MiB`, `GiB`, decimals; throws `Error` on anything else.
  - `parseStatsLine(line: string, project: string): { service: string, memBytes: number, limitBytes: number, cpuPercent: number } | null` — `null` when `Name` does not start with `${project}-`; service is the name without the project prefix and the `-<n>` suffix.
  - `summarizeSamples(samples: Array<Array<{service, memBytes, limitBytes, cpuPercent}>>): Record<string, { meanMemBytes, maxMemBytes, meanCpu, maxCpu, limitBytes }>` — a service missing from a sample is left out of that sample's mean, not counted as 0.
  - `formatSize(bytes: number): string` — decimal: `>= 1e9` → two decimals `"3.27 GB"`; `>= 1e8` → integer `"216 MB"`; else one decimal `"59.8 MB"`.
  - `formatMiB(bytes: number): string` — integer `"125 MiB"`.
  - `formatSeconds(ms: number): string` — `< 60000` → one decimal `"19.5 s"`, else integer `"187 s"`.
  - `measureBuilds({ images, root, beforeRoot, project, envFile, now }, run): Promise<BuildResult[]>` where `run(cmd, args, { cwd, env? }) → Promise<{ status, stdout }>` and `BuildResult = { image, coldMs?, warmMs?, coldBeforeMs?, sizeBytes?, sizeBeforeBytes?, error? }`. `beforeRoot` null skips the before builds.
  - `renderReport({ date, machine, command, commit, builds, coldStartMs, idle, audit }): string` — Markdown (see Step 3).

- [ ] **Step 1: Write the failing tests** in `scripts/__tests__/stack-metrics.spec.ts` (import from `../lib/stack-metrics.mjs`, like `stack-test.spec.ts`):

```ts
it('parses docker sizes in decimal and binary units', () => {
  expect(parseByteSize('159.1MiB')).toBe(Math.round(159.1 * 1024 ** 2));
  expect(parseByteSize('7.651GiB')).toBe(Math.round(7.651 * 1024 ** 3));
  expect(parseByteSize('1.02GB')).toBe(1.02e9);
  expect(parseByteSize('512kB')).toBe(512e3);
  expect(parseByteSize('0B')).toBe(0);
  expect(() => parseByteSize('n/a')).toThrow();
});

it('reads one docker stats line of the project and ignores other containers', () => {
  const line = JSON.stringify({ Name: 'revamp-metrics-ab12cd-workers-1', CPUPerc: '143.20%', MemUsage: '1.2GiB / 2GiB' });
  expect(parseStatsLine(line, 'revamp-metrics-ab12cd')).toEqual({ service: 'workers', memBytes: Math.round(1.2 * 1024 ** 3), limitBytes: 2 * 1024 ** 3, cpuPercent: 143.2 });
  expect(parseStatsLine(JSON.stringify({ Name: 'revamp-mongo', CPUPerc: '1%', MemUsage: '1MiB / 2GiB' }), 'revamp-metrics-ab12cd')).toBeNull();
  expect(parseStatsLine(JSON.stringify({ Name: 'revamp-metrics-ab12cd-docker-socket-proxy-1', CPUPerc: '0.00%', MemUsage: '22MiB / 64MiB' }), 'revamp-metrics-ab12cd')?.service).toBe('docker-socket-proxy');
});

it('summarizes samples per service: mean and max, a missing sample is not a zero', () => { /* two samples, api in both (100 MiB, 300 MiB → mean 200, max 300), workers only in the second */ });

it('formats sizes, MiB and seconds the way the README writes them', () => {
  expect(formatSize(3.27e9)).toBe('3.27 GB'); expect(formatSize(216043567)).toBe('216 MB'); expect(formatSize(59.8e6)).toBe('59.8 MB');
  expect(formatMiB(125.4 * 1024 ** 2)).toBe('125 MiB');
  expect(formatSeconds(19_480)).toBe('19.5 s'); expect(formatSeconds(187_300)).toBe('187 s');
});

it('builds each image cold on a fresh builder, then warm after a one-line change, and removes the builder', async () => { /* fake run records calls; expect for revamp-api: `docker buildx create --name revamp-metrics-<..>-revamp-api --driver docker-container`, then a compose build of `api` with env BUILDX_BUILDER set to that name, then the warmFile appended, a second build, `docker image inspect -f {{.Size}} revamp-api:metrics`, and `docker buildx rm <name>` last */ });

it('builds the before image from the old Dockerfile with plain buildx in the before tree', async () => { /* expect `docker buildx build --builder <name> --load -f apps/api/Dockerfile -t revamp-metrics-before-api:ece9e8f .` with cwd beforeRoot */ });

it('reports a failed build with its image and no figure, and still removes the builder', async () => { /* run returns status 1 for the cold build of revamp-workers → result has error, no coldMs, and `buildx rm` was called */ });

it('renders the report with date, machine, command and every table row', () => { /* contains the date, machine and `npm run stack:metrics` lines; rows `revamp-api`, `revamp-workers`, `revamp-dashboard`; "Cold start"; a row per service in the runtime table; a total row; the audit url, duration and final status; a failed build shows "failed" */ });
```

- [ ] **Step 2: Run** `npx vitest run scripts/__tests__/stack-metrics.spec.ts` — expected FAIL (module not found).

- [ ] **Step 3: Implement `scripts/lib/stack-metrics.mjs`.**
  - `measureBuilds`: per app image, sequentially: builder `${project}-${image}` created with `docker buildx create --name <b> --driver docker-container`; cold = time `docker compose -p <project> --env-file <envFile> -f docker-compose.full.yml -f docker-compose.test.yml build <service>` in `root` with `env: { ...process.env, BUILDX_BUILDER: b, IMAGE_TAG: 'metrics' }` (it builds the image's base flavor too: cold includes the base, as on a fresh machine); append `\n// stack:metrics warm build ${now()}\n` to `<root>/<warmFile>`; warm = the same build again; size from `docker image inspect -f '{{.Size}}' <image>:metrics`. Before (when `beforeRoot`): on the same fresh-builder pattern (its own builder, created and removed), time `docker buildx build --builder <b> --load -f apps/<service>/Dockerfile -t revamp-metrics-before-<service>:ece9e8f .` in `beforeRoot`, then its size. `docker buildx rm <b>` in a `finally` per builder. A non-zero status sets `error: '<step> failed (exit <n>)'` on that image and skips its remaining steps; other images still run. Time with an injected `now` (default `Date.now`) so tests are deterministic.
  - `renderReport` writes, in this order:
    1. `Measured <D Mon YYYY> on <machine>. Command: \`<command>\` at commit \`<12 chars>\`; "before" is \`ece9e8f\`, the commit before REV-217.` — `machine` is one string the CLI builds (CPU model, RAM, OS; Docker version, CPUs and memory given to Docker, Compose version).
    2. Build table: `| Image | Size before | Size after | Cold build before | Cold build | Warm build |`, one row per app image; a missing figure is `failed` (with the error underneath the table) or `not measured` (`--no-before`).
    3. `Cold start from empty volumes (images built, \`up -d --wait\` until every service is healthy): <s>.`
    4. Runtime table: `| Container | Idle memory | Idle CPU | Memory during the audit (peak) | CPU during the audit (peak) | Limit |`, one row per service sorted by name, then `| **Total** |` with summed memory (mean idle, sum of peaks during the audit).
    5. `Audit: <url>, <s> from adding the lead until it left AUDITING, final status <STATUS>.`

- [ ] **Step 4: Run** the spec — expected PASS.

- [ ] **Step 5: Commit** `feat(REV-265): stack metrics library: docker stats and size parsing, per-image build timing, report`.

### Task 2: `npm run stack:metrics` and the README guard tests

**Files:**
- Create: `scripts/stack-metrics.mjs`
- Modify: `package.json` (script `"stack:metrics": "node scripts/stack-metrics.mjs"`, next to `stack:test`)
- Modify: `deploy/__tests__/container-docs.spec.ts` (new `describe('README › Container details and metrics (REV-265)')`)

**Interfaces:**
- Consumes: Task 1 exports; `buildTestEnv`, `composeArgs`, `freePorts` (`scripts/lib/stack-test.mjs`); `checkDocker`, `log`, `fail`, `writeStackSecretFiles` (`scripts/lib/dev-stack.mjs`); `baseHash`, `resolveImageIds` (`scripts/lib/docker-images.mjs`).
- Produces: the CLI; flags `--no-before` (skip the before builds), `--no-builds` (runtime only: builds the images untimed with the default builder, IMAGE_TAG `metrics`), `--audit-url <url>` (default `https://www.w3.org/`), `--keep-images`.

- [ ] **Step 1: Write the failing README tests** (they fail until Task 3 writes the README):
  - Every service of `docker-compose.full.yml` and `docker-compose.prod.yml` (top-level keys under `services:`, parsed with `/^  ([a-z][a-z0-9-]*):$/gm` inside the `services:` block), except `base-alpine` and `base-bookworm` (build-only, `scale: 0`; assert they still have `scale: 0` so the exception stays true), has a row in the table whose header contains `| Key environment |` and `| Healthcheck`: a row whose first cell contains `` `<service>` `` and whose healthcheck cell is not empty.
  - For each such service and file: the interval and start period in effect (the compose block's `interval:` / `start_period:`, else the `HEALTHCHECK --interval=` / `--start-period=` of `apps/<service>/Dockerfile` for api, workers and dashboard) appear in that row's healthcheck cell as written (`15s`, `40s`, `15m`, …). A service with no healthcheck anywhere (the one-shots) has a cell that contains `one-shot`.
  - The `api` and `workers` rows' environment cells contain `JWT_SECRET_FILE` and `MONGODB_URI_FILE`.
  - The Containers section has `#### Metrics (REV-265)` with `npm run stack:metrics`, a row for each of `revamp-api`, `revamp-workers`, `revamp-dashboard` holding at least four figures (`/\d+(\.\d+)? (s|MB|GB)/`), the text `Cold start from empty volumes`, a `**Total**` row, `Audit:`, and a date `/Measured \d{1,2} \w{3} 2026/`.
  - The README no longer contains `has not been measured`.
  - `package.json` `scripts['stack:metrics']` is `node scripts/stack-metrics.mjs`, and the Scripts table has a row `` | `npm run stack:metrics` | ``.
  - Update the existing REV-266 test `quotes the outdated 22 Nov image sizes only as old figures` only as far as the new sizes require (the `**Images (REV-217)**` line carries the new after-figures); keep its intent.

- [ ] **Step 2: Run** `npx vitest run deploy/__tests__/container-docs.spec.ts` — expected FAIL on the new tests only.

- [ ] **Step 3: Implement `scripts/stack-metrics.mjs`** on the skeleton of `scripts/stack-test.mjs` (same `run` with signal forwarding, same `try/finally` cleanup):
  1. `checkDocker()`; project `revamp-metrics-<6 hex>`; a 700 temp dir; `git archive HEAD | tar -x -C <dir>/after` and, unless `--no-before`, `git archive ece9e8f | tar -x -C <dir>/before` (uncommitted changes are not measured: say so in the log line that names the commit).
  2. Env file and secret files: `buildTestEnv({ dir, apiPort, dashboardPort, baseHash })` from `freePorts(2)`, with `IMAGE_TAG: 'metrics'` overriding the `test` value, `baseHash(<after dir>, resolveImageIds())`, `writeStackSecretFiles(<after dir>, env, dir)`.
  3. Builds: `measureBuilds` unless `--no-builds` (then one untimed `compose build api workers dashboard`).
  4. Cold start: time `compose up -d --wait --no-build` in the after tree.
  5. Idle: wait 30 s, then 10 samples of `docker stats --no-stream --format '{{json .}}'` → `parseStatsLine` → `summarizeSamples`.
  6. Audit: register a studio on `http://127.0.0.1:<apiPort>/api/v1` (random email and password, like the smoke run), add a lead `{ businessName: 'Metrics audit', originalUrl: <audit url> }`, then sample `docker stats` and poll the lead's status in turn until it is neither `QUEUED` nor `AUDITING` (or 300 s: then the step fails). Duration and final status go to the report.
  7. Print `renderReport(...)`; exit 0 only if every step succeeded. `finally`: `compose down -v --remove-orphans`, `docker image rm` of `revamp-{api,workers,dashboard}:metrics` and the before images (without `-f`; a failure is logged, not fatal) unless `--keep-images`, the temp dir. `measureBuilds` removes its own builders.
  - Header comment like `scripts/stack-test.mjs`: what it measures, what it never touches, how long it takes.

- [ ] **Step 4: Run** `npx vitest run scripts/__tests__/stack-metrics.spec.ts` (still PASS) and `node --check scripts/stack-metrics.mjs`.

- [ ] **Step 5: Commit** `feat(REV-265): npm run stack:metrics and README guard tests for container details and metrics`.

### Task 3: Measure, and write the README

**Files:**
- Modify: `README.md` (Scripts table; `**Images (REV-217)**` paragraph; `### Images` sizes; `### Containers (full stack and production)` table; new `#### Metrics (REV-265)`; `### Resource requirements`)

- [ ] **Step 1: Run the measurement** in the worktree, with the main checkout's Docker otherwise idle (no other build running; note the load average in your report): `npm run stack:metrics 2>&1 | tee <scratch>/metrics-run.log`. Expected exit 0. Expect 25–40 minutes (five fresh-builder builds plus three old ones). A Docker Hub 5xx or rate limit is a failed run: rerun, never paste partial figures. Then check nothing is left: `docker ps -a --filter name=revamp-metrics`, `docker volume ls --filter name=revamp-metrics`, `docker buildx ls | grep revamp-metrics`, `docker images | grep -E 'revamp-metrics|:metrics'` all empty. Interrupt one separate run with Ctrl+C during a build and once during the audit and check the same four commands are empty afterwards (`--no-before` is enough for these).

- [ ] **Step 2: Containers table.** Add two columns after Volumes: `Key environment` and `Healthcheck (command; interval / start period)`. One row per container: split `nginx`, `certbot`; add `mongo-init`, `minio-volume`, `minio-init` (healthcheck cell: `none, one-shot: dependants wait for exit 0 (\`service_completed_successfully\`)`). Where full and prod differ, write both: `full 10s / 20s, prod 10s / 30s`. Environment: the variables the compose file sets for that container (for the apps: `NODE_ENV`, `LOG_FORMAT`, `PORT` or `METRICS_PORT`, `REDIS_HOST`, `S3_ENDPOINT`, `JWT_SECRET_FILE`, `MONGODB_URI_FILE`, `S3_SECRET_KEY_FILE`, `WORKERS_SHUTDOWN_TIMEOUT_MS` for the workers, "the rest from `.env` / `.env.production`, see [Environment variables](#environment-variables)"; for the data and monitoring services their own keys, Grafana's `GF_*` as "`GF_SECURITY_ADMIN_PASSWORD__FILE` and six `GF_*` switches"). No secret value appears. Replace the "Healthchecks: …" paragraph under the restrictions table with one sentence pointing to the new column.

- [ ] **Step 3: `#### Metrics (REV-265)`** at the end of `### Containers (full stack and production)` (before `#### Runtime restrictions and shutdown`): the report's tables and lines from Step 1, plus three sentences: cold means an empty builder cache and includes the base flavor and the pull of the Node images; warm means one comment line added to the app's entry file; the audit ran without a model key, so Chromium, sharp and the uploads ran in full and the critique did not (Fact 5). Say the volumes were empty tmpfs volumes of the test override.

- [ ] **Step 4: Update the old figures** from the same run: the image table's Size column and the sizes note under it (new date; keep "before REV-217 the workers image was 3.27 GB" only if the new before figure agrees, otherwise replace it), the `**Images (REV-217)**` paragraph, and `### Resource requirements` (idle figure, the audit load instead of "has not been measured", the cold start time). Leave the REV-266 build table under Layer caching as is (it is dated).

- [ ] **Step 5: Scripts table row** after `stack:test`: what `stack:metrics` measures, that it never touches `revamp-stack`, `revamp-mongo` or the default builder, the flags, and how long it took.

- [ ] **Step 6: Run** `npx vitest run deploy/__tests__/container-docs.spec.ts scripts/__tests__/stack-metrics.spec.ts` — expected PASS. Then the full gates (AGENTS.md §4). Commit `docs(REV-265): per-container environment and healthchecks, measured build, size, start and runtime metrics`.

## Report back

Commits; the full report the script printed; durations of the run; the cleanup checks of Step 1 (both interrupt cases); the gates; any figure that disagrees with the README's old ones by more than 20 % and why; every deviation from this plan.
