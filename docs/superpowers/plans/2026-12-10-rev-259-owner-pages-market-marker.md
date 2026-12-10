# REV-259 Public Owner Pages and the Market Marker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A business owner can use the whole owner flow in the dashboard without signing in: start a check at `/check`, follow it on a private request page, confirm an address from the emailed link, see the prototype in a sandboxed frame, give consent to the exact stored text, and withdraw it (with a confirmation step). Studios see a "Verified owner request" chip on inbound lots in the market.

**Architecture:**
- **Four public routes, outside `RequireAuth`**, all lazy pages in one shell (`PublicPageShell`): `/check` (form), `/check/r#<viewToken>` (request page), `/check/confirm#<token>` (confirmation link), `/check/withdraw#<token>` (exists since REV-258; gets a confirmation step).
- **Screens render, hooks hold the flow (REV-247).** `useOwnerCheckForm`, `useOwnerRequest`, `useOwnerConfirm` and the existing `useOwnerWithdrawal`. Which screen to draw is a pure function of the API view (`ownerCheckScreen`, `utils/ownerCheck.ts`), tested without the DOM.
- **One small API addition:** `GET /public/captcha` gives the browser the Turnstile site key (or `503 CAPTCHA_NOT_CONFIGURED`), and the view's `consent` gains `text` (the exact stored text). The consent text gets a new version `v2` that points to the emailed withdrawal link; `v1` stays valid for stored consents.
- **One Zustand store** (`useOwnerCheckStore`) remembers the last check started in this browser, so `/check` and `/check/confirm` can lead back to the request page.

**Tech Stack:** React 18, MUI v9, React Router 7, React Query 5, Zustand, i18next (en, ru, be, pl, lt), Cloudflare Turnstile (explicit render, script from `challenges.cloudflare.com`), Express + Zod on the API side, Vitest (+ happy-dom for components and hooks).

**Spec:** `docs/superpowers/specs/2026-11-30-e4-inbound-owner-flow-design.md` §2, §6, §7.1, §12. Earlier plans: `2026-12-03-rev-256-owner-prototype.md`, `2026-12-05-rev-257-owner-consent-inbound-lot.md` ("Hooks left for later tickets → REV-259"), `2026-12-07-rev-258-owner-withdrawal-pro-rata-refund.md` (ruling 4, D2). Ticket: [REV-259](https://linear.app/revamp-proect/issue/REV-259). Epic REV-172, story US8.

## What exists and what is missing (checked in the code on `main` ee1b7be)

| Piece | State |
|---|---|
| `POST /public/checks`, `GET /public/checks/:viewToken`, `POST …/confirmations`, `POST …/preview/retry`, `POST …/consent`, `POST /public/confirm`, `POST /public/withdrawals/lookup`, `POST /public/withdrawals` | Exist (`apps/api/src/routes/public.routes.ts`). No view-token withdrawal route (removed in REV-258 on purpose). |
| `IOwnerCheckView` | Exists. `consent` has `at`, `textVersion`, `email`, `withdrawnAt`, but **not the text**. `canWithdraw` exists. |
| Turnstile | API side only (`TURNSTILE_SECRET_KEY`, `services/captcha.ts`). **No site key anywhere**, no widget. |
| Consent text | Only `v1`, which says "the withdrawal link on my request page". The page can only point to the emailed link. **Needs a new version.** |
| `/check/withdraw` | Exists (`OwnerWithdrawPage`, `useOwnerWithdrawal`, `ownerWithdrawalApi` in `api/owner.ts`, `ownerWithdraw` locale block). **One click withdraws: no confirmation step.** |
| `/check`, `/check/r`, `/check/confirm` | **Missing** (no route, page, hook or locale keys). The emailed confirmation link `PUBLIC_APP_URL/check/confirm#<token>` leads nowhere today. |
| Market | `IMaskedLot.verifiedOwnerRequest` is in the DTO and the fixtures. **`LotCard` and `BuyLotDialog` do not show it.** |
| Lead chip "Owner consented" | Exists (`OwnerConsentChip`). Nothing to do. |
| Unsubscribe / opt-out pages | Rendered by the API (`apps/api/src/routes/track.routes.ts`: `CONFIRM_PAGE`, `UNSUBSCRIBED_PAGE`, `UNKNOWN_LINK_PAGE`). They have no links. **No test pins that.** |

## Global Constraints

- **No studio sign-in on public pages.** They sit before the `RequireAuth` element in `APP_ROUTES`, use `loggedFetch` (never `authFetch`, no auth header), and show no rail, no top bar and no link to a studio page (`/`, `/leads`, `/market`, `/login`, …).
- **Never reveal a studio, a right, a hold, a lot, a price or a refund** on a public page. The API already never sends them; the page must not guess them either (for example from timing or from a missing field).
- **No stand-ins (REV-45, REV-100).** A failed audit, a failed or capped prototype, an unconfigured captcha: each has its own screen with the real reason. Never a sample audit, a placeholder prototype or a skipped captcha.
- **Simulated email (REV-221).** The confirmation message is only recorded. Every place that mentions it shows "Simulated – not delivered" and never says it was sent or delivered.
- **The prototype frame** is exactly `<iframe sandbox="allow-scripts allow-same-origin">` (root §3.2.3), with `referrerPolicy="no-referrer"`. No other frame on these pages except Cloudflare's own Turnstile frame, which the Turnstile script creates.
- **Tokens.** The view, confirmation and withdrawal tokens travel only in the URL fragment and in request bodies or the one API path that needs them. They never reach a log (`logPath` redacts them, Task 3) or a React Query key that is persisted (nothing is persisted).
- **Theme tokens only.** No hex or rgba in `sx`. Status chips use `color="…"`. Turnstile gets `theme: 'light' | 'dark'` from `theme.palette.mode`.
- **All new strings in all five locales** (`en`, `ru`, `be`, `pl`, `lt`); `locales.spec.ts` checks parity and placeholders.
- **Tests:** dashboard component and hook tests are `.spec.ts` (not `.spec.tsx`, memory) with `@vitest-environment happy-dom` and `React.createElement`; iframe URLs in tests are `about:blank#…` (memory); polling tests call `environmentManager.setIsServer(() => false)` (memory). Run Vitest from the repo root only.
- **Gates before push:** `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run docs:check-dictionary`. Also `npm run test:coverage` (a lot of new dashboard code).

## Rulings (decisions; cost if wrong)

1. **Routes and the public shell.**
   - `ROUTES.ownerCheck = '/check'`, `ROUTES.ownerRequest = '/check/r'`, `ROUTES.ownerConfirm = '/check/confirm'`, existing `ROUTES.ownerWithdraw = '/check/withdraw'`. Helper `ownerRequestPath(viewToken) = '/check/r#' + viewToken`.
   - The view token goes in the **fragment** of the request page, like the other two tokens: the fragment never reaches a server log or a `Referer`.
   - Unlike the confirm and withdraw pages, the request page **keeps** the fragment in the address bar. It is the owner's private link back to the request for 30 days, so it must be bookmarkable. The page says so ("Keep this link…") with a Copy link button.
   - All four pages are lazy (`routes/lazyPages.ts`) and use one shell, `components/owner/PublicPageShell.tsx`: full-height `background.default`, a `Card component="main"` (max width 480, or 960 with `wide`), `RevampLogo` (it has no link), a page `h1`, and a small language select (`useLanguageStore`, `LANGUAGE_NAMES`) because there is no top bar. `OwnerWithdrawPage` moves onto it.
   - `activeRailPage` stays `null` for `/check…` (a test pins it).
   - Cost if wrong: route strings and one component.

2. **Getting back to the request page.** The view token is returned once by `POST /public/checks` and stored only hashed, so the API cannot give it again.
   - The browser that started the check remembers it: `useOwnerCheckStore` (Zustand, `localStorage` key `revamp_owner_check`, value `{ viewToken, domain, savedAt }`). It is a per-browser convenience, like the session token the dashboard already keeps in local storage.
   - `/check` shows "Continue your check of {domain}" while a remembered check is younger than `OWNER_CHECK_KEEP_DAYS` (30, same as `OWNER_REQUEST_REPEAT_DAYS`' default), with a "Forget it" button.
   - `/check/confirm` after success shows "Open your request" when this browser remembers a check; always also the text "Go back to the page where you started the check to see your prototype."
   - The request page answers `404 OWNER_REQUEST_NOT_FOUND` → it forgets the remembered check if it was this token.
   - The main path needs none of this: the request page polls, so the tab where the owner started moves to "confirmed" by itself after the owner opens the link in another tab.
   - Open question Q1 (below): a confirmation opened on another device cannot reach the prototype. Fixing it needs an API change (a new view token for the confirmed address).
   - Cost if wrong: one store; drop it and the pages still work in the starting tab.

3. **Polling the request view.** `GET /public/checks/:viewToken` has a per-IP budget of `PUBLIC_VIEW_RATE_LIMIT` (120) per `PUBLIC_CHECK_RATE_WINDOW_SECONDS` (3600). A 5 s poll would hit it in 10 minutes. So the interval depends on the state, and polling stops after a time:
   - `ownerCheckPollMs(view)` (pure): `AUDITING` → 10 000; `CONFIRMATION_SENT` → 60 000; `CONFIRMED` or `CONSENTED` with `preview.status` `QUEUED` or `GENERATING` → 15 000; `preview.status` `WAITING` → 300 000; anything else → `false`.
   - `OWNER_POLL_LIMIT_MS = 20 min` per screen state: `useOwnerRequest` keeps the time the current state key (`status` + `preview.status`) started; when it is older than the limit, polling stops and the page shows "Still waiting? Check again" (a button that refetches and restarts the clock).
   - `refetchOnWindowFocus: true` for this query only (the app default is off): the owner comes back from the email tab and sees "confirmed" at once.
   - `retry: false`. A `429 RATE_LIMITED` stops polling and refetches once after `retryAfterSeconds(error)` (reuse `utils/marketErrors.ts`), like `useLots`; a second 429 waits for the button.
   - Worst case per hour: auditing for 20 min = 120 reads. That is exactly the budget, and audits finish in a few minutes, so it is fine. Cost if wrong: numbers in one function.

4. **Turnstile on `/check`.**
   - **Site key at run time, not build time.** The production images are built in CI, so a `VITE_` variable would need a build argument and a CI secret. Instead the API gets `TURNSTILE_SITE_KEY` (optional, like the secret) and a new public route `GET /public/captcha` → `200 { siteKey }`, or `503 CAPTCHA_NOT_CONFIGURED` when the site key **or** the secret is missing. It uses the view limiter. It is listed in `route-auth.spec.ts` and in `tenant-isolation.spec.ts` under `NO_TENANT_DATA`.
   - **Unconfigured = an error screen, never a skip.** `/check` asks `/public/captcha` first. On `CAPTCHA_NOT_CONFIGURED` it shows "Checks are not available right now" and no form. A `503 CAPTCHA_NOT_CONFIGURED` from `POST /public/checks` shows the same.
   - **Script loading.** `utils/turnstile.ts` `loadTurnstile(): Promise<TurnstileApi>` adds one `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" async defer>` on first call and caches the promise (a failed load clears the cache so Retry can try again). It is only called from `/check`, so no other page loads Cloudflare's script.
   - **Widget.** `components/owner/TurnstileWidget.tsx` renders into a `div` with `turnstile.render(el, { sitekey, callback, 'expired-callback', 'error-callback', theme, language: 'auto', action: 'public-check' })` and calls `turnstile.remove(id)` on unmount. Its `resetKey` prop resets the widget (tokens are single-use: after any failed POST the form resets it and clears the token). Submit stays disabled until a token exists.
   - **Dev and e2e keys:** Cloudflare's test keys. Site `1x00000000000000000000AA` (always passes), secret `1x0000000000000000000000000000000AA`. `2x00000000000000000000AB` (site, always blocks) shows the widget's error path. Real keys are a user step (Q2).
   - **Tests** mock `../../utils/turnstile.js` in the test file only (no Cloudflare call in tests).
   - Cost if wrong: one route and one env variable.

5. **The consent text v2 (the wording fix).**
   - `OWNER_CONSENT_TEXT_VERSIONS = ['v1', 'v2']`, `OWNER_CONSENT_TEXT_VERSION = 'v2'`, new `OWNER_CONSENT_TEXT_V2`, and `OWNER_CONSENT_TEXTS.v2 = { text, draft: true, pendingTicket: 'REV-176' }`. `v1` stays in the list and the map, so stored `v1` consents still pass the Mongoose enum and the view still shows them as `v1`.
   - Text v2 (only the last sentence changes; `{email}` appears once, because `renderOwnerConsentText` replaces only the first one):
     > I speak for this business and I ask Revamp to pass my request to one web design studio. Exactly one studio will be able to contact me, only at {email}, about a new website. The studio will give its name in its first email. I can withdraw this consent at any time with the withdrawal link in Revamp's confirmation email to that address; after that no studio will contact me through Revamp.
   - Nothing else moves: the API already offers `OWNER_CONSENT_TEXT_VERSION` and answers `409 OWNER_CONSENT_TEXT_OUTDATED` (with `details.textVersion: 'v2'`) to a `v1` POST. The page handles that answer by refetching the view and showing "The text changed. Read it again."
   - The text stays English only (the stored text must be exactly what was shown). The page marks the block `lang="en"`. Open question Q3.
   - Cost if wrong: one constant.

6. **State → screen matrix.** `ownerCheckScreen(view)` returns one of the screens below; the request page draws the audit summary above it whenever `view.audit.status === 'COMPLETED'`.

   | Screen | When (view fields read) | What it shows |
   |---|---|---|
   | `invalid` | no token, or a token that fails `OwnerViewTokenParamsSchema` (no request is made) | "This link is not valid." + link to `/check` |
   | `expired` | `404 OWNER_REQUEST_NOT_FOUND`, or `status === 'EXPIRED'` | "This request has expired or the link is not valid. Start a new check." + link to `/check` (one text for both: the API gives one answer) |
   | `error` | any other error | "The server could not be reached" (network) or "Something went wrong" + Retry |
   | `auditing` | `status === 'AUDITING'` | `domain`, a progress indicator, "We are checking your site. This takes a few minutes. You can keep this page open." |
   | `auditFailed` | `status === 'FAILED'` | "We could not finish the check of {domain}." (own i18n text, never `audit.errorMessage`) + link to `/check` |
   | `pickAddress` | `status === 'AUDITED'`; `contactOptions.siteEmail`, `contactOptions.domain` | Audit summary, then "See your prototype": radio for `siteEmail` (when present) or a text field "an address at {domain}", checked with `isOwnerAddressAllowed` before the POST |
   | `waitingConfirmation` | `status === 'CONFIRMATION_SENT'`; `confirmation.email`, `confirmation.expiresAt` | "We recorded a confirmation message to {email}. Open its link before {date}." + a `Simulated – not delivered` chip and the line "Email delivery is simulated in this demo: the message is not delivered." Below: "Use another address or send again" (the same form; a resend is allowed by the API). When `expiresAt` is past: "The link expired. Send a new one." |
   | `confirmed` | `status === 'CONFIRMED'`; `preview`, `canConsent`, `consentOffer` | The preview block (below) and the consent block |
   | `consented` | `status === 'CONSENTED'`; `consent.at`, `consent.email`, `consent.textVersion`, `consent.text`, `canWithdraw`, `preview` | The neutral result (ruling 7), the stored text and version, the date, and when `canWithdraw`: "To withdraw, open the withdrawal link in the confirmation message to {email}." The preview block stays. |
   | `withdrawn` | `status === 'WITHDRAWN'`; `consent.withdrawnAt` | "You withdrew your consent on {date}. No studio will contact you through Revamp." No preview (the API sends none). |

   Preview block (`ownerPreviewScreen(preview)`), only on `confirmed` and `consented`:

   | Preview screen | When | What it shows |
   |---|---|---|
   | `making` | `QUEUED`, `GENERATING` | "Your prototype is being made. This can take a few minutes." |
   | `capped` | `WAITING`; `waitingUntil` | "Today's prototypes are all in use. Yours will be made after {dateTime}." (own i18n text, not `message`) |
   | `failed` | `FAILED`; `canRetry`, `attempts` | "The prototype could not be made." + Retry when `canRetry`, else "It cannot be made again for this request." |
   | `ready` | `READY` and `safePreviewUrl(url)` is an http(s) URL | The sandboxed frame + "Open in a new tab" (`target="_blank" rel="noopener noreferrer"`) |
   | `missing` | `DELETED`, no `preview`, or a `READY` without a usable URL | "The prototype is not available." |

7. **"A studio already holds the right" is the same neutral screen.** The spec (§2 anti-goals) and `apps/api/AGENTS.md` forbid a public page that shows whether a studio holds the business: the API sends the same view for every placement (`LOT_CREATED`, `LINKED_TO_RIGHT`, `PENDING_RESERVATION`, `JOINED_INBOUND_LOT`, `BLOCKED_OPTED_OUT`). So the `consented` screen has one wording that is true for all of them and names no studio:
   > Your consent is recorded. At most one web design studio may contact you, only at {email}. It will give its name in its first email.
   - A test renders the `consented` screen and checks this text, and that no text contains "studio" with a name or the words "right", "lot" or "price". Deviation D1.

8. **The prototype frame.** `components/owner/OwnerPreviewFrame.tsx`: `<iframe src={url} title={t('ownerCheck.preview.frameTitle', { domain })} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" loading="lazy" style={{ width: '100%', height: '100%', border: 'none' }}>` in a `Box` with `height: 70vh` and `border` from `border.subtle`. The URL is `view.preview.url` as given (the files host in production, MinIO in dev), only when `safePreviewUrl` accepts it (`http:` or `https:`). The owner's page has no tracker (REV-256 worker rule), and the dashboard adds nothing to it (no `postMessage`). It does not reuse `MvpPreviewFrame`: that one carries the studio's regeneration overlay.

9. **The confirmation page is safe under StrictMode.** The confirmation token works once, and `main.tsx` renders in `React.StrictMode`, which runs effects twice in dev. `useOwnerConfirm` reads the fragment once (`useState` initializer), removes it with `history.replaceState`, and starts the POST once: the promise is kept in a `useRef` and every effect run subscribes to the same promise. The result is applied even if the first effect's cleanup ran (setting state after a real unmount is harmless in React 18). A test renders the page inside `StrictMode` and expects exactly one `confirm` call. States: `confirming`, `confirmed`, `invalid` (bad fragment or `400 OWNER_CONFIRMATION_INVALID`: "This link is not valid. It may have expired or been used. Send a new one from your request page."), `error` (with Retry, which is safe: a failed request did not use the token).

10. **The withdrawal asks for confirmation.** `useOwnerWithdrawal` gains `confirming: boolean` on the `ready` state plus `ask()` and `cancel()`. "Withdraw consent" opens an MUI `Dialog` ("Withdraw your consent?" + the explanation + "Yes, withdraw" / "Cancel"); only "Yes, withdraw" calls `withdraw()`. The dialog closes on success or failure.

11. **Market marker.** `components/market/VerifiedOwnerChip.tsx`: `<Chip size="small" color="success" variant="outlined" icon={<VerifiedOutlined />} label={t('market.lot.verifiedOwner')} />` wrapped in a `Tooltip` with `t('market.lot.verifiedOwnerHint')`. Shown only when `lot.verifiedOwnerRequest === true`, in `LotCard` (under the band row) and in `BuyLotDialog` (under the summary line). It names nothing about the business.

12. **No links from unsubscribe or opt-out pages.** The three API pages stay link-free; a new test in `track.routes.spec.ts` checks that none of them contains `/check` or an `<a ` tag. `OwnerWithdrawPage` gets a test that it has no link to `/check`. The public pages are not linked from the sign-in page or anywhere in the studio app either (spec §2 non-goal).

13. **Accessibility basics.** One `h1` per page; `main` landmark (the shell's card); form fields with labels and `helperText` tied by MUI; errors in `Alert` (role alert); polling progress in a `role="status" aria-live="polite"` region; the frame has a `title`; the consent checkbox is a real `Checkbox` with its label, and the "I agree" button is disabled until it is ticked; focus moves to the page `h1` when the screen changes (a `ref` + `tabIndex={-1}`), so a screen reader hears the new state.

## Deviations from the ticket text

- **D1.** "Studio already holding the right" has no screen of its own: it is the `consented` screen, whose single wording is true whatever the consent did (ruling 7). A separate screen would tell the public who holds the business, which the spec forbids, and the API does not send that fact.
- **D2.** "Expired" covers both an unknown and an expired link: the API answers one `404` for both on purpose.
- **D3.** Two small API changes ride along: `GET /public/captcha` (+ `TURNSTILE_SITE_KEY`) and `consent.text` in the view. Both are needed to meet the criteria (captcha in the browser; "shows the exact stored text").

## Needs the user

- **Q1.** A confirmation opened on another device than the one that started the check cannot see the prototype (the view token lives only in the starting browser). Acceptable for the demo, or a follow-up ticket for "confirm on another device" (an API change)?
- **Q2.** Real Turnstile keys for production (`TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, hostname of the dashboard registered in Cloudflare). Until then production shows "Checks are not available right now".
- **Q3.** The consent text stays English only (exact stored text). Translations would need one stored text per language and version. OK for now?

## File Structure

| File | Change |
|---|---|
| `packages/shared-types/src/index.ts` | `OWNER_CONSENT_TEXT_V2`, versions `['v1','v2']`, current `v2`, `OWNER_CONSENT_TEXTS.v2`. `IOwnerCheckView.consent.text`. `IOwnerCaptchaConfig { siteKey: string }`. |
| `apps/api/src/config/env.ts` | `TURNSTILE_SITE_KEY: z.string().trim().min(1).max(200).optional()`. |
| `apps/api/src/routes/public.routes.ts` | `GET /captcha`. Deps gain `captchaSiteKey?` and `captchaSecret?` (tests). |
| `apps/api/src/services/owner-check.service.ts` | `consent.text` in `viewOf`. |
| `apps/api/src/routes/__tests__/public.routes.spec.ts`, `route-auth.spec.ts`, `tenant-isolation.spec.ts`, `track.routes.spec.ts` | New and updated tests. |
| `apps/dashboard/src/api/http.ts` | `logPath` redacts 43-character token segments. |
| `apps/dashboard/src/api/owner.ts` | `ownerCheckApi` next to `ownerWithdrawalApi`. |
| `apps/dashboard/src/utils/ownerCheck.ts` (new) | `ownerCheckScreen`, `ownerPreviewScreen`, `ownerCheckPollMs`, `ownerStateKey`, `normalizeSiteInput`, `safePreviewUrl`, `readFragmentToken`, `OWNER_POLL_LIMIT_MS`, `OWNER_CHECK_KEEP_DAYS`. |
| `apps/dashboard/src/utils/ownerCheckErrors.ts` (new) | `ownerCheckErrorMessage(t, error)`. |
| `apps/dashboard/src/utils/turnstile.ts` (new) | `loadTurnstile`, `TURNSTILE_SCRIPT_URL`, `TurnstileApi` type. |
| `apps/dashboard/src/store/useOwnerCheckStore.ts` (new) | Remembered check. |
| `apps/dashboard/src/hooks/useOwnerCheckForm.ts`, `useOwnerRequest.ts`, `useOwnerConfirm.ts` (new); `useOwnerWithdrawal.ts` (confirm step, `readFragmentToken`) | Flows. |
| `apps/dashboard/src/components/owner/` (new folder) | `PublicPageShell`, `TurnstileWidget`, `OwnerAuditSummary`, `OwnerAddressForm`, `OwnerConfirmationWaiting`, `OwnerPreviewPanel`, `OwnerPreviewFrame`, `OwnerConsentPanel`, `OwnerConsentRecord`. |
| `apps/dashboard/src/pages/OwnerCheckPage.tsx`, `OwnerRequestPage.tsx`, `OwnerConfirmPage.tsx` (new); `OwnerWithdrawPage.tsx` | Pages. |
| `apps/dashboard/src/components/market/VerifiedOwnerChip.tsx` (new); `LotCard.tsx`, `BuyLotDialog.tsx` | Marker. |
| `apps/dashboard/src/routes/paths.ts`, `lazyPages.ts`, `AppRoutes.tsx` | Routes. |
| `apps/dashboard/src/i18n/locales/{en,ru,be,pl,lt}.ts` | `ownerCheck` block, `ownerWithdraw.confirm*`, `market.lot.verifiedOwner*`. |
| Docs | `apps/dashboard/AGENTS.md`, `apps/api/AGENTS.md`, `README.md`, `.env.example`, `../Revamp-docs` (Task 15). |

---

### Task 1: Consent text v2

**Files:** `packages/shared-types/src/index.ts`; tests in `packages/shared-types/src/__tests__/` (or wherever `renderOwnerConsentText` is tested: `grep -rn renderOwnerConsentText packages apps --include=*.spec.ts`), `apps/api/src/routes/__tests__/public.routes.spec.ts`, `packages/db/src/__tests__/real-mongo.spec.ts`.

- [ ] **Step 1 (red):** tests:
  - `it('v2 is the current version and points to the emailed withdrawal link, not the request page')`: `OWNER_CONSENT_TEXT_VERSION === 'v2'`; `renderOwnerConsentText('v2', 'a@b.test')` contains `a@b.test` once, contains `confirmation email`, does not contain `request page`.
  - `it('v1 is still a known version and renders as before')`: `OWNER_CONSENT_TEXT_VERSIONS` includes `'v1'`; `renderOwnerConsentText('v1', …)` equals the old text with the address.
  - API: `it('a v1 consent POST answers 409 OWNER_CONSENT_TEXT_OUTDATED with details.textVersion v2')`.
  - db (real MongoDB): `it('a request with a stored v1 consent still validates and saves')` (save a doc with `consent.textVersion: 'v1'`, update another field, no validation error).
- [ ] **Step 2:** change the constants (ruling 5). Replace the hard-coded `'v1'` in the API tests that POST consent and check `consentOffer` with `OWNER_CONSENT_TEXT_VERSION`; keep the db tests' `'v1'` (they now also prove old versions save).
- [ ] **Step 3:** `npm run build:packages && npx vitest run packages/shared-types apps/api/src/routes/__tests__/public.routes.spec.ts packages/db/src/__tests__/real-mongo.spec.ts` from the repo root. Green.
- [ ] **Step 4:** commit `feat(REV-259): consent text v2 points to the emailed withdrawal link`.

### Task 2: API: captcha config route and the stored consent text in the view

**Files:** `packages/shared-types/src/index.ts`, `apps/api/src/config/env.ts`, `apps/api/src/routes/public.routes.ts`, `apps/api/src/services/owner-check.service.ts`, `apps/api/src/routes/__tests__/{public.routes,route-auth,tenant-isolation,track.routes}.spec.ts`, `.env.example`.

- [ ] **Step 1 (red):**
  - `describe('GET /public/captcha')`: `it('answers 200 { siteKey } when both keys are set')`; `it('answers 503 CAPTCHA_NOT_CONFIGURED without a site key')`; `it('answers 503 CAPTCHA_NOT_CONFIGURED without a secret')`; `it('needs no token')` (route-auth list); `it('uses the view limiter')` (`viewLimit: 1`, second call 429).
  - `it('the CONSENTED view carries consent.text equal to the stored text')` and the same for `WITHDRAWN`; update the pinned key list of the consented view in `public.routes.spec.ts`.
  - `track.routes.spec.ts`: `it('the unsubscribe pages link nowhere, never to the owner check (REV-259)')`: GET the confirm page, POST to get the unsubscribed page, GET an unknown token; each body has no `/check` and no `<a `.
- [ ] **Step 2:** implement.
  - `IOwnerCaptchaConfig { siteKey: string }` in shared-types; `consent.text: string` in `IOwnerCheckView.consent`.
  - Env `TURNSTILE_SITE_KEY` (optional). Route: `router.get('/captcha', viewLimiter, (req, res, next) => { const siteKey = deps.captchaSiteKey ?? env.TURNSTILE_SITE_KEY; const secret = 'captchaSecret' in deps ? deps.captchaSecret : env.TURNSTILE_SECRET_KEY; if (!siteKey || !secret) return next(new AppError(503, 'CAPTCHA_NOT_CONFIGURED', 'Checks are not available')); res.status(200).json({ success: true, data: { siteKey } }); })`. Put it **before** `/checks/:viewToken` routes (it does not collide, but keep public config first).
  - `viewOf`: add `text: request.consent.text`.
  - Add `'GET /public/captcha'` to `route-auth.spec.ts`' public list and to `NO_TENANT_DATA` in `tenant-isolation.spec.ts`.
  - `.env.example`: under the Turnstile block, `TURNSTILE_SITE_KEY=` with the comment "the browser's key, served by GET /api/v1/public/captcha; Cloudflare's test site key 1x00000000000000000000AA always passes (pair it with the test secret above)".
- [ ] **Step 3:** `npx vitest run apps/api/src/routes/__tests__` from the root. Green.
- [ ] **Step 4:** commit `feat(REV-259): captcha site key route and the stored consent text in the owner view`.

### Task 3: Dashboard API module and log redaction

**Files:** `apps/dashboard/src/api/http.ts`, `apps/dashboard/src/api/owner.ts`, `apps/dashboard/src/api/__tests__/owner.spec.ts` (new), `apps/dashboard/src/api/__tests__/http.spec.ts` (or the existing logger test).

- [ ] **Step 1 (red):**
  - `it('logPath replaces a 43-character token segment with :token')`: a 5xx from `loggedFetch('…/public/checks/<43 chars>')` logs path `/api/v1/public/checks/:token`.
  - `ownerCheckApi` tests with a stubbed `fetch`:
    - `captcha()` → `GET /public/captcha`, returns `{ siteKey }`; a 503 throws `ApiError` with `code: 'CAPTCHA_NOT_CONFIGURED'`.
    - `create({ url, niche, city, captchaToken })` → `POST /public/checks`; refuses a body that fails `CreateOwnerCheckSchema` **before** any request (no `fetch` call).
    - `view(token)` → `GET /public/checks/<token>`; refuses a token that fails `OwnerViewTokenParamsSchema` before any request.
    - `requestConfirmation(token, email)`, `retryPreview(token)`, `consent(token, textVersion)`, `confirm(token)`: right method, path and body; no `Authorization` header on any call.
- [ ] **Step 2:** implement.
  ```ts
  export const ownerCheckApi = {
    async captcha(): Promise<IOwnerCaptchaConfig>,
    async create(body: CreateOwnerCheck): Promise<IOwnerCheckCreated>,
    async view(viewToken: string): Promise<IOwnerCheckView>,
    async requestConfirmation(viewToken: string, email: string): Promise<IOwnerConfirmationRecorded>,
    async retryPreview(viewToken: string): Promise<IOwnerPreviewView>,
    async consent(viewToken: string, textVersion: OwnerConsentTextVersion): Promise<IOwnerCheckView>,
    async confirm(token: string): Promise<{ status: 'CONFIRMED' }>,
  };
  ```
  Each validates with the `@revamp/validation` schema first (throw a plain `Error('Invalid …')`, never build an `ApiError`: `boundaries.spec.ts`), then `loggedFetch` + `readDataOrThrow`, path tokens through `encodeURIComponent`. Do not add it to `client.ts` (callers import `api/owner.ts` directly, like `ownerWithdrawalApi`).
  - `logPath`: map each path segment matching `/^[A-Za-z0-9_-]{43}$/` to `:token`.
- [ ] **Step 3:** `npx vitest run apps/dashboard/src/api` from the root. Green (incl. `boundaries.spec.ts`, `client-surface.spec.ts` unchanged).
- [ ] **Step 4:** commit `feat(REV-259): owner check API module; tokens never reach a log path`.

### Task 4: Pure helpers

**Files:** `apps/dashboard/src/utils/ownerCheck.ts`, `apps/dashboard/src/utils/ownerCheckErrors.ts`, `apps/dashboard/src/utils/__tests__/ownerCheck.spec.ts`, `ownerCheckErrors.spec.ts` (new).

- [ ] **Step 1 (red):** table tests:
  - `ownerCheckScreen(view)` for every row of ruling 6 (one fixture per `OwnerRequestStatus`, `EXPIRED` → `expired`).
  - `ownerPreviewScreen(preview | undefined)` for every row of the preview table, incl. `READY` with `url: 'javascript:alert(1)'` → `missing`.
  - `ownerCheckPollMs(view)`: the numbers of ruling 3, incl. `CONSENTED` + `READY` → `false`, `FAILED` → `false`.
  - `ownerStateKey(view)` = `` `${status}:${preview?.status ?? '-'}` ``.
  - `normalizeSiteInput('example.com')` → `'https://example.com'`; `'  http://x.test/a '` → `'http://x.test/a'`; `''` → `''`.
  - `safePreviewUrl`: http and https pass; `data:`, `javascript:`, a relative path and garbage → `null`.
  - `readFragmentToken('#' + 43 chars)` → token; `'#abc%E0'` → `null` (no throw); `''` → `null`; a 42-char token → `null`.
  - `ownerCheckErrorMessage(t, error)`: `CAPTCHA_NOT_CONFIGURED`, `CAPTCHA_FAILED`, `CAPTCHA_UNAVAILABLE`, `RATE_LIMITED` (with minutes from `retryAfterSeconds`), `CHECKS_UNAVAILABLE`, `AUDIT_QUEUE_UNAVAILABLE`, `OWNER_ADDRESS_NOT_ALLOWED`, `OWNER_REQUEST_WRONG_STATE`, `OWNER_PREVIEW_NOT_RETRYABLE`, `OWNER_PREVIEW_RETRY_LIMIT`, `OWNER_PREVIEW_QUEUE_UNAVAILABLE`, `OWNER_CONSENT_NOT_ALLOWED`, `OWNER_CONSENT_TEXT_OUTDATED`, `OWNER_CONSENT_UNAVAILABLE` each map to their `ownerCheck.errors.*` key; `VALIDATION_ERROR` keeps the server's message; a `TypeError` (network) → `ownerCheck.errors.network`; anything else → the server message or `ownerCheck.errors.generic`.
- [ ] **Step 2:** implement. `readFragmentToken` is the parser `useOwnerWithdrawal` has today (decode, then the 43-char base64url check), moved here and used by all three token pages.
- [ ] **Step 3:** `npx vitest run apps/dashboard/src/utils` from the root. Green.
- [ ] **Step 4:** commit `feat(REV-259): owner check screens, polling intervals and error texts as pure helpers`.

### Task 5: The remembered check (Zustand store)

**Files:** `apps/dashboard/src/store/useOwnerCheckStore.ts`, `apps/dashboard/src/store/__tests__/useOwnerCheckStore.spec.ts` (new).

- [ ] **Step 1 (red):**
  - `it('starts empty when storage is empty')`; `it('remember stores { viewToken, domain, savedAt } and persists it under revamp_owner_check')`; `it('forget clears state and storage')`; `it('forgetToken(token) clears only when it is the remembered token')`; `it('freshCheck(now) is null after OWNER_CHECK_KEEP_DAYS')`; `it('a corrupt or wrong-shaped stored value reads as empty')` (fails `OwnerViewTokenParamsSchema` or not JSON); `it('storage that throws is ignored')`.
- [ ] **Step 2:** implement in the style of `useLanguageStore` (plain `create`, `try/catch` around storage):
  ```ts
  interface OwnerCheckState {
    lastCheck: { viewToken: string; domain: string; savedAt: string } | null;
    remember: (viewToken: string, domain: string) => void;
    forget: () => void;
    forgetToken: (viewToken: string) => void;
  }
  export const OWNER_CHECK_STORAGE_KEY = 'revamp_owner_check';
  export function freshCheck(lastCheck: OwnerCheckState['lastCheck'], now: number): OwnerCheckState['lastCheck'];
  ```
- [ ] **Step 3:** `npx vitest run apps/dashboard/src/store`. Green. Commit `feat(REV-259): remember the last owner check in this browser`.

### Task 6: Turnstile loader and widget

**Files:** `apps/dashboard/src/utils/turnstile.ts`, `apps/dashboard/src/components/owner/TurnstileWidget.tsx`, tests `utils/__tests__/turnstile.spec.ts`, `components/__tests__/TurnstileWidget.spec.ts` (new, happy-dom).

- [ ] **Step 1 (red):**
  - loader: `it('adds one script tag with render=explicit, however often it is called')`; `it('resolves with window.turnstile after the script loads')` (dispatch `load` by hand after setting `window.turnstile`); `it('rejects on a script error and tries again on the next call')`.
  - widget (mock `../../utils/turnstile.js` in the file): `it('renders with the site key, the theme mode and action public-check')`; `it('calls onToken with the token from the callback')`; `it('calls onToken(null) on expired and on error, and shows the error text on error')`; `it('resets when resetKey changes')`; `it('removes the widget on unmount')`; `it('shows the load-failed text with Retry when the script cannot load')`.
- [ ] **Step 2:** implement.
  ```ts
  export const TURNSTILE_SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  export interface TurnstileApi {
    render(el: HTMLElement, options: Record<string, unknown>): string;
    reset(id: string): void;
    remove(id: string): void;
  }
  export function loadTurnstile(): Promise<TurnstileApi>;
  ```
  `TurnstileWidget` props: `{ siteKey: string; resetKey: number; onToken: (token: string | null) => void }`. `theme` = `useTheme().palette.mode`. Texts: `ownerCheck.captcha.loadFailed`, `ownerCheck.captcha.failed`.
- [ ] **Step 3:** run both specs; green. Commit `feat(REV-259): Turnstile loader and widget`.

### Task 7: `/check` — the form

**Files:** `apps/dashboard/src/hooks/useOwnerCheckForm.ts`, `apps/dashboard/src/components/owner/PublicPageShell.tsx`, `apps/dashboard/src/pages/OwnerCheckPage.tsx`, tests `hooks/__tests__/useOwnerCheckForm.spec.ts`, `pages/__tests__/OwnerCheckPage.spec.ts`, `components/__tests__/PublicPageShell.spec.ts` (new).

- [ ] **Step 1 (red):**
  - Shell: `it('renders a main landmark, the logo, the language select and no link to a studio page')` (no `a[href]` at all); `it('changing the language calls setLanguage')`.
  - Hook (`renderHook` with `QueryClientProvider` + `MemoryRouter`):
    - `it('loads the captcha config; CAPTCHA_NOT_CONFIGURED gives state unavailable')`.
    - `it('submit is blocked without a captcha token, a URL or a city')`.
    - `it('submit sends the normalized URL, niche, city and token, remembers the check and navigates to /check/r#<token>')`.
    - `it('a CAPTCHA_FAILED answer shows its text, clears the token and bumps resetKey')`; same for `RATE_LIMITED` and `VALIDATION_ERROR` (message under the URL field).
    - `it('a 503 CAPTCHA_NOT_CONFIGURED on submit switches to unavailable')`.
  - Page: `it('shows the form with URL, niche (all NICHES, default other), city, the widget and Check my site')`; `it('shows Checks are not available and no form when unavailable')`; `it('shows Continue your check of {domain} with Forget when a fresh check is remembered')`; `it('renders signed out')` (clear `useAuthStore` in the test).
- [ ] **Step 2:** implement. Hook returns `{ state: 'loading' | 'unavailable' | 'error' | 'ready', siteKey, values, setValue, fieldErrors, formError, captchaToken, setCaptchaToken, resetKey, submitting, canSubmit, submit, retryConfig, remembered, forgetRemembered }`. Niche labels from `niches.*`, the same order as `NICHES`.
  - Move `OwnerWithdrawPage` onto `PublicPageShell` in this task (no behavior change; its spec stays green).
- [ ] **Step 3:** run the three specs + `OwnerWithdrawPage.spec.ts`; green. Commit `feat(REV-259): public check form with Turnstile`.

### Task 8: `/check/r` — the request flow hook

**Files:** `apps/dashboard/src/hooks/useOwnerRequest.ts`, `apps/dashboard/src/hooks/__tests__/useOwnerRequest.spec.ts` (new).

- [ ] **Step 1 (red)** (`environmentManager.setIsServer(() => false)` in `beforeAll`, restore in `afterAll`; fake timers):
  - `it('no or malformed fragment: screen invalid and no request')`.
  - `it('keeps the fragment in the address bar')` (`window.location.hash` unchanged).
  - `it('AUDITING polls every 10 s; AUDITED stops polling')`.
  - `it('CONFIRMED with a GENERATING preview polls every 15 s; READY stops')`.
  - `it('stops polling after OWNER_POLL_LIMIT_MS in one state and exposes stalled = true; checkAgain refetches and restarts the clock')`.
  - `it('a 429 stops polling and refetches once after retryAfterSeconds')`.
  - `it('404 gives screen expired and forgets the remembered check of this token')`.
  - `it('requestConfirmation posts the address and refetches; OWNER_ADDRESS_NOT_ALLOWED becomes the form error')`.
  - `it('retryPreview posts and refetches; OWNER_PREVIEW_RETRY_LIMIT shows its text')`.
  - `it('consent sends consentOffer.textVersion and shows the answer at once (setQueryData)')`.
  - `it('OWNER_CONSENT_TEXT_OUTDATED refetches and sets textChanged = true, which clears the tick')`.
- [ ] **Step 2:** implement.
  ```ts
  export function useOwnerRequest(): {
    token: string | null;
    screen: OwnerCheckScreen;              // from ownerCheckScreen, or invalid / expired / error
    view: IOwnerCheckView | undefined;
    stalled: boolean; checkAgain: () => void; retry: () => void;
    requestConfirmation: (email: string) => void; confirmationBusy: boolean; confirmationError: string | null;
    retryPreview: () => void; previewBusy: boolean; previewError: string | null;
    consent: () => void; consentBusy: boolean; consentError: string | null; textChanged: boolean;
  }
  ```
  Query key `['owner-check', token]`, `retry: false`, `refetchOnWindowFocus: true`, `refetchInterval` from `ownerCheckPollMs` unless `stalled` or rate-limited. Mutations through `useMutation`; their errors through `ownerCheckErrorMessage`.
- [ ] **Step 3:** run; green. Commit `feat(REV-259): request page flow with bounded polling`.

### Task 9: `/check/r` — the request page and its parts

**Files:** `apps/dashboard/src/pages/OwnerRequestPage.tsx`; `apps/dashboard/src/components/owner/{OwnerAuditSummary,OwnerAddressForm,OwnerConfirmationWaiting,OwnerPreviewPanel,OwnerPreviewFrame,OwnerConsentPanel,OwnerConsentRecord}.tsx`; tests `pages/__tests__/OwnerRequestPage.spec.ts`, `components/__tests__/OwnerPreviewFrame.spec.ts`, `components/__tests__/OwnerConsentPanel.spec.ts` (new). Mock `useOwnerRequest` or `ownerCheckApi.view` per test; iframe URLs `about:blank#owner-preview`.

- [ ] **Step 1 (red):** one test per screen of ruling 6 and per preview screen, checking the key text and the controls:
  - `auditing`: status region with the progress text; no address form.
  - `auditFailed`: the failure text, a link to `/check`, and **not** the server's `errorMessage`.
  - `pickAddress`: the audit summary (scores with `ScoreChip`, LCP/CLS when present, nothing when a value is missing: no zero stand-in); the site-email radio when `siteEmail` exists; an address outside the domain shows the inline error and makes no request.
  - `waitingConfirmation`: the address, the date, the `Simulated – not delivered` chip; no text containing "sent to" or "delivered" except the "not delivered" label; the expired variant shows "Send a new one".
  - `confirmed` + `making`, `capped` (date-time), `failed` with and without Retry, `ready`, `missing`.
  - `ready`: exactly one `iframe` with `sandbox` attribute **exactly** `"allow-scripts allow-same-origin"`, `referrerpolicy="no-referrer"`, a `title`, `src` = the view URL; "Open in a new tab" has `rel="noopener noreferrer"`.
  - Consent panel: the offer text shown exactly (`textContent` equals `consentOffer.text`), the version label `v2`, `lang="en"` on the text block; "I agree" disabled until the checkbox is ticked; `textChanged` shows the "text changed" alert and an unticked box.
  - `consented`: the neutral text of ruling 7; the stored `consent.text` exactly and `consent.textVersion` (also a `v1` fixture shows `v1`); the date; the withdrawal pointer naming `consent.email` when `canWithdraw`; no link to `/check/withdraw` (the page has no token for it); no word "right", "lot", "price", "refund".
  - `withdrawn`: the date text; no iframe.
  - `expired`, `invalid`, `error` (Retry).
  - The Copy link button copies `window.location.href` (stub `navigator.clipboard.writeText`).
  - `it('renders signed out')`.
  - `it('moves focus to the h1 when the screen changes')`.
- [ ] **Step 2:** implement. The page only renders: everything comes from `useOwnerRequest`. Split into the components listed; keep each under ~250 lines. Dates through `formatDate` / `formatDateTime` with the UI language.
- [ ] **Step 3:** run; green. Commit `feat(REV-259): owner request page with every state, sandboxed prototype and consent`.

### Task 10: `/check/confirm`

**Files:** `apps/dashboard/src/hooks/useOwnerConfirm.ts`, `apps/dashboard/src/pages/OwnerConfirmPage.tsx`, tests `hooks/__tests__/useOwnerConfirm.spec.ts`, `pages/__tests__/OwnerConfirmPage.spec.ts` (new).

- [ ] **Step 1 (red):**
  - `it('reads the token once, removes the fragment and confirms once even under StrictMode')` (render in `React.StrictMode`, `expect(confirm).toHaveBeenCalledTimes(1)`).
  - `it('bad fragment: invalid, no request')`; `it('400 OWNER_CONFIRMATION_INVALID: invalid')`; `it('network error: error, Retry confirms again')`.
  - Page: `confirmed` shows "Your address is confirmed" and the go-back text; "Open your request" links to `ownerRequestPath(lastCheck.viewToken)` only when a fresh check is remembered; `invalid` text; `renders signed out`.
- [ ] **Step 2:** implement (ruling 9).
- [ ] **Step 3:** run; green. Commit `feat(REV-259): confirmation link page`.

### Task 11: The withdrawal asks for confirmation

**Files:** `apps/dashboard/src/hooks/useOwnerWithdrawal.ts`, `apps/dashboard/src/pages/OwnerWithdrawPage.tsx`, `apps/dashboard/src/pages/__tests__/OwnerWithdrawPage.spec.ts`.

- [ ] **Step 1 (red):** update the spec: `it('Withdraw consent opens a confirmation and does not withdraw yet')`; `it('Cancel closes it without a request')`; `it('Yes, withdraw withdraws and shows the result')`; `it('has no link to /check')`. Existing tests that clicked once and expected a withdrawal now click twice.
- [ ] **Step 2:** implement ruling 10; use `readFragmentToken` from Task 4.
- [ ] **Step 3:** run; green. Commit `feat(REV-259): the withdrawal screen asks for confirmation`.

### Task 12: Routes

**Files:** `apps/dashboard/src/routes/paths.ts`, `lazyPages.ts`, `AppRoutes.tsx`; tests `routes/__tests__/paths.spec.ts`, `lazyPages.spec.ts`, `PublicOwnerRoutes.spec.ts` (new).

- [ ] **Step 1 (red):**
  - paths: `ownerRequestPath('t')` → `/check/r#t`; `activeRailPage('/check')`, `'/check/r'`, `'/check/confirm'` → `null`.
  - `PublicOwnerRoutes.spec.ts` (render `RoutedApp` or `useRoutes(APP_ROUTES)` in a `MemoryRouter`, signed out, pages mocked to an `h1`): `/check`, `/check/r`, `/check/confirm`, `/check/withdraw` each render their page, never the sign-in page; no rail (`nav` absent).
  - lazyPages: the three new loaders exist and are not in `RAIL_PAGE_LOADERS`.
- [ ] **Step 2:** add the routes before the `RequireAuth` element, lazy like `OwnerWithdrawPage`.
- [ ] **Step 3:** run `npx vitest run apps/dashboard/src/routes`; green. Commit `feat(REV-259): public owner routes`.

### Task 13: Market marker

**Files:** `apps/dashboard/src/components/market/VerifiedOwnerChip.tsx`, `LotCard.tsx`, `BuyLotDialog.tsx`; tests `components/__tests__/VerifiedOwnerChip.spec.ts` (new), `pages/__tests__/MarketPage.spec.ts`, `components/__tests__/BuyLotDialog.spec.ts`; `components/__tests__/marketFixtures.ts` (add an inbound fixture).

- [ ] **Step 1 (red):** `it('an inbound lot card shows Verified owner request with its hint')`; `it('a platform lot card shows no marker')`; `it('the buy dialog of an inbound lot shows the marker')`; `VerifiedOwnerChip` uses `color="success"` (no `sx` colors).
- [ ] **Step 2:** implement ruling 11.
- [ ] **Step 3:** run; green. Commit `feat(REV-259): Verified owner request marker on inbound lots`.

### Task 14: Locales (five languages)

Add the keys **with each task** above; this task is the final check. English texts (translate into `ru`, `be`, `pl`, `lt` with the same placeholders):

```ts
ownerCheck: {
  title: 'Check your website',
  intro: 'See how your site does on speed, accessibility and web standards. Free, no account needed.',
  fields: { url: 'Your website', urlHint: 'For example example.com', niche: 'Type of business', city: 'City' },
  submit: 'Check my site', submitting: 'Starting the check…',
  unavailable: 'Checks are not available right now. Try again later.',
  continue: 'Continue your check of {{domain}}', forget: 'Forget it',
  captcha: { loadFailed: 'The security check could not load.', failed: 'The security check failed. Try again.', retry: 'Try again' },
  request: {
    title: 'Your check of {{domain}}', keepLink: 'Keep this link: it is the only way back to your request.', copyLink: 'Copy link', copied: 'Link copied',
    invalid: 'This link is not valid.', expired: 'This request has expired or the link is not valid. Start a new check.', newCheck: 'Start a new check',
    auditing: 'We are checking your site. This takes a few minutes. You can keep this page open.',
    auditFailed: 'We could not finish the check of {{domain}}.',
    stalled: 'Still waiting? Check again.', checkAgain: 'Check again',
  },
  audit: { title: 'Results', total: 'Overall', design: 'Design', accessibility: 'Accessibility', performance: 'Speed', standards: 'Web standards', lcp: 'Largest content shown after', cls: 'Layout shift', notMeasured: 'Not measured' },
  address: {
    title: 'See your prototype', explain: 'Confirm an address of this business. We will show you a prototype of a better site.',
    siteEmail: 'The address on your site: {{email}}', other: 'Another address at {{domain}}', notAllowed: 'Use an address at {{domain}} or the one on your site.', submit: 'Send confirmation',
  },
  waiting: {
    title: 'Confirm your address', recorded: 'We recorded a confirmation message to {{email}}. Open its link before {{date}}.',
    simulated: 'Simulated – not delivered', simulatedExplain: 'Email delivery is simulated in this demo: the message is not delivered.',
    expired: 'The link expired. Send a new one.', again: 'Use another address or send again',
  },
  preview: {
    title: 'Your prototype', making: 'Your prototype is being made. This can take a few minutes.',
    capped: "Today's prototypes are all in use. Yours will be made after {{dateTime}}.",
    failed: 'The prototype could not be made.', retry: 'Try again', noRetry: 'It cannot be made again for this request.',
    missing: 'The prototype is not available.', openNewTab: 'Open in a new tab', frameTitle: 'Prototype of a new website for {{domain}}',
  },
  consent: {
    title: 'Want a studio to contact you?', textLabel: 'The text you agree to (version {{version}}), stored exactly as shown:',
    tick: 'I have read the text above and I agree to it.', agree: 'I agree', agreeing: 'Saving…',
    textChanged: 'The text changed. Read it again.',
  },
  consented: {
    title: 'Consent recorded', neutral: 'Your consent is recorded. At most one web design studio may contact you, only at {{email}}. It will give its name in its first email.',
    on: 'You agreed on {{date}}.', storedLabel: 'The text you agreed to (version {{version}}):',
    withdrawHint: 'To withdraw, open the withdrawal link in the confirmation message to {{email}}.',
  },
  withdrawn: { title: 'Consent withdrawn', on: 'You withdrew your consent on {{date}}. No studio will contact you through Revamp.' },
  confirm: {
    confirming: 'Confirming your address…', done: 'Your address is confirmed.', goBack: 'Go back to the page where you started the check to see your prototype.',
    openRequest: 'Open your request', invalid: 'This link is not valid. It may have expired or been used. Send a new one from your request page.',
  },
  errors: {
    network: 'The server could not be reached.', generic: 'Something went wrong. Try again.', retry: 'Try again',
    captchaFailed: 'The security check failed. Try again.', captchaUnavailable: 'The security check is not available right now. Try again later.',
    rateLimited: 'Too many tries. Try again in {{minutes}} min.', checksUnavailable: 'Checks are not available right now. Try again later.',
    addressNotAllowed: 'This address does not belong to the business.', wrongState: 'This request has moved on. The page is up to date now.',
    previewNotRetryable: 'The prototype cannot be made again now.', previewRetryLimit: 'This request has used all its tries.',
    previewQueueUnavailable: 'The prototype cannot be started right now. Try again later.',
    consentNotAllowed: 'Consent is not possible for this request now.', consentUnavailable: 'Consent is not possible for this site right now.',
  },
},
ownerWithdraw: { /* existing keys, plus: */ confirmTitle: 'Withdraw your consent?', confirmYes: 'Yes, withdraw', confirmCancel: 'Cancel' },
market: { lot: { /* existing keys, plus: */ verifiedOwner: 'Verified owner request', verifiedOwnerHint: 'The owner confirmed an address of the business and asked to be contacted.' } },
```

- [ ] **Step 1:** `npx vitest run apps/dashboard/src/i18n` — parity and placeholder checks green.
- [ ] **Step 2:** commit (if anything changed) `feat(REV-259): owner pages in five languages`.

### Task 15: Docs

- [ ] `apps/dashboard/AGENTS.md`: replace the "`/check/withdraw` …" sentence in "Roles, Team and invitations" with a new section **"Public owner pages (REV-259)"**: the four routes and the shell (no rail, no studio links, `loggedFetch` only); tokens in fragments (the request page keeps its own, the others remove theirs); `useOwnerCheckStore`; the polling rule (`ownerCheckPollMs`, `OWNER_POLL_LIMIT_MS`, focus refetch, 429 once) and why (the view budget); Turnstile (site key from `GET /public/captcha`, `loadTurnstile` only on `/check`, unconfigured = error screen, tests mock the loader); the screen matrix lives in `ownerCheckScreen` / `ownerPreviewScreen`; the frame rule (exact sandbox, `no-referrer`, `safePreviewUrl`); the neutral consented wording; the consent text is shown exactly, English, `lang="en"`; the withdrawal confirmation dialog; StrictMode-safe confirm. In "Contact right", replace "is REV-259" with the `VerifiedOwnerChip` rule (cards and buy dialog). Add `owner.ts` to the API-layer table.
- [ ] `apps/api/AGENTS.md`, "Public owner check": `GET /public/captcha` (both keys or 503, view limiter, in both route lists); `consent.text` in the view; consent text versions (a new version is added, old ones stay in `OWNER_CONSENT_TEXT_VERSIONS` and `OWNER_CONSENT_TEXTS` so stored consents keep validating).
- [ ] `README.md`: the owner pages and `TURNSTILE_SITE_KEY`. `.env.example`: done in Task 2.
- [ ] `../Revamp-docs`: `spec.md` public owner check section (find it through `INDEX.md`): `GET /public/captcha`, `consent.text`, consent text v2; `milestones.md`: tick the E4.6 items; then `npm run docs:index`, commit `docs(REV-259): …` in that repo with `INDEX.md`.
- [ ] `npm run docs:check-dictionary` green.

## Gates

From the repo root, in order: `npm audit --audit-level=high`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, no new warnings), `npm test` (0 failures; check that each new `.spec.ts` appears in the run), `npm run test:coverage` (70 % floor per workspace), `npm run build`, `npm run docs:check-dictionary`.

## Chrome / end-to-end outline (isolated stack, no paid model calls)

Stack (memory "Email e2e isolated stack"): in-memory replica set on :27118, Redis on a spare DB (`redis://localhost:6379/7`, `DBSIZE` 0 first, flushed after), API on :4100 with `CORS_ORIGIN=http://localhost:5174`, `PUBLIC_APP_URL=http://localhost:5174`, `TURNSTILE_SITE_KEY=1x00000000000000000000AA`, `TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA`, **no LLM or Vision key**; workers the same way; Vite on :5174 with `VITE_API_URL=http://localhost:4100/api/v1`. Never touch the shared `revamp-mongo` data. Use chrome-devtools MCP; if its profile is busy, the Playwright fallback (memory).

1. Signed out, open `/check`: form, Turnstile test widget passes, no console errors. Submit a real public site you control or a well-known static one. The request page shows `auditing`, polls every 10 s (Network panel), then `pickAddress` or `auditFailed` (without a vision model the audit may fail first: that screen is then the one checked).
2. Stop the API's `TURNSTILE_SITE_KEY`, reload `/check`: "Checks are not available right now", no form, no Cloudflare script request.
3. States the real stack cannot reach without a model (`confirmed` with each preview status, `consented`, `withdrawn`): write `OwnerRequest` documents straight into the **isolated** database (create the request through the API first, then set `status`, `confirmation`, `preview`, `consent`), or route `GET /public/checks/*` in Playwright with fixture views. Screenshot each screen; check the frame's `sandbox` attribute in the Elements panel. For `ready`, upload a small static HTML page to the isolated MinIO path or use a routed `about:blank`-style page.
4. Address confirmation: from `pickAddress`, send a confirmation; read the link from the `PlatformEmail` collection of the isolated DB; open it in a second tab → `confirmed`, "Open your request"; the first tab turns `confirmed` on focus. Open the same link again → `invalid`.
5. Consent on a `CONFIRMED` request (no prototype needed): tick, agree → `consented` with the v2 text exactly as stored (compare with the DB). Then the withdrawal link from the outbox → `/check/withdraw` → dialog → Cancel (no request) → Yes → withdrawn; the request page shows `withdrawn`.
6. Market: sign in as an isolated studio, insert one `INBOUND` and one `PLATFORM` `OPEN` lot with a past `releaseAt` → `/market` shows the chip only on the inbound card and in its Buy dialog (do not pay).
7. Switch the language on a public page to each of the five: no missing keys, no layout break at 375 px width. Console: no new errors or warnings on any page.
8. Tear down by port (never a broad `pkill`).

## Self-review notes

- Every acceptance criterion maps to a task: signed out + no link from unsubscribe pages (Tasks 2, 11, 12); sandboxed frame (Task 9); every state (Tasks 4, 9, 10; D1, D2); exact stored text and version (Tasks 1, 2, 9); withdraw confirmation (Task 11); market marker (Task 13); five languages and theme tokens (Task 14, all component tasks); store and component tests (Tasks 5–13); Chrome (outline).
- Risk: the 120-per-hour view budget is shared by every tab of one IP; an office behind one IP with several owners could hit it. The bounded polling keeps one tab well under it; raising `PUBLIC_VIEW_RATE_LIMIT` is a config change if needed.
