# syntax=docker/dockerfile:1
# ==========================================
# 1. Builder and production dependencies (REV-266)
# ==========================================
# `base` is the shared base image (docker/base/Dockerfile, bookworm flavor): dependencies installed and the
# shared packages built. Compose passes it as the named build context `base`; a manual build passes
# `--build-context base=docker-image://revamp-node-base:bookworm-local` after `npm run docker:base`.
# The production dependencies are pruned in a stage that does not read the app source, so a source change
# leaves that layer cached.
FROM base AS prod-deps

# REV-305: sharp installs a build per C library; this image is glibc, so the musl builds (`linuxmusl`) and the
# WebAssembly fallback (`wasm32`) are never loaded. Removed here, before the runner copies node_modules: a later
# layer would only hide them.
RUN rm -rf apps/api apps/dashboard && npm prune --omit=dev \
    && find node_modules/@img -maxdepth 1 \( -name '*linuxmusl*' -o -name '*wasm32*' \) -exec rm -rf {} +

FROM base AS builder

COPY apps/workers ./apps/workers

RUN npm run build --workspace=@revamp/workers

# ==========================================
# 2. Production Runner with Playwright Chromium (REV-217)
# ==========================================
# A slim Node base plus the one browser the audits launch. The headless shell is enough:
# browser.service.ts always starts Chromium with `headless: true`. The browser build comes from the
# installed Playwright version (node_modules), so the library and the browser cannot drift apart.
FROM node:22.24.0-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

# Dependencies change rarely: copy them, then install the browser, before the frequently changing dist
COPY --from=prod-deps /app/package.json ./package.json
COPY --from=prod-deps /app/node_modules ./node_modules

# REV-267: the runtime only ever runs `node`, so npm, npx and corepack go (their bundled dependencies are what the image
# CVE scan reports in a Node image). Debian security updates that the Node image has not picked up yet are applied
# (`apt-get upgrade`), so the scan's fixable findings in the base packages are gone at build time.
# System libraries and the headless shell in one layer; the apt lists and caches are removed in it
#
# REV-305: what Playwright installs that the headless shell never loads is removed in the same layer. Keep `apt-get`
# out of everything after the purge: apt would try to repair the dependencies it breaks.
#   libgl1-mesa-dri    Mesa's software OpenGL drivers; headless Chromium renders (WebGL too) with its own ANGLE and
#                      SwiftShader, which ship in /ms-playwright
#   libllvm15          the compiler those drivers use; nothing else links it
#   libz3-4            the solver only libllvm15 links
#   libedit2           line editing, only for libllvm15
#   libelf1            ELF reader, only for libgl1-mesa-dri
#   libsensors5,       hardware sensors, only for libgl1-mesa-dri
#   libsensors-config
#   libdrm-amdgpu1,    GPU-specific kernel interfaces, only for libgl1-mesa-dri; the container has no GPU
#   libdrm-nouveau2,
#   libdrm-radeon1
#   libxml2            XML parser, only for libllvm15
#   libicu72           Unicode (ICU) data, only for libxml2; node and the headless shell carry their own ICU
#   ffmpeg             Playwright uses it only to record video, which the audit never does
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    && apt-get update && apt-get upgrade -y --no-install-recommends \
    && node node_modules/playwright/cli.js install --with-deps --only-shell chromium \
    && dpkg --purge --force-depends libgl1-mesa-dri libllvm15 libz3-4 libedit2 libelf1 libsensors5 libsensors-config libdrm-amdgpu1 libdrm-nouveau2 libdrm-radeon1 libxml2 libicu72 \
    && rm -rf /ms-playwright/ffmpeg-* \
    && rm -rf /var/lib/apt/lists/* /root/.cache /tmp/* \
    && chmod -R a+rX /ms-playwright

# Compiled distribution bundles
COPY --from=prod-deps /app/packages/shared-types/dist ./packages/shared-types/dist
COPY --from=prod-deps /app/packages/shared-types/package.json ./packages/shared-types/package.json
COPY --from=prod-deps /app/packages/validation/dist ./packages/validation/dist
COPY --from=prod-deps /app/packages/validation/package.json ./packages/validation/package.json
COPY --from=prod-deps /app/packages/db/dist ./packages/db/dist
COPY --from=prod-deps /app/packages/db/package.json ./packages/db/package.json
COPY --from=builder /app/apps/workers/dist ./apps/workers/dist
COPY --from=builder /app/apps/workers/package.json ./apps/workers/package.json

# The workers serve no API. They declare 9101, the Prometheus metrics port (METRICS_PORT), reached only on the compose
# network; no compose file publishes it. They touch /tmp/revamp-workers-heartbeat while MongoDB and Redis are
# connected (apps/workers/src/services/heartbeat.ts), and Docker watches that file.
USER node

EXPOSE 9101

HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD test -n "$(find /tmp/revamp-workers-heartbeat -mmin -1 2>/dev/null)" || exit 1

CMD ["node", "apps/workers/dist/index.js"]
