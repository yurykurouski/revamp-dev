# syntax=docker/dockerfile:1
# ==========================================
# REV-266: the shared base image of the API, the workers and the dashboard build
# ==========================================
# It holds what those three builds have in common and what changes rarely: the whole npm workspace installed
# with `npm ci` and the shared packages (@revamp/shared-types, @revamp/validation, @revamp/db) compiled to
# their `dist`. An app Dockerfile starts `FROM base`, adds only its own source and compiles it, so a change to
# an app's source never reinstalls dependencies or rebuilds the packages.
#
# Two flavors, one per C library, because `sharp` (workers) and `msgpackr-extract` (bullmq) install native
# builds per libc and one node_modules cannot serve both:
#   alpine   (node:22.24.0-alpine, musl)           -> API and dashboard
#   bookworm (node:22.24.0-bookworm-slim, glibc)   -> workers (Playwright's Chromium needs glibc)
#
# It is a build stage only: it is never run and never ships. The tag is `<variant>-<hash12>`, a hash of the
# lockfile, the manifests, the packages and this file (scripts/lib/docker-images.mjs), so it is rebuilt exactly
# when one of those changes. How it reaches an app build:
#   * docker-compose.full.yml: `additional_contexts: base: service:base-<variant>` (built first by compose)
#   * docker-compose.prod.yml and CI: `additional_contexts: base: docker-image://${REVAMP_BASE_<VARIANT>}`
#     (set by `node scripts/docker-images.mjs base`, pulled from GHCR when already pushed)
#   * a manual build: `npm run docker:base`, then `--build-context base=docker-image://revamp-node-base:<variant>-local`
ARG NODE_IMAGE=node:22.24.0-alpine
FROM ${NODE_IMAGE}

WORKDIR /app

# Manifests first: the install layer is reused until a manifest or the lockfile changes.
# One COPY per workspace, no globs (a glob would flatten the directories). deployment.spec.ts checks that
# every workspace under apps/ and packages/ has its line here.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/validation/package.json ./packages/validation/
COPY packages/db/package.json ./packages/db/
COPY apps/api/package.json ./apps/api/
COPY apps/workers/package.json ./apps/workers/
COPY apps/dashboard/package.json ./apps/dashboard/

# REV-220: BuildKit keeps npm's download cache between builds, so a changed lockfile re-downloads only what changed
RUN --mount=type=cache,target=/root/.npm npm ci

# The shared packages, compiled once for every app
COPY packages ./packages
RUN npm run build --workspace=@revamp/shared-types && \
    npm run build --workspace=@revamp/validation && \
    npm run build --workspace=@revamp/db
