# REV-238 (E3.8): Dashboard market — listings, buy flow, interests and the admin page — Implementation Plan

> **For agentic workers:** executed by the `implementer` agent (Sonnet), whole plan in one run, TDD (write each test, run it, see it fail, then implement). Steps use checkbox (`- [ ]`) syntax. The Chrome end-to-end check (Task 7) is run by the Opus session, not by the implementer.

**Goal:** The market becomes usable in the dashboard: a Market page lists masked lots with filters and the published release times, lets an operator buy a lot through the Stripe Payment Element with a live reservation countdown and opens the bought lead; an Interests section manages the studio's interests and marks matching lots; platform admins get an Admin page for demand, scans and lots.

**Architecture:** Two routes inside `RequireAuth`: `/market` (every member; rail entry) and `/admin` (rendered only for `platformAdmin`, else a not-found page). API calls go through `authFetch` in new `marketApi` and `adminApi` objects in `api/client.ts`; server state through React Query hooks in `hooks/useMarket.ts` and `hooks/useAdmin.ts`. The buy flow is one dialog component (`components/market/BuyLotDialog.tsx`) driven by a small state machine in `utils/purchaseFlow.ts` (pure, unit-tested). Stripe is loaded with `@stripe/stripe-js` using the `publishableKey` the reserve call returns; the card form is `@stripe/react-stripe-js`'s `PaymentElement`; `confirmPayment` with `redirect: 'if_required'`; then the reservation is polled until it is final.

**Tech Stack:** React 18, MUI v6, React Query 5, Zustand, i18next (en, ru, be, pl, lt), `@stripe/stripe-js`, `@stripe/react-stripe-js`, Vitest (`.spec.ts` only, `createElement`, happy-dom).

**Spec:** Linear REV-238 acceptance criteria; Business Analysis US5, US10, US11, US12; the API contracts merged in REV-233 (`GET /lots`), REV-234/235 (`POST /lots/:id/reserve`, `GET /reservations/:id`, `POST /reservations/:id/cancel`, statuses PENDING, PAID, SUCCEEDED, EXPIRED, CANCELED, REFUNDING, REFUNDED, `refundReason`, `invalidReason`, `mvpQueued`), REV-236 (`/interests`, `/admin/demand`), REV-237 (`/lots/releases`, `/admin/scans`, admin open slot rule), REV-232 (`/admin/lots`, `/auth/me.platformAdmin`). Read first: root `AGENTS.md`, `apps/dashboard/AGENTS.md` in full (theme tokens, routes, roles, API response types, five locales, shortcuts registry, `.spec.ts` only).

## Global Constraints

- Theme tokens only; no hex/rgba in components; new chip colors via `color=`; AA contrast (`theme.spec.ts`).
- Every new string in all five locales (`i18n/locales/{en,ru,be,pl,lt}.ts`); the locales test must pass.
- `Serialized<T>` of the shared-types entities (`IMaskedLot`, `IReservationView`, `IInterest`, `IInterestDemand`, `IPlatformScan`, `ILot`, `IReleaseSchedule`); never redeclare server shapes; a record without an id is a malformed response.
- `usePermissions().canWrite` gates Buy, Add interest, Delete interest (a viewer sees the list and a read-only notice); the API stays the gate.
- API error texts: `error.code` → a localized message via a new `marketErrorMessage(code)` helper (`utils/marketErrors.ts`) for `LOT_NOT_AVAILABLE`, `RIGHTS_LIMIT_REACHED`, `PAYMENTS_NOT_CONFIGURED`, `PAYMENT_PROVIDER_ERROR`, `RATE_LIMITED` (with `retryAfterSeconds`), `LISTINGS_UNAVAILABLE`, `INTEREST_ALREADY_EXISTS`, `INTEREST_LIMIT_REACHED`, `RESERVATION_NOT_PENDING`, `SCAN_ALREADY_ACTIVE`, `RELEASE_TIME_NOT_ALLOWED`, `LOT_NOT_ELIGIBLE`, `LOT_ALREADY_LIVE`, `NO_COMPLETED_PLATFORM_AUDIT`, `LOT_NOT_PRICEABLE`; anything else keeps the server's message.
- No mock data in runtime code (REV-45): empty states and errors, never placeholder lots.
- The listing never shows identity: the Market page renders only `IMaskedLot` fields. A bought lot is shown only as a link to the studio's lead.
- No new keyboard shortcut except `goMarket` (`g m`-style, follow the existing `goQueue`/`goLeads` pattern in `SHORTCUTS`, label in five locales).
- Card data never touches our code: only the Payment Element handles it.

## Decisions (fixed here)

**Routes and navigation:** `ROUTES.market = '/market'`, `ROUTES.admin = '/admin'`; `RailPage` gains `'market'` (icon `StorefrontOutlined`, between `leads` and `settings`) and `'admin'` (icon `AdminPanelSettingsOutlined`, shown only when `session.platformAdmin` is true; `useAuthStore` keeps `platformAdmin` from `/auth/me` and login/register responses — if those don't return it, read it from `/auth/me` in `RequireAuth`'s existing refresh). `activeRailPage` handles both. `/admin` for a non-admin renders the existing not-found view.

**Market page (`pages/MarketPage.tsx`):**
- Header: "Market" and a release strip from `GET /lots/releases`: "Next releases: <first 3 local times>" (`formatDateTime` with the UI language; times shown in the browser's time zone with "UTC" hours listed in a tooltip).
- Filters: niche (select, all niches), city (text, debounced 400 ms, trimmed), band (A–D chips). Stored in the URL query (`?niche=&city=&band=&page=`) so a reload keeps them.
- List: MUI `Card` grid; each card shows niche label, city, band chip (A = `success`, B = `info`, C = `warning`, D = `default`), price (`Intl.NumberFormat` with `currency`, minor units / 100), release time, the signal levels as small chips (low/medium/high per signal name, localized), a "Matches your interest" chip when the lot's `niche` + `normalizeCityKey(city)` equals one of the studio's interests, and a Buy button (writers). Paging 20 per page (`limit=20`), `total` drives the pager. "Only my interests" toggle filters client-side to matching lots on the current page (documented as such).
- States: loading skeleton; empty ("No lots match. Lots open at the release times above."); `RATE_LIMITED` → an alert with the seconds and an automatic retry after `retryAfterSeconds`; `LISTINGS_UNAVAILABLE` → alert with a Retry button. The listing query uses `staleTime: 30_000` and no refetch on focus (the API rate-limits listings).
- Interests panel (right column on ≥ md, below on xs): list from `GET /interests` with delete buttons (writers), an add form (niche select + city text; 409 messages via `marketErrorMessage`; the 50 cap message). Adding never shows anything about scans.

**Buy flow (`components/market/BuyLotDialog.tsx` + `utils/purchaseFlow.ts`):** states `reserving → paying → confirming → checking → done | refunded | expired | failed`, transitions:
- Open dialog → `POST /lots/:id/reserve` → `paying` with `clientSecret`, `publishableKey`, `expiresAt`, `amountCents`, `currency`; errors → `failed` with `marketErrorMessage`.
- `paying`: `loadStripe(publishableKey)` (memoized per key) → `<Elements options={{ clientSecret, appearance }}>` with `appearance` built from theme tokens (`theme.palette` values, read through the theme, not hex literals) → `<PaymentElement />`; a countdown `mm:ss` to `expiresAt` from `useNow`; at 0 → `expired` (the dialog shows "The reservation ended; the lot is open again" and a Close button). Buttons: Pay, Cancel (→ `POST /reservations/:id/cancel`, close).
- Pay → `stripe.confirmPayment({ elements, redirect: 'if_required' })`: an `error` (declined, 3-D Secure failed) stays in `paying` with the Stripe message shown under the form (the reservation stays PENDING until it expires, matching the API); success → `checking`.
- `checking`: poll `GET /reservations/:id` every 2 s (React Query `refetchInterval`) up to 3 minutes: `SUCCEEDED` → `done` (text "Purchase complete. The business is now your lead." + button "Open lead" → `useOpenLead(leadId)`; if `mvpQueued === false` an info line "Generate the prototype from the lead"); `PAID` → stay (text "Payment received — checking the site"); `REFUNDING`/`REFUNDED` → `refunded` with the reason (`invalidReason` → localized: unreachable, closed, redesigned, blocked; `refundReason` `verification_failed` → "We could not check the site; your payment is refunded"; others → generic refund text); `EXPIRED`/`CANCELED` after a payment → `refunded` text as well (the API refunds late payments). Timeout → "Still checking. You can close this window; the lead appears under All leads when the check finishes."
- On `done`, invalidate the leads queries and the market listing.
- A page reload during `paying` is out of scope (the reservation simply expires or the webhook completes it); documented.

**Admin page (`pages/AdminPage.tsx`, three tabs):**
- Demand: `GET /admin/demand` table (niche, city, studios) with a `minStudios` number field and a "Scan this area" button per row (→ `POST /admin/scans { niche, city }`).
- Scans: `GET /admin/scans` table (created, niche, city, trigger, status chip, counts found/eligible/audited/skipped/lots, error), a form to start a scan, auto-refresh every 10 s while any scan is QUEUED or RUNNING.
- Lots: `GET /admin/lots` table with a status filter; actions Open (DRAFT → `POST /admin/lots/:id/open` with no body = next slot; show the returned `releaseAt`) and Withdraw (live lots, confirm dialog). Shows business ids, not names, the admin list is the platform's own data.

**Deps:** add `@stripe/stripe-js` and `@stripe/react-stripe-js` (current majors) to `apps/dashboard/package.json`.

## Review Focus

1. **Countdown and expiry:** the dialog flips to `expired` exactly when `useNow` passes `expiresAt`, even while Stripe's form is shown; Pay is disabled after it. Unit test of `purchaseFlow` with a fake clock and a component test.
2. **Polling stops:** polling ends on every final status and on unmount; no request after close. Test with fake timers and React Query `setIsServer(() => false)` (see memory: node test env skips refetchInterval).
3. **A declined card keeps the user in `paying`** with Stripe's message and a working Pay button; no reservation call is made. Component test with a mocked `useStripe`/`useElements` (test file only).
4. **Viewer:** no Buy, no Add/Delete interest, a read-only notice; the Admin rail entry is absent for a non-admin and `/admin` renders not-found.
5. **Rate limit:** a 429 shows the seconds and retries once after them, not in a loop. Test with fake timers.

---

### Task 1: API client and types
**Files:** `apps/dashboard/src/api/client.ts` (`marketApi`: `listLots(query)`, `releases()`, `reserve(lotId)`, `reservation(id)`, `cancelReservation(id)`, `interests()`, `addInterest(body)`, `deleteInterest(id)`; `adminApi`: `demand(query)`, `scans(query)`, `startScan(body)`, `lots(query)`, `openLot(id)`, `withdrawLot(id)`; `authApi.me` keeps `platformAdmin`), `store/useAuthStore.ts` (`platformAdmin`), `utils/marketErrors.ts`; tests `api/__tests__/market-client.spec.ts`, `utils/__tests__/marketErrors.spec.ts`, store test.
- [ ] Failing tests (URLs, query strings, bodies, `ApiError` codes, `Serialized` parsing, malformed record without id refused, `platformAdmin` kept and cleared on sign-out) → implement → pass → commit `feat(REV-238): market and admin API clients`.

### Task 2: purchase flow logic
**Files:** `utils/purchaseFlow.ts` (pure reducer + `reservationOutcome(view)` mapping), tests `utils/__tests__/purchaseFlow.spec.ts`.
- [ ] Failing tests: every transition above, Review Focus 1, the refund reason mapping, timeout → implement → pass → commit `feat(REV-238): purchase flow state machine`.

### Task 3: hooks
**Files:** `hooks/useMarket.ts` (`useLots`, `useReleases`, `useInterests`, `useAddInterest`, `useDeleteInterest`, `useReservation(id, enabled)` with the 2 s poll, `useReserveLot`, `useCancelReservation`), `hooks/useAdmin.ts`; tests in `hooks/__tests__/`.
- [ ] Failing tests: Review Focus 2 and 5; invalidations after add/delete/done → implement → pass → commit `feat(REV-238): market and admin hooks`.

### Task 4: Market page, interests, buy dialog
**Files:** `pages/MarketPage.tsx`, `components/market/{LotCard,LotFilters,ReleaseStrip,InterestsPanel,BuyLotDialog,SignalLevels}.tsx`, routes (`paths.ts`, `APP_ROUTES`), `IconRail.tsx`, `utils/shortcuts.ts` (`goMarket`), locales ×5; tests `pages/__tests__/MarketPage.spec.ts`, `components/__tests__/BuyLotDialog.spec.ts`, `InterestsPanel.spec.ts`.
- [ ] Failing tests: masked fields only rendered (no business name appears even if an extra field sneaks into the mock response); filters update the URL and the query; matching-interest chip by city key; empty and error states; Review Focus 1, 3, 4 (market part) → implement → pass → commit `feat(REV-238): market page, interests and the buy dialog`.

### Task 5: Admin page
**Files:** `pages/AdminPage.tsx`, `components/admin/{DemandTab,ScansTab,AdminLotsTab}.tsx`, route + rail entry gated on `platformAdmin`, locales ×5; tests `pages/__tests__/AdminPage.spec.ts`.
- [ ] Failing tests: Review Focus 4 (admin part); start scan from a demand row; 409 `SCAN_ALREADY_ACTIVE` message; open lot shows the returned slot; withdraw asks to confirm; auto-refresh only while a scan is active → implement → pass → commit `feat(REV-238): admin page for demand, scans and lots`.

### Task 6: Area rules and gates
- [ ] `apps/dashboard/AGENTS.md`: a "Market (REV-238)" section (routes, masked fields only, buy flow states and where they live, polling, no card data, the Stripe Elements appearance from theme tokens, admin gating) and update the rail list.
- [ ] Gates: `npm run build:packages`, `typecheck`, `lint` (0 errors, 8 warnings), `npm test`, `npm run build` (report the Vite chunk warning if the Stripe libs grow the bundle; lazy-load `BuyLotDialog`'s Stripe part with `React.lazy` if the main chunk grows by more than 100 kB gzipped).
- [ ] Commit `docs(REV-238): area rules for the market`.

### Task 7: Chrome end-to-end (Opus session, after the implementer)
Isolated stack (in-memory replset :27118, empty Redis DB, API :4100 with `PLATFORM_ADMIN_EMAILS`, `LOT_LISTING_MIN_GROUP=1`, `CORS_ORIGIN=http://localhost:5174`; Vite on :5174 with `VITE_API_URL=http://localhost:4100/api/v1`; `stripe listen` to the webhook; only the lot-reservation worker). Seeded OPEN released lots (one on `https://example.com`, one on a 404 URL). In Chrome: Market lists the lots with masked fields only; filters; release strip; add and delete an interest, matching chip; buy the example.com lot with card 4242 → PAID → done → Open lead shows the business; buy the 404 lot → refunded "closed"; a declined card 4000 0000 0000 0002 stays on the form; let a reservation expire; viewer account sees no Buy; admin page tabs; no console errors. Screenshots per criterion.

## Docs to update (Opus session, after merge)
`../Revamp-docs/frontend-expertise.md` (Market and Admin pages, buy flow), `spec.md` §3.4 (dashboard: market, interests, admin), `blueprint.md` Module 4; `npm run docs:index`.
