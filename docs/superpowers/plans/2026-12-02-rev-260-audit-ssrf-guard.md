# REV-260 plan: the audit browser cannot reach internal addresses

## Why not `context.route`
Checked with Playwright 1.63: the handler is not called for the target of a redirect (the internal server was hit), and the
browser resolves DNS again after any check (rebinding). A forward proxy sees every request, resolves once and connects to
the address it checked. In the same probe the proxy blocked the redirect with 0 hits. The ticket allows "or equivalent".

## Design
1. **Shared helper.** Move `isBlockedAddress` (and its private helpers) from `apps/api/src/services/ip-address.ts` to
   `@revamp/db` (`packages/db/src/ip-address.ts`; server-only, already shared by API and workers; not `validation`, which
   the dashboard bundles). The API file keeps `rateLimitIpKey` and imports the parser; move the range specs along.
   Add `resolvePublicAddress(host, lookup = dns.lookup all)`: literal or resolved; throws `BlockedAddressError` if ANY
   address is blocked; returns the pinned address. `isBlockedHost` names (`localhost`, `.local`, `.internal`) are refused.
   Also block 192.0.2/24, 198.51.100/24, 203.0.113/24 and 192.88.99/24, plus local NAT64 64:ff9b:1::/48 and Teredo 2001::/32.
2. **`apps/workers/src/services/guard-proxy.ts`.** HTTP proxy on 127.0.0.1, random port, random per-process credentials
   (Proxy-Authorization, so no other local process uses it). Plain requests and CONNECT (so https and wss): only ports
   80 and 443, resolve + check + connect to the pinned IP, keep Host/SNI. Refusal: 403 and the proxy
   records the host for the context. Upgrade (ws:) handled the same way. Timeouts on connect, sockets destroyed on
   either end's close/error, hop-by-hop headers stripped, never throws. `close()` destroys open sockets.
3. **`browser.service.ts`.** Every context gets `proxy` with `bypass: '<-loopback>'` (else Chromium skips the proxy for
   loopback); `page.request` uses the context's proxy too. Launch flag
   `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`; `serviceWorkers: 'block'`. Proxy starts lazily, closes in
   `close()`. `captureFullAudit` uses the strict guard. `measurePageVitals` / `captureHtmlScreenshot` use the guard with
   one exact allowed origin (our `S3_ENDPOINT` host:port; any port), because they load our own storage while their HTML
   can reference other hosts.
4. **Failure.** When the main navigation is refused (first URL or a redirect), `captureFullAudit` throws
   `BlockedAddressError('The site leads to an address that cannot be audited')`, permanent (no retries), so the lead
   becomes `AUDIT_FAILED` and a platform audit `FAILED` with that one-line reason. A refused subresource only goes missing;
   it never fails the audit. The reason never contains the internal address.
5. **Discovery fetch** (`site-assessment.service.ts`): keeps its redirect loop; each hop resolves through
   `resolvePublicAddress` and the connection is pinned to it. `isBlockedHost` reuses the shared helper.

## Tests first
* Helper: table over every range, edges just inside/outside, mapped/compat/NAT64/6to4/Teredo IPv6, mixed DNS answers.
* Proxy with injected lookup: CONNECT and plain, blocked literal, blocked DNS, rebinding (first answer public, second
  private: one lookup, pinned), port 22 refused, missing credentials 407, socket cleanup.
* Browser spec (listed in `vitest.browser-specs.ts`), injected lookup + test-only allowed origin: redirect to internal
  (0 hits, permanent error), redirect chain, internal image/iframe/fetch/WebSocket (0 hits, audit continues), favicon.
* audit.worker and platform-audit: no retry, reason stored. Existing local-fixture browser specs get the allowed origin.

## Verify
All gates, `npm run test:coverage`; live audit of 3 public sites (http→https redirect, normal) comparing LCP/CLS,
screenshots and standards with `main` (the proxy must not distort metrics noticeably); revert the guard and see the
browser spec fail. Docs: workers AGENTS.md, README; `../Revamp-docs` spec/blueprint security notes, backend-expertise.
