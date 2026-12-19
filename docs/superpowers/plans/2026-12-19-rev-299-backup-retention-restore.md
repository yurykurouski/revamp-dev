# REV-299: backups: state their retention and keep erasures after a restore

Ticket: [REV-299](https://linear.app/revamp-proect/issue/REV-299/backups-deleted-personal-data-survives-7-days-on-the-server-only)
Branch: `ymorpheus/rev-299-backup-retention-restore`
**Depends on REV-295** (the `privacyrequests` log of erasures). Start after REV-295 is merged.

## Facts

`deploy/backup.sh` (cron, daily 03:15) writes `mongo-<time>.archive.gz` (mongodump of `revamp` as `revamp_app`) and `storage-<time>.tar.gz` (the MinIO volume) to `BACKUP_DIR` and keeps the newest `BACKUP_KEEP` (7) of each. There is no restore script; nothing leaves the server.

## Decisions

* **Off-server copy: not in this ticket.** The showcase runs on one server (REV-211) and an off-site target needs an account and key handling the user has not chosen. Record the decision and the risk (server loss = backup loss) in the docs; a later ticket can add an encrypted copy (e.g. `restic` to a storage box).
* **Erasures survive a restore** by re-applying, after the restore, every erasure and opt-out recorded **after** the backup's timestamp. The source of truth is read from the live database before it is replaced.

## Changes

1. `deploy/restore.sh <mongo-archive> [<storage-archive>]`: refuses without both a file and an explicit `--yes`; prints the backup time; exports from the **live** database the `privacyrequests` (erase kind), `suppressedaddresses` and opted-out businesses newer than the backup time to a temp file (mode 600, deleted at the end); stops the apps (not the data services), runs `mongorestore --drop` as the admin user from the Docker secret, restores the MinIO volume if given, starts the apps; then runs the re-apply step. Same safety style as `backup.sh` (`set -euo pipefail`, quoting, no secrets in argv or logs).
2. Re-apply: `npm run privacy:reapply -- <file>` (an API-side script under `apps/api/src/scripts/`, run inside the API container) that calls the REV-295 erase functions for each recorded erasure and re-inserts suppression entries and opt-outs. Idempotent.
3. Tests: `deploy/__tests__/deployment.spec.ts` checks the script's guards (no `--yes` → refuse; missing file → refuse; uses secrets files, not env values). A real-MongoDB spec for the re-apply: a record erased after the "backup" is erased again after "restore"; a suppression added after the backup is present again; running twice changes nothing. Run the whole script once on a throw-away compose project (the `stack:test` pattern; never `revamp-stack` or `revamp-mongo`) if feasible; otherwise state that it was not run end to end.
4. Notice §5 and DPA Annex II: backups kept 7 days on the same server, then overwritten; erasures re-applied after any restore. Version bump and §10 entry; update the PrivacyPage version test.
5. Docs: README production section (backup and restore), `deploy` comments. Revamp-docs (Opus, after merge): `privacy.md` gap 7 and the off-server decision; `containerization-expertise.md` backup section.

## Verification

All gates; `test:e2e` if the notice page test changes.
