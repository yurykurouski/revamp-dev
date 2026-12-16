# REV-286: the image scan fails on five new Go CVEs in third-party images

Ticket: [REV-286](https://linear.app/revamp-proect/issue/REV-286/ci-image-scan-fails-on-five-new-go-cves-in-third-party-images-cadvisor) (Bug, High). Branch `ymorpheus/rev-286-image-scan-go-cves`, worktree `../Revamp-dev-rev286`.

## Where we are

- **The failure.** The scan step of the required `Stack test` check (`npm run docker:scan`, Trivy, REV-267) fails since 2026-12-16 (first seen on PR #211, run 49876728430).
- **The CVEs.** Five HIGH findings, each with a fixed version:
  - CVE-2026-97044, -97047, -97048, -97049, -97053;
  - in Go's `stdlib` (fixed in 1.26.12 and 1.27.5) and `golang.org/x/net` (fixed in 0.64.0).
- **Where they are.** Inside the Go binaries of six third-party images:

  | Image | Pinned in | Failing |
  | --- | --- | --- |
  | `ghcr.io/google/cadvisor:v0.61.1` | `docker-compose.full.yml` | 7 |
  | `grafana/alloy:v1.22.1` | `docker-compose.full.yml` | 7 |
  | `grafana/grafana:13.3.3` | `docker-compose.full.yml` | 105 (the server and every bundled data-source plugin) |
  | `grafana/loki:3.7.11` | `docker/loki/Dockerfile` (base of `revamp-loki`) | 7 |
  | `prom/prometheus:v3.17.0` | `docker-compose.full.yml` | 14 |
  | `mongo:7.0.50` | `docker/compose/data-services.yml`, `deploy/backup.sh` | 61 (Go tools in the image, e.g. the database tools / `mongosh` helpers) |

- **Our images pass:** api, workers, dashboard.
- **What's upstream** (Docker Hub and GitHub, checked 2026-12-16):
  - `grafana/alloy` v1.23.0 (2026-12-14);
  - the `mongo:7.0.50` tag was **re-pushed** on 2026-12-16 (same tag, new build);
  - nothing newer for cadvisor (v0.61.1, 2026-11-18), grafana (13.3.3, 2026-12-08), loki (3.7.11) or prometheus (v3.17.0, 2026-12-11).

## Decisions

1. **Bump where a clean build exists, ignore narrowly where none does.**
   - For each image, scan the candidate with `npm run docker:scan -- --only <image>` (or Trivy directly, the same flags as the script): the newest patch tag on the same minor line, or the rebuilt same tag.
   - Bump it only if the five CVEs are gone and no new failing finding appears.
   - Never jump a major or minor line for a data service. `mongo` stays on 7.0.x: the production database runs on it.
2. **`mongo:7.0.50` rebuilt under the same tag.**
   - If its current digest scans clean, nothing in the compose files changes; the tag pulls the new build.
   - Update the README's digest column for `mongo` to the new digest, with a note that the tag was rebuilt upstream on 2026-12-16.
   - The production deploy pulls it on the next deploy (`deploy/deploy.sh` pulls). Say so in the PR. Don't touch the production server.
3. **Ignore entries for what is left.**
   - In `security/image-scan-ignore.yml`: one entry per CVE id **and** image (the `image` field always set, `package` set to `stdlib` or `golang.org/x/net` where the finding is only one of them).
   - `added: 2026-12-16`, `expires: 2027-01-15` (30 days, shorter than the file's usual 90, because upstream rebuilds for a Go point release usually come within weeks).
   - **The reason has to be honest.** For example: "Go stdlib / x/net flaw fixed in Go 1.27.5 / x/net 0.64.0 (published 2026-12-16); no `<image>` release built with the fix exists yet. Monitoring-only container on the internal network, not exposed publicly." Use the exposure part only where it's true: read the compose file for each service's networks and ports.
   - Don't claim a flaw can't be exploited. We haven't analysed these CVEs.
   - Group the entries under one comment line naming REV-286 and the expiry plan.
4. **No change to the scan script, its thresholds or the CI workflow.**
5. **Checks that must stay green** after any bump:
   - the deployment tests (`deploy/__tests__/deployment.spec.ts` pins tag patterns and the prod mongo tag), `scripts/__tests__/docker-scan.spec.ts` (it lists the expected images), and the README table;
   - `docker compose config` of dev, full and prod differs only in the bumped tags;
   - `npm run stack:test` passes locally (it builds, smoke-tests and removes the throw-away stack under its own project, so it never touches `revamp-stack` or `revamp-mongo`).

## Steps for the implementer (Sonnet)

1. **Read** this plan, `security/image-scan-ignore.yml`, `scripts/docker-scan.mjs`, the README sections "Image versions and bumping (REV-270)" and the image-scanning section, and the compose files.
2. **Scan each candidate** (step 1 of Decisions) and keep the result table: image, candidate, findings before and after.
3. **Apply the bumps.** Update the tag everywhere it's pinned (the compose files, `docker/loki/Dockerfile`, `deploy/backup.sh` for mongo, the tests that list tags), and the README table (tag and digest).
4. **Add the ignore entries** for the rest.
5. **Run `npm run docker:scan -- --tag local`** over everything (`npm run docker:base` first if the local app images are missing; app images aren't part of this change). It must pass.
6. **Run `npm run stack:test`.**
7. **Gates:** `npm audit --audit-level=high`, `format:check`, `build:packages`, `typecheck`, `lint` (0 errors, 9 warnings), `npm test`, `build`.
8. **One commit**, `fix(REV-286): …`, ending with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Don't push.

**Rules:**
- Foreground or background Bash only, never Monitor. Kill only your own PIDs.
- No `git stash`. No `npm ci` in the main checkout.
- Never touch `revamp-mongo`, `revamp-stack` or the dev data. Never `docker image prune -a` or `builder prune -a`.
- Never read `.env`.
- No SSH to production.
- Report every deviation.

**Report:**
- the scan table;
- each bump with its old and new digest;
- each ignore entry with its reason;
- the scan, stack test and gate results.

## Verification (Opus)

- **Review:** I read the diff and check every ignore entry against the file's rules.
- **The PR's `Stack test` check passes.** Then I rerun PR #211's checks.
- **After the merge,** the production deploy pulls the new images: health and the release.

## Out of scope

- Upgrading any image to a new minor or major line.
- Analysing whether each CVE is reachable in each image.
- Changing the scan policy.
