# REV-261: the owner check's per-domain limit counts the registrable domain (eTLD+1)

Ticket: [REV-261](https://linear.app/revamp-proect/issue/REV-261/public-owner-check-apply-the-per-domain-limit-to-the-registrable) (child of E4, REV-172). Branch `ymorpheus/rev-261-registrable-domain-limit`, worktree `../Revamp-dev-rev261`.

## Where we are

- **Today the budget is per host.** `POST /public/checks` runs the body check, then the per-IP limit, then the captcha, then `public-check-domain` (`apps/api/src/routes/public.routes.ts:122`). That last limiter is keyed by `domainOfUrl(url)` (`owner-check.service.ts:51`), which is the full host with `www.` stripped.
- **The gap:** with a wildcard DNS record, `a1.example.com`, `a2.example.com` and so on each get a fresh budget of 3 a day, and each creates a new `Business`. Only the per-IP limit (5 an hour) and the captcha bound this.
- **No dependency knows the public suffix list today.** `isPublicDomainName` (`@revamp/validation`) only checks the syntax and a few private TLDs.

## Decisions

- **The existing limiter is re-keyed, with no second limiter and no new setting.** `public-check-domain` counts the registrable domain:
  - `a.example.com`, `b.example.com` and `example.com` share one budget of `PUBLIC_CHECK_DOMAIN_RATE_LIMIT` (3 a day by default);
  - `example.co.uk` and `other.co.uk` don't share.

  A separate per-host limiter would only help unrelated businesses on subdomains of a host that isn't in the public suffix list, which is rare for local businesses. Large hosting platforms are in the list's private section (next point). A second budget would add a setting and an order-of-checks question for no real case.
- **The private section of the list counts** (`allowPrivateDomains: true`). `clinic-a.github.io` and `clinic-b.wixsite.com` are each their own registrable domain, so businesses on shared website builders don't starve each other. Without this, every Wix site would share one budget of 3.
- **The library is [`tldts`](https://www.npmjs.com/package/tldts)** (MIT, no dependencies, ships the public suffix list as data, updated every few weeks).
  - It goes into `apps/api` only, as `^7.6.8` in `dependencies`. The lockfile pins the exact version, CI runs `npm audit` on it, and updates arrive as an ordinary dependency bump. That is how the acceptance criterion "pinned and updated through a normal dependency" is met.
  - It does not go into `@revamp/validation`, because the dashboard imports that package and only the API needs this.
- **Fallback:** when the list gives no registrable domain, the key is the host itself, so the request is still counted. This covers a host that is itself a public suffix or unusual. `domainOfUrl` already returns `undefined` for invalid and IP hosts, and the limiter lets those through uncounted, because the service then rejects them with a 400. That doesn't change.
- **The rest of the check doesn't change.** The `Business` is still created per host (`domainOfUrl`). The ticket only asks for the limit; making one business per registrable domain would change identity for studios too, which is out of scope. A wildcard subdomain can still create at most 3 businesses a day per registrable domain, because the shared budget now caps it.

## Changes

1. **`apps/api/package.json`:** add `"tldts": "^7.6.8"` and run `npm install` in the worktree, so `package-lock.json` changes. Don't use `npm ci` in the main checkout. Check that `docker/base/Dockerfile` needs nothing new: it copies the workspace `package.json` files and the lockfile.
2. **`apps/api/src/services/owner-check.service.ts`:**
   - Add `export function registrableDomainOf(domain: string): string`. It returns `getDomain(domain, { allowPrivateDomains: true }) ?? domain`; import `getDomain` from `tldts`.
   - Add `export function rateLimitDomainOfUrl(url: string): string | undefined`, which is `domainOfUrl(url)` mapped through `registrableDomainOf`, keeping `undefined`.
   - Write both with a REV-261 comment on why the limit counts the registrable domain and why the private section counts.
3. **`apps/api/src/routes/public.routes.ts`:** the `public-check-domain` limiter's `key` becomes `(req) => rateLimitDomainOfUrl((req.body as CreateOwnerCheck).url)`. Update the comment above it.
   - The Redis key stays `rl:public-check-domain:<subject>:<window>`, now with the registrable domain as the subject.
   - When this deploys, budgets already started under a full subdomain host don't carry over to the new key. That is acceptable: it can only give a little more budget, for at most one window.
4. **Tests:**
   - **`apps/api/src/services/__tests__/owner-domain.spec.ts`,** a new `describe('registrableDomainOf / rateLimitDomainOfUrl (REV-261)')`:
     - `a.example.com`, `b.example.com` and `example.com` all give `example.com`;
     - `shop.example.co.uk` gives `example.co.uk`, while `example.co.uk` and `other.co.uk` stay different;
     - deeper suffixes: `x.y.example.com.au` gives `example.com.au`, and a `*.ck`-style or `kawasaki.jp` rule works, picking one real multi-level case from the list;
     - private section: `clinic-a.github.io` and `clinic-b.github.io` stay different, and the same for `*.wixsite.com`;
     - IDN: `https://shop.münchen-zahnarzt.de` gives `xn--mnchen-zahnarzt-zvb.de`, and `https://a.клиника.рф` / `https://b.клиника.рф` share one key (the punycode of `клиника.рф`); assert the exact punycode strings;
     - an unknown TLD such as `s1.test` keeps a key, either the host or `s1.test`, and isn't `undefined`;
     - invalid URLs and IP hosts give `undefined`, as before.
   - **`apps/api/src/routes/__tests__/public.routes.spec.ts`:**
     - with `domainLimit: 2`, POSTs for `https://a.<d>`, `https://b.<d>` and then `https://c.<d>` answer 201, 201 and 429 (`RATE_LIMITED`, `Retry-After`);
     - in the same test, a POST for `https://<other>.co.uk` still answers 201;
     - the 429 comes after the captcha. Assert `verifyCaptcha` was called three times, which matches today's order.
   - Existing tests that use different hosts of one registrable domain and rely on separate budgets must be adjusted, by raising `domainLimit` or using different registrable domains. Report every test you change.
5. **Docs in this repo:**
   - `README.md`: the row for `PUBLIC_CHECK_DOMAIN_RATE_LIMIT` (around line 598) says "per registrable domain (eTLD+1, public suffix list via `tldts`, private section included)".
   - `.env.example`: a comment line on the same.
   - `apps/api/AGENTS.md`: wherever the public check's limits are described, say what the limit counts and that `tldts` is updated as a normal dependency.

## Docs in `../Revamp-docs` (Opus, during review)

- `blueprint.md` ~1438 (order of POST checks): the per-domain limit counts the registrable domain.
- `api-docs/reference/openapi.yaml` ~2309 and `api-docs/guides/concepts.md` ~165 (rate limit table): the same, in a few words.
- Run `npm run docs:check-openapi` and `npm run docs:index`.

## Steps for the implementer (Sonnet)

1. Implement changes 1 to 3 and the tests (4) first; then run `npx vitest run apps/api/src/services/__tests__/owner-domain.spec.ts apps/api/src/routes/__tests__/public.routes.spec.ts`.
2. Do the docs (5).
3. Gates: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 warnings), `npm test`, `npm run build`.
4. Commit `feat(REV-261): …`, ending with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Don't push.

**Rules:**
- Foreground or background Bash only, never Monitor; kill only your own PIDs.
- No `git stash`, and no `npm ci` in the main checkout.
- Don't touch the `revamp-mongo` container.
- Don't read any `.env` file.
- Report every deviation.

## Verification (Opus)

- All gates are green.
- **End to end:** the worktree API (`dev:api`) runs against the existing dev infrastructure.
  - With `PUBLIC_CHECK_DOMAIN_RATE_LIMIT=2` set for that process only, three POSTs to `/public/checks` for `a.`, `b.` and `c.` of one registrable domain answer 201, 201 and 429, and `RateLimit-Remaining` counts down across the subdomains.
  - The captcha in dev: if `TURNSTILE_SECRET_KEY` isn't set, the endpoint answers 503 `CAPTCHA_NOT_CONFIGURED` before the domain limiter.
  - In that case the end-to-end check is the route test, which runs the real limiter on an in-memory store. Say so plainly rather than skip the captcha.
- **Chrome:** the public owner page at `/check` still submits normally. A second subdomain of one registrable domain counts down the shared budget, and the third shows the "too many checks" message, if the captcha can run in dev. If it can't, that's noted with the 503 evidence.

## Out of scope

- One `Business` per registrable domain.
- Any change to the per-IP limit.
- The domain rules for address confirmation (REV-255).
