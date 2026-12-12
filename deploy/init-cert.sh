#!/usr/bin/env bash
# ==============================================================================
# REV-211: the first Let's Encrypt certificate, before nginx exists
# ==============================================================================
# nginx cannot start without a certificate, and the certbot service renews one that exists, so the first one is
# requested here with certbot's own web server on port 80 (nothing else may use port 80 at that moment).
#
# Usage: DASHBOARD_HOST=... FILES_HOST=... CERTBOT_EMAIL=... deploy/init-cert.sh
#   CERTBOT_STAGING=1   use Let's Encrypt's staging service (a test certificate that browsers do not trust)
#
# One certificate named `revamp` holds both host names, in the volume revamp-letsencrypt-certs (the one
# docker-compose.prod.yml mounts). Idempotent: when that certificate already covers both names, nothing happens and
# port 80 is not touched, so deploy.sh can call it on every deployment.
set -euo pipefail

CERTBOT_IMAGE="${CERTBOT_IMAGE:-certbot/certbot:v5.11.0}"
CERT_VOLUME="${CERT_VOLUME:-revamp-letsencrypt-certs}"
CERT_NAME="revamp"

DASHBOARD_HOST="${DASHBOARD_HOST:-}"
FILES_HOST="${FILES_HOST:-}"
CERTBOT_EMAIL="${CERTBOT_EMAIL:-}"

if [ -z "${DASHBOARD_HOST}" ] || [ -z "${FILES_HOST}" ]; then
    echo "DASHBOARD_HOST and FILES_HOST must be set." >&2
    exit 2
fi
for name in "${DASHBOARD_HOST}" "${FILES_HOST}"; do
    if ! [[ "${name}" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]]; then
        echo "Not a plain host name: ${name}" >&2
        exit 2
    fi
done

existing="$(docker run --rm -v "${CERT_VOLUME}:/etc/letsencrypt" "${CERTBOT_IMAGE}" certificates --cert-name "${CERT_NAME}" 2> /dev/null || true)"
# certbot 5 prints "Identifiers:", older versions "Domains:"; compare whole names, not substrings.
cert_lists() {
    printf '%s\n' "${existing}" | HOST="$1" awk '
        /^[[:space:]]*(Domains|Identifiers):/ {
            for (i = 2; i <= NF; i++) if ($i == ENVIRON["HOST"]) found = 1
        }
        END { exit found ? 0 : 1 }'
}
if cert_lists "${DASHBOARD_HOST}" && cert_lists "${FILES_HOST}"; then
    echo "Certificate ${CERT_NAME} already covers ${DASHBOARD_HOST} and ${FILES_HOST}; nothing to do."
    exit 0
fi

if [ -z "${CERTBOT_EMAIL}" ]; then
    echo "CERTBOT_EMAIL is needed to request the first certificate (set it in .env.production)." >&2
    exit 2
fi

args=(certonly --standalone --non-interactive --agree-tos --expand --cert-name "${CERT_NAME}" -m "${CERTBOT_EMAIL}" -d "${DASHBOARD_HOST}" -d "${FILES_HOST}")
if [ "${CERTBOT_STAGING:-0}" = "1" ]; then
    args+=(--staging)
fi

echo "Requesting a certificate for ${DASHBOARD_HOST} and ${FILES_HOST} (port 80 must be free and both names must point to this server)..."
docker run --rm -p 80:80 -v "${CERT_VOLUME}:/etc/letsencrypt" "${CERTBOT_IMAGE}" "${args[@]}"
echo "Certificate ${CERT_NAME} issued."
