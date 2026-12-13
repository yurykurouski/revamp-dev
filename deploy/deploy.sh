#!/usr/bin/env bash
# ==============================================================================
# Revamp SaaS - Production Deployment Script
# ==============================================================================
# Moves the production server to one release (a commit), and back to the previous one when the new one is not healthy.
#
# Usage: ./deploy/deploy.sh [--skip-pull] [--registry-login-stdin [--registry-user NAME]]
#
#   --skip-pull              do not `git pull` first (CI has already moved the checkout to the gated commit)
#   --registry-login-stdin   read a short-lived GHCR token from the FIRST LINE OF STDIN and use it for this run's image
#                            pull only. It never appears on a command line, is not written to the server's Docker
#                            config (a temporary config directory is used and removed), and is not stored.
#   --registry-user NAME     the user name that goes with the token (default: github-actions)
#
# The images are built and pushed by CI (ghcr.io/<owner>/revamp-<app>:<commit>); this script pulls them, never builds.
# The release in use is kept in .release/current, the one before it in .release/previous.
# Environment (for tests and special cases): IMAGE_TAG (default: the short commit), HEALTH_RETRIES, HEALTH_RETRY_DELAY.
#
# REV-276: besides the readable log it prints lines `DEPLOY_RESULT key=value` (host, release, previous, migrations,
# outcome) that the CD job reads for its summary and its public check. Exactly one `outcome` line is printed per run:
# deployed, rolled_back, rollback_failed, failed_no_previous or failed_before_switch (a preflight, pull or migration
# failure: the running release was never touched). `migrations` is applied:<n> (the new release's migration step applied
# n migrations: its last line `[Migrate] applied <n>`), none (n is 0) or failed.
# ==============================================================================

set -euo pipefail

# ANSI color codes for readable output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

log_info() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

log_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

log_warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

log_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# REV-276: one `DEPLOY_RESULT key=value` line per fact; the EXIT trap prints the outcome when no path printed one
OUTCOME_PRINTED=false
result() {
    if [ "$1" = outcome ]; then
        OUTCOME_PRINTED=true
    fi
    echo "DEPLOY_RESULT $1=$2"
}

DOCKER_CONFIG_DIR=""
MIGRATE_LOG=""
cleanup() {
    if [ -n "${DOCKER_CONFIG_DIR}" ]; then
        rm -rf "${DOCKER_CONFIG_DIR}"
    fi
    if [ -n "${MIGRATE_LOG}" ]; then
        rm -f "${MIGRATE_LOG}"
    fi
    if [ "${OUTCOME_PRINTED}" = false ]; then
        result outcome failed_before_switch
    fi
}
trap cleanup EXIT

SKIP_PULL=false
LOGIN_STDIN=false
REGISTRY_USER="github-actions"
while [ "$#" -gt 0 ]; do
    case "$1" in
        --skip-pull) SKIP_PULL=true ;;
        --registry-login-stdin) LOGIN_STDIN=true ;;
        --registry-user)
            shift
            REGISTRY_USER="${1:?--registry-user needs a name}"
            ;;
        *)
            log_error "Unknown argument: $1"
            exit 2
            ;;
    esac
    shift
done

# The token is read before anything else, so nothing that runs later can consume it by accident
REGISTRY_TOKEN=""
if [ "$LOGIN_STDIN" = true ]; then
    IFS= read -r REGISTRY_TOKEN || true
    if [ -z "$REGISTRY_TOKEN" ]; then
        log_error "--registry-login-stdin was given but stdin held no token."
        exit 1
    fi
fi

# Determine project root directory (parent of deploy/)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${PROJECT_ROOT}"

COMPOSE=(docker compose -f docker-compose.prod.yml)
REGISTRY="${IMAGE_REGISTRY:-ghcr.io/yurykurouski}"
HEALTH_RETRIES="${HEALTH_RETRIES:-30}"
HEALTH_RETRY_DELAY="${HEALTH_RETRY_DELAY:-3}"

log_info "Initiating Revamp Production Deployment from: ${PROJECT_ROOT}"

# ------------------------------------------------------------------------------
# 1. Preflight System Checks
# ------------------------------------------------------------------------------
log_info "Verifying prerequisites..."

if ! command -v docker &> /dev/null; then
    log_error "Docker is not installed. Run deploy/server-setup.sh first."
    exit 1
fi

if ! docker info &> /dev/null; then
    log_error "Docker daemon is not running or current user lacks permission."
    exit 1
fi

if ! docker compose version &> /dev/null; then
    log_error "Docker Compose v2 plugin is required ('docker compose')."
    exit 1
fi

if [ ! -f ".env.production" ]; then
    log_error ".env.production file is missing in ${PROJECT_ROOT}!"
    log_info "Please copy .env.production.example to .env.production and configure your credentials."
    exit 1
fi

if [ ! -f "docker-compose.prod.yml" ]; then
    log_error "docker-compose.prod.yml manifest not found!"
    exit 1
fi

# The last assignment of KEY wins, like in a shell; surrounding quotes are removed (the same rule as the secrets script)
env_value() {
    grep -E "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=" .env.production | tail -n 1 \
        | sed -E "s/^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=[[:space:]]*//; s/[[:space:]]+\$//; s/^\"(.*)\"\$/\1/; s/^'(.*)'\$/\1/" || true
}

# The API refuses to start without a JWT_SECRET of at least 32 characters (REV-206). Check it here, before the images
# are pulled and the running containers are replaced, so a missing secret cannot take the API down.
JWT_SECRET_VALUE="$(grep -E '^[[:space:]]*JWT_SECRET=' .env.production | tail -n 1 | cut -d= -f2- | tr -d '"'"'"'[:space:]')"
if [ "${#JWT_SECRET_VALUE}" -lt 32 ]; then
    log_error "JWT_SECRET in .env.production is missing or shorter than 32 characters; the API would not start."
    log_info "Generate one with: openssl rand -base64 48"
    exit 1
fi

# REV-211: the stack holds its own data services, so these must be set before anything is replaced
MISSING=""
for name in DASHBOARD_HOST FILES_HOST MONGODB_URI REDIS_URL REDIS_PASSWORD S3_ACCESS_KEY S3_SECRET_KEY \
    MONGO_ROOT_PASSWORD MONGO_APP_PASSWORD MONGO_READ_PASSWORD MONGO_ADMIN_PASSWORD; do
    if [ -z "$(env_value "${name}")" ]; then
        MISSING="${MISSING} ${name}"
    fi
done
if [ -n "${MISSING}" ]; then
    log_error "Missing in .env.production:${MISSING}"
    log_info "See .env.production.example."
    exit 1
fi

# The URIs carry the passwords of the data services; a placeholder or a different password would keep the API from starting
if [[ "$(env_value MONGODB_URI)" == *"<"* ]] || [[ "$(env_value REDIS_URL)" == *"<"* ]]; then
    log_error "MONGODB_URI or REDIS_URL still holds a <PLACEHOLDER> in .env.production."
    exit 1
fi
if [[ "$(env_value MONGODB_URI)" != *"$(env_value MONGO_APP_PASSWORD)"* ]]; then
    log_error "MONGODB_URI does not contain MONGO_APP_PASSWORD: the apps would not be able to sign in to MongoDB."
    exit 1
fi
if [[ "$(env_value REDIS_URL)" != *"$(env_value REDIS_PASSWORD)"* ]]; then
    log_error "REDIS_URL does not contain REDIS_PASSWORD: the apps would not be able to sign in to Redis."
    exit 1
fi

# Warnings only: the stack starts and stays healthy without these, and what needs them fails visibly
if [ -z "$(env_value ANTHROPIC_API_KEY)" ] && [ -z "$(env_value OPENAI_API_KEY)" ] && [ -z "$(env_value GEMINI_API_KEY)" ]; then
    log_warn "No model API key (ANTHROPIC_API_KEY, OPENAI_API_KEY or GEMINI_API_KEY) is set: audits that need a model and page generation will fail with a clear error until one is added."
fi
if [ "$(env_value REGISTRATION_MODE)" != "invite" ]; then
    log_warn "REGISTRATION_MODE is not 'invite': anyone who reaches the sign-up page can create a studio."
fi

log_success "Prerequisites verified."

# REV-220: the secrets of .env.production become Docker secret files, and compose gets an env file without them
log_info "Preparing Docker secrets..."
SECRETS_DIR="${PROJECT_ROOT}/.secrets"
export SECRETS_DIR
export ENV_FILE="${PROJECT_ROOT}/.env.production.runtime"
"${SCRIPT_DIR}/prepare-secrets.sh" .env.production "${SECRETS_DIR}" "${ENV_FILE}"
log_success "Secrets written to .secrets/ (mode 700), runtime env file written without them."

# Compose reads the server names (nginx) from the environment
DASHBOARD_HOST="$(env_value DASHBOARD_HOST)"
FILES_HOST="$(env_value FILES_HOST)"
CERTBOT_EMAIL="${CERTBOT_EMAIL:-$(env_value CERTBOT_EMAIL)}"
export DASHBOARD_HOST FILES_HOST CERTBOT_EMAIL IMAGE_REGISTRY="${REGISTRY}"
result host "${DASHBOARD_HOST}"

# ------------------------------------------------------------------------------
# 2. Git Synchronization (optional via flag)
# ------------------------------------------------------------------------------
if [ "$SKIP_PULL" = false ] && [ -d ".git" ]; then
    log_info "Synchronizing latest changes from main branch..."
    git pull origin main --ff-only || log_warn "Could not fast-forward git pull. Continuing with local code."
else
    log_info "Skipping git pull."
fi

# ------------------------------------------------------------------------------
# 3. Pull the release's images
# ------------------------------------------------------------------------------
# REV-217: the images are versioned with the commit CI built them from
IMAGE_TAG="${IMAGE_TAG:-$(git rev-parse --short=12 HEAD 2> /dev/null || echo local)}"
export IMAGE_TAG
mkdir -p .release
PREVIOUS_TAG=""
if [ -s .release/current ]; then
    PREVIOUS_TAG="$(head -n 1 .release/current)"
fi
log_info "Releasing ${IMAGE_TAG} (running: ${PREVIOUS_TAG:-none})."
result release "${IMAGE_TAG}"
result previous "${PREVIOUS_TAG:-none}"

if [ -n "${REGISTRY_TOKEN}" ]; then
    # A private package needs a login. The login lives in a temporary Docker config that is removed on exit, so the
    # token is never stored on the server.
    DOCKER_CONFIG_DIR="$(mktemp -d)"
    printf '%s' "${REGISTRY_TOKEN}" | DOCKER_CONFIG="${DOCKER_CONFIG_DIR}" docker login "${REGISTRY%%/*}" -u "${REGISTRY_USER}" --password-stdin > /dev/null
    REGISTRY_TOKEN=""
    log_success "Logged in to ${REGISTRY%%/*} for this run."
    log_info "Pulling images (${IMAGE_TAG})..."
    DOCKER_CONFIG="${DOCKER_CONFIG_DIR}" "${COMPOSE[@]}" pull
else
    log_info "Pulling images (${IMAGE_TAG})..."
    "${COMPOSE[@]}" pull
fi
log_success "Images pulled."

# ------------------------------------------------------------------------------
# 4. Certificate (a no-op once it exists) and containers
# ------------------------------------------------------------------------------
"${SCRIPT_DIR}/init-cert.sh"

# REV-276: the database migrations of the new release run with the new image, while the old release still serves, so a
# failed migration changes nothing (the migrations are expand-only: packages/db/AGENTS.md). `compose run` starts the data
# services the API needs when they are not running.
log_info "Running database migrations with release ${IMAGE_TAG}..."
MIGRATE_LOG="$(mktemp)"
if ! "${COMPOSE[@]}" run --rm --no-TTY api node apps/api/dist/scripts/migrate.js --apply --release "${IMAGE_TAG}" 2>&1 | tee "${MIGRATE_LOG}"; then
    log_error "The database migration failed; nothing was switched, release ${PREVIOUS_TAG:-none} keeps running."
    result migrations failed
    result outcome failed_before_switch
    exit 1
fi
MIGRATED="$(sed -n 's/^\[Migrate\] applied \([0-9][0-9]*\).*/\1/p' "${MIGRATE_LOG}" | tail -n 1)"
if [ -n "${MIGRATED}" ] && [ "${MIGRATED}" -gt 0 ]; then
    result migrations "applied:${MIGRATED}"
else
    result migrations none
fi
log_success "Migrations done."

log_info "Launching production containers..."
STARTED=true
"${COMPOSE[@]}" up -d --no-build --remove-orphans || STARTED=false
if [ "${STARTED}" = true ]; then
    # nginx renders its config from the template when it starts, so a changed template or host name needs a restart
    "${COMPOSE[@]}" restart nginx || STARTED=false
fi

# ------------------------------------------------------------------------------
# 5. Smoke Test & Health Check Probe Loop
# ------------------------------------------------------------------------------
probe() {
    docker exec revamp-prod-api node -e "fetch('http://localhost:4000/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))" &> /dev/null
}

wait_healthy() {
    local attempt=0
    while [ "${attempt}" -lt "$1" ]; do
        attempt=$((attempt + 1))
        if probe; then
            return 0
        fi
        log_warn "Healthcheck attempt ${attempt}/$1 pending. Waiting ${HEALTH_RETRY_DELAY}s..."
        sleep "${HEALTH_RETRY_DELAY}"
    done
    return 1
}

log_info "Performing healthcheck probe on REST API (up to $((HEALTH_RETRIES * HEALTH_RETRY_DELAY))s)..."

if [ "${STARTED}" = true ] && wait_healthy "${HEALTH_RETRIES}"; then
    log_success "Healthcheck probe passed! System is operational."

    # Fetch detailed health payload
    docker exec revamp-prod-api node -e "fetch('http://localhost:4000/api/v1/health').then((r) => r.text()).then(console.log)" || true
    echo ""
else
    log_error "Healthcheck failed after ${HEALTH_RETRIES} attempts (or the containers did not start)!"
    log_warn "Displaying last 50 lines of API and Workers logs:"
    "${COMPOSE[@]}" logs --tail 50 api workers || true

    # Back to the release that was running, when there is one
    if [ -n "${PREVIOUS_TAG}" ] && [ "${PREVIOUS_TAG}" != "${IMAGE_TAG}" ]; then
        log_warn "Rolling back to ${PREVIOUS_TAG}..."
        export IMAGE_TAG="${PREVIOUS_TAG}"
        "${COMPOSE[@]}" up -d --no-build --remove-orphans || true
        if wait_healthy "${HEALTH_RETRIES}"; then
            log_warn "Rolled back: release ${PREVIOUS_TAG} is running again. The failed release was not recorded as current."
            result outcome rolled_back
        else
            log_error "The previous release ${PREVIOUS_TAG} is not healthy either. Check the logs."
            result outcome rollback_failed
        fi
    else
        log_error "There is no previous release to roll back to."
        result outcome failed_no_previous
    fi
    exit 1
fi

# The release is only recorded once it is healthy
if [ "${PREVIOUS_TAG}" != "${IMAGE_TAG}" ]; then
    printf '%s\n' "${PREVIOUS_TAG}" > .release/previous
fi
printf '%s\n' "${IMAGE_TAG}" > .release/current
result outcome deployed

# ------------------------------------------------------------------------------
# 6. Cleanup: keep this release and the one before it, remove the older images
# ------------------------------------------------------------------------------
log_info "Removing images older than the previous release..."
for app in api workers dashboard; do
    docker image ls --format '{{.Repository}}:{{.Tag}}' "${REGISTRY}/revamp-${app}" | while IFS= read -r ref; do
        tag="${ref##*:}"
        if [ "${tag}" != "${IMAGE_TAG}" ] && [ "${tag}" != "${PREVIOUS_TAG}" ]; then
            docker image rm "${ref}" > /dev/null || true
        fi
    done
done
docker image prune -f --filter "until=24h" || true

log_success "=== Revamp SaaS Production Deployment Completed Successfully! ==="
