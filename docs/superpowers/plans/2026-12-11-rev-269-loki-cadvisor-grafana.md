# REV-269: Centralized logging (Loki), per-container metrics (cAdvisor) and Grafana in the monitoring profile

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (one `implementer` agent runs the whole plan). Steps use checkbox (`- [ ]`) syntax.

Planner: Opus. Implementer: Sonnet. Date: 2026-12-11. Branch: `ymorpheus/rev-269-loki-cadvisor-grafana` (worktree `../Revamp-dev-rev269`), from `main` at `e37bfee` (REV-266, 268 and 270 merged).

**Goal:** `npm run stack:up -- --monitoring` also starts:
- **Loki**, with every stack container's JSON logs searchable by `service`, `level` and `component`;
- **cAdvisor**, scraped by Prometheus, for CPU, memory against the limit, network and restarts per container;
- **Grafana**, provisioned with both data sources and two dashboards.

All of it is hardened like the rest (REV-270): pinned, limited, healthy, non-root where the image allows, never `privileged`, and published only on 127.0.0.1.

**Architecture:**
- **Docker API through a proxy.** Grafana Alloy (log shipper) and cAdvisor reach the Docker API **only through `docker-socket-proxy`**, which allows read-only `GET` on containers, info and version. The proxy is the only container that mounts `/var/run/docker.sock`. It sits on an `internal: true` network shared with Alloy and cAdvisor only.
- **Logs:** Alloy discovers the containers of **this compose project only** (label `com.docker.compose.project`), reads their logs through the API, parses the JSON lines (REV-220 format: `time`, `level`, `service`, `component`, `msg`) and pushes them to Loki.
- **Metrics:** Prometheus scrapes cAdvisor and keeps only this project's series (`metric_relabel_configs`).
- **Grafana** is provisioned from files; its admin password is a Docker secret written by `stack:up`.

**Tech Stack:** Grafana Loki 3.x (single binary, filesystem storage), Grafana Alloy 1.x, cAdvisor 0.5x, Grafana 12.x, `tecnativa/docker-socket-proxy`, Prometheus v3.16.0 (existing), Docker Compose profiles, Vitest.

**Spec:** Linear [REV-269](https://linear.app/revamp-proect/issue/REV-269/containers-maximum-level-centralized-logging-loki-and-per-container) and the criterion PDF "Containerization", maximum level, Monitoring and Debugging: centralized logging, performance metrics for containers.

## Global Constraints

- New services exist **only in the `monitoring` profile** of `docker-compose.full.yml`. Production gets **no** new container. The 4 GB server has no room; README documents how one would enable it there and why it is off.
- Every new image is pinned to a patch version, following the REV-270 rule (the patch tag with today's digest) and recorded in the README "Image versions and bumping" table. Each new service gets:
  - a memory and CPU limit, a healthcheck, `restart: unless-stopped` and `logging: *logging`;
  - `<<: *hardening` (`no-new-privileges`, `cap_drop: ALL`), with every `cap_add` proven by removing it, as in REV-270;
  - `read_only` with tmpfs where it works, and a non-root user where the image allows. Root has a reason in the comment and in the README.
- **Never `privileged`. Never `/var/run/docker.sock` outside `docker-socket-proxy`.** The proxy sets `POST=0` and allows only what the two clients need.
- **Only this project's containers are collected.** On this machine other sessions run `revamp-mongo`, `listonosz-*` and others, and their logs and metrics must not reach Loki or Prometheus. Filter by `com.docker.compose.project`, taken from the stack's project name, not hard-coded to `revamp-stack`: `stack:test` and check projects use other names.
- Published ports: Grafana on `127.0.0.1:${STACK_GRAFANA_PORT:-3000}` only. Loki, Alloy, cAdvisor and the proxy publish nothing.
- Secrets: none in a provisioning file or in the repo. The Grafana admin password is generated into `.env` (`STACK_GRAFANA_ADMIN_PASSWORD`) by `ensureStackSecrets` and written to `.stack-secrets/grafana_admin_password` by `writeStackSecretFiles`. Grafana reads it through `GF_SECURITY_ADMIN_PASSWORD__FILE`. Anonymous access is off, sign-up is off.
- `stack:test` (REV-268) must still pass, and must not start the profile.
- Gates: `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run stack:test`, and a Chrome check of Grafana.

## Facts (2026-12-11, `main` at e37bfee)

1. The `monitoring` profile holds only `prometheus` (`prom/prometheus:v3.16.0`, hardened by REV-270, port `127.0.0.1:${STACK_PROMETHEUS_PORT:-9090}`, network `backend`). `deploy/prometheus/prometheus.yml` scrapes `api:4000` and `workers:9101`.
2. The apps log one JSON object per line in production or with `LOG_FORMAT=json` (`configureLogging`, `packages/db/src/observability`). Fields: `time`, `level`, `service`, `component`, `msg`, plus `requestId`, `route`, `status` and `durationMs` on API request lines. MongoDB, Redis and MinIO write their own formats (mongo JSON with other keys; redis and minio plain text).
3. `scripts/stack-up.mjs` passes `--profile monitoring` on `--monitoring` and prints the Prometheus URL. `stack:down` already includes the profile.
4. The REV-218 test "publishes only the API, the dashboard and Prometheus, and only on 127.0.0.1" counts 3 published ports; it becomes 4.
5. Promtail reached end of life in 2026; Grafana Alloy is its successor. That is why Alloy is the shipper (ticket: "Promtail or Grafana Alloy").
6. cAdvisor exposes no restart counter. Restarts come from `changes(container_start_time_seconds[…])`, and memory against the limit from `container_memory_working_set_bytes / container_spec_memory_limit_bytes`.

## Rulings

- **R1. `docker-socket-proxy`**, pinned (`tecnativa/docker-socket-proxy`). Environment: `CONTAINERS=1`, `INFO=1`, `VERSION=1`, `EVENTS=1` (Alloy's discovery may need events; drop it if not), `POST=0`, everything else 0.
  - Network `monitoring-docker` (`internal: true`), joined by the proxy, Alloy and cAdvisor only.
  - It runs as root to open the socket; that is justified.
  - The socket mount is `:ro`. This does not restrict the API, which is why the proxy exists.
- **R2. cAdvisor** gets its container metadata through the proxy (`--docker=tcp://docker-socket-proxy:2375`). It mounts the cgroup and Docker paths it needs read-only: `/sys:/sys:ro`, `/var/lib/docker:/var/lib/docker:ro`, `/:/rootfs:ro`, `/var/run:/var/run:ro` only if needed. Flags:
  - `--docker_only=true`
  - `--housekeeping_interval=15s`
  - `--store_container_labels=false`
  - `--whitelisted_container_labels=com.docker.compose.project,com.docker.compose.service`
  - `--disable_metrics=` set to whatever cuts the series count without losing CPU, memory, network or start time

  **If cAdvisor cannot run without `privileged`:** stop and report with the error. Do not enable `privileged`. The fallback is the user's call.

  Docker Desktop (macOS) may not expose every cgroup path. Linux (CI, production) is the reference. A metric missing only on Docker Desktop is documented, not worked around.
- **R3. Alloy** (`deploy/alloy/config.alloy`):
  - `discovery.docker` points at `tcp://docker-socket-proxy:2375`, with `filter` on `label=com.docker.compose.project=${COMPOSE_PROJECT_NAME}`. `COMPOSE_PROJECT_NAME` is passed in through the service's `environment`, from Compose's own project name variable.
  - `discovery.relabel` sets the labels `project`, `service` (compose service) and `container`.
  - `loki.source.docker` reads the logs, then `loki.process`:
    - `stage.json` extracts `level` and `component` when the line is JSON;
    - `stage.labels` promotes `level` and `component`;
    - `stage.static_labels` adds nothing else.
  - `loki.write` sends to `http://loki:3100/loki/api/v1/push`.
  - Non-JSON lines (redis, minio) keep `service` and `container`, and no `level`.
- **R4. Loki** (`deploy/loki/loki.yml`): single binary, `common.storage.filesystem`, the `tsdb` schema, retention **72 h** (compactor, `retention_enabled: true`). Data in a volume `loki_data`, `auth_enabled: false` (only reachable inside the stack).
- **R5. Grafana:**
  - Provisioning in `deploy/grafana/provisioning/{datasources,dashboards}`, mounted read-only. Data sources `Prometheus` (uid `prometheus`, `http://prometheus:9090`) and `Loki` (uid `loki`, `http://loki:3100`).
  - Dashboards in `deploy/grafana/dashboards/`:
    - **`containers.json`:** per-service panels for CPU (rate of `container_cpu_usage_seconds_total`), memory working set against the limit (with the limit as a line, and a ratio panel), network rx/tx rate, and restarts in the last hour (`changes(container_start_time_seconds[1h])`). Each panel filters `container_label_com_docker_compose_project="$project"` (a dashboard variable).
    - **`logs.json`:** errors by service (`sum by (service) (count_over_time({project="$project", level="error"}[5m]))`), a logs panel with `$service` and `$level` variables, and the API request rate from logs.
  - `GF_AUTH_ANONYMOUS_ENABLED=false`, `GF_USERS_ALLOW_SIGN_UP=false`, `GF_SECURITY_ADMIN_USER=admin`, `GF_SECURITY_ADMIN_PASSWORD__FILE=/run/secrets/grafana_admin_password`, `GF_ANALYTICS_REPORTING_ENABLED=false`, `GF_ANALYTICS_CHECK_FOR_UPDATES=false`, `GF_NEWS_NEWS_FEED_ENABLED=false`.
  - Volume `grafana_data`. Port `127.0.0.1:${STACK_GRAFANA_PORT:-3000}:3000`. It joins `backend` to reach Prometheus and Loki.
- **R6. Networks:**
  - Loki: `backend`.
  - Alloy: `backend` and `monitoring-docker`.
  - cAdvisor: `monitoring-docker` and `backend` (Prometheus scrapes it).
  - Prometheus: unchanged.
- **R7. Starting limits** (memory / CPU); adjust to measured use plus margin and record the measurement:

  | Loki | Alloy | cAdvisor | Grafana | socket proxy |
  |---|---|---|---|---|
  | 256m / 0.5 | 192m / 0.25 | 192m / 0.25 | 256m / 0.5 | 32m / 0.1 |

  The README resource requirements gain a "with `--monitoring`" figure.

## Review Focus

1. **Other sessions' container logs end up in Loki** (privacy, noise). Alloy filters on the project label. End to end, Loki's `container` label values contain only this project's containers.
2. **Write access to the Docker API.** Only the proxy mounts the socket, with `POST=0`. A test asserts no other service mounts `docker.sock`, and that the proxy's environment has `POST: "0"`.
3. **A secret in the repo.** A test greps the provisioning and the dashboard files for `password` and `secretKey` and fails on a value. The admin password comes only from the secret file.
4. **cAdvisor series from other projects** inflate Prometheus. The `metric_relabel_configs` keep only this project. End to end, Prometheus has no cAdvisor series with another project label.
5. **`stack:test` breaks** because a monitoring secret file is missing in its temp dir. Compose may validate every top-level secret. Either `docker-compose.test.yml` overrides it, or the test secrets dir gets the file; `npm run stack:test` passes either way.

---

### Task 1: Secrets and the stack:up wiring

**Files:**
- Modify: `scripts/lib/dev-stack.mjs` (`STACK_SECRET_VARS` or the equivalent list: add `STACK_GRAFANA_ADMIN_PASSWORD`, 24 random bytes base64url; `writeStackSecretFiles` writes `grafana_admin_password`), `scripts/lib/stack-test.mjs` (`buildTestEnv` and the secret files: whatever Review Focus 5 needs), `scripts/stack-up.mjs` (with `--monitoring`, print the Grafana URL and `admin`, plus where the password lives: `.env` `STACK_GRAFANA_ADMIN_PASSWORD`, never printed), `.env.example` (commented `# STACK_GRAFANA_ADMIN_PASSWORD=` and `# STACK_GRAFANA_PORT=3000`)
- Test: `scripts/__tests__/dev-stack.spec.ts`, `scripts/__tests__/stack-test.spec.ts`

- [ ] **Step 1: Failing tests:**
  - `ensureStackSecrets` adds `STACK_GRAFANA_ADMIN_PASSWORD` when missing and keeps an existing one.
  - `writeStackSecretFiles` writes `grafana_admin_password` with mode 600, and its content equals the `.env` value.
  - The `stack-test` env and secret files cover whatever compose needs for the new secret.
- [ ] **Step 2:** Run the two specs. Expected: fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the two specs. Expected: pass.
- [ ] **Step 5:** Commit `feat(REV-269): Grafana admin password generated and handed over as a Docker secret`.

### Task 2: The monitoring services and their configs

**Files:**
- Create: `deploy/loki/loki.yml`, `deploy/alloy/config.alloy`, `deploy/grafana/provisioning/datasources/datasources.yml`, `deploy/grafana/provisioning/dashboards/dashboards.yml`, `deploy/grafana/dashboards/containers.json`, `deploy/grafana/dashboards/logs.json`
- Modify: `docker-compose.full.yml`:
  - services `docker-socket-proxy`, `cadvisor`, `loki`, `alloy` and `grafana`, all `profiles: [monitoring]`;
  - network `monitoring-docker` (`internal: true`);
  - volumes `loki_data` and `grafana_data`;
  - secret `grafana_admin_password`;
  - Prometheus `depends_on` gains `cadvisor` (healthy).

  Also modify `deploy/prometheus/prometheus.yml`: a job `cadvisor` (`cadvisor:8080`) with `metric_relabel_configs` that keep `container_label_com_docker_compose_project` equal to the project. Prometheus' config can't read environment variables, so keep series whose project label is non-empty **and** use Alloy-style filtering where possible. If the project can't be expressed, keep any project label matching `^revamp-` and drop the rest; that excludes `listonosz-*` and unlabeled containers. State the limitation in a comment.
- Test: `deploy/__tests__/deployment.spec.ts` (new `describe('Monitoring profile (REV-269)')`)

- [ ] **Step 1: Failing tests** (parse the YAML, the Prometheus config and the dashboard JSON):
  - the five services exist, all in profile `monitoring`;
  - each has pinned images (the REV-270 pin test must cover them), limits, `restart`, `logging`, a healthcheck, `no-new-privileges` and `cap_drop: ALL`;
  - no service is `privileged`;
  - **only** `docker-socket-proxy` mounts `docker.sock`; its environment has `POST: "0"`, and only the proxy, Alloy and cAdvisor join `monitoring-docker`, which is `internal: true` (Review Focus 2);
  - Grafana publishes only `127.0.0.1:${STACK_GRAFANA_PORT:-3000}`; the other four publish nothing; the REV-218 published-ports test now expects 4;
  - Grafana's environment sets anonymous and sign-up off and uses `GF_SECURITY_ADMIN_PASSWORD__FILE`;
  - no provisioning or dashboard file has a `password`/`secret` key with a value (Review Focus 3);
  - every Prometheus `static_configs` target host is a service of the full compose file (the ticket's "targets exist"), and the `cadvisor` job has `metric_relabel_configs`;
  - the Alloy config has a `discovery.docker` filter on `com.docker.compose.project` and pushes to `loki:3100`;
  - both dashboards parse as JSON, and every panel's datasource uid is `prometheus` or `loki`;
  - every datasource uid used is provisioned.
- [ ] **Step 2:** Run the spec. Expected: fail.
- [ ] **Step 3:** Write the configs and services per R1–R7.
- [ ] **Step 4:** Run the spec. Expected: pass.
- [ ] **Step 5:** Commit `feat(REV-269): Loki, Alloy, cAdvisor and Grafana in the monitoring profile, behind a read-only Docker API proxy`.

### Task 3: Prove it, measure, document

**Files:**
- Modify: `README.md`:
  - image table: rows for the five images, each with a "why this base" line;
  - container table: role, ports, volumes, environment, healthcheck, limits, "Runs as / why", capabilities;
  - "Image versions and bumping" table;
  - resource requirements with `--monitoring` (measured);
  - a "Logs and metrics" subsection: how to open Grafana, the two dashboards, three example LogQL queries (`{service="api"}`, `{service="api", level="error"}`, `{component="audit"}`) and one PromQL query for memory against the limit, and why production does not run the profile;
  - the architecture diagram gains the monitoring box.
- Modify: root `AGENTS.md` §3.1.1 (one bullet: the monitoring profile collects only this project's containers through a read-only Docker API proxy; never mount `docker.sock` elsewhere)
- Test: `deploy/__tests__/container-docs.spec.ts` (each new service has a container-table row; the README mentions `STACK_GRAFANA_PORT` and `STACK_GRAFANA_ADMIN_PASSWORD`)

- [ ] **Step 1: End to end** on your own project and ports. Check `docker ps` first; never touch another session's stack. Run `docker compose -p revamp-rev269-check -f docker-compose.full.yml --profile monitoring up -d --build --wait` after preparing `.env` and the secrets the way `stack:up` does (or run `stack:up` itself if no other `revamp-stack` is running). Then:
  - every container is healthy, and `docker stats --no-stream` stays under each limit; write the figures down;
  - **Loki:** call the API (through the Grafana data-source proxy or `docker exec` with `wget` to `loki:3100`). `{service="api"}` returns lines after one `GET /api/v1/health`. `label/level/values` includes `info`. **`label/container/values` holds only this project's containers** (Review Focus 1).
  - **Prometheus:** `container_memory_working_set_bytes` has series for every stack service and **none for another project** (Review Focus 4); targets `revamp-api`, `revamp-workers` and `cadvisor` are `up`.
  - **Capabilities:** for every `cap_add` you kept, remove it once and observe the failure (REV-270 method).
- [ ] **Step 2: Chrome** (chrome-devtools MCP; Playwright Chromium if the profile is busy):
  - sign in to Grafana with the generated password;
  - open both dashboards: every panel shows data (no "No data" except restarts at 0);
  - Explore with `{service="api"}` shows the health request's line;
  - no console errors from the app (Grafana's own warnings are fine; report them);
  - anonymous access answers the login page.
- [ ] **Step 3:** `npm run stack:test` passes and does not start the profile (Review Focus 5).
- [ ] **Step 4:** Write the README and AGENTS changes. Run `npx vitest run deploy/__tests__`. Expected: fail before the README edit, pass after.
- [ ] **Step 5: Gates:** `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.
- [ ] **Step 6:** Commit `docs(REV-269): logs and metrics documented with measured resource use`. Then `down -v` your check project and remove its images, volumes and any temp files.

## Acceptance criteria → where they are met

| AC | Task |
|---|---|
| `stack:up -- --monitoring` starts Loki, the shipper, cAdvisor and Grafana, all healthy and within memory limits | 2, 3 step 1 |
| An API log line appears in Grafana Explore by `service="api"` | 3 steps 1–2 |
| cAdvisor metrics for every stack container are in Prometheus and the containers dashboard | 2, 3 steps 1–2 |
| No secrets in the provisioning files; the Grafana admin password comes from a Docker secret | 1, 2 |
| README documents the new containers and the resource needs with the profile | 3 |
| A Vitest check parses the compose file and the Prometheus config (targets exist) | 2 |

## Out of scope

- Running the profile in production. It is documented as an option, not deployed, because of the 4 GB server.
- Alerting rules.
- Tracing.
