# REV-289: bump grafana/alloy to v1.23.0 and drop the scan exceptions it no longer needs

- **Ticket:** [REV-289](https://linear.app/revamp-proect/issue/REV-289/containers-bump-grafanaalloy-to-v1230-and-drop-the-scan-exceptions-it) (Improvement).
- **Branch:** `ymorpheus/rev-289-bump-alloy`.
- **Worktree:** `../Revamp-dev-rev289`.

## Findings (audit of 17 December 2026, Opus)

- **Alloy.** A raw scan without exceptions found 12 HIGH/CRITICAL fixable findings on `grafana/alloy:v1.22.1` and 4 on `v1.23.0`, digest `sha256:b209f37fad4426ba7ce4bc9911a5b4db3d369502543558845c7d3699fd48fb74`.
  - Gone in v1.23.0: CVE-2026-97044, 97047, 97048, 97049, 97050 and 97053 in `stdlib`, and GHSA-vf52-ppm4-c35w in `go.opentelemetry.io/collector/config/configgrpc` and `confighttp`.
  - Still present:
    - CVE-2026-97044 and CVE-2026-97047 in `golang.org/x/net` (v0.63.0 → 0.64.0);
    - CVE-2026-150246 in `login` and `passwd` (Ubuntu shadow).
- **MongoDB.** The `mongo` exception for CVE-2026-136270 (line ~160, expires 2027-03-12) matches no finding of `mongo:7.0.50` anymore.
- **Not bumped:**
  - `certbot` v5.12.1 changes nothing.
  - `grafana` 13.4.0 has 140 findings against 133 on 13.3.3.
  - Every other image is already on its newest patch tag of its line.

## Changes

1. **`docker-compose.full.yml`:** `image: grafana/alloy:v1.23.0`.
2. **`README.md`:**
   - the image table row (~line 375): the tag, and the size if it changed (`docker image ls`);
   - the pin table row (~line 478): `v1.23.0` and the digest above. Keep the "none (new, REV-269)" column as the other rows handle a bump. Look at how an earlier bump was recorded (for example the mongo row) and follow it.
3. **`scripts/__tests__/docker-scan.spec.ts`:** the fixture `'grafana/alloy:v1.22.1'` (line ~42) becomes `v1.23.0`.
4. **`security/image-scan-ignore.yml`:**
   - Delete the seven alloy entries whose findings are gone:
     - six with `package: stdlib` (97044, 97047, 97048, 97049, 97050, 97053; lines ~469–503);
     - GHSA-vf52-ppm4-c35w (line ~98).
   - Delete the mongo CVE-2026-136270 entry.
   - Keep the four alloy entries that still match: 97044 and 97047 in `golang.org/x/net`, and 150246 in `login` and `passwd`.
   - In those four, change the image version their reason names from `v1.22.1` to `v1.23.0` and the "checked" date to 2026-12-17. Keep `added` and `expires`.
   - If the header comment states a count of entries, fix it.
5. **Nothing else.** If `deploy/alloy/config.alloy` needs a change for v1.23.0, stop and report it before changing it. The release notes from v1.22 to v1.23 may deprecate something; check the container log for warnings.

## Verification

1. **Scan:**
   - `npm run docker:scan -- --only grafana/alloy`, in the default fail mode: exit 0, with 4 ignored and 0 failing.
   - Then the full `npm run docker:scan` with the app images. Build them first with `npm run docker:build` if `revamp-*:local` is missing. It must exit 0, with no "expired" and no unused-entry surprises.
   - If the app images can't be built, run `--only` for each third-party image and say so.
2. **Alloy starts under the hardening, on a throw-away compose project.** Never use `revamp-stack` or `revamp-mongo`. Use for example `docker compose -p revamp-rev289-alloy -f docker-compose.full.yml --profile monitoring up -d alloy`:
   - `depends_on` brings up `docker-socket-proxy` and Loki;
   - if the file needs env values or secret files to render, give them on the command line or as temp files in the scratchpad, never by reading `.env`.
   - It passes when:
     - `alloy` reaches `healthy`;
     - `docker logs` shows no errors or deprecation warnings for our config;
     - `docker inspect` shows user `473:473`, `ReadonlyRootfs: true`, `CapDrop: [ALL]` and `no-new-privileges`.
   - Then `docker compose -p revamp-rev289-alloy ... down -v`.
   - If the project can't be started without touching shared resources, run the image alone: `docker run --rm --user 473:473 --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp --tmpfs /var/lib/alloy/data:uid=473,gid=473 -v $PWD/deploy/alloy/config.alloy:/etc/alloy/config.alloy:ro grafana/alloy:v1.23.0 fmt /etc/alloy/config.alloy`. That checks the config parses, but not health. Report which you did.
3. **`npm run stack:test`:** must pass. It doesn't start the monitoring profile, but it proves nothing else broke.
4. **Gates:**
   - `npm audit --audit-level=high`;
   - `npm run format:check`;
   - `npm run build:packages`;
   - `npm run typecheck`;
   - `npm run lint`: 0 errors, 9 warnings;
   - `npm test`, including `deploy/__tests__/deployment.spec.ts` (floating tags) and the ignore-file test in `docker-scan.spec.ts`;
   - `npm run build`.

## Docs

- **In the PR:** the README rows above.
- **After the merge (Opus):** in `../Revamp-docs/containerization-expertise.md`, if it names the alloy version, then `docs:index`.

## Steps for the implementer (Sonnet)

1. Read this plan, then `docker-compose.full.yml` (the alloy service), `deploy/alloy/config.alloy`, `security/image-scan-ignore.yml` and the README rows.
2. Run `npm install` in the worktree.
3. Make one commit, `chore(REV-289): bump grafana/alloy to v1.23.0, drop eight scan exceptions it no longer needs`, with the Sonnet co-author line. Don't push.
4. Rules:
   - Use foreground or background Bash only, never Monitor. Kill only your own PIDs and containers; remove only the compose project you created.
   - No `git stash`. No `npm ci` in the main checkout.
   - Never touch `revamp-mongo`, `revamp-stack` or the dev data. Never read `.env`.
   - Don't use ports 4000, 5173, 4100 or 5174. If the monitoring ports (3000, 9090, 3100) are taken, don't publish them: the check needs only health.
   - The shell is zsh: no word-splitting of `$var` (use `eval`).
   - Never `docker image prune -a` or `builder prune -a`.
   - Report every deviation.

**Report:**
- the commit;
- the entries removed (id, image, package) and the four kept;
- the scan outputs (alloy alone, and the full or per-image runs);
- how alloy was started and its health, `docker inspect` facts and log warnings;
- the `stack:test` result;
- the gate numbers.
