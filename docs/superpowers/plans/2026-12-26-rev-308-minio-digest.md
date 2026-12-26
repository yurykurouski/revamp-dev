# REV-308: MinIO pinned to a current Chainguard digest — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The weekly scheduled scan on `main` passes again: the MinIO image moves to a Chainguard digest with no fixable HIGH/CRITICAL finding.

**Architecture:** One image pin in `docker/compose/data-services.yml` (REV-268: the only place data-service images are defined), shared through `extends` by dev, full and prod. The README version table and the pin move together.

**Tech Stack:** Docker Compose, Trivy (`npm run docker:scan`, REV-267/REV-288), Vitest (deploy tests).

**Spec:** Linear REV-308; README "S3 image (REV-244)" (refresh procedure) and "Image versions and bumping".

## Facts measured during planning (26 Dec 2026)

- Current pin `sha256:8f5871e8b468f4495c6c25abd7823e8b41dd8e74eb3c6befc0447a22bcb24ad5` (MinIO `RELEASE.2026-12-10T19-06-49Z`): `npm run docker:scan -- --only cgr.dev/chainguard/minio` gives **6 failing** findings, all HIGH: CVE-2026-136270 and CVE-2026-146838 in `glibc`, `glibc-locale-posix` and `ld-linux` 2.44-r33, fixed in 2.44-r34. The ticket's three findings of 21 Dec have since grown to six.
- `cgr.dev/chainguard/minio:latest` = `sha256:c993248207127cc1e7d551822093bfc1c23b11b23fa27dea9b97544de95571b7` (created 2026-12-22T18:44:18Z, MinIO `RELEASE.2026-12-21T00-09-29Z`). It is an OCI index with `linux/amd64` and `linux/arm64`. The same scan reports **0 failing, 0 ignored, 0 unfixed HIGH/CRITICAL**.
- `mc --version` prints `DEVELOPMENT.GOGET` in both images, so the bundled client is unchanged in form.
- No ignore entry is needed, so `security/image-scan-ignore.yml` is not touched.

## Global Constraints

- New digest exactly `sha256:c993248207127cc1e7d551822093bfc1c23b11b23fa27dea9b97544de95571b7` in all three services (`minio-volume`, `minio`, `minio-init`). Re-pull `:latest` first: if Chainguard has published a newer digest, use it only when its scan also passes, and report the change.
- Change the image only in `docker/compose/data-services.yml`. The `docker compose config` output of `docker-compose.dev.yml`, `docker-compose.yml` and `docker-compose.prod.yml` differs from main in the MinIO image line only (AGENTS.md §3.1.1).
- Never touch `revamp-minio`, `revamp-mongo`, `revamp-redis`, `revamp-stack` or the main checkout's dev project. Run a dev check under your own project name (`-p revamp-rev308-check`) and remove only that project.
- No ignore entries; no blanket rule.

## Review Focus

1. **Existing MinIO volumes:** the server in the new image must start on a volume written by the old one. Production keeps its data across the deploy.
   - *Test:* in Task 1 Step 4, start the old digest on a fresh volume, put an object with `mc`, switch to the new digest, and read the object back.
2. **Bucket init:** `minio-init` must still create the buckets and their policies. The stack test's served demo page covers this, and so does the manual check.
3. **Three services out of step:** a pin bumped in one service and not the others would run two MinIO builds side by side.
   - *Test:* if no deploy test already asserts this, add one in `deployment.spec.ts`. It resolves all three services through `resolvedService` and expects one identical `cgr.dev/chainguard/minio@sha256:` image.
4. **The weekly run's mode:** a manual `workflow_dispatch` scans third-party images in `warn` mode, so a green manual run does not prove the scheduled run passes. The proof is the local scan in default `fail` mode. The ticket's criterion "a manual run of the scheduled scan workflow is green" is met that way, and the PR says so.
5. **Production deploy:** the merge restarts production MinIO on the new image. The demo pages on `FILES_HOST` must still be served afterwards.

---

### Task 1: Bump the digest, verify, document

**Files:**
- Modify: `docker/compose/data-services.yml` (three `image:` lines)
- Modify: `README.md` (the `cgr.dev/chainguard/minio` row of the image-version table: the digest, plus a "REV-308, 26 Dec 2026, MinIO RELEASE.2026-12-21T00-09-29Z" note in the style of the other rows)
- Test: `deploy/__tests__/deployment.spec.ts` (Review Focus 3, only if no such test exists)

- [ ] **Step 1: Same-digest test (Review Focus 3).** Run `grep -n "chainguard" deploy/__tests__/*.ts`. If no test asserts that the three services share one digest, add `it('minio, minio-volume and minio-init run one pinned Chainguard digest (REV-308)')`. It expects the set of resolved `image` values to have size 1 and to match `/^cgr\.dev\/chainguard\/minio@sha256:[0-9a-f]{64}$/`. Run `npx vitest run deploy/__tests__/deployment.spec.ts`. Expected: PASS on main's single digest (it is a guard, not a red test). Then set one service to another digest locally, confirm the test fails, and revert.
- [ ] **Step 2: Bump the pin** in the three services. Then run `docker compose -f <file> config` for the dev, full and prod files, on main and on the branch, and diff them. Only the MinIO image lines may differ. The prod file needs its env vars; use the same placeholder approach `deployment.spec.ts` uses, or `--no-interpolate`.
- [ ] **Step 3: Scan.** Run `npm run docker:scan -- --only cgr.dev/chainguard/minio` in default `fail` mode. Expected: `0 failing, 0 ignored`, exit 0.
- [ ] **Step 4: Upgrade on an existing volume (Review Focus 1).** Use project `revamp-rev308-check` with the `minio` service of `docker-compose.dev.yml`; a dev check needs no `.env` values printed.
  - Start the **old** digest on a fresh volume, wait for healthy, and put an object with `mc` from inside the container.
  - Recreate with the **new** digest on the same volume. Check that it is healthy, the object reads back byte-identical and `minio-init` exits 0.
  - Finish with `docker compose -p revamp-rev308-check ... down -v`.
  - If overriding the image for the "old" run needs an override file, put it in the scratchpad, not the repo.
- [ ] **Step 5: README row** updated as above. Run `npx vitest run deploy/__tests__/container-docs.spec.ts deploy/__tests__/deployment.spec.ts scripts/__tests__/docker-scan.spec.ts`. Expected: PASS.
- [ ] **Step 6: Gates.** Run `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`, all on Node 22. `npm run stack:test` runs in CI (`Stack test`). Run it locally only if the shared `:test` images can be left alone; they can't, since stack:test rebuilds them, so skip it locally and say so.
- [ ] **Step 7: Commit.** `fix(REV-308): MinIO pinned to the current Chainguard digest, the weekly image scan passes again`, with the Co-Authored-By trailer.

### After the merge (main session)

- Deploy and health check. Then check that one demo page on the files host answers 200 (Review Focus 5), and that `docker exec revamp-prod-minio minio --version` (read-only) reports `RELEASE.2026-12-21T00-09-29Z`.
- Docs repo: update the MinIO pin mentions in `containerization-expertise.md` if any, then run `npm run docs:index`.
