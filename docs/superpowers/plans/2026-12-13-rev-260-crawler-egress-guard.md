# REV-260: the audit browser never reaches internal addresses

Ticket: [REV-260](https://linear.app/revamp-proect/issue/REV-260/audit-crawler-can-reach-internal-addresses-through-dns-redirects-and) (Bug, Urgent). Branch `ymorpheus/rev-260-crawler-egress-guard`.

## Problem

The audit browser (`BrowserService`, used by lead audits, platform audits and owner checks through `measureSite`) loads whatever the site's host resolves to.

The API checks an owner check's URL once (REV-254, `isBlockedAddress` in `apps/api/src/services/ip-address.ts`). That doesn't help when:
- a public page redirects to an internal address;
- it loads a subresource from one;
- its DNS answer changes between the check and the crawl (rebinding).

Lead audits and platform audits have no check at all. The discovery assessor's `isBlockedHost` only checks literal hosts.

## Why a local proxy, not only `context.route`

The ticket allows "`context.route` (or equivalent)". A route handler on its own has two holes:
1. **Rebinding.** The handler resolves the host, then Chromium resolves it again when it connects. A rebinding DNS server answers differently the second time.
2. **Redirects and workers.** In Chromium, Playwright calls the route handler for the original request, not for each redirect hop. Service-worker requests aren't routed at all.

**The fix: an egress guard proxy.** It is a small HTTP proxy inside the workers process, bound to `127.0.0.1` on a free port, with one instance per browser context. Every audit context is created with `proxy: { server: 'http://127.0.0.1:<port>', bypass: '<-loopback>' }`. The `<-loopback>` setting stops Chromium's implicit loopback bypass, so even `localhost` goes through the proxy.

For each `CONNECT host:port`, and each plain-HTTP absolute-URI request, the proxy:
1. resolves the host itself (`dns.lookup`, `all: true`);
2. refuses the request if there is no address, or **any** address is blocked by the shared helper;
3. otherwise connects to **the address it just checked** (pinned), never to the name again.

This covers navigations, every redirect hop, subresources, workers, WebSockets (Chromium tunnels them through `CONNECT`) and rebinding. A refusal is answered with `403` and the header `X-Revamp-Egress: blocked`, and recorded on that proxy instance.

Because each context has its own proxy, a block is attributed to the exact job; nothing is shared between concurrent audits.

One more Chromium launch flag: `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`, so WebRTC can't send UDP around the proxy. QUIC is not used through an HTTP proxy.

## Changes

### 1. One blocked-range helper, in `@revamp/validation` (AC 4)

- **New file `packages/validation/src/net-address.ts`:** move `isBlockedAddress`, `rateLimitIpKey` and their IPv6 parsing there from `apps/api/src/services/ip-address.ts`, unchanged in behaviour.
  - Replace `node:net`'s `isIP` with a strict, pure parser: a dotted quad with each octet 0–255 and no leading zeros, and IPv6 with at most one `::` and an optional IPv4 tail. The package is also bundled into the dashboard, so it must not import Node modules.
  - Export both functions from `packages/validation/src/index.ts`.
- **`apps/api/src/services/ip-address.ts`:** becomes a re-export of the two functions, so the API's imports stay as they are.
- **Tests:** move `apps/api/src/services/__tests__/ip-address.spec.ts` to `packages/validation/src/__tests__/net-address.spec.ts` with all its cases, and add:
  - one blocked case for each range the ticket names: loopback, RFC 1918, link-local including `169.254.169.254`, CGNAT, ULA, multicast, unspecified;
  - the IPv4-mapped form of each IPv4 range, dotted and hex (for example `::ffff:a9fe:a9fe`);
  - malformed inputs the new parser must refuse: `01.2.3.4`, `1.2.3.4.5`, `1::2::3`, `12345::`, `::ffff:1.2.3`.

### 2. The egress guard, in `apps/workers/src/services/egress-guard.ts` (AC 1, 2)

```ts
export type HostLookup = (host: string) => Promise<Array<{ address: string; family: number }>>;
export interface EgressGuardOptions {
  lookup?: HostLookup;                       // default: dns.lookup(host, { all: true })
  isBlocked?: (address: string) => boolean;  // default: isBlockedAddress
  allowOrigins?: string[];                   // exact http(s) origins let through unchecked (see 4)
}
export interface EgressGuard {
  proxy: { server: string; bypass: string };      // for BrowserContextOptions.proxy
  blocked(): ReadonlyArray<{ host: string; reason: 'blocked_address' | 'unresolved' }>;
  close(): Promise<void>;                        // closes the server and every open socket
}
export async function startEgressGuard(options?: EgressGuardOptions): Promise<EgressGuard>;
```

**Plain HTTP.** Use `http.createServer` for absolute-URI requests. Forward each one with `http.request`, whose `lookup` returns the one checked address. Pipe the request and response bodies, drop hop-by-hop headers (`Proxy-*`, `Connection`, `Keep-Alive`), and answer `400` to a non-absolute URI.

**`CONNECT`.** Parse `host:port`, check the host, then `net.connect(port, checkedAddress)`.
- On success: `HTTP/1.1 200 Connection Established`, then pipe both ways.
- Blocked: `403`.
- The upstream fails to connect: `502` (not recorded as blocked).

**Host checks.**
- A literal IP host is checked as it is, without a lookup.
- A host that resolves to several addresses is refused if any one is blocked. A rebinding host that returns one public and one private address is refused.
- Lookups time out after 5 s and count as `unresolved`.

**Lifetime.** Each context's guard is closed in the same `finally` that closes the context. The proxy never logs request URLs beyond the host.

**`BrowserService.createContext(browser, options, guardOptions?)`** starts a guard, passes `proxy` into `newContext`, and returns `{ context, guard }`. Every place that opens a context goes through it:

| Caller | Allowed origins |
|---|---|
| `runFullAudit` (desktop and mobile contexts) | none |
| `measurePageVitals` | storage origin |
| `captureHtmlScreenshot`, which now uses `createContext` instead of a bare `newContext` | storage origin |

All three audit kinds reach `runFullAudit` through `measureSite`, so lead audits, platform audits and owner checks are all covered.

### 3. A blocked navigation fails the audit deterministically (AC 3)

**In `navigateWithFallback(page, url, timeout, guard)`:** after `goto`, throw `BlockedAddressError` when any of these holds:
- (a) `goto` threw `net::ERR_TUNNEL_CONNECTION_FAILED` and `guard.blocked()` is not empty: an https main document, or a redirect hop to an internal address;
- (b) the main response carries `X-Revamp-Egress: blocked`: a plain-http hop;
- (c) after the stabilisation wait, `page.url()` starts with `chrome-error://` and `guard.blocked()` is not empty: a client-side redirect (meta refresh or `location`) to an internal address.

**The error message is fixed:** `BLOCKED_ADDRESS: the site or a redirect points to an internal network address`.

**In `@revamp/validation`:**
- `PERMANENT_AUDIT_ERROR` also matches `BLOCKED_ADDRESS`, so the job fails at once without retries.
- The lead goes to `AUDIT_FAILED` with that reason through the existing catch blocks; the platform audit's catch already does the same.
- `sanitizeAuditError` keeps the message, which is one line.

**What isn't a failure:** a blocked subresource is aborted (it fails to load) and the audit goes on. This is the same as any broken subresource, so the measurement stays deterministic.

### 4. Allowed origins: only our own storage

`measurePageVitals` loads the published MVP from the files host. `captureHtmlScreenshot` renders model-written HTML that refers to stored assets.
- **In development and the stack,** that origin is `localhost:9000` or `minio:9000`, which the guard would block. These two callers pass `allowOrigins: [new URL(env.S3_PUBLIC_URL ?? env.S3_ENDPOINT).origin]`.
- **The allowance is exact:** scheme, host and port must all match. Every other request from these pages is still checked, so model HTML pointing at `169.254.169.254` is refused.
- **Audits of third-party sites never get an allowance.** There is no environment switch that turns the guard off.

### 5. Discovery assessor uses the same helper (ticket note)

In `site-assessment.service.ts` `fetchFollowing`, before each hop:
- resolve the hop's host through an injectable `lookup`;
- refuse with `AssessmentFailure('blocked_host')` when it has no address or any address is blocked by `isBlockedAddress`.

The checks stay:
- the literal-name checks in `isBlockedHost` (`localhost`, `.local`, `.internal`);
- the literal-IP check, which now uses `isBlockedAddress` instead of `PRIVATE_IPV4`. Public IPv6 literals stop being blocked wholesale; private ones still are.

Node's `fetch` resolves again after our check, so a rebinding window remains here. It is bounded:
- the assessor only reads at most `MAX_HTML_BYTES` of HTML, to classify it;
- the assessor never renders the page or loads its subresources.

Closing that window needs a pinned-lookup dispatcher, which is out of scope; it is noted in the PR.

### 6. Docs

- **`apps/workers/AGENTS.md`:** a rule that every browser context opens through `createContext` (the egress guard), never `browser.newContext`. The only allowance is our own storage origin, and never for third-party audits.
- **README:** a security note.
- **`../Revamp-docs`:** `blueprint.md` security section and the `AUDIT_FAILED` reason.
- **Guard test:** a test in `browser.service.spec.ts` reads the source and fails on a `newContext(` call outside `createContext`.

## Tests (AC 5)

**`packages/validation/src/__tests__/net-address.spec.ts`:** each blocked range, IPv4-mapped IPv6 (dotted and hex), NAT64, 6to4 and malformed input, as listed in section 1.

**`apps/workers/src/services/__tests__/egress-guard.spec.ts`:** Node only, no browser. It starts the guard with an injected `lookup` and `isBlocked`, plus local HTTP servers.
- Plain HTTP through the proxy to an allowed host returns the upstream body.
- A blocked host gets `403` with `X-Revamp-Egress: blocked`, and `blocked()` lists it.
- **Rebinding:** a lookup returning `[public, private]` is refused.
- **Pinning:** a lookup returning a different answer on the second call is never re-asked. The connection goes to the first, checked answer. Count lookups and assert the socket target.
- `CONNECT` to a blocked host gets `403`; to an allowed one it tunnels bytes both ways.
- An unresolvable host and a lookup that times out count as `unresolved`.
- A host in `allowOrigins` (exact scheme, host and port) passes without a lookup. The same host on another port is checked.
- `close()` ends open tunnels.

**`apps/workers/src/services/__tests__/egress-guard.browser.spec.ts`:** real Chromium, added to `vitest.browser-specs.ts`. It uses `BrowserService` with a guard whose test lookup maps:

| Test name | Resolves to | Allowed |
|---|---|---|
| `site.test` | `127.0.0.1` | yes |
| `internal.test` | `127.0.0.1` | no, `isBlocked` refuses it |

A local "internal" server counts the hits it receives.

The cases:
- **Redirect chain:** `site.test/a` → 302 → `site.test/b` → 302 → `internal.test/secret`. Navigation throws `BlockedAddressError`, and the internal server has 0 hits.
- **Subresource:** a page on `site.test` with `<img src=http://internal.test/x>` and `fetch('http://internal.test/y')` loads. The audit doesn't throw, the internal server has 0 hits, and `blocked()` lists `internal.test`.
- **Client redirect:** a `<meta http-equiv=refresh>` to `internal.test` throws `BlockedAddressError`.
- **Literal `127.0.0.1`:** a literal `http://127.0.0.1:<port>` URL, without the test mapping, is refused. This proves the `<-loopback>` bypass rule works.

**Unit tests (mocked Playwright):**
- `browser.service.spec.ts`:
  - every context gets a proxy;
  - the guard is closed when navigation throws;
  - the storage origin is allowed only for vitals and HTML screenshots;
  - the `newContext` source guard (section 6).
- `audit.worker` and `platform-audit` specs: a `BLOCKED_ADDRESS` error is permanent, it gives `UnrecoverableError` and `AUDIT_FAILED` with the reason, and there is no retry.
- `site-assessment.service.spec.ts`: a hop resolving to a private address gives `blocked_host`; a public IPv6 literal is no longer blocked.

## Verification

1. All gates in the worktree: audit, `format:check`, `build:packages`, typecheck, lint (0 errors, 9 warnings), test, build.
2. `npm run test:coverage`.
3. **End to end in the worktree stack, in Chrome:**
   - Add a lead whose URL is a public test page that 302-redirects to `http://169.254.169.254/`. The lead ends `AUDIT_FAILED` with the `BLOCKED_ADDRESS` reason.
   - A normal public site still audits to `AUDITED`, with screenshots and vitals.
   - The MVP publish still measures vitals through the storage allowance.
4. **After the merge:** check `Deploy` and health, then run one owner check against a public site in production to confirm audits still work through the proxy.

## Out of scope

- A pinned-lookup dispatcher for the discovery assessor's `fetch`.
- Egress firewall rules on the server (`iptables` in the Docker network). That would be defence in depth for a later ticket. No production server changes are made here.
