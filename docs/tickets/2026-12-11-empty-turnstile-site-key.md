# Bug: the API refuses to start on a fresh `.env` because `TURNSTILE_SITE_KEY` is empty

| | |
|---|---|
| **Status** | Open. Not yet in Linear: the workspace is at its free-plan issue limit (2026-12-10). Move it there when a slot frees up, then delete this file in that ticket's PR. |
| **Type** | Bug |
| **Priority** | High: it breaks `npm run setup` → `npm run dev`, `npm run stack:up` and `npm test` on any machine with a new `.env` |
| **Epic / story** | E4 (REV-254, the public check's captcha) |
| **Found** | 2026-12-10, during REV-266 (container stack) and REV-268 (post-merge `npm test` in a fresh worktree) |
| **Related** | REV-254, REV-266, REV-268 |

## Problem

`.env.example` ships an empty line, and every fresh `.env` is a copy of that file (`npm run setup`, `npm run stack:up`, new worktrees):

```
TURNSTILE_SITE_KEY=
```

The API's env schema (`apps/api/src/config/env.ts`) declares it as:

```ts
TURNSTILE_SITE_KEY: z.string().trim().min(1).max(200).optional(),
```

An empty value is the string `""`, not `undefined`. `.optional()` only lets a *missing* value through, so `""` fails `min(1)` and `EnvSchema.parse(process.env)` throws at import time:

```
ZodError: [{ "code": "too_small", "minimum": 1, "path": ["TURNSTILE_SITE_KEY"],
             "message": "Too small: expected string to have >=1 characters" }]
 ❯ apps/api/src/config/env.ts:99:30   export const env = EnvSchema.parse(process.env);
```

Observed effects:
- **Container stack:** the API container crash-loops (REV-266, `npm run stack:up` on a new `.env`).
- **Tests:** every API spec that imports the config fails to load. In a fresh worktree, `auth.service.spec.ts` and `discovery.routes.spec.ts` failed as whole suites (REV-268 post-merge run).
- **Dev:** `npm run dev` on a new `.env` presumably fails the same way. Not checked separately; the same `.env` and schema apply.

The only workaround so far is deleting the line from `.env`. Every agent session since 2026-12-10 had to be told to do that.

`TURNSTILE_SECRET_KEY`, the line next to it, does not have the problem. It uses `optionalSecret`, which maps a blank value to `undefined`. A check of every key `.env.example` ships empty, against both env schemas (API and workers) on `main` at `e37bfee`, found no other offender. Every other one either goes through `optionalSecret` / `.transform(v => v?.trim() || undefined)` or accepts an empty string (`.default('')`, plain `.optional()`). `JWT_SECRET` is empty in the template too, but setup and `stack:up` generate it before anything reads it.

## Expected

An empty or whitespace-only `TURNSTILE_SITE_KEY` means "not configured", exactly like a missing one. The public owner check then behaves as REV-254 specifies with no captcha configured:
- the endpoint answers `503 CAPTCHA_NOT_CONFIGURED`;
- the captcha is never skipped.

A set value is still trimmed and limited to 200 characters.

## Acceptance criteria

- [ ] `TURNSTILE_SITE_KEY` parses `""` and `"   "` as unset, and a missing value as unset; `" abc "` as `"abc"`; a 201-character value is rejected.
- [ ] The env-schema spec covers those four cases (written first, failing before the fix).
- [ ] A guard test reads `.env.example` and `.env.production.example`, and for every key that ships empty, asserts that both env schemas parse an environment holding that empty value. So the next empty template line can't repeat this. Keys that setup generates (`JWT_SECRET`) are listed as exceptions, each with its reason.
- [ ] `npm test` passes in a worktree whose `.env` is an unedited copy of `.env.example` plus the copied MongoDB and JWT lines (root `AGENTS.md` §3.1.1).
- [ ] `npm run stack:up` starts healthy from a `.env` freshly created from `.env.example`.
- [ ] The public check still answers `503 CAPTCHA_NOT_CONFIGURED` without a site key, and accepts the captcha when both keys are set.
- [ ] All gates green (`npm audit --audit-level=high`, `build:packages`, `typecheck`, `lint`, `test`, `build`, `stack:test`).

## Notes for the fix

- The smallest fix reuses the existing pattern:
  `z.string().optional().transform((v) => v?.trim() || undefined).pipe(z.string().max(200).optional())`,
  or a small `optionalString(max)` helper next to `optionalSecret`, if the site key should not be called a secret (it is public).
- Once fixed, remove the "delete the `TURNSTILE_SITE_KEY=` line" workaround from any agent instructions that mention it.
