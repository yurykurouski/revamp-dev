#!/usr/bin/env bash
# ==============================================================================
# REV-211: prepares a fresh Ubuntu server for the production stack (run once as root; safe to run again)
# ==============================================================================
# Usage (as root):
#   DEPLOY_PUBLIC_KEY="ssh-ed25519 AAAA... ci-deploy" deploy/server-setup.sh
#
# Environment:
#   DEPLOY_PUBLIC_KEY / DEPLOY_PUBLIC_KEY_FILE   the CI deploy key (public half). Required.
#   DEPLOY_USER (deploy)   APP_DIR (/opt/revamp)   REPO_URL (https://github.com/yurykurouski/Revamp-dev.git)
#   SWAP_SIZE (2G)         SSH_PORT (22)           BACKUP_DIR (/var/backups/revamp)
#
# What it does:
#   1. Docker Engine and the Compose plugin (Docker's own apt repository; Ubuntu's packages when that repository has
#      no build for this release)
#   2. a 2 GB swap file (the server has 3.8 GB of RAM and no swap)
#   3. the `deploy` user: in the docker group, with the CI key bound to /usr/local/sbin/revamp-ssh-gate, so the key can
#      run the deployment and nothing else
#   4. the checkout of the repository in APP_DIR
#   5. ufw: deny incoming except SSH, 80 and 443
#   6. SSH with keys only (refuses to run if no key could log in afterwards)
#   7. unattended security upgrades (no automatic reboot)
#   8. a rule that drops container traffic to the cloud metadata address 169.254.169.254, kept by a systemd unit
#   9. cron: daily backup (03:15) and a daily nginx reload (04:30, picks up a renewed certificate)
set -euo pipefail

DEPLOY_USER="${DEPLOY_USER:-deploy}"
APP_DIR="${APP_DIR:-/opt/revamp}"
REPO_URL="${REPO_URL:-https://github.com/yurykurouski/Revamp-dev.git}"
SWAP_SIZE="${SWAP_SIZE:-2G}"
SSH_PORT="${SSH_PORT:-22}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/revamp}"
METADATA_ADDRESS="169.254.169.254"

log() { echo "[setup] $*"; }

if [ "$(id -u)" -ne 0 ]; then
    echo "Run as root." >&2
    exit 1
fi

deploy_key="${DEPLOY_PUBLIC_KEY:-}"
if [ -z "${deploy_key}" ] && [ -n "${DEPLOY_PUBLIC_KEY_FILE:-}" ]; then
    deploy_key="$(cat "${DEPLOY_PUBLIC_KEY_FILE}")"
fi
if ! [[ "${deploy_key}" =~ ^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp[0-9]+)\ [A-Za-z0-9+/=]+(\ .*)?$ ]]; then
    echo "DEPLOY_PUBLIC_KEY (or DEPLOY_PUBLIC_KEY_FILE) must hold one SSH public key." >&2
    exit 2
fi

export DEBIAN_FRONTEND=noninteractive

# ------------------------------------------------------------------------------
# 1. Docker
# ------------------------------------------------------------------------------
if ! command -v docker > /dev/null 2>&1 || ! docker compose version > /dev/null 2>&1; then
    log "Installing Docker"
    apt-get update -y
    apt-get install -y ca-certificates curl gnupg git cron iptables
    . /etc/os-release
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME:-${VERSION_CODENAME}} stable" \
        > /etc/apt/sources.list.d/docker.list
    if apt-get update -y && apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin; then
        log "Docker installed from Docker's repository"
    else
        log "Docker's repository has no build for ${UBUNTU_CODENAME:-${VERSION_CODENAME}}; using Ubuntu's packages"
        rm -f /etc/apt/sources.list.d/docker.list
        apt-get update -y
        apt-get install -y docker.io docker-compose-v2
    fi
fi
systemctl enable --now docker
apt-get install -y git cron iptables ufw unattended-upgrades > /dev/null

# ------------------------------------------------------------------------------
# 2. Swap
# ------------------------------------------------------------------------------
if ! swapon --show=NAME --noheadings | grep -q .; then
    log "Creating ${SWAP_SIZE} of swap"
    if [ ! -f /swapfile ]; then
        fallocate -l "${SWAP_SIZE}" /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
        chmod 600 /swapfile
        mkswap /swapfile > /dev/null
    fi
    swapon /swapfile
fi
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
# Prefer RAM, use swap only under pressure
echo 'vm.swappiness=10' > /etc/sysctl.d/99-revamp-swap.conf
sysctl -q -p /etc/sysctl.d/99-revamp-swap.conf

# ------------------------------------------------------------------------------
# 3. The deploy user and its key
# ------------------------------------------------------------------------------
if ! id "${DEPLOY_USER}" > /dev/null 2>&1; then
    log "Creating user ${DEPLOY_USER}"
    adduser --disabled-password --gecos "" "${DEPLOY_USER}"
fi
usermod -aG docker "${DEPLOY_USER}"

install -m 0755 "$(dirname "${BASH_SOURCE[0]}")/ssh-gate.sh" /usr/local/sbin/revamp-ssh-gate
home="$(getent passwd "${DEPLOY_USER}" | cut -d: -f6)"
install -d -m 700 -o "${DEPLOY_USER}" -g "${DEPLOY_USER}" "${home}/.ssh"
# The key can run the deployment and nothing else: no shell, no forwarding, no other command
printf 'command="/usr/local/sbin/revamp-ssh-gate",restrict %s\n' "${deploy_key}" > "${home}/.ssh/authorized_keys"
chown "${DEPLOY_USER}:${DEPLOY_USER}" "${home}/.ssh/authorized_keys"
chmod 600 "${home}/.ssh/authorized_keys"

# ------------------------------------------------------------------------------
# 4. The checkout
# ------------------------------------------------------------------------------
if [ ! -d "${APP_DIR}/.git" ]; then
    log "Cloning ${REPO_URL} into ${APP_DIR}"
    mkdir -p "${APP_DIR}"
    chown "${DEPLOY_USER}:${DEPLOY_USER}" "${APP_DIR}"
    sudo -u "${DEPLOY_USER}" git clone "${REPO_URL}" "${APP_DIR}"
fi

# ------------------------------------------------------------------------------
# 5. Firewall
# ------------------------------------------------------------------------------
ufw default deny incoming > /dev/null
ufw default allow outgoing > /dev/null
ufw allow "${SSH_PORT}/tcp" > /dev/null
ufw allow 80/tcp > /dev/null
ufw allow 443/tcp > /dev/null
ufw --force enable > /dev/null
log "ufw: ${SSH_PORT}, 80 and 443 open"

# ------------------------------------------------------------------------------
# 6. SSH with keys only
# ------------------------------------------------------------------------------
# Not before someone can still log in: a key for root or for the deploy user must exist
if ! { [ -s /root/.ssh/authorized_keys ] || [ -s "${home}/.ssh/authorized_keys" ]; }; then
    echo "No SSH key is installed for root or ${DEPLOY_USER}; refusing to turn passwords off." >&2
    exit 1
fi
install -d -m 755 /etc/ssh/sshd_config.d
cat > /etc/ssh/sshd_config.d/10-revamp.conf <<'SSHD'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
PubkeyAuthentication yes
SSHD
sshd -t
systemctl reload ssh 2> /dev/null || systemctl reload sshd

# ------------------------------------------------------------------------------
# 7. Unattended security upgrades
# ------------------------------------------------------------------------------
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'APT'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT
cat > /etc/apt/apt.conf.d/52revamp-unattended <<'APT'
Unattended-Upgrade::Automatic-Reboot "false";
APT

# ------------------------------------------------------------------------------
# 8. Containers cannot reach the cloud metadata address
# ------------------------------------------------------------------------------
# A signed-in user can point an audit at any address; this keeps the answer of the provider's metadata service out of
# reach of the workers. DOCKER-USER is the chain Docker evaluates first for container traffic and never flushes.
cat > /etc/systemd/system/revamp-block-metadata.service <<UNIT
[Unit]
Description=Drop container traffic to the cloud metadata address
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'iptables -C DOCKER-USER -d ${METADATA_ADDRESS} -j DROP 2>/dev/null || iptables -I DOCKER-USER 1 -d ${METADATA_ADDRESS} -j DROP'
ExecStop=/bin/sh -c 'iptables -D DOCKER-USER -d ${METADATA_ADDRESS} -j DROP 2>/dev/null || true'

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable revamp-block-metadata.service > /dev/null
systemctl restart revamp-block-metadata.service
log "container traffic to ${METADATA_ADDRESS} is dropped"

# ------------------------------------------------------------------------------
# 9. Backups and the nginx reload
# ------------------------------------------------------------------------------
install -d -m 700 -o "${DEPLOY_USER}" -g "${DEPLOY_USER}" "${BACKUP_DIR}"
touch /var/log/revamp-cron.log
chown "${DEPLOY_USER}:${DEPLOY_USER}" /var/log/revamp-cron.log
cat > /etc/cron.d/revamp <<CRON
# REV-211: written by deploy/server-setup.sh
15 3 * * * ${DEPLOY_USER} cd ${APP_DIR} && BACKUP_DIR=${BACKUP_DIR} ./deploy/backup.sh >> /var/log/revamp-cron.log 2>&1
30 4 * * * ${DEPLOY_USER} docker exec revamp-prod-nginx nginx -s reload >> /var/log/revamp-cron.log 2>&1
CRON
chmod 644 /etc/cron.d/revamp

log "Done. Next: create ${APP_DIR}/.env.production (from .env.production.example), then deploy."
