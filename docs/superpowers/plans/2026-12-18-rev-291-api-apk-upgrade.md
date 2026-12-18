# REV-291: the API image applies Alpine security updates at build time

- **Ticket:** [REV-291](https://linear.app/revamp-proect/issue/REV-291/containers-api-image-fails-the-scan-on-busybox-cve-2026-124747-apply) (Bug, Urgent: `main` is red and doesn't deploy).
- **Branch:** `ymorpheus/rev-291-api-apk-upgrade`.
- **Worktree:** `../Revamp-dev-rev291`.

## Findings (Opus, 18 December 2026)

The scan on `main` (run 50301882521, `Stack test`, for 1cdd82c) failed on CVE-2026-124747 (HIGH, BusyBox), published today between the PR run and the main run. It shows up in `busybox`, `busybox-binsh` and `ssl_client`.

| Image | Installed → fixed | Result |
|---|---|---|
| **`revamp-api:test`** (`node:22.24.0-alpine`, Alpine 3.25.1) | 1.38.0-r9 → r12 | **fail**: our own images always fail |
| `nginx:1.30.9-alpine` | 1.37.0-r31 → r35 | warn (third party, REV-288) |
| `grafana/grafana:13.3.3` | r31 → r35 | warn |
| `tecnativa/docker-socket-proxy:v0.5.0` | r31 → r35 | warn |
| `ghcr.io/google/cadvisor:v0.61.1` | r30 → r34 | warn |
| `certbot/certbot:v5.11.0` | r30 → r34 | warn |
| `redis:7.2.17-alpine` | r20 → r24 | warn |

`revamp-dashboard` passed because its runner runs `apk upgrade --no-cache` (REV-267). The API runner doesn't. The workers image is Debian and already runs `apt-get upgrade`.

The third-party warnings don't block anything today. The weekly scheduled run on Monday 21 December fails on them, though. Yesterday's REV-286 follow-up set the pattern for this exact case (CVE-2026-38754, also BusyBox): 30-day entries narrowed by image and package, "bump when upstream rebuilds".

## Changes

### 1. `apps/api/Dockerfile`, runner stage

Directly after `FROM node:22.24.0-alpine AS runner` and `WORKDIR`/`ENV`, before the npm removal (all still as root):

```dockerfile
# REV-291: Alpine security updates the node image has not picked up yet (BusyBox CVE-2026-124747 on 18 Dec 2026) are applied
# at build time, as the dashboard runner does (REV-267), so a fixed base-package finding never blocks `main`. This means the
# image is not bit-for-bit reproducible from the pinned tag alone.
RUN apk upgrade --no-cache
```

`USER node` stays after it.

### 2. `deploy/__tests__/deployment.spec.ts`

Next to the dashboard assertions in the same test, assert that the API runner:
- contains `apk upgrade --no-cache`;
- runs it before `USER node`.

Use `runnerOf('api')`.

### 3. `security/image-scan-ignore.yml`

Add a block at the end, in the exact style of the "REV-286 follow-up (2026-12-17)" block:

```yaml
  # REV-291 (2026-12-18): CVE-2026-124747 in Alpine's busybox, published 2026-12-18. A fixed Alpine package exists; these
  # upstream images are not rebuilt with it yet. 30-day entries: bump each image when upstream rebuilds it.
```

- **What it covers:** for each of the six third-party images (`image:` is the repository without the tag, as the existing entries write it), one entry per package: `busybox`, `busybox-binsh`, `ssl_client`. That makes 18 entries.
- **Each entry:**
  - `id: CVE-2026-124747`;
  - a `reason` naming the fixed version for that image (from the table above) and "checked 2026-12-18";
  - `added: 2026-12-18`, `expires: 2027-01-17`.
- **Format:** before writing, check how an existing `ssl_client` entry spells the package, if one exists.
- **Header:** if it states a count, update it.

No entry for `revamp-api`: the fix is the upgrade.

### 4. `README.md`

- **Image table row of `revamp-api`:** the base column becomes `node:22.24.0-alpine` (plus `apk upgrade`), the way the dashboard row says it.
- **The REV-267 paragraph** that says "the workers runner applies Debian security updates and the dashboard runner Alpine ones": add the API runner (REV-291).
- **Size:** if the image size changes noticeably, update the 216 MB figure from `docker image inspect` of your local build, and say so.

## Verification

1. **Build and scan locally:** `npm run docker:scan -- --only revamp-api`, or the way the script builds or takes a local image; read `scripts/docker-scan.mjs` and the README. It must report 0 failing for `revamp-api`. If the scan needs a freshly built `:test` image, build it the way `stack:test` does, or run `npm run stack:test`. That uses its own throw-away project, never `revamp-stack` or `revamp-mongo`.
2. **The ignores:** the full scan in default mode, `npm run docker:scan`, would still fail on our old local images (known). Instead, run the scan on the six third-party images with `--third-party fail` and check that CVE-2026-124747 no longer shows as failing for them. If the script can't select images like that, report what you ran.
3. **Gates, all from the worktree root:**
   - `npm audit --audit-level=high`;
   - `npm run format:check`;
   - `npm run build:packages`;
   - `npm run typecheck`;
   - `npm run lint` (0 errors, 9 warnings);
   - `npm test`;
   - `npm run build`.

   No `test:e2e`: no app code changes.
4. **Commit:** `fix(REV-291): API image applies Alpine security updates at build time; 30-day exceptions for BusyBox CVE-2026-124747 in third-party images`, with the Sonnet co-author line.

## Hard rules for the implementer

- Work only in `../Revamp-dev-rev291` on this branch. Never `git stash`. Never `npm ci` in the main checkout (in the worktree it's fine if `node_modules` is missing). Never read `.env`.
- Never touch `revamp-mongo`, `revamp-stack` or the dev data. Never `docker image prune -a` or `builder prune -a`.
- Use foreground or background Bash only, never Monitor. Kill only the PIDs you started.
- Temp files go in `/private/tmp/claude-501/s/294128955918/scratchpad/rev291-impl`.
- Don't push and don't touch Linear. Report every deviation from this plan.
