# syntax=docker/dockerfile:1
# ==========================================
# 1. Builder and production dependencies (REV-266)
# ==========================================
# `base` is the shared base image (docker/base/Dockerfile, alpine flavor): dependencies installed and the
# shared packages built. Compose passes it as the named build context `base`; a manual build passes
# `--build-context base=docker-image://revamp-node-base:alpine-local` after `npm run docker:base`.
# The production dependencies are pruned in a stage that does not read the app source, so a source change
# leaves that layer cached.
FROM base AS prod-deps

RUN rm -rf apps/workers apps/dashboard && npm prune --omit=dev

FROM base AS builder

COPY apps/api ./apps/api

RUN npm run build --workspace=@revamp/api

# ==========================================
# 2. Production Runner
# ==========================================
FROM node:22.24.0-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4000

# REV-291: Alpine security updates the node image has not picked up yet (BusyBox CVE-2026-124747 on 18 Dec 2026) are applied
# at build time, as the dashboard runner does (REV-267), so a fixed base-package finding never blocks `main`. This means the
# image is not bit-for-bit reproducible from the pinned tag alone.
RUN apk upgrade --no-cache

# REV-267: the runtime only ever runs `node`, so npm, npx and corepack go: their bundled dependencies (tar, brace-expansion,
# pacote, ...) are what the image CVE scan reports in a Node image, and nothing here needs a package manager
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

# Run as non-root user
USER node

# Copy built runtime dependencies and compiled outputs
COPY --chown=node:node --from=prod-deps /app/package.json ./package.json
COPY --chown=node:node --from=prod-deps /app/node_modules ./node_modules
COPY --chown=node:node --from=prod-deps /app/packages/shared-types/dist ./packages/shared-types/dist
COPY --chown=node:node --from=prod-deps /app/packages/shared-types/package.json ./packages/shared-types/package.json
COPY --chown=node:node --from=prod-deps /app/packages/validation/dist ./packages/validation/dist
COPY --chown=node:node --from=prod-deps /app/packages/validation/package.json ./packages/validation/package.json
COPY --chown=node:node --from=prod-deps /app/packages/db/dist ./packages/db/dist
COPY --chown=node:node --from=prod-deps /app/packages/db/package.json ./packages/db/package.json
COPY --chown=node:node --from=builder /app/apps/api/dist ./apps/api/dist
COPY --chown=node:node --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --chown=node:node --from=builder /app/apps/api/src/public ./apps/api/dist/public

EXPOSE 4000

# REV-217: Node itself probes /health, so the image needs no extra HTTP client
# The Node probe takes about 2 s on a busy machine, so the timeout leaves room for it
HEALTHCHECK --interval=15s --timeout=10s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://localhost:4000/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "apps/api/dist/index.js"]
