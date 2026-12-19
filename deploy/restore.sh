#!/usr/bin/env bash
# ==============================================================================
# REV-299: restores the database (and optionally the stored files) from a backup of deploy/backup.sh
# ==============================================================================
# Usage: deploy/restore.sh --yes [--without-erasures] <mongo-archive> [<storage-archive>]
#   <mongo-archive>    BACKUP_DIR/mongo-<UTC time>.archive.gz
#   <storage-archive>  BACKUP_DIR/storage-<UTC time>.tar.gz (the MinIO volume; omit to keep the current files)
#   --yes              required: the restore REPLACES the database with the backup
#   --without-erasures skip the re-apply of erasures and opt-outs (only when the live database cannot be read at all)
# Environment: BACKUP_DIR (default /var/backups/revamp), MONGO_CONTAINER, API_CONTAINER, WORKERS_CONTAINER,
# MINIO_CONTAINER, STORAGE_VOLUME, TAR_IMAGE, HEALTH_RETRIES, HEALTH_RETRY_DELAY
#
# What it does, in this order:
#   1. refuses without --yes, without an existing mongo archive named like backup.sh names it, or with a storage
#      archive that is not a backup.sh file; prints the backup's time
#   2. exports from the LIVE database, through the API container, every erasure (`privacyrequests`), suppression entry
#      and opt-out recorded at or after the backup's time (privacy-reapply --export; ids, hashes and times only) into a
#      temporary file, mode 600, removed when the script ends. A failed export stops the restore before anything is
#      changed, unless --without-erasures
#   3. takes a fresh backup first (backup.sh, with no rotation) so the restore can be undone
#   4. stops workers and API (MongoDB, Redis and the proxy keep running), and MinIO when files are restored
#   5. mongorestore --drop of the revamp database as revamp_app (readWrite on it is enough; revamp_admin has no insert
#      right). The password is read inside the container from its secret file into a mode-600 config file in /tmp,
#      never into a command line; the archive reaches mongorestore on stdin
#   6. restores the MinIO volume from the storage archive when given (the volume is emptied first)
#   7. starts MinIO and the API, waits until it is healthy, and re-applies the exported file (privacy-reapply --apply):
#      every erasure is run again, suppressions are inserted and opted-out businesses are flagged again. Idempotent.
#      Then it starts the workers. A failed re-apply leaves the workers STOPPED and exits 1: run the same step again
#      (`docker exec -i <api> node apps/api/dist/scripts/privacy-reapply.js --apply < <file>` is printed with the file)
#
# A collection that did not exist in the backup is not dropped (mongorestore only replaces what the archive holds).
# Opt-outs are replayed as the flag and the suppression hash only; refunds and lots of an opt-out after the backup are
# for the operator to reconcile with the payment provider. A backup older than 7 days no longer exists on the server.
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/backups/revamp}"
MONGO_CONTAINER="${MONGO_CONTAINER:-revamp-prod-mongo}"
API_CONTAINER="${API_CONTAINER:-revamp-prod-api}"
WORKERS_CONTAINER="${WORKERS_CONTAINER:-revamp-prod-workers}"
MINIO_CONTAINER="${MINIO_CONTAINER:-revamp-prod-minio}"
STORAGE_VOLUME="${STORAGE_VOLUME:-revamp-prod-minio-data}"
TAR_IMAGE="${TAR_IMAGE:-mongo:7.0.50}"
HEALTH_RETRIES="${HEALTH_RETRIES:-30}"
HEALTH_RETRY_DELAY="${HEALTH_RETRY_DELAY:-3}"
REAPPLY="node apps/api/dist/scripts/privacy-reapply.js"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

usage() {
    echo "Usage: $0 --yes [--without-erasures] <mongo-archive> [<storage-archive>]" >&2
}

CONFIRMED=false
WITH_ERASURES=true
FILES=()
while [ "$#" -gt 0 ]; do
    case "$1" in
        --yes) CONFIRMED=true ;;
        --without-erasures) WITH_ERASURES=false ;;
        --*)
            echo "Unknown argument: $1" >&2
            usage
            exit 2
            ;;
        *) FILES+=("$1") ;;
    esac
    shift
done

if [ "${#FILES[@]}" -lt 1 ] || [ "${#FILES[@]}" -gt 2 ]; then
    usage
    exit 2
fi
MONGO_ARCHIVE="${FILES[0]}"
STORAGE_ARCHIVE="${FILES[1]:-}"

if [ ! -f "${MONGO_ARCHIVE}" ]; then
    echo "Mongo archive not found: ${MONGO_ARCHIVE}" >&2
    exit 1
fi
if [ -n "${STORAGE_ARCHIVE}" ] && [ ! -f "${STORAGE_ARCHIVE}" ]; then
    echo "Storage archive not found: ${STORAGE_ARCHIVE}" >&2
    exit 1
fi

mongo_name="$(basename "${MONGO_ARCHIVE}")"
if ! [[ "${mongo_name}" =~ ^mongo-([0-9]{8})T([0-9]{6})Z\.archive\.gz$ ]]; then
    echo "Not a backup.sh file (mongo-<UTC time>.archive.gz): ${mongo_name}" >&2
    exit 1
fi
day="${BASH_REMATCH[1]}"
clock="${BASH_REMATCH[2]}"
SINCE="${day:0:4}-${day:4:2}-${day:6:2}T${clock:0:2}:${clock:2:2}:${clock:4:2}Z"
if [ -n "${STORAGE_ARCHIVE}" ] && ! [[ "$(basename "${STORAGE_ARCHIVE}")" =~ ^storage-[0-9]{8}T[0-9]{6}Z\.tar\.gz$ ]]; then
    echo "Not a backup.sh file (storage-<UTC time>.tar.gz): $(basename "${STORAGE_ARCHIVE}")" >&2
    exit 1
fi

echo "Backup time (UTC): ${SINCE}"
if [ "${CONFIRMED}" != true ]; then
    echo "Refusing: this REPLACES the database${STORAGE_ARCHIVE:+ and the stored files} with the backup of ${SINCE}. Run again with --yes." >&2
    exit 2
fi

umask 077
WORK_DIR="$(mktemp -d)"
REAPPLY_FILE="${WORK_DIR}/reapply.json"
KEEP_WORK=false
cleanup() {
    if [ "${KEEP_WORK}" != true ]; then
        rm -rf "${WORK_DIR}"
    fi
}
trap cleanup EXIT

# 2. What happened after the backup, read from the live database before it is replaced
if [ "${WITH_ERASURES}" = true ]; then
    echo "Exporting erasures and opt-outs recorded since ${SINCE} ..."
    # shellcheck disable=SC2086
    if ! docker exec "${API_CONTAINER}" ${REAPPLY} --export --since "${SINCE}" > "${REAPPLY_FILE}"; then
        echo "The export failed; nothing was changed. Fix the API container, or pass --without-erasures if the live database is unreadable." >&2
        exit 1
    fi
else
    echo "Skipping the re-apply of erasures and opt-outs (--without-erasures)."
fi

# 3. A way back: a fresh backup that the rotation cannot use to push out the archive being restored
echo "Taking a fresh backup first ..."
BACKUP_DIR="${BACKUP_DIR}" BACKUP_KEEP=100000 MONGO_CONTAINER="${MONGO_CONTAINER}" STORAGE_VOLUME="${STORAGE_VOLUME}" \
    TAR_IMAGE="${TAR_IMAGE}" "${SCRIPT_DIR}/backup.sh"

# 4. Stop the writers
echo "Stopping workers and API ..."
docker stop "${WORKERS_CONTAINER}" "${API_CONTAINER}" > /dev/null
if [ -n "${STORAGE_ARCHIVE}" ]; then
    docker stop "${MINIO_CONTAINER}" > /dev/null
fi

# 5. The database. The password goes from the secret file into a mode-600 config file inside the container
MONGORESTORE_SCRIPT="$(
    cat << 'INNER'
umask 077
cfg="$(mktemp)"
trap 'rm -f "$cfg"' EXIT
secret="$(sed "s/'/''/g" /run/secrets/mongo_app_password)"
printf "password: '%s'\n" "${secret}" > "${cfg}"
mongorestore --quiet --config "${cfg}" --host localhost --port 27017 --username revamp_app --authenticationDatabase admin --nsInclude 'revamp.*' --drop --gzip --archive
INNER
)"
echo "Restoring the database ..."
docker exec -i "${MONGO_CONTAINER}" sh -c "${MONGORESTORE_SCRIPT}" < "${MONGO_ARCHIVE}"

# 6. The files
if [ -n "${STORAGE_ARCHIVE}" ]; then
    echo "Restoring the stored files ..."
    storage_dir="$(cd "$(dirname "${STORAGE_ARCHIVE}")" && pwd)"
    docker run --rm --network none --security-opt no-new-privileges --cap-drop ALL \
        --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER \
        -v "${STORAGE_VOLUME}:/target" -v "${storage_dir}:/backup:ro" "${TAR_IMAGE}" \
        sh -c 'find /target -mindepth 1 -delete && tar -C /target -xzf "/backup/$1"' sh "$(basename "${STORAGE_ARCHIVE}")"
    docker start "${MINIO_CONTAINER}" > /dev/null
fi

# 7. Start the API, re-apply what was erased after the backup, then the workers
echo "Starting the API ..."
docker start "${API_CONTAINER}" > /dev/null
healthy=false
for _ in $(seq 1 "${HEALTH_RETRIES}"); do
    if docker exec "${API_CONTAINER}" node -e "fetch('http://localhost:4000/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))" &> /dev/null; then
        healthy=true
        break
    fi
    sleep "${HEALTH_RETRY_DELAY}"
done
if [ "${healthy}" != true ]; then
    KEEP_WORK=true
    echo "The API did not become healthy. Workers stay stopped. Re-apply file kept: ${REAPPLY_FILE}" >&2
    exit 1
fi

if [ "${WITH_ERASURES}" = true ]; then
    echo "Re-applying erasures and opt-outs ..."
    # shellcheck disable=SC2086
    if ! docker exec -i "${API_CONTAINER}" ${REAPPLY} --apply < "${REAPPLY_FILE}"; then
        KEEP_WORK=true
        echo "The re-apply failed. Workers stay stopped. Run it again: docker exec -i ${API_CONTAINER} ${REAPPLY} --apply < ${REAPPLY_FILE}" >&2
        exit 1
    fi
fi

docker start "${WORKERS_CONTAINER}" > /dev/null
echo "Restore finished: database of ${SINCE}${STORAGE_ARCHIVE:+, stored files of $(basename "${STORAGE_ARCHIVE}")}."
