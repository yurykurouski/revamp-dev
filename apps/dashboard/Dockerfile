# syntax=docker/dockerfile:1
# ==========================================
# 1. Builder (REV-266)
# ==========================================
# `base` is the shared base image (docker/base/Dockerfile, alpine flavor): dependencies installed and the
# shared packages built. Compose passes it as the named build context `base`; a manual build passes
# `--build-context base=docker-image://revamp-node-base:alpine-local` after `npm run docker:base`.
# Only the builder uses it; the runner stays the unprivileged nginx image.
FROM base AS builder

ARG VITE_API_URL=/api/v1
ENV VITE_API_URL=${VITE_API_URL}

COPY apps/dashboard ./apps/dashboard
# REV-176: the privacy page bundles docs/legal/privacy-notice.md (imported with ?raw)
COPY docs/legal ./docs/legal

RUN npm run build --workspace=@revamp/dashboard

# ==========================================
# 2. Production Web Server (Nginx, non-root)
# ==========================================
# REV-217: the unprivileged build runs as user `nginx` (101) and listens on 8080
FROM nginxinc/nginx-unprivileged:1.30.6-alpine AS runner

# REV-267: Alpine security updates the nginx image has not picked up yet are applied at build time, so the image CVE scan's
# fixable findings in the base packages (openssl, libxml2, curl, ...) are gone. The image is unprivileged: this one step runs as root.
USER root
RUN apk upgrade --no-cache

COPY --from=builder --chown=nginx:nginx /app/apps/dashboard/dist /usr/share/nginx/html
COPY --chown=nginx:nginx apps/dashboard/nginx.conf /etc/nginx/conf.d/default.conf

USER nginx

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=3s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:8080/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
