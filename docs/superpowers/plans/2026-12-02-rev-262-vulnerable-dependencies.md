# REV-262 plan: fix vulnerable dependencies, audit gate in CI

Baseline (`e1c7ec9`): 1 critical, 10 high, 9 moderate. Goal: 0 high/critical, no behavior change.

## 1. Baseline for parity (before any upgrade)
Under zod 3, add `packages/validation/__tests__/zod-upgrade-parity.spec.ts`: table tests over public schemas pinning
accept/reject **and parsed output** for the semantics zod 4 changes. Cover at least: `optionalQueryParam` with missing key,
`''` and a value; preprocess fields (`originalUrl`, `contactEmail`, `url`, bounded numbers) missing, empty and valid;
`z.record(z.unknown())` metadata (missing, object, array rejected); `.default()` fields missing; `.strict()` schemas
with an extra key; `email`, `url` and `datetime` edge values (plus address, subdomain, IDN as currently accepted,
no scheme, offset datetime); `superRefine` schemas. It must pass on zod 3 first; do not weaken an assertion to make it
pass on zod 4: fix the schema instead. If an edge value is genuinely changed by zod 4, keep the old behavior unless
impossible, and report it.
Also pin the API contract in `errorHandler.spec.ts`: ZodError → 400 `VALIDATION_ERROR`, message `path: text`,
`details.issues` is the issue array with `path`, `message`, `code`.

## 2. Compatible upgrades
`npm audit fix` (no `--force`), then: `mongoose` ^8.24.11 (api, workers, db), `sharp` ^0.35.6 (workers),
`react-router-dom` ^7.18.7 and `vite` ^6.4.6 (dashboard), `vitest` in the fixed 5.x release (root; same exact
minor for `@vitest/*`). No other major bump. A version published within the last 2 days is not chosen if an older
fixed one exists (mongoose 8.24.12 is from 2026-12-01: pin the lock to 8.24.11).
Make sure nested/hoisted copies are gone (`npm ls vite happy-dom zod mongoose`).

## 3. Majors
* `happy-dom` ^21.0.4 in dashboard and workers. The workers parse hostile HTML with it at runtime: run all its specs.
* `zod` ^4.6.7 in api, workers, validation. Known sites: `ZodError.errors` → `.issues` (errorHandler.ts,
  design-critique.service.ts, any test), `ZodTypeDef` (lot-price.ts:49 → `z.ZodType<LotPriceSettings, unknown>`),
  `z.record(z.string(), z.unknown())` (validation index.ts:827), `validate.ts` (type the parsed result; keep runtime).
  Deprecated-but-working forms (`z.ZodIssueCode`, `z.string().email()`) stay: minimal diff.
* Custom messages users see must not change; tests that assert zod's own default text are updated only when that text
  is never shown to a user, and each is listed in `Plan deviations`.
* Search the dashboard for code reading zod issues (`.issues[0].message`, `safeParse`): default texts such as
  "Required" must not reach the user with worse wording; add explicit messages if one does.
* Do not add `npm overrides` or an audit allowlist.

## 4. CI gate
Test first in `deploy/__tests__/ci-workflow.spec.ts`: the ordered command list contains `npm audit --audit-level=high`
directly after `npm ci`. Then add step `Audit dependencies` to the `gates` job.

## 5. Docs in this repo
README CI/CD section (Gates list), AGENTS.md §4 gates, `docs/agents/ticket-pipeline.md` §4.3 step 3 and §5 list it;
versions mentioned anywhere (`grep -rn "zod@3\|Zod 3\|happy-dom 20"`).

## 6. Verification
`npm audit` and `npm audit --omit=dev`: 0 high/critical. `npm ls zod` one version. All five gates.
`docker compose -f docker-compose.prod.yml build` is not required; the API must boot (`node` import of built `dist/app`).
