#!/usr/bin/env bash
# ==============================================================================
# REV-211: what the deploy key may run
# ==============================================================================
# server-setup.sh installs this as /usr/local/sbin/revamp-ssh-gate and binds the deploy key to it with
#   command="/usr/local/sbin/revamp-ssh-gate",restrict ssh-ed25519 ...
# sshd then runs this script for every login with that key and puts what the client asked for into
# SSH_ORIGINAL_COMMAND. Only the one command the CI deploy job sends is allowed (a checkout path, a 40-character commit,
# deploy.sh with its two optional registry flags); anything else, and any interactive login, is refused.
#
# `--check` validates SSH_ORIGINAL_COMMAND and exits without running it (used by the tests; a client cannot add arguments).
set -euo pipefail

command_line="${SSH_ORIGINAL_COMMAND:-}"
allowed='^set -e; cd [A-Za-z0-9_./-]+; git fetch origin main; git merge --ff-only [0-9a-f]{40}; \./deploy/deploy\.sh --skip-pull( --registry-login-stdin( --registry-user [A-Za-z0-9_-]+)?)?$'

if ! [[ "${command_line}" =~ ${allowed} ]]; then
    echo "revamp-ssh-gate: this key may only run the deployment." >&2
    exit 126
fi

if [ "${1:-}" = "--check" ]; then
    exit 0
fi

exec /bin/bash -c "${command_line}"
