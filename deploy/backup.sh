#!/usr/bin/env bash
# ==============================================================================
# REV-211: daily backup of the database and the stored files, kept on the server
# ==============================================================================
# Usage: deploy/backup.sh            (server-setup.sh runs it daily from cron)
# Environment: BACKUP_DIR (default /var/backups/revamp), BACKUP_KEEP (default 7)
#
# Writes mongo-<UTC time>.archive.gz (mongodump of the revamp database as revamp_app, which holds readWrite on it; the
# password is read inside the container from its secret file, never from a command line) and
# storage-<UTC time>.tar.gz (the MinIO volume), then removes all but the newest BACKUP_KEEP of each kind.
# No copy leaves the server (REV-299 decision, README). Restore: deploy/restore.sh (README, "Backups and restore").
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/backups/revamp}"
BACKUP_KEEP="${BACKUP_KEEP:-7}"
MONGO_CONTAINER="${MONGO_CONTAINER:-revamp-prod-mongo}"
STORAGE_VOLUME="${STORAGE_VOLUME:-revamp-prod-minio-data}"
# Any image that has tar works; the MongoDB image is already on the server
TAR_IMAGE="${TAR_IMAGE:-mongo:7.0.50}"

if ! [[ "${BACKUP_KEEP}" =~ ^[1-9][0-9]*$ ]]; then
    echo "BACKUP_KEEP must be a positive number." >&2
    exit 2
fi

umask 077
mkdir -p "${BACKUP_DIR}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
mongo_file="${BACKUP_DIR}/mongo-${stamp}.archive.gz"
storage_file="${BACKUP_DIR}/storage-${stamp}.tar.gz"

# A failed dump leaves no half file that a restore could mistake for a good one
cleanup_partial() {
    rm -f "${mongo_file}.partial" "${storage_file}.partial"
}
trap cleanup_partial EXIT

docker exec "${MONGO_CONTAINER}" sh -c \
    'mongodump --quiet --archive --gzip --uri "mongodb://revamp_app:$(cat /run/secrets/mongo_app_password | sed -e "s/%/%25/g; s/@/%40/g; s/:/%3A/g; s#/#%2F#g; s/?/%3F/g")@localhost:27017/revamp?authSource=admin"' \
    > "${mongo_file}.partial"
mv "${mongo_file}.partial" "${mongo_file}"

docker run --rm --network none -v "${STORAGE_VOLUME}:/source:ro" -v "${BACKUP_DIR}:/backup" "${TAR_IMAGE}" \
    tar -C /source -czf "/backup/storage-${stamp}.tar.gz.partial" .
mv "${storage_file}.partial" "${storage_file}"

# Keep the newest BACKUP_KEEP of each kind (names sort by time)
for kind in mongo storage; do
    # shellcheck disable=SC2012
    ls -1 "${BACKUP_DIR}/${kind}-"* 2> /dev/null | sort -r | tail -n +$((BACKUP_KEEP + 1)) | while IFS= read -r old; do
        rm -f -- "${old}"
    done
done

echo "Backup written: ${mongo_file} ($(wc -c < "${mongo_file}") bytes), ${storage_file} ($(wc -c < "${storage_file}") bytes)"
