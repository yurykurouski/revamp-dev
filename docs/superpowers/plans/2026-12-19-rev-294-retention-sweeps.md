# REV-294: enforce the retention periods (TTL index and a daily sweep)

Ticket: [REV-294](https://linear.app/revamp-proect/issue/REV-294/enforce-the-retention-periods-of-the-privacy-notice-ttl-and-sweeps)
Branch: `ymorpheus/rev-294-retention-sweeps`
**Depends on REV-295** (uses its `eraseLead` / `eraseOwnerRequest` from `@revamp/db`). Start after REV-295 is merged.

## Rules (from Revamp-docs `privacy.md` §4 and the notice §5)

| Data | Rule | Mechanism |
|---|---|---|
| `analyticsevents` | 365 days after `timestamp` | TTL index (`expireAfterSeconds`) on `timestamp` |
| Owner requests never confirmed (`AUDITING`, `AUDITED`, `CONFIRMATION_SENT`, `FAILED`, `EXPIRED`, no consent) | 30 days after `expiresAt` | sweep → `eraseOwnerRequest` |
| Owner requests with consent (`WITHDRAWN`, or consent ended) | 3 years after `consent.withdrawnAt` / end | sweep → `eraseOwnerRequest` |
| Leads of a studio | 24 months after the lead's last activity (`updatedAt`; check that tracking and review writes touch it, else use the latest of lead, campaign and event times) | sweep → `eraseLead`; skip leads tagged `demo-seed` |
| `platformemails` (owner confirmation emails; they hold an address and a token link) | 90 days | TTL index on `createdAt`; **new period**: add to the notice §5 |
| Ledger, reservations, refunds | never deleted by code before 5 years; no automatic deletion at all in this ticket | guard test: no `deleteMany`/`deleteOne` on these models anywhere in `apps/` or `packages/` |
| Suppression entries | kept | unchanged |

Periods are settings with these defaults in the workers' env schema (`RETENTION_EVENTS_DAYS`, `RETENTION_UNCONFIRMED_REQUEST_DAYS`, `RETENTION_CONSENT_YEARS`, `RETENTION_LEAD_INACTIVE_MONTHS`, `RETENTION_PLATFORM_EMAIL_DAYS`), each with a minimum so a typo cannot erase live data (e.g. lead months ≥ 6). The two TTL indexes use the defaults in `packages/db` (an index cannot read env); document that changing them needs a migration.

## Changes

1. `packages/db`: TTL indexes on `AnalyticsEvent.timestamp` and `PlatformEmail.createdAt`; follow the unique-index/migration rules of `packages/db/AGENTS.md` (a TTL index on an existing field is created by `syncIndexes`; check how the repo applies index changes in production and add the step if needed).
2. `packages/db/src/privacy/retention.ts`: `findExpired(now, settings)` per rule (pure queries, batched, limited per run, e.g. 500) and `applyRetention(now, settings)` calling the REV-295 functions; returns counts. Idempotent; a failure on one record is logged and the run continues.
3. Workers: a `retention` queue in `QUEUE_NAMES`/`QUEUE_JOB_OPTIONS` (`@revamp/shared-types`), a daily job scheduler (stable id, like `owner-preview-sweep`), a worker that runs `applyRetention` and logs counts only (no addresses; REV-297's `maskEmail` if anything is logged), and the startup registration in `apps/workers/src/index.ts`. No model calls, no emails.
4. Notice: §5 states each period as applied automatically; add the 90-day confirmation-email row; bump to the next minor version with a §10 entry; update the PrivacyPage version test. DPA Annex I duration line if affected.
5. Docs: README (retention settings in the env table), `apps/workers/AGENTS.md` (the sweep, `demo-seed` skip), `packages/db/AGENTS.md` (TTL indexes). Revamp-docs (Opus, after merge): `privacy.md` §4 enforced column, gap 3 → done.

## Tests

Real-MongoDB spec for each rule with fixed `now`: a record one day before the limit stays, one day after goes; `demo-seed` leads stay; ledger untouched; batch limit respected; second run is a no-op. TTL indexes exist with the right `expireAfterSeconds`. Env schema: defaults, minimums. Worker: scheduler registered once; job calls `applyRetention` with the settings.

## Verification

All gates. No e2e (no dashboard change) unless the notice page test changes, then run `test:e2e`.
