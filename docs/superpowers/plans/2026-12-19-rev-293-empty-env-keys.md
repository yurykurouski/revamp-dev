# REV-293: an empty optional key from `.env.example` never breaks the environment check

Ticket: [REV-293](https://linear.app/revamp-proect/issue/REV-293/an-empty-turnstile-site-key-as-in-envexample-makes-the-apis)
Branch: `ymorpheus/rev-293-empty-env-keys`

## Cause

`apps/api/src/config/env.ts:68` declares `TURNSTILE_SITE_KEY: z.string().trim().min(1).max(200).optional()`. `.env.example` ships `TURNSTILE_SITE_KEY=`; dotenv loads it as `''`, which is not `undefined`, so `.min(1)` throws at import (`export const env = EnvSchema.parse(process.env)`). The other optional keys already map an empty value to "not set" (`optionalSecret`, the `preprocess` of `S3_PUBLIC_URL`, the workers' `MVP_LLM_PROVIDER` / `VISION_LLM_PROVIDER`).

## Changes

1. **`apps/api/src/config/env.ts`**: `TURNSTILE_SITE_KEY` becomes
   ```ts
   z.preprocess(
     (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
     z.string().trim().min(1).max(200).optional(),
   ),
   ```
   (same shape as `S3_PUBLIC_URL`; keeps the trim and the 200-character limit). Check the inferred type stays `string | undefined` where it is read (`GET /public/captcha` route / service); no other change in behaviour.
2. **`apps/api/src/config/__tests__/env.spec.ts`** (new; style of `rate-limit-settings.spec.ts`, `base = { JWT_SECRET: 'x'.repeat(32) }`):
   * `TURNSTILE_SITE_KEY`: `''` and `'   '` → `undefined`; `' key '` → `'key'`; a 200-character key accepted; 201 characters rejected.
   * **Guard:** read the repository's `.env.example` (path from the spec file, `fs.readFileSync`), parse it with `dotenv.parse`, merge the required values the example leaves empty (at least `JWT_SECRET` of 32+ characters; add whatever else the schema requires, found by running the test), and assert `EnvSchema.safeParse(...)` succeeds; on failure the test message lists the Zod issue paths so the next offending key is named.
3. **`apps/workers/src/config/__tests__/env.spec.ts`**: the same `.env.example` guard for the workers' `EnvSchema` (add a `describe` block; existing tests unchanged).
4. If the guards reveal any other key in either schema that fails on its `.env.example` value, fix it the same way (empty → `undefined`, or the documented default) and list it in the report. Do not change `.env.example` values or comments unless a key's meaning changes (it should not).

## Verification

* `npx vitest run apps/api/src/config apps/workers/src/config` from the repo root; then prove the fix: with `TURNSTILE_SITE_KEY=` in a copied `.env` the API env parses (the guard covers this; no need to start the API).
* Gates: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 warnings), `npm test`, `npm run build`. No `test:e2e` needed (no dashboard, sign-in or review change).

## Docs

`apps/api/AGENTS.md` or README only if they describe env parsing of empty values; otherwise nothing. Revamp-docs: nothing (say so in the ticket comment).
