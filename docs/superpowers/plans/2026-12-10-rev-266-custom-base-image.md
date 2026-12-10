# REV-266: Custom shared base image and a build pipeline that cleans up old images

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task (one `implementer` agent runs the whole plan, root `AGENTS.md` §4). Steps use checkbox (`- [ ]`) syntax for tracking.

Planner: Opus. Implementer: Sonnet (`implementer` agent). Date: 2026-12-10. Branch: `ymorpheus/rev-266-custom-base-image-and-image-cleanup` (worktree `../Revamp-dev-rev266`).

**Goal:** The API, workers and dashboard build `FROM` one versioned, content-hashed base image that already holds the installed dependencies and the built shared packages. A script builds the base only when its inputs change, builds the apps and removes superseded images. CI reuses the base from GHCR and keeps only the last N image versions there.

**Architecture:** `docker/base/Dockerfile` installs the whole workspace (`npm ci`) and builds `shared-types`, `validation` and `db`. It is built in two flavors, one per C library (Alpine/musl and Debian/glibc), because `sharp` and `msgpackr-extract` ship native builds per libc. The app Dockerfiles take the base as the BuildKit named context `base`. In `docker-compose.full.yml` the context is `service:base-<variant>`, so plain `docker compose up --build` still builds everything from a fresh clone. In `docker-compose.prod.yml` it is `docker-image://${REVAMP_BASE_<VARIANT>}`, so the server, which only pulls, never sees a base service. Each app prunes to its own production dependencies in a stage that does not depend on app source.

**Tech Stack:** Dockerfile syntax 1 (BuildKit named contexts), Docker Compose v2 (`additional_contexts`, `scale: 0`), plain Node ESM script with no dependencies (`scripts/lib/docker-images.mjs`, the same pattern as `dev-stack.mjs`), Vitest, GitHub Actions (`actions/delete-package-versions@v5`).

**Spec:** Linear [REV-266](https://linear.app/revamp-proect/issue/REV-266/containers-maximum-level-custom-shared-base-image-and-a-build-pipeline) and the criterion PDF "Containerization – Diploma Project Knowledge Base" (maximum level, Advanced Optimization: custom base image, conditional caching, build pipeline with clean-up, layer caching documented).

## Global Constraints

- Image size limits from the criterion: backend images < 1 GB, frontend < 500 MB; REV-266 AC: sizes must **not grow** compared with `main` (measure both, §Task 6).
- No `latest` tag anywhere (`deployment.spec.ts` "Image versions"); the base tags are `<variant>-<hash12>` and `<variant>-local`.
- `deploy/deploy.sh` pulls and never builds. `docker-compose.prod.yml` must not gain a service that has only a `build:` (a bare `docker compose pull` fails on it, and `up -d` would build it on the server; both were checked on 2026-12-10).
- No secret in any image or workflow; the only new credential is the existing `github.token` with `packages: write`.
- Shared `revamp-mongo` and the dev data are not touched. Image measurements use their own tag (`IMAGE_TAG=measure-*`) and their own buildx builder, never `docker builder prune -a` on the user's default builder.
- Scripts used before `npm install` stay plain Node; this one runs after install, but follows the same plain `.mjs` style and is imported in tests with `// @ts-expect-error plain .mjs helper`.
- Gates (pipeline §4.3 step 3): `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`; plus `npm run stack:up` from a clean state.

## Facts established while planning (2026-12-10, `main` at 114ce8a)

1. **Two libcs.** The API and dashboard builders are `node:22-alpine`; the workers builder and runner are `node:22-bookworm-slim` (Playwright needs glibc). `sharp` (workers) and `msgpackr-extract` (bullmq, optional) install per-platform binaries, so one `node_modules` cannot serve both. Hence two base flavors: `alpine` (`node:22-alpine`, used by api and dashboard) and `bookworm` (`node:22-bookworm-slim`, used by workers). Today three `npm ci` runs happen per cold build; after this ticket there are two, and none when the base hash is unchanged.
2. **Prune to one workspace works.** In a copy of the manifests, `npm ci` of the whole workspace (339 MB) followed by `rm -rf apps/dashboard apps/workers && npm prune --omit=dev` left 62 MB with `express`, `mongoose` and `@revamp/{api,db,shared-types,validation}`, and no `react`, `playwright`, `sharp` or `vitest`.
3. **Compose `service:` context.** With `base: { build: …, image: …, scale: 0 }` and `app.build.additional_contexts.base: service:base`, `docker compose build app` builds the base first, rebuilds it when its inputs change, and never starts it; `up -d --wait` and `build --pull` work. A profile on the base service breaks the reference ("unknown service").
4. **Compose `docker-image://` context** resolves a local image (Docker Desktop, docker driver) and a registry image.
5. **Prod compose must not hold the base services**: `docker compose pull` (what `deploy.sh` runs) fails on a build-only service, and `up -d` without `--build` builds it.
6. `docker compose build` accepts `--provenance`; CI passes `--provenance=false`, so each pushed tag is one manifest = one GHCR package version, and version-count retention cannot delete a child manifest of a kept image.
7. Server-side clean-up already exists (`deploy.sh` §6 keeps the current and previous release). What is missing is local clean-up of superseded base and app images, and GHCR retention.

## Rulings (implementer: follow them; the final report repeats them)

- **R1. The dashboard builder uses the alpine base too.** The AC says "the dashboard keeps its own stages". It keeps its own *runner* (nginx-unprivileged), but its Node builder `FROM base` saves one `npm ci` and needs nothing the base lacks. If wrong: revert one `FROM` line.
- **R2. Two base flavors, one Dockerfile** (`ARG NODE_IMAGE`). Documented as "one install per libc instead of one per app".
- **R3. The base hash includes the resolved digest of the Node images** when the registry can be reached (`docker buildx imagetools inspect`), else the image name with a warning. Without this, a cached base would never pick up Node/OS patch releases. If wrong: the base rebuilds a little more often.
- **R4. `docker:prune` keeps its name** (README, the REV-264 table and the existing test refer to it) but now runs the new clean-up. `docker:base` and `docker:build` are added.
- **R5. GHCR retention is its own job** (`Image retention`, after `images`, `continue-on-error: true`, not a dependency of `deploy`), keeping 10 versions per app package and 4 of `revamp-node-base`. A failed clean-up never blocks a deploy.

## Review Focus

1. **The base hash misses an input the base Dockerfile copies.** Then CI reuses a stale base and ships old shared-package code. A test parses every `COPY` source of `docker/base/Dockerfile` and asserts that `baseInputFiles` covers it (Task 1).
2. **A new workspace is added later** (`apps/foo`, `packages/bar`) and the base Dockerfile does not copy its `package.json`, so `npm ci` installs a different tree. A test asserts that every `apps/*` and `packages/*` directory with a `package.json` has a `COPY` line in the base Dockerfile (Task 2).
3. **Clean-up removes an image a container still uses**, or one outside this project. A unit test covers in-use by ref and by ID, two tags on one ID, and an unrelated repository that is never touched (Task 1).
4. **Fresh clone without the scripts.** `docker compose -f docker-compose.full.yml up -d --build` with `REVAMP_BASE_HASH` unset must build with `-local` tags. Checked end to end in Task 6 step 4.
5. **The prod compose file gains a base service, or loses its default.** A test asserts that `docker-compose.prod.yml` has no service built from `docker/base` and that both `additional_contexts` use `docker-image://${REVAMP_BASE_*:-revamp-node-base:<variant>-local}` (Task 3).

---

### Task 1: `scripts/lib/docker-images.mjs`: base inputs, hash, refs and clean-up selection

**Files:**
- Create: `scripts/lib/docker-images.mjs`
- Test: `scripts/__tests__/docker-images.spec.ts`

**Interfaces (Produces, used by Tasks 2–5):**
```js
export const BASE_REPOSITORY = 'revamp-node-base';
export const BASE_VARIANTS = { alpine: 'node:22-alpine', bookworm: 'node:22-bookworm-slim' };
export const BASE_ENV = { alpine: 'REVAMP_BASE_ALPINE', bookworm: 'REVAMP_BASE_BOOKWORM' };
export const DEFAULT_REGISTRY = 'ghcr.io/yurykurouski';
export const PROJECT_REPOSITORIES = ['revamp-node-base', 'revamp-api', 'revamp-workers', 'revamp-dashboard'];
export const BASE_DOCKERFILE = 'docker/base/Dockerfile';
/** Sorted posix paths relative to root: package.json, package-lock.json, tsconfig.base.json, apps/<each>/package.json,
 *  every file under packages/ and docker/base/, minus node_modules, dist, coverage, *.tsbuildinfo, __tests__,
 *  *.spec.ts, *.test.ts, *.md (the .dockerignore patterns that apply there). */
export function baseInputFiles(root) /* : string[] */;
/** sha256 over each path + NUL + file bytes, then each `variant=imageId` line; first 12 hex chars */
export function baseHash(root, imageIds /* : Record<'alpine'|'bookworm', string> */) /* : string */;
export function baseRef(variant, hash, registry /* ?: string */) /* `${registry}/revamp-node-base:${variant}-${hash}` or without registry */;
/** Parses `docker image ls --format '{{json .}}'` output (one JSON object per line: Repository, Tag, ID, CreatedAt) */
export function parseImageRows(text) /* : { repository, tag, id, createdAt: Date }[] */;
/** Refs (`repo:tag`) to remove. Per repository and tag family (the tag text before the first '-', '' when none):
 *  keep the two newest distinct image IDs, every tag of a kept ID, and anything whose ref or ID (full or 12-char
 *  prefix) is in `inUse`. Rows with tag '<none>' and repositories outside `repositories` are never returned. */
export function selectImagesToRemove(rows, inUse /* : string[] */, repositories = PROJECT_REPOSITORIES) /* : string[] */;
```

- [ ] **Step 1: Write the failing tests** in `scripts/__tests__/docker-images.spec.ts` (temp dir fixtures via `fs.mkdtempSync(os.tmpdir())`, as `dev-stack.spec.ts` does):
  - `baseInputFiles` lists `package-lock.json`, `apps/api/package.json`, `packages/db/src/x.ts` and `docker/base/Dockerfile`; does not list `apps/api/src/index.ts`, `packages/db/src/__tests__/a.spec.ts`, `packages/db/dist/x.js`, `packages/db/node_modules/y/index.js`, `packages/db/README.md`.
  - `baseHash` has 12 hex characters and is stable across two calls. It changes when `package-lock.json`, `packages/db/src/x.ts`, `apps/workers/package.json` or an `imageIds` value changes. It does **not** change when `apps/api/src/index.ts` or `packages/db/src/__tests__/a.spec.ts` changes.
  - **Review Focus 1:** read the real `docker/base/Dockerfile` (it exists after Task 2; write the test now, so it fails until then). For every `COPY <src…> <dest>` line that has no `--from`, each source path must equal, or be a parent directory of, at least one path in `baseInputFiles(repoRoot)`. Glob sources are not allowed (`expect(src).not.toMatch(/[*?]/)`).
  - `baseRef('alpine', 'abc123def456')` → `revamp-node-base:alpine-abc123def456`; with `'ghcr.io/x'` → `ghcr.io/x/revamp-node-base:alpine-abc123def456`.
  - `parseImageRows` reads two lines such as `{"Repository":"revamp-api","Tag":"local","ID":"sha256:aaa…","CreatedAt":"2026-12-10 15:18:11 +0100 CET"}` into Dates (drop the trailing zone name before `new Date`), and skips blank lines.
  - `selectImagesToRemove`:
    - 4 `revamp-api` tags with distinct IDs → the 2 oldest are returned.
    - `revamp-node-base` with `alpine-h1..h3` and `bookworm-h1..h3` → returns `alpine-h1` and `bookworm-h1` only, because families are counted separately.
    - Two tags on one kept ID (`alpine-h3` and `alpine-local`) → neither is returned.
    - The oldest image is in use by ref → kept; in use by a 12-char ID prefix → kept.
    - `revamp-mongo:x`, `mongo:7.0` and `<none>` rows → never returned (**Review Focus 3**).
- [ ] **Step 2:** Run `npx vitest run scripts/__tests__/docker-images.spec.ts`. Expected: it fails because the module does not exist.
- [ ] **Step 3:** Implement the module with `node:fs`, `node:path` and `node:crypto` only.
- [ ] **Step 4:** Run the spec. Expected: everything passes except the Review Focus 1 case, which waits for Task 2. Mark that case `it.todo` only if Task 2 is not done in the same session; otherwise go straight on to Task 2.
- [ ] **Step 5:** Commit `feat(REV-266): base image inputs, content hash and clean-up selection`.

### Task 2: The base Dockerfile and the three app Dockerfiles

**Files:**
- Create: `docker/base/Dockerfile`
- Modify: `apps/api/Dockerfile`, `apps/workers/Dockerfile`, `apps/dashboard/Dockerfile`
- Test: `deploy/__tests__/deployment.spec.ts` ("Multi-Stage Dockerfiles Integrity" and REV-220 "builds every image with a BuildKit cache mount")

**Interfaces:** Consumes `BASE_VARIANTS` and `BASE_DOCKERFILE`. Produces the named build context `base` that every app Dockerfile uses in `FROM base AS …`.

`docker/base/Dockerfile` layout (order matters for the layer cache):
1. `# syntax=docker/dockerfile:1`, `ARG NODE_IMAGE=node:22-alpine`, `FROM ${NODE_IMAGE}`, `WORKDIR /app`.
2. `COPY package.json package-lock.json tsconfig.base.json ./`, then one `COPY <dir>/package.json ./<dir>/` line for each of `packages/shared-types`, `packages/validation`, `packages/db`, `apps/api`, `apps/workers`, `apps/dashboard`. No globs: `COPY` would flatten them.
3. `RUN --mount=type=cache,target=/root/.npm npm ci`
4. `COPY packages ./packages`, then one `RUN` that builds the three packages in order (`shared-types`, `validation`, `db`).
5. A header comment explaining what the base holds, why there are two flavors (libc), that it is a build stage only (never run, never pushed except to GHCR as a cache), and how it is passed in (`service:` in full compose, `docker-image://` in prod compose and CI).

Each app Dockerfile:
- **api:** stage `prod-deps` = `FROM base` + `RUN rm -rf apps/workers apps/dashboard && npm prune --omit=dev`. Stage `builder` = `FROM base` + `COPY apps/api ./apps/api` + build `@revamp/api`. The runner (`node:22-alpine`, unchanged otherwise) copies `package.json`, `node_modules` and `packages/*/{dist,package.json}` from `prod-deps`, and `apps/api/{dist,package.json}` and `src/public` from `builder`.
- **workers:** the same with `rm -rf apps/api apps/dashboard`. The runner keeps today's order: `node_modules` from `prod-deps`, then the Playwright install `RUN`, then the `dist` copies from `builder`/`prod-deps`.
- **dashboard (R1):** `FROM base AS builder`, with `ARG`/`ENV VITE_API_URL` and `COPY apps/dashboard ./apps/dashboard` + build `@revamp/dashboard`. The runner is unchanged.
- A comment on each `FROM base`: the context comes from compose, and a manual build passes `--build-context base=docker-image://revamp-node-base:<variant>-local` after `npm run docker:base`.

- [ ] **Step 1: Update the tests first** in `deployment.spec.ts`:
  - api/workers/dashboard: `FROM base AS builder`. api/workers: `FROM base AS prod-deps` and `npm prune --omit=dev`. The runners are still `FROM node:22-alpine AS runner`, `FROM node:22-bookworm-slim AS runner` and `FROM nginxinc/nginx-unprivileged:1.27-alpine AS runner`. No app Dockerfile contains `npm ci` any more.
  - REV-48 case: `docker/base/Dockerfile` contains `COPY packages ./packages` and `npm run build --workspace=@revamp/db`; api and workers match `/--from=prod-deps \/app\/packages\/db\/dist \.\/packages\/db\/dist/`.
  - REV-220 cache-mount case: now asserted on `docker/base/Dockerfile` (syntax line + `RUN --mount=type=cache,target=/root/.npm npm ci`).
  - New: api prod-deps removes `apps/workers apps/dashboard`; workers prod-deps removes `apps/api apps/dashboard`.
  - New (**Review Focus 2**): for every directory under `apps/` and `packages/` that has a `package.json`, the base Dockerfile contains ``COPY ${dir}/package.json ./${dir}/``.
  - New: `docker/base/Dockerfile` default `ARG NODE_IMAGE` equals `BASE_VARIANTS.alpine` (import from the lib).
- [ ] **Step 2:** Run `npx vitest run deploy/__tests__/deployment.spec.ts scripts/__tests__/docker-images.spec.ts`. Expected: the new cases fail.
- [ ] **Step 3:** Write `docker/base/Dockerfile` and edit the three app Dockerfiles as above.
- [ ] **Step 4:** Run the same specs. Expected: they pass, including the Review Focus 1 case from Task 1.
- [ ] **Step 5:** Commit `feat(REV-266): shared base image for the api, workers and dashboard builds`.

### Task 3: Compose wiring (full stack and production)

**Files:**
- Modify: `docker-compose.full.yml`, `docker-compose.prod.yml`
- Test: `deploy/__tests__/deployment.spec.ts`, `deploy/__tests__/container-docs.spec.ts` (the README variable check picks up `REVAMP_BASE_HASH`; that README row is added in Task 6)

**Interfaces:** Consumes `BASE_VARIANTS`, `BASE_ENV` and `BASE_REPOSITORY`. Produces the env variables `REVAMP_BASE_HASH` (full stack tags), `REVAMP_BASE_ALPINE` and `REVAMP_BASE_BOOKWORM` (prod contexts).

- `docker-compose.full.yml`: two services before `api`, with a comment block (what they are, never started, why `scale: 0` and not a profile):
  ```yaml
  base-alpine:
    build: { context: ., dockerfile: docker/base/Dockerfile, args: { NODE_IMAGE: node:22-alpine } }
    image: revamp-node-base:alpine-${REVAMP_BASE_HASH:-local}
    scale: 0
    network_mode: none
  ```
  `base-bookworm` is the same with `node:22-bookworm-slim` and `bookworm-`. The `api` and `dashboard` builds get `additional_contexts: { base: service:base-alpine }`; `workers` gets `service:base-bookworm`.
- `docker-compose.prod.yml`: **no base services.** The `api` and `dashboard` builds get `additional_contexts: { base: "docker-image://${REVAMP_BASE_ALPINE:-revamp-node-base:alpine-local}" }`; `workers` gets `${REVAMP_BASE_BOOKWORM:-revamp-node-base:bookworm-local}`. Add a comment that CI sets these (Task 5) and that a local prod build runs `npm run docker:base` first.

- [ ] **Step 1: Write the failing tests** in `deployment.spec.ts`:
  - Full stack: services `base-alpine` and `base-bookworm` exist with `scale: 0` and `network_mode: none`. Their `args.NODE_IMAGE` equal `BASE_VARIANTS` (parse with `yaml`). api and dashboard → `service:base-alpine`, workers → `service:base-bookworm`.
  - Prod (**Review Focus 5**): no service's `build.dockerfile` is `docker/base/Dockerfile`. The `additional_contexts.base` values are exactly `docker-image://${REVAMP_BASE_ALPINE:-revamp-node-base:alpine-local}` for api and dashboard, and the bookworm equivalent for workers. The env names equal `BASE_ENV`.
  - The existing prod "should define all required services" list stays unchanged (it already pins the service set).
  - The existing full-stack checks (published ports, networks, limits/restart for long-running services) must still pass. The base services publish nothing and are not in the long-running list.
- [ ] **Step 2:** Run `npx vitest run deploy/__tests__`. Expected: the new cases fail.
- [ ] **Step 3:** Edit both compose files.
- [ ] **Step 4:** Run `npx vitest run deploy/__tests__/deployment.spec.ts`, then `docker compose -f docker-compose.full.yml config --quiet` (with `.env` present) and `ENV_FILE=.env.production.example docker compose -f docker-compose.prod.yml config --services`. Expected: tests pass, config is valid, and the prod services list holds no `base-*`. The container-docs variable case still fails until the README row exists in Task 6; that is expected here.
- [ ] **Step 5:** Commit `feat(REV-266): compose builds the apps from the shared base`.

### Task 4: `scripts/docker-images.mjs` CLI and npm scripts; `stack:up` tags the base by hash

**Files:**
- Create: `scripts/docker-images.mjs`
- Modify: `scripts/lib/docker-images.mjs` (add the command functions), `scripts/stack-up.mjs`, `package.json` (`scripts`)
- Test: `scripts/__tests__/docker-images.spec.ts`, `deploy/__tests__/container-docs.spec.ts` (the `docker:prune` case)

**Interfaces:**
```js
// all take an injectable runner `run(cmd, args, opts) => { status, stdout, stderr }` (default: spawnSync wrapper), like checkDocker
export function resolveImageIds(run) /* : Record<variant, string> — digest via `docker buildx imagetools inspect <img> --format '{{json .Manifest.Digest}}'`, falls back to the image name and logs a warning (R3) */;
export function ensureBase(root, { registry, push } = {}, run) /* : Record<BASE_ENV[variant], string> refs */;
export function pruneImages({ repositories = PROJECT_REPOSITORIES } = {}, run) /* : string[] removed refs */;
```
- `ensureBase` computes `hash = baseHash(root, resolveImageIds(run))`. For each variant: `ref = baseRef(variant, hash, push ? registry ?? DEFAULT_REGISTRY : undefined)`.
  - **Local:** `docker image inspect ref` succeeds → log "up to date" and skip. Otherwise `docker build -f docker/base/Dockerfile --build-arg NODE_IMAGE=… -t ref -t revamp-node-base:<variant>-local .`. When skipped, still `docker tag ref …-local`.
  - **`--push`:** `docker manifest inspect ref` succeeds → log "reused from the registry" and skip. Otherwise build with `--pull --label org.opencontainers.image.source=https://github.com/yurykurouski/Revamp-dev -t ref`, then `docker push ref`.
  - Returns `{ REVAMP_BASE_ALPINE: ref, REVAMP_BASE_BOOKWORM: ref }`.
- `pruneImages` reads `docker image ls --format '{{json .}}'` and `docker ps -a --format '{{.Image}}'`, then `docker image rm <ref>` (never `-f`) for each `selectImagesToRemove` result. Afterwards it runs `docker image prune -f` and `docker builder prune -f --filter until=168h`, the old `docker:prune` behavior. A failed `rm` is logged and skipped.
- CLI `scripts/docker-images.mjs <base|build|prune> [--registry R] [--push] [--repositories a,b]`:
  - `base`: runs `ensureBase` and prints `KEY=VALUE` lines on **stdout** (all logs go to stderr), so CI can append them to `$GITHUB_ENV`.
  - `build`: sets `REVAMP_BASE_HASH` to the hash and runs `docker compose -f docker-compose.full.yml build`, then `pruneImages()`.
  - `prune`: runs `pruneImages`.
  - An unknown command exits 2 with usage.
- `package.json`: `"docker:base": "node scripts/docker-images.mjs base"`, `"docker:build": "node scripts/docker-images.mjs build"`, `"docker:prune": "node scripts/docker-images.mjs prune"`.
- `scripts/stack-up.mjs`: before `compose up`, set `process.env.REVAMP_BASE_HASH = baseHash(root, resolveImageIds())` and log the tag, so the stack's base images carry the hash. Plain `docker compose … up --build` keeps working with `-local`.

- [ ] **Step 1: Write the failing tests** with a fake `run` that records calls and answers by command:
  - `ensureBase` local, image present → no `docker build`, two `docker tag … -local` calls, returns both refs without a registry.
  - `ensureBase` local, image missing → one `docker build` per variant with the right `NODE_IMAGE` and both `-t` tags.
  - `ensureBase` push, manifest present → no build and no push. Manifest missing → build with `--pull` and the source label, then push. Refs carry `ghcr.io/yurykurouski/`.
  - `resolveImageIds`: inspect fails → falls back to the image names.
  - `pruneImages` passes `docker ps -a` images as `inUse`, calls `image rm` without `-f`, then `image prune -f` and `builder prune`. One failing `rm` does not stop the others.
  - `container-docs.spec.ts`: `docker:prune` is `node scripts/docker-images.mjs prune`, and `docker:base` and `docker:build` exist.
- [ ] **Step 2:** Run `npx vitest run scripts/__tests__/docker-images.spec.ts`. Expected: the new cases fail.
- [ ] **Step 3:** Implement the functions, the CLI, the npm scripts and the `stack-up.mjs` change.
- [ ] **Step 4:** Run the spec. Expected: it passes. Then run for real: `npm run docker:base` twice. Expected: the first run builds both flavors, the second logs "up to date" for both and builds nothing.
- [ ] **Step 5:** Commit `feat(REV-266): docker:base, docker:build and docker:prune scripts`.

### Task 5: CI: reuse the base from GHCR, build without provenance, keep the last N versions

**Files:**
- Modify: `.github/workflows/ci.yml` (job `images`; new job `image-retention`; header comment)
- Test: `deploy/__tests__/ci-workflow.spec.ts`

**Interfaces:** Consumes the `base --push` stdout (`REVAMP_BASE_ALPINE=…` lines) and the prod compose env names from Task 3.

- `images` job, after the GHCR login:
  1. `actions/setup-node@v5` (node 22, no npm cache).
  2. Step "Build or reuse the shared base images": `node scripts/docker-images.mjs base --registry ghcr.io/yurykurouski --push >> "$GITHUB_ENV"`.
  3. The build line becomes `docker compose -f docker-compose.prod.yml build --pull --provenance=false api workers dashboard`. The push line is unchanged.
- New job `image-retention` (name `Image retention`):
  - Same `if` as `images`, `needs: images`, `continue-on-error: true`, `permissions: { contents: read, packages: write }`.
  - Matrix `package: [revamp-api, revamp-workers, revamp-dashboard, revamp-node-base]`.
  - One step `actions/delete-package-versions@v5` with `package-name: ${{ matrix.package }}`, `package-type: container`, `min-versions-to-keep: ${{ matrix.package == 'revamp-node-base' && 4 || 10 }}`.
  - `deploy` keeps `needs: images` only (R5).
- Header comment: add the base reuse and the retention job.

- [ ] **Step 1: Update the tests first:**
  - The images test expects the new build line with `--provenance=false`. The base step runs before the build and contains `--push` and `>> "$GITHUB_ENV"`.
  - The "packages: write" test now allows exactly the `images` and `image-retention` jobs; the workflow default stays read-only.
  - The new retention test checks: matrix holds the four packages; `min-versions-to-keep` holds both values; `continue-on-error: true`; `needs: images`; the `if` is main-only like `images`; `deploy.needs` does not contain `image-retention`.
  - "references only npm scripts that exist" still passes (the step calls `node`, not npm).
- [ ] **Step 2:** Run `npx vitest run deploy/__tests__/ci-workflow.spec.ts`. Expected: fails.
- [ ] **Step 3:** Edit `ci.yml`.
- [ ] **Step 4:** Run the spec (expected: pass). Then rehearse the CI build locally, without pushing: `npm run docker:base`, then `IMAGE_TAG=ci-rehearsal ENV_FILE=.env.production.example docker compose -f docker-compose.prod.yml build --pull --provenance=false api workers dashboard`. Expected: success. Then `docker image rm` the three `…:ci-rehearsal` tags.
- [ ] **Step 5:** Commit `ci(REV-266): reuse the base image from GHCR and keep the last image versions`.

### Task 6: Verify end to end, measure, document

**Files:**
- Modify: `README.md` (Containers: Images paragraph and table, Resource requirements time line, "Layer caching and clean-up", Environment variables table, Scripts table, CI/CD), root `AGENTS.md` (§3.1 tree: `docker/base/` line; §3.1.1: one bullet that the app images build from the base and `npm run docker:prune` keeps the current and previous image)
- Test: `deploy/__tests__/container-docs.spec.ts`

- [ ] **Step 1: Write the failing doc tests** in `container-docs.spec.ts`:
  - The section contains `revamp-node-base`, `docker/base/Dockerfile`, `npm run docker:base`, `npm run docker:build` and `npm run docker:prune`.
  - It no longer contains `There is no shared custom base image`.
  - It documents `REVAMP_BASE_HASH`, `REVAMP_BASE_ALPINE` and `REVAMP_BASE_BOOKWORM` in backticks.
  - "Layer caching and clean-up" contains a table row with `cold` and one with `warm`.
- [ ] **Step 2: Measure before (main) and after (branch)** with an isolated builder, so the user's cache and `:local` images are untouched:
  ```bash
  git worktree add /private/tmp/claude-501/rev266-before origin/main   # remove it at the end
  docker buildx create --name revamp-measure --driver docker-container --bootstrap
  # cold: fresh builder; warm: after a one-line source edit in apps/api/src/index.ts (revert it afterwards)
  ( cd <tree> && BUILDX_BUILDER=revamp-measure IMAGE_TAG=measure-<before|after> /usr/bin/time -p docker compose -f docker-compose.full.yml build api workers dashboard )
  docker buildx rm revamp-measure   # between before and after, then recreate, so both cold runs are cold
  docker image ls --format '{{.Repository}}:{{.Tag}} {{.Size}}' | grep measure-
  ```
  Record cold and warm times and the three sizes, before and after. **AC: no size grows.** If one does, stop and report it; don't document it as fine.
  - Check the warm run's `--progress=plain` log: on the branch, a source-only change shows `CACHED` for every `base-*` step, the `prod-deps` stages and the workers' Playwright `RUN`.
  - "A lockfile change rebuilds the base once" rests on the hash test in Task 1 (a lockfile edit changes the tag) plus Docker's layer cache. Don't edit the real lockfile to show it. In the README, cite the `npm run docker:base` log lines: "built" on the first run, "up to date" on the second.
  - Check the API image's contents: `docker run --rm --entrypoint sh revamp-api:measure-after -c 'ls node_modules/react node_modules/playwright node_modules/vitest'` must report all three missing. In the workers image, `node_modules/playwright` and `node_modules/sharp` must exist and `react` must not.
  - Remove the `measure-*` images and the `rev266-before` worktree.
- [ ] **Step 3: Test the clean-up on its own repository** (AC "tested on a separate compose project"):
  - Build three tiny images `revamp-cleanup-test:t1..t3` from `FROM busybox:1.37` with different `LABEL n=1..3`, one after another.
  - Start a container from `t1` (`docker run -d --name revamp-cleanup-test busybox…`).
  - Run `node scripts/docker-images.mjs prune --repositories revamp-cleanup-test`. Expected: `t1` (in use), `t2` and `t3` are kept.
  - Remove the container and run it again. Expected: `t1` is removed.
  - Clean up the remaining test images.
- [ ] **Step 4: Fresh-clone path (Review Focus 4):** in a throwaway clone (`git clone --local` of the branch into the scratchpad, `.env` copied from the main checkout as root `AGENTS.md` §3.1.1 says), run `docker compose -p revamp-rev266-check -f docker-compose.full.yml up -d --build --wait` with `REVAMP_BASE_HASH` unset. Expected: every service is healthy and the base tags end in `-local`. Then `down -v` that project only. Also run `npm run stack:up` in the worktree and check that the stack is healthy, the base tags carry the hash, and the dashboard signs in in Chrome with no console errors (pipeline §4.3 step 3). Then `npm run stack:down`.
- [ ] **Step 5: Write the README** (facts only, figures from Step 2 with date and machine):
  - The Images paragraph replaces "There is no shared custom base image…" with: the base, its two flavors and why, what it holds, how it is passed in, and that the dashboard runner stays nginx while its builder uses the base (R1).
  - Add a `revamp-node-base` row to the image table ("build stage only, never run").
  - The "Layer caching and clean-up" strategy:
    - Layer order inside the base.
    - Content-hash tag and what feeds it (R3).
    - A source-only change rebuilds only the app compile stage.
    - `docker:base`, `docker:build`, `docker:prune` (keeps the image in use and the newest two per repository and flavor), with `deploy.sh` on the server and GHCR retention (10 / 4).
    - A table of cold and warm build times and sizes, before and after.
  - Environment variables: `REVAMP_BASE_HASH`, `REVAMP_BASE_ALPINE`, `REVAMP_BASE_BOOKWORM` (set by the scripts and CI, not in `.env`).
  - Scripts table: the three scripts.
  - CI/CD: the base step and the `Image retention` job.
  - Update the Resource requirements time line if the measured first build changed.
- [ ] **Step 6:** Run `npx vitest run deploy/__tests__ scripts/__tests__/docker-images.spec.ts`. Expected: pass.
- [ ] **Step 7: All gates:** `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, no new warnings), `npm test` (0 failures), `npm run build`. Run `npm run test:coverage` too: `scripts/lib` is new code.
- [ ] **Step 8:** Commit `docs(REV-266): base image, caching strategy, clean-up and measured build times`.

## Acceptance criteria → where they are met

| AC | Task |
|---|---|
| API and workers build from the custom base; dashboard keeps its own (runner) stage, documented | 2, 6 (R1) |
| Source-only change rebuilds no dependency layer; lockfile change rebuilds the base once | 2 (prod-deps stage), 1 (hash), 6 step 2 |
| Sizes do not grow (api, workers < 1 GB, dashboard < 500 MB) | 6 step 2 |
| Clean-up keeps the current and previous image; tested separately | 1, 4, 6 step 3 |
| CI keeps the last N versions in GHCR | 5 |
| README "no shared custom base image" replaced; doc check updated | 6 |
| All gates green, `npm run stack:up` works from a clean clone | 6 steps 4, 7 |

## Out of scope (other tickets)

CVE scanning of the images (REV-267), the test compose file and a shared compose base (REV-268), hardening and pinning of the third-party images (REV-270), the per-container metrics script (REV-265), the criterion table (REV-264). The first CI run of the new `images` and `Image retention` jobs happens on `main` after the merge. Check it then (the `Deploy` job, `/api/v1/health` on production, and the GHCR package list), as the production memory note says.
