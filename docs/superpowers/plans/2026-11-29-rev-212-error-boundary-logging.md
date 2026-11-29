# REV-212: global ErrorBoundary and client error logging — implementation plan

Ticket: [REV-212](https://linear.app/revamp-proect/issue/REV-212). Branch: `ymorpheus/rev-212-error-boundary-logging`. Worktree: `../Revamp-dev-rev212`.

Reviewer feedback (2026-11-29) confirmed the gap. A ticket comment adds uncaught errors outside React (`window.onerror`, `unhandledrejection`).

## Current state

* No error boundary: a render error unmounts the app and leaves a blank page.
* No logging: `apps/dashboard/src` has no `console.*` call outside tests. ESLint has `'no-console': 'off'` for every file (`eslint.config.js`).
* Requests: `authFetch` (`api/client.ts` L117) handles 401 (sign out) and 403 (refresh the role). Four public calls use plain `fetch`: `authApi.register` / `login`, and `invitationApi.preview` / `join` (L548, L563, L625, L631). A network failure throws `TypeError` from `fetch`, and nothing records it.

## Decisions

1. **Logging goes to the browser console only.** The feedback asks for *basic* logging; a server endpoint for client errors would add an API route, validation and rate limiting. The logger is one module, so a remote sink can be added there later; this is stated in its doc comment.
2. **`apps/dashboard/src/utils/logger.ts`** is the only place that calls `console.error`:
   ```ts
   export type ClientErrorKind = 'render' | 'request' | 'network' | 'uncaught' | 'unhandled-rejection';
   export interface ClientErrorContext { [key: string]: string | number | boolean | undefined }
   export function logClientError(kind: ClientErrorKind, message: string, context?: ClientErrorContext, error?: unknown): void
   ```
   It writes one line: `console.error('[revamp]', kind, message, context ?? {}, error)` (`error` only when given, so the stack shows in DevTools). Context values are primitives only, so a token, request body or response body can't be passed by accident: the type allows only primitives, and callers pass only method, path, status, code, route.
3. **ESLint enforces it.** Add a config block for `apps/dashboard/src/**/*.{ts,tsx}` (not `__tests__`) with `'no-console': 'error'`, and an override for `apps/dashboard/src/utils/logger.ts` with `'no-console': 'off'`. The other apps keep `off` (the API and workers log through their own loggers).
4. **Request logging lives in one wrapper, `loggedFetch(input, init)`, in `api/client.ts`**, next to `authFetch`:
   * it calls `fetch`; on a thrown error it logs `network` with `{ method, path }` and rethrows the same error;
   * on `res.status >= 500` it logs `request` with `{ method, path, status, code }`. `code` is read from `res.clone().json()` (`error.code`) without blocking the caller: the log call is fire-and-forget (`void …then(log, () => log without code)`), and the original `res` is returned untouched;
   * 4xx is not logged (expected answers: validation, 404, 409 …);
   * `path` is `new URL(input, window.location.origin).pathname`, so query strings (search text, filters) are never logged.
   `authFetch` uses `loggedFetch` in both branches (with and without a token), and the four plain-`fetch` calls switch to `loggedFetch`. 401/403 handling is unchanged.
5. **`components/ErrorBoundary.tsx`**: a class component (`getDerivedStateFromError`, `componentDidCatch`). `componentDidCatch` calls `logClientError('render', error.message, { route: window.location.pathname, component: <first line of componentStack> }, error)`. Props: `{ children; resetKey?: string; variant: 'page' | 'section' }`. When `resetKey` changes, the error state clears (`componentDidUpdate`), so navigating away recovers.
   * The fallback, `ErrorFallback` (function component, uses `useTranslation`), is an MUI `Alert severity="error"` titled "Something went wrong" with the text "This part of the dashboard hit an unexpected error. Reloading usually fixes it.", plus two buttons: **Reload** (`window.location.reload()`) and **Back to queue** (a plain `<a href={ROUTES.queue}>`-style `Button component="a" href="/"`, which needs no router context). `variant: 'page'` is full-window (`minHeight: '100vh'`, `p: 3`, `background.default`); `'section'` sits inside the main area. Theme tokens only. `data-testid="error-fallback"`.
   * The fallback must not depend on anything that could be what failed: no React Query, no stores; only i18n and MUI.
6. **Placement** (the shell keeps working where possible):
   * `App.tsx`: `<ErrorBoundary variant="page" resetKey={location.pathname}>` around `<AppRoutes />`. The router owns `location`, so add a tiny `RoutedApp` component inside `BrowserRouter` that reads `useLocation()` and renders the boundary plus `AppRoutes`. This covers the auth pages, `/leads/:id/preview` (outside the shell) and the shell itself.
   * `components/Layout.tsx`: `<ErrorBoundary variant="section" resetKey={location.pathname}>` around `<Outlet />` (Layout already has `useLocation`). A page that throws then keeps the icon rail, top bar and Add lead/Discovery available.
7. **Uncaught errors**: `utils/globalErrorLogging.ts` exports `installGlobalErrorLogging(target: Window = window): () => void`. It adds `error` and `unhandledrejection` listeners that call `logClientError('uncaught', event.message, { source: event.filename, line: event.lineno }, event.error)` and `logClientError('unhandled-rejection', messageOf(event.reason), {}, event.reason)`, and returns a cleanup. `main.tsx` calls it once before `createRoot`. A rejection that is an `ApiError` 4xx is not logged, because those are expected answers a component didn't await; this mirrors decision 4.
8. **i18n**: new section `errorBoundary` in all five locales:
   * `title`: en "Something went wrong" · ru "Что-то пошло не так" · be "Нешта пайшло не так" · pl "Coś poszło nie tak" · lt "Kažkas nepavyko"
   * `body`: en "This part of the dashboard hit an unexpected error. Reloading usually fixes it." · ru "В этой части панели произошла непредвиденная ошибка. Обычно помогает перезагрузка." · be "У гэтай частцы панэлі адбылася непрадбачаная памылка. Звычайна дапамагае перазагрузка." · pl "W tej części panelu wystąpił nieoczekiwany błąd. Zwykle pomaga ponowne załadowanie." · lt "Šioje skydelio dalyje įvyko netikėta klaida. Dažniausiai padeda perkrovimas."
   * `reload`: en "Reload" · ru "Перезагрузить" · be "Перазагрузіць" · pl "Załaduj ponownie" · lt "Perkrauti"
   * `backToQueue`: en "Back to queue" · ru "К очереди" · be "Да чаргі" · pl "Wróć do kolejki" · lt "Atgal į eilę"

## Steps (each test fails first)

Tests are `.spec.ts` with `React.createElement` (`.spec.tsx` is not run), with `@vitest-environment happy-dom` where they render. Run from the repo root.

1. `utils/__tests__/logger.spec.ts`: `logClientError` calls `console.error` once with `'[revamp]'`, the kind, the message and the context; it passes `error` only when given. Implement `logger.ts`.
2. ESLint: add the config blocks. Check by running `npx eslint apps/dashboard/src` (0 errors) and by a temporary `console.log` in a dashboard file failing lint; remove it. Add `scripts/__tests__/` or `apps/dashboard/src/utils/__tests__/no-console.spec.ts`: it reads `eslint.config.js` with `ESLint` from `eslint` (`calculateConfigForFile`) and asserts `no-console` is `error` for `apps/dashboard/src/pages/AuthPage.tsx` and `off` for `apps/dashboard/src/utils/logger.ts`.
3. `api/__tests__/request-logging.spec.ts` (stub `globalThis.fetch` and spy on `console.error`):
   * a 500 with `{ error: { code: 'INTERNAL' } }` through `apiClient.getLeadStats()` is logged once as `request` with method `GET`, path `/api/v1/leads/stats` (no query string), status 500, code `INTERNAL`, and the caller still gets its `ApiError`. Flush the fire-and-forget clone with `await vi.waitFor(...)`;
   * a 404 and a 409 are not logged;
   * a `TypeError('Failed to fetch')` is logged as `network` and rethrown unchanged;
   * `authApi.login` (plain `fetch` today) logs a 503 and a network error;
   * a URL with `?search=secret` logs the path without the query;
   * no log context contains the `Authorization` header or the request body: the test sets a token and a body with `password` and asserts that neither string appears in any `console.error` argument (`JSON.stringify` of the args).
   Then add `loggedFetch` and switch the five call sites.
4. `components/__tests__/ErrorBoundary.spec.ts`:
   * a child that throws during render → the fallback (`error-fallback`) with the en title and both buttons; `console.error` got a `render` entry with the route. React also logs caught errors itself in development; filter the spy by the `'[revamp]'` first argument;
   * Reload calls `window.location.reload` (stub it with `vi.spyOn(window.location, 'reload')`, or replace `window.location` with an object that has a `reload` mock, whichever works in happy-dom);
   * Back to queue is a link to `/`;
   * changing `resetKey` after an error renders the children again (with a child that no longer throws).
   Implement `ErrorBoundary.tsx` and `ErrorFallback`.
5. `routes/__tests__` or `components/__tests__/LayoutErrorBoundary.spec.ts`: render the real `APP_ROUTES` in a `MemoryRouter` at `/settings`, with `SettingsPage` mocked (`vi.mock('../../pages/SettingsPage.js', …)`) to throw, and with a signed-in session and API calls stubbed as the existing route tests do (copy their setup). The section fallback shows *inside* the shell: the icon rail's navigation is still in the document. Then wire `Layout.tsx` and `App.tsx` (`RoutedApp`).
6. `utils/__tests__/globalErrorLogging.spec.ts`: dispatch an `ErrorEvent('error', { message, error, filename, lineno })` and a `PromiseRejectionEvent`-like `Event('unhandledrejection')` with a `reason` property → logged with the right kinds; an `ApiError` with status 404 as the reason is not logged; the cleanup removes both listeners (a second dispatch logs nothing). Implement and call it from `main.tsx`.
7. i18n keys in all five locales; the locale-parity test stays green.

## Gates and checks

* `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, no new warnings), `npm test`, `npm run build`.
* Browser (the caller does it, not the implementer): run the dashboard and check that normal use logs no `[revamp]` lines, that a refused connection logs `network` lines and a 500 logs a `request` line with method, path, status and code. To see both fallbacks, the caller makes a temporary, never-committed edit that throws in one page (section fallback inside the shell, the rail still works) and in `MvpPreviewPage` (page fallback), then reverts it. No debug switch is added to the product for this.

## Docs

* `apps/dashboard/AGENTS.md`: new short section "Errors and logging (REV-212)". Log only through `logClientError`; ESLint forbids `console` elsewhere in the dashboard. Requests go through `authFetch` / `loggedFetch`, never a bare `fetch`. Never log tokens, bodies or query strings. The two boundaries are the `page` one in `App` and the `section` one in `Layout`.
* `../Revamp-docs/frontend-expertise.md`: §8, replace the "Чего нет" paragraph with what exists now; §13, set items 16 and 17 to "Есть" with the file names. Then `npm run docs:index`.

## Out of scope

Sending client errors to the server; React Query `onError` logging (it would log each failed request a second time); refactoring `api/client.ts` (REV-246 moves `loggedFetch` with the transport).
