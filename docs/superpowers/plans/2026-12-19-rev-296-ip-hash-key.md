# REV-296: a secret key for hashed visitor IPs (no code default)

Ticket: [REV-296](https://linear.app/revamp-proect/issue/REV-296/require-a-random-ip-salt-in-production-and-drop-the-code-default)
Branch: `ymorpheus/rev-296-ip-hash-key`

## Cause

`TrackingService.hashClientIp` (`apps/api/src/services/tracking.service.ts:30`) hashes `sha256(ip + "_" + salt)` with `salt = process.env.IP_SALT || 'revamp_telemetry_salt'`. `IP_SALT` is not in the env schema, `.env.example`, the README or production, so production uses the public default and every IPv4 hash can be reversed by trying all addresses.

## Decision (deviates from the ticket text, on purpose)

Do **not** add a new secret. The owner consent flow already solves the same problem: `ipHashKey()` in `owner-check.service.ts:45` is `HMAC-SHA256(JWT_SECRET, 'owner-ip-hash')`. `JWT_SECRET` is required (≥ 32 chars), a Docker secret in production (REV-220/211) and already in every environment. Tracking gets its own derived key the same way:

```ts
// apps/api/src/services/ip-hash.ts (new)
export const trackingIpKey = () => createHmac('sha256', env.JWT_SECRET).update('tracking-ip-hash').digest('hex');
export const hashTrackingIp = (ip: string) => ip ? createHmac('sha256', trackingIpKey()).update(ip).digest('hex').slice(0, 32) : '';
```

Move `ipHashKey` into the same file (re-export from `owner-check.service.ts` if other code imports it from there), so both derived keys live together with one comment. Why not `IP_SALT`: a second secret to provision, rotate and leak, for no gain; the ticket's goal (no public default, nothing reversible without a server secret) is met. If the user wants a separately rotatable key later, an optional `IP_HASH_KEY` override can be added without changing callers.

## Changes

1. `ip-hash.ts` as above; `TrackingService.hashClientIp` delegates to `hashTrackingIp` (keep the method; it is used in four places and in tests). Remove every `IP_SALT` read; `grep -rn IP_SALT` must find nothing in code.
2. HMAC instead of plain `sha256(ip+salt)`: same output length (32 hex), same "empty IP → empty string".
3. Tests (`apps/api/src/services/__tests__/ip-hash.spec.ts`): same IP → same hash; different IPs → different; empty → `''`; a different `JWT_SECRET` → a different hash (mock `env`); the result is not `sha256(ip + '_revamp_telemetry_salt')` (guards against the old default coming back); the tracking key differs from `ipHashKey()` for the same secret (key separation). Update existing tracking tests that pinned a hash value.
4. Docs:
   * README tracking/privacy paragraph and `apps/api/AGENTS.md`: IP hashes are HMACs keyed from `JWT_SECRET`; rotating `JWT_SECRET` (which also signs out every user) makes later hashes incomparable with earlier ones.
   * Privacy Notice §2 already says "SHA-256 with a secret salt": change to "a keyed hash (HMAC-SHA-256) with a server secret"; bump the notice to **1.1** with a line in §10 (Changes and versions). The dashboard renders the file, so its PrivacyPage test of the version string must be updated.
   * Revamp-docs (Opus, after merge): `database-expertise.md` §11 IP row and the weak-points list; `privacy.md` gap list item 1 → done.

## Out of scope

Re-hashing stored `ipHash` values (impossible: raw IPs are not stored). Old events keep old hashes; note it in the README line.

## Verification

Gates: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 warnings), `npm test`, `npm run build`. `test:e2e` (the `/privacy` page text changes). No browser check beyond e2e.
