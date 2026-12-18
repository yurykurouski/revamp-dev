# REV-292: the queue's URL pinning no longer undoes a rail click; the Analytics spec waits for the queue

Ticket: [REV-292](https://linear.app/revamp-proect/issue/REV-292/flaky-e2e-analyticse2ets-clicks-the-rail-before-the-queues-auto-select)
Branch: `ymorpheus/rev-292-analytics-e2e-race`

## Cause

`apps/dashboard` uses `BrowserRouter` from `react-router-dom` 7, which applies navigations inside `React.startTransition`. A click on a rail link pushes `/analytics` to the browser history at once (`window.location` changes synchronously), but the router state, and so the unmounting of the queue page, follows only when the transition commits. If the lead list arrives in that window, `useReviewQueue`'s pinning effect (`setQuery({ bucket, lead: selectedId })`) runs `setSearchParams(…, { replace: true })`, which resolves against the queue's still-rendered location (`/`) and **replaces** `/analytics` with `/?bucket=…&lead=…`. On a loaded machine the window is wide enough for Playwright to hit it; a person can hit it by clicking a rail entry while the queue first loads.

## Changes

1. **`apps/dashboard/src/hooks/useReviewQueue.ts`**: `setQuery` does nothing when a navigation away from the queue is pending, i.e. when the browser's current path is no longer the path the hook renders on:
   ```ts
   const location = useLocation();
   // REV-292: BrowserRouter applies a navigation in a transition, so for a moment the queue is still rendered after the
   // browser moved on (a rail click). Writing the query then would replace the new page with the queue.
   const navigatedAway = () =>
     typeof window !== 'undefined' && window.location.pathname !== location.pathname;
   ```
   and at the top of `setQuery`'s callback: `if (navigatedAway()) return;`. Keep the dependency arrays correct (`location.pathname`). Nothing else in the hook changes.
   * Check first that the existing `useReviewQueue.spec.ts` and every other dashboard spec that renders the queue still pass: they use `MemoryRouter` at `/…` while happy-dom's `window.location.pathname` is whatever the environment sets. If happy-dom's default path is not `/`, the guard would wrongly skip in those specs; in that case report it before changing any existing spec (a likely fix is comparing only when `window.location.protocol` is `http:` or `https:` and the environment's URL is set in the dashboard Vitest setup; do not edit existing specs' expectations).
2. **`apps/dashboard/src/hooks/__tests__/useReviewQueue.spec.ts`**: one new test, following the file's existing render helpers: render the queue at `/` with the lead list still pending, move the browser with `window.history.pushState({}, '', '/analytics')` (happy-dom changes `window.location`, not the `MemoryRouter`), resolve the list, and assert the router's location search has **no** `lead=` (no pinning happened). Restore the URL with `window.history.replaceState({}, '', '/')` in `afterEach` / `finally`. A second test confirms the pinning still happens when the paths match (the existing tests may already cover this; then name the existing one in the report instead of adding).
3. **`e2e/analytics.e2e.ts`**: after `signIn`, wait for the queue to settle before clicking: `await expect(page).toHaveURL(/[?&]lead=/);` with a comment pointing to REV-292. No other spec change.
4. **`apps/dashboard/AGENTS.md`**: in the review-queue part, one sentence: the queue writes its URL only while its route is the browser's current one (REV-292), because BrowserRouter applies navigations in a transition.

## Verification

* `npx vitest run apps/dashboard` from the repo root.
* `npm run test:e2e` **five runs in a row**, all green; report each run's result and the `uptime` load average before the first.
* Gates: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 warnings), `npm test`, `npm run build`.

## Docs (Opus, after merge)

Revamp-docs: nothing describes this behaviour; say so in the ticket comment.
