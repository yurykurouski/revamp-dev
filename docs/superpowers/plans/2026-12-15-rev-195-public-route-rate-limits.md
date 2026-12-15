# REV-195: an API-wide request limit, and stricter limits on the public tracking and unsubscribe routes

Ticket: [REV-195](https://linear.app/revamp-proect/issue/REV-195/add-rate-limiting-to-the-api-starting-with-public-tracking-and) (Improvement). Branch `ymorpheus/rev-195-public-route-rate-limits`, worktree `../Revamp-dev-rev195`.

## Where we are

The ticket (written 2026-10-31) says the API has no rate limiting. That is no longer true:

- **Per-route limiters already exist.** `middlewares/rateLimit.ts` has `createKeyedRateLimiter`: a fixed window in Redis, `429 RATE_LIMITED` with `Retry-After` and `RateLimit-*` headers, fail-closed or `failOpen`.
- **It's used per route:** sign-up and sign-in per IP (REV-211), the public owner check per IP and per domain (REV-254, REV-261), and the lot listings per studio (REV-233). IPs are keyed through `rateLimitIpKey`, where IPv6 counts by /64.
- **Production has nginx limits:** `api_limit` (20 r/s per IP, burst 30) on `/api/v1/` and `auth_limit` on `/api/v1/auth/`.
- **`RATE_LIMITED` is already in `API_ERROR_CODES`** and blueprint §5.

What's missing:
- **`/track/*` has no app-level limit.** It is public: open pixel, click, MVP events, unsubscribe GET and POST. Every hit writes to MongoDB (events, campaign status).
- **No API-wide limit exists in the app itself.** Without nginx (dev, the full stack, a misconfigured proxy) nothing caps a client.

## Decisions

### 1. An API-wide limit per IP: `api-ip`

- **Limit and placement.** `API_RATE_LIMIT` requests per `API_RATE_WINDOW_SECONDS` per client IP (`rateLimitIpKey(req.ip)`), default **600 per 60 s**. It is mounted in `routes/index.ts` right after `healthRoutes`, so health stays exempt by order.
- **Exempt routes:**
  - **Health:** health checks must not be throttled.
  - **`POST /payments/webhook`:** Stripe's few IPs send every event, and a dropped event is retried for days, which would delay grants and refunds. It's authenticated by its signature anyway.
  - **`/metrics`:** it sits outside the prefix, so it's already exempt.
- **`failOpen: true`.** Redis also carries the queues, and a Redis outage must not turn the whole API into 503s. The store failure is logged (`logger.warn`) at most once per minute per limiter, not per request. nginx's per-IP limit still stands in production.
- **Sized above normal use.** 600/min is well above what one operator's dashboard sends; React Query polling is a few requests every few seconds. It's an anti-flood ceiling, not a quota.

### 2. Stricter limits on `/track`

These are two limiters, applied per route inside `track.routes.ts`, which becomes `createTrackRoutes(deps)` with an injectable store, like `createAuthRoutes`.

- **`track-ip`:** `TRACK_IP_RATE_LIMIT` per `TRACK_RATE_WINDOW_SECONDS` per client IP, default **300 per 60 s**.
  - It covers open, click and `mvp-event`.
  - It's deliberately not tight. Gmail's, Apple's and Outlook's image proxies fetch the open pixel for many recipients from shared IPs, so a tight per-IP limit would silently drop real opens.
- **`track-token`:** `TRACK_TOKEN_RATE_LIMIT` per `TRACK_TOKEN_RATE_WINDOW_SECONDS` per campaign token, default **30 per 600 s**.
  - The token is `req.params.token`, or the MVP event's token from the validated body.
  - It covers open, click, `mvp-event` and both unsubscribe routes.
  - This is the tight one: one recipient (or one leaked link) can't write unbounded events for a campaign.
- **Unsubscribe gets the token limit only, not `track-ip`.** An opt-out must keep working for a real person behind a shared IP (an office NAT), because it's a legal duty.
  - A flood of random tokens on unsubscribe is capped by `api-ip` and nginx. An unknown token is one unique-index lookup that answers the "unknown link" page.
- **`failOpen: true` for both,** with the same throttled log. A Redis outage must not break unsubscribe or tracking; nginx remains.
- **Behaviour at the limit:**
  - Over the limit, the routes answer `429 RATE_LIMITED` through `errorHandler`, the one error format, as the ticket asks.
  - The open pixel then gets a JSON 429 instead of a GIF. Mail clients ignore the body, so that's acceptable.
  - The unsubscribe GET page shows JSON only to someone sending over 30 requests in 10 minutes on one link, which isn't a person.

### 3. Settings

New, validated in `config/env.ts`, with bounds in the style of the existing limits:
- `API_RATE_LIMIT` (1–100000, default 600) and `API_RATE_WINDOW_SECONDS` (1–3600, default 60);
- `TRACK_IP_RATE_LIMIT` (1–100000, default 300) and `TRACK_RATE_WINDOW_SECONDS` (1–3600, default 60);
- `TRACK_TOKEN_RATE_LIMIT` (1–10000, default 30) and `TRACK_TOKEN_RATE_WINDOW_SECONDS` (10–86400, default 600).

They're documented in `.env.example` and `.env.production.example` and in the README env table.

### 4. Error codes

- **No new error code.** `RATE_LIMITED` exists, and with `failOpen` the `unavailable` path never answers.
- **The `unavailable` option still needs a code.** Use an existing one, preferably a general 503. If none fits, add one to `API_ERROR_CODES` and blueprint §5, and report it.

## Changes

1. **`apps/api/src/config/env.ts`:** the six settings.
2. **`middlewares/rateLimit.ts`:**
   - add an optional `skip?: (req) => boolean` to `createKeyedRateLimiter`, or equivalent: the webhook exemption without path-sniffing in `index.ts`;
   - add a small helper that throttles the store-failure log to once per minute per limiter name;
   - keep the existing behaviour for every current caller.
3. **`routes/index.ts`:** mount the `api-ip` limiter after `healthRoutes`, skipping `/payments/webhook`. Its store is injectable through `createApp`'s or the routes' dependencies, the same way the existing limiters do it, so tests don't need Redis.
4. **`routes/track.routes.ts`:** `createTrackRoutes(deps)` with the two limiters, per route as described above.
   - The `mvp-event` token limit runs after `validateBody`, so the token is a validated string. A missing or invalid token is a 400, not a counted hit.
   - Default export behaviour is unchanged for `index.ts`.
5. **Tests (Vitest, in-memory store, injected `now`):**
   - `rateLimit` unit tests: `skip`, and the log throttled to one per minute.
   - API-wide limit:
     - under the limit, 200;
     - over it, 429 `RATE_LIMITED` with `Retry-After` in the standard error format;
     - health exempt, still 200 past the limit;
     - webhook exempt;
     - the per-IP key (two IPs don't share);
     - a store failure lets the request through and logs once.
   - Track limits:
     - the per-token limit on open, click, `mvp-event` and unsubscribe, with 429 past `TRACK_TOKEN_RATE_LIMIT`;
     - the per-IP limit on open, click and `mvp-event`;
     - unsubscribe isn't affected by the per-IP track limit (the per-route override the ticket asks for);
     - two tokens don't share;
     - existing track tests still pass. Raise the limits in their deps if needed, and report it.
   - Env schema: defaults and bounds.
   - `route-auth.spec.ts` and the tenant tests are unchanged in meaning.
6. **Docs in this repo:**
   - the README env table and the security or limits section;
   - `.env.example` and `.env.production.example`;
   - `apps/api/AGENTS.md`: the limit layers (nginx, then `api-ip`, then per-route) and the unsubscribe exception.

## Docs in `../Revamp-docs` (Opus)

- `spec.md` non-functional requirements: the limits.
- `blueprint.md`: the security section and the track routes. §5 only if a code is added.
- `api-docs/guides/concepts.md`: the rate limit table gets the three new rows.
- `api-docs/reference/openapi.yaml`: a 429 response on the `/track` operations, and a note on the API-wide limit.
- Run `docs:check-openapi` and `docs:index`.

## Steps for the implementer (Sonnet)

1. TDD: limiter unit tests, then the API-wide tests, then the track tests, red before green.
2. Gates: `npm audit --audit-level=high`, `format:check`, `build:packages`, `typecheck`, `lint` (0 errors, 9 warnings), `npm test`, `build`.
3. Commit `feat(REV-195): …` with the Sonnet co-author line. Don't push.

**Rules:**
- Foreground or background Bash only, never Monitor. Kill only your own PIDs.
- No `git stash`, and no `npm ci` in the main checkout.
- Don't touch `revamp-mongo`.
- Don't read `.env`.
- Report every deviation.

## Verification (Opus)

- All gates are green.
- **End to end:** the worktree API (`dev:api`) runs against the dev infrastructure. Its limits are set low for that process only:
  - `TRACK_TOKEN_RATE_LIMIT=3`: four requests to `/track/open/<unknown token>.gif` answer 3 × the normal answer, then 429 with `Retry-After`;
  - `/health` still answers past `API_RATE_LIMIT=5`;
  - `RateLimit-Remaining` counts down.
  - The keys use the dev Redis and expire within the window. No lead or campaign is touched: unknown tokens only.
- **Chrome:** the dashboard still loads and navigates normally, with no 429 and no new console errors, at the default limits.

## Out of scope

- Per-studio quotas on paid model calls.
- Changing the nginx limits.
- Re-keying the existing limiters.
