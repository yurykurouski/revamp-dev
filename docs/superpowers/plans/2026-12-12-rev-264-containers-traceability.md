# REV-264 Containers criterion traceability table Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The README Containers section ends with a "Criterion traceability (Containers)" table. It has one row for every line of the Containerization rubric, each row naming a status, the files that exist, and one command or visible check. A Vitest check fails when a path in the table does not exist or a rubric line has no row.

**Architecture:** Documentation, plus a test and one Dockerfile metadata line:
- The table reuses `deploy/__tests__/traceability.ts` from REV-271: the same header `| Criterion | Status | Where | How to verify |`, `parseTraceabilityTable`, `pathsIn`, `missingPaths`.
- The new tests go into `deploy/__tests__/container-docs.spec.ts`, as the ticket asks.
- The workers image declares the port it already listens on (`EXPOSE 9101`, metrics), so the EXPOSE row can be Done.

**Tech Stack:** Markdown, Vitest.

**Spec:** Linear REV-264. The rubric is the Containerization knowledge-base page (`Containerization - Diploma Project Knowledge Base.pdf`, untracked in the main checkout). Its lines are listed in Task 2 Step 1.

> AC: every line of the criterion PDF has a row, and no row is claimed without a file path that exists · each "how to verify" is a command or a visible check (`docker compose config`, `docker inspect`, `curl`, …) · a Vitest check in `container-docs.spec.ts` fails when a path in the table does not exist · items that are not done are marked as such, not claimed · do it last, after the other container tickets of this batch.

## Facts established while planning (12 Dec 2026)

1. **Start only after REV-265 has merged.** REV-265 rewrites the container table and adds `#### Metrics (REV-265)`, and both tickets edit the Containers section, so the table's metrics rows point at that subsection. Rebase this branch on `main` first.
2. **The README Containers headings** (before REV-265):
   - `### Architecture`, `### Images`, `### Containers (full stack and production)`
   - `#### Runtime restrictions and shutdown (REV-270)`, `#### Image versions and bumping (REV-270)`, `#### Security: image scanning (REV-267)`
   - `### Production stack (REV-211)`, `### Logs, metrics, secrets and debugging (REV-220)`, `### Logs and metrics in Grafana (REV-269)`
   - `### Environments: dev, test, prod`, `### Resource requirements`, `### Layer caching and clean-up`, `### Environment variables`

   The pipeline diagram is in CI/CD (`#pipeline`, REV-271).
3. **Ports:** `EXPOSE 4000` (api) and `EXPOSE 8080` (dashboard). The workers listen on `METRICS_PORT` (9101) for Prometheus, but their Dockerfile has no `EXPOSE`. Adding `EXPOSE 9101` changes no behavior: no compose file publishes it, and `EXPOSE` is metadata.
4. **No `COPY . .`** in any Dockerfile. Every `COPY` names its paths or copies from a stage.
5. **GHCR packages are public** (`revamp-api`, `revamp-workers`, `revamp-dashboard`, `revamp-node-base`), and so is the repository. The images hold no secret: settings arrive at run time, and a test checks `.dockerignore` keeps `.env*` out. The restriction "publish private images to public registries" therefore does not apply. The row says why.
6. **Env schema defaults** (`apps/api/src/config/env.ts`, `localhost` values) are development defaults. Every value is read from the environment, and the production template sets them. This is the answer to "hardcoded paths, URLs and configuration".
7. **Other ticket results to point at:**
   - REV-266: base image, `docker:prune`, retention.
   - REV-267: `#### Security: image scanning`. This row also closes REV-267's open AC: "the traceability row points to it".
   - REV-268: test compose.
   - REV-269: Loki, Alloy, cAdvisor, Grafana.
   - REV-270: hardening and shutdown.
   - REV-265: env and healthcheck columns, metrics.
8. **`deploy/__tests__/traceability.ts`** finds the first table with the header. Pass it the Containers section only (between `\n## Containers\n` and `\n## CI/CD\n`), so it never reads the CI/CD table.

## Global Constraints

- Claim nothing that is not in the repository. Every "Where" cell has at least one path that exists (except `Not done` rows). Every "How to verify" cell has a backticked command, a file to open, or a link to a README heading or a run.
- Status values: `Done`, `Partly: <what is missing>`, `Not done`. A restriction row's status says whether the project complies (`Done` = the mistake is avoided).
- Edit only the `## Containers` section of `README.md` and `apps/workers/Dockerfile`, plus the test file.
- Gates of AGENTS.md §4 are all green. After the Dockerfile line, `npm run stack:test` passes.

## Review Focus

1. **A path that has moved or been renamed:** the test fails and names the row.
2. **A rubric line dropped from the table:** the test fails on the fixed list.
3. **A "How to verify" cell that is only prose** ("see above"): the test requires a backticked command or a link in every row.
4. **A row claiming Done for an item another table calls missing:** the test checks that no row whose status is `Done` contains `not done`, `missing` or `TODO` in its other cells.
5. **The CI/CD table being parsed instead of this one:** the test slices the Containers section (Fact 8) and asserts the first row is `Dockerfile per service`.

---

### Task 1: Tests, and the workers `EXPOSE`

**Files:**
- Modify: `deploy/__tests__/container-docs.spec.ts`: a new `describe('README › Criterion traceability (REV-264)')`
- Modify: `apps/workers/Dockerfile`: `EXPOSE 9101`, with a comment that it is the Prometheus metrics port (`METRICS_PORT`), reached only on the compose network

**Interfaces:**
- Consumes: `parseTraceabilityTable`, `missingPaths`, `pathsIn` from `./traceability`.

- [ ] **Step 1: Write the failing tests:**
  - `it('has a row for every line of the containerization rubric')`: each string of `CONTAINER_RUBRIC_ITEMS` (Task 2 Step 1) is the `criterion` of exactly one row, and the first row is `Dockerfile per service`.
  - `it('points every row at files that exist')`: `missingPaths(rows, rootDir)` equals `[]`, and every row that is not `Not done` has at least one path.
  - `it('gives a command, a file or a link to verify every row')`: every `verify` cell matches `/`[^`]+`|\]\(#|https:\/\//`.
  - `it('never claims Done next to words that say otherwise')`: for `status === 'Done'`, the other cells contain none of `not done`, `missing` or `TODO` (case-insensitive).
  - `it('points the CVE row at the image scanning section (REV-267)')`: the row `No images with known CVEs` links `#security-image-scanning-rev-267`.
  - `it('declares the metrics port of the workers image')`: `apps/workers/Dockerfile` contains `EXPOSE 9101`.

- [ ] **Step 2: Run** `npx vitest run deploy/__tests__/container-docs.spec.ts`. Expected: the new tests FAIL, and no other test fails.

- [ ] **Step 3: Add** `EXPOSE 9101` to `apps/workers/Dockerfile`. Then run `npm run stack:test`. Expected: it passes, with the workers healthy.

- [ ] **Step 4: Commit** `test(REV-264): containers traceability guard tests; workers image declares its metrics port`.

### Task 2: The table

**Files:**
- Modify: `README.md`: a new `### Criterion traceability (Containers)` as the last subsection of `## Containers`, after `### Environment variables`
- Modify: `deploy/__tests__/container-docs.spec.ts` (`CONTAINER_RUBRIC_ITEMS`)

- [ ] **Step 1: `CONTAINER_RUBRIC_ITEMS`.** The exact criterion labels, in this order, one row each:
  - **Minimum, images:** `Dockerfile per service`, `Layer order`, `.dockerignore`, `ENV variables for all settings`, `Volumes for persistent data`, `EXPOSE ports`, `Image size limits`, `Package manager cache removed`, `No unnecessary tools`, `Multi-stage build`, `No sensitive data in images`, `Non-root USER`, `Versioned images`.
  - **Compose:** `docker-compose.yml for local deployment`, `All services start with one command`, `depends_on`, `Isolated networks`, `Volumes for the database and uploads`, `Environment through .env`, `.env.example`.
  - **Documentation:** `README with launch instructions`, `Description of each image`, `List of ENV variables`, `Container architecture diagram`, `Resource requirements`.
  - **Maximum:**
    - Advanced Optimization: `Custom base image`, `Conditional caching`, `Build pipeline with image clean-up`, `Distroless or Alpine`, `Layer caching strategy documented`.
    - Production-ready Features: `Healthcheck for each container`, `Resource limits`, `Graceful shutdown`, `Restart policies`, `JSON logging`.
    - Extended Configuration: `Compose files per environment`, `Override files`, `Secrets management`, `Network policies`.
    - Monitoring and Debugging: `Prometheus metrics`, `Centralized logging`, `Debug mode`, `Container performance metrics`.
  - **Restrictions:**
    - security: `No secrets in Dockerfile, images or commits`, `No --privileged`, `No default passwords`, `No private images in public registries`;
    - architecture: `No root without justification`, `No latest in production`, `No hardcoded paths, URLs or configuration`, `No stateful containers without volumes`, `No fat container`;
    - optimization: `No node_modules, venv or .git in the image`, `Layer order respected`, `No packages installed at runtime`, `Package manager cache cleared`, `No images with known CVEs`;
    - implementation: `.dockerignore present`, `Exit codes and OS signals handled`, `Logs to stdout/stderr`, `No unfiltered COPY . .`, `One process per container`.
  - **Presentation:** `Compose file with comments`, `Build pipeline and service diagram`, `Image descriptions`, `Container descriptions`, `Metrics: build time`, `Metrics: sizes before and after`, `Metrics: cold start`, `Metrics: runtime usage`.

- [ ] **Step 2: Write the table.**
  - **Intro:** one sentence, the four maximum directions covered, and a link to [Criterion traceability (CI/CD)](#criterion-traceability-cicd) for the pipeline rubric.
  - **Where:** backticked paths (`apps/*/Dockerfile` written out per file, `.dockerignore`, `docker-compose.full.yml`, `docker/compose/data-services.yml`, `deploy/...`, `scripts/...`, `apps/workers/src/shutdown.ts`, `packages/db/src/observability`, `security/image-scan-ignore.yml`, `deploy/__tests__/*.spec.ts`), plus a link to the README heading that describes it.
  - **How to verify:** one concrete command. Examples:
    - `docker image ls revamp-workers` (size);
    - `docker inspect -f '{{.Config.User}}' revamp-api:local`;
    - `docker compose -f docker-compose.full.yml config --services`;
    - `docker compose -f docker-compose.full.yml config | grep -A3 healthcheck`;
    - `docker history revamp-api:local`;
    - `curl -s localhost:4000/metrics | head`;
    - `npm run stack:test`, `npm run docker:scan`, `npm run stack:metrics`, `npm run docker:prune`;
    - `npx vitest run deploy/__tests__/deployment.spec.ts`;
    - `docker run --rm revamp-api:local sh -c 'command -v npm || echo none'`;
    - `git ls-files | grep -E '^\.env'`.

    Every command you write must work as written. Run each one that needs only the built `:local` or `:test` images, and fix any that does not.
  - **Statuses that follow from the facts:**
    - `Distroless or Alpine`: Partly. api and dashboard are Alpine; workers are Debian slim because Chromium needs glibc.
    - `Network policies`: Done or Partly, from the README's own wording: internal networks, the `data` network is `internal: true`, and `monitoring-docker` is internal. Docker has no per-port policy, so say Partly if the README does.
    - `No root without justification`: Done, with a link to the "Runs as / why" table.
    - `No private images in public registries`: Done, from Fact 5.
    - `EXPOSE ports`: Done after Task 1.
    - `Container performance metrics`: Done (cAdvisor plus `stack:metrics`).
    - Every other status comes from the section it points to. Do not mark Done without the evidence.

- [ ] **Step 3: Run** `npx vitest run deploy/__tests__`. Expected: PASS. Then run the gates (AGENTS.md §4) and commit `docs(REV-264): criterion traceability table for the Containers section`.

## Report back

- Commits.
- Row counts by status, and every row that is not `Done`, with its reason.
- Each verify command you ran, and its result.
- The `stack:test` result after the `EXPOSE`.
- Gates.
- Deviations.
