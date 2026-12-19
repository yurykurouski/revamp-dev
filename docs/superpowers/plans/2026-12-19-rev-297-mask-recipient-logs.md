# REV-297: no raw email address in application logs

Ticket: [REV-297](https://linear.app/revamp-proect/issue/REV-297/mask-the-recipient-address-in-the-email-workers-logs)
Branch: `ymorpheus/rev-297-mask-recipient-logs`

## Cause

Three worker lines log a full recipient address (`apps/workers/src/workers/email.worker.ts:193` MX pre-flight, `:260` simulated delivery; `email-test.worker.ts:23` test send). Container logs keep them (5 × 20 MB per container in production) and Loki keeps them 72 h when monitoring runs.

## Changes

1. **Helper** `maskEmail(address)` in `packages/db/src/observability/` next to `redactMongoUri` (both apps already depend on `@revamp/db`; export it from the package index). Rule: keep the first character of the local part and the full domain: `jane.doe@example.com` → `j***@example.com`; one-character local part → `*@example.com`; no `@` or empty → `***`; trims; never throws. Unit tests for each case, plus an IDN/uppercase domain kept as given.
2. Use it in the three lines. Where the campaign or lead id is already in scope, log the id as well, so a support check can still find the record.
3. **Guard test** `apps/workers/src/__tests__/log-guard.spec.ts` (and the same check for `apps/api/src`; one spec in each app or one at repo root under `scripts/__tests__/`, choose whichever the existing guard specs use, e.g. `tenant-guard.spec.ts`): scan `*.ts` source (not tests) for `console.(log|info|warn|error|debug)(` calls whose template or arguments interpolate an identifier matching `/(email|recipient|^to$|address)/i` without `maskEmail(`. Implement with the TypeScript parser (the repo's dead-export sweep uses it) rather than a regex over lines, so multi-line calls are caught. The test lists offending file:line.
   * If the scan finds other offenders in the API or workers (e.g. owner confirmation, invitations, auth), mask them too and list them in the report.
   * `sender.address` (the studio's own sending address, a business identity) may stay; if the guard flags it, allow it with an explicit, commented allow-list entry, not by weakening the pattern.
4. Docs: `apps/workers/AGENTS.md` and `apps/api/AGENTS.md`: one line "log an address only through `maskEmail`"; root `AGENTS.md` §3.1.1 bullet that already names `redactMongoUri` gets `maskEmail` too. Revamp-docs (Opus, after merge): `database-expertise.md` §11 weak point, `privacy.md` gap 2 → done.

## Verification

Gates: audit, format:check, build:packages, typecheck, lint (0 errors, 9 warnings), `npm test`, build. No e2e (no dashboard change).
