# REV-248: dashboard load performance, measured, then lazy routes

Ticket: https://linear.app/revamp-proect/issue/REV-248. Branch `ymorpheus/rev-248-load-performance`, worktree `../Revamp-dev-rev248`.

## Baseline (Opus, 2026-11-30, main 01aed14, Apple M1 Pro, `npm run build --workspace=@revamp/dashboard` + `vite preview`)

One JS file, `index-*.js`: 1,773 KB raw, 544 KB gzip (532 KB on the wire).

Composition (from the source map):

| Part | Raw KB | Used by |
|---|---|---|
| `@mui/x-data-grid` + `x-virtualizer` + `x-internals` | 434 | `LeadsDataGrid` → `AllLeadsPage` only (Table view; the page opens on Board). `theme.ts` imports only `@mui/x-data-grid/locales` (15 KB) and the type augmentation |
| `@mui/material` + `system` + `utils` | 408 | everywhere |
| 5 locales (`i18n/locales/*.ts`) | 189 | all five imported eagerly by `i18n/index.ts`; one is used |
| `react-dom` | 129 | everywhere |
| `zod` + `@revamp/validation` | 72 | forms, API |
| `@stripe/react-stripe-js` | 11 | `BuyLotDialog` → `MarketPage` only |
| `src/components/admin`, `market` | 23 | `AdminPage`, `MarketPage` only |

Web Vitals, Playwright Chromium with Lighthouse's mobile throttling (150 ms RTT, 1.6 Mbit/s, 4× CPU), cache off, routed API, median of 5 runs:

| Page | FCP | LCP | TBT | CLS | JS on the wire |
|---|---|---|---|---|---|
| Sign-in `/login` | 3348 ms | 3348 ms | 294 ms | 0 | 532 KB, 1 file |
| Queue `/` | 3580 ms | 4124 ms | 639 ms | 0 | 532 KB, 1 file |
| All leads `/leads` | 3492 ms | 3492 ms | 425 ms | 0 | 532 KB, 1 file |

At 1.6 Mbit/s the 532 KB download alone takes about 2.7 s, so first paint on every page is bound by the bundle size; less initial JS moves FCP/LCP directly.

## Decision

1. **Lazy routes** (`React.lazy`): `AllLeadsPage` (takes the Data Grid and the Kanban board out of the first load: about 440 KB raw), `MarketPage` (Stripe, market components), `AdminPage`, `TeamPage`, `SettingsPage`, `InvitePage`, `MvpPreviewPage`.
   **Stay eager:** `AuthPage` (the sign-in first screen), `ReviewQueuePage` (the signed-in first screen, must not wait for a chunk), `LeadRoute` (it renders `LeadReview`, which the queue already ships; splitting it gains almost nothing), `Layout` and the guards.
2. **No `manualChunks`.** It would not reduce the initial bytes; Rollup already puts shared code (MUI core, React) in the entry and shared chunks. Revisit only if the numbers after the split show a duplicated vendor chunk.
3. **Locales are not split in this ticket.** Splitting them would save about 150 KB raw (four unused locales), but it makes language switching asynchronous and touches every test that renders in another language. The after-numbers record this as the next candidate, with its measured share, in `frontend-expertise.md` §13.

## Steps (implementer)

1. **Analysis tooling.** Add `rollup-plugin-visualizer` as a dashboard devDependency. In `vite.config.ts`, include it only when `process.env.ANALYZE` is set (`template: 'treemap'`, `filename: 'dist/stats.html'`, `gzipSize: true`). Add the script `"analyze": "ANALYZE=1 vite build"` to `apps/dashboard/package.json`. `dist/` is not committed.
2. **Measurement script.** Commit `apps/dashboard/scripts/measure-load.mjs` as a plain Node ESM script, based on Opus's scratch harness (see the last section). It:
   - loads Playwright with `createRequire` from `apps/workers/package.json`, since the dashboard has no Playwright dependency;
   - takes the origin (default `http://localhost:4173`) and a run count (default 5);
   - for sign-in, queue and All leads: sets the session in `localStorage`, routes `/api/v1/**` with fixed demo data, applies the throttling above, collects FCP, LCP, TBT (long tasks over 50 ms), CLS, the JS bytes on the wire and the number of JS files, and prints medians as JSON;
   - also measures **navigation from the queue to All leads**: click the All leads rail item and time until `.MuiDataGrid-root` or the Kanban board is visible, so we can see what the lazy chunk costs.

   Add `"measure:load": "node scripts/measure-load.mjs"` to the dashboard's package.json. Document it in `apps/dashboard/AGENTS.md`: build, then `vite preview`, then `npm run measure:load --workspace=@revamp/dashboard`.
3. **Lazy routes** in `routes/AppRoutes.tsx`:
   - `const AllLeadsPage = lazy(() => import('../pages/AllLeadsPage.js').then((m) => ({ default: m.AllLeadsPage })))`, and the same for the other six (named exports stay).
   - Add a `RouteFallback` component (`components/RouteFallback.tsx`): a centered `CircularProgress` (or `LinearProgress` at the top of the content area) on theme tokens only, `role="progressbar"` with an i18n `aria-label` (`routeFallback.loading` in all 5 locales). Show it only after about 200 ms (`useEffect` plus `setTimeout`), so fast loads don't flash.
   - **Suspense placement:** in `Layout`, wrap `<Outlet />` in `<Suspense fallback={<RouteFallback />}>` inside the existing section `ErrorBoundary`, so the shell (rail, top bar) stays while a page chunk loads. For the routes outside `Layout` (`InvitePage`, `MvpPreviewPage`), add a Suspense with the same fallback in `RoutedApp` (`App.tsx`), inside the page `ErrorBoundary`.
4. **Chunk load failure.** A rejected `import()` throws during render and lands in the REV-212 boundary. The section boundary keeps the shell, and its fallback already has Reload. Add a test for it. Also log it: the boundary's `logClientError('render', …)` already does that, and the error message names the chunk. No new UI unless the test shows the fallback is missing Reload.
5. **Tests** (Vitest, `.spec.ts`, `createElement`):
   - `routes/__tests__/LazyRoutes.spec.ts`: render `/leads` through `APP_ROUTES` (MemoryRouter, signed-in store, mocked API as the existing route tests do). First the fallback appears (with fake timers past 200 ms, or assert the shell is there while the page is not yet). Then `findBy…` the All leads heading.
   - Do the same for one route outside `Layout` (`/invite/:token`).
   - Failure: `vi.doMock` a lazy module whose import rejects, or a test-only lazy route whose factory rejects. The section fallback with the Reload button renders, and the rail stays.
   - `RouteFallback`: nothing before 200 ms, the progressbar after.
   - Make existing route tests (`AppShell.spec.ts`, `ErrorBoundaryPlacement.spec.ts`, `RequireAdmin.spec.ts`, page specs going through `APP_ROUTES`) pass. Where they assert a page synchronously, switch them to `findBy…`, and report each such change.
6. **Re-measure:** build, `vite preview`, `measure:load` (5 runs). Report the chunk list (`vite build` output) and the composition of the entry chunk; `npm run analyze` is enough for this. Confirm that the entry no longer contains `@mui/x-data-grid` (apart from `locales`) or `@stripe/react-stripe-js`. If the grid locales import pulls in grid core, say so and move the grid locale wiring so it doesn't. Paste the numbers in the report; Opus writes the docs.
7. **Gates:** `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 warnings), `npm test`, `npm run build`.

## Opus verification

- Re-run the measurement myself, and do a browser check in Chromium:
  - the Network panel shows the chunks loading on navigation;
  - no console errors;
  - the fallback looks right on slow 4G in light and dark;
  - a blocked chunk (route aborted) shows the section error with Reload.
- Docs: `frontend-expertise.md` §11 and §13 get the before/after tables with the date, command and machine; `apps/dashboard/AGENTS.md` gets a rule for new pages: lazy unless it is a first screen.

## Acceptance mapping

| Criterion | Where it is met |
|---|---|
| Baseline numbers and composition with date, command and machine | Above, and §11 |
| Lazy routes with a token-based fallback; the queue is not delayed | Step 3 |
| After-numbers, with less initial JS for sign-in and the queue | Step 6 |
| Failed lazy route shows an error with Reload | Step 4 |
| Vitest: fallback, then the page | Step 5 |
| Chrome network check | Opus verification |
| §11 and §13 updated | Docs step |

## Harness for step 2

Opus's scratch harness (the baseline above came from it) is handed to the implementer; the committed script is its cleaned-up version.

## Amendment (2026-11-30, after Opus verification; approved by the user)

**Finding.** React Router 7 wraps each navigation in `startTransition`, so on navigation React keeps the old page on screen until the lazy chunk arrives, and the Suspense fallback shows only on a direct load. Under the measurement throttling, a click on All leads gives no feedback for about 1.5 s (153 KB gzip, 3 files).

**Fix: preload on rail intent.**

1. **New module** `routes/lazyPages.ts`. It exports the import function of each lazy page (`loadAllLeadsPage = () => import('../pages/AllLeadsPage.js')`, and so on) and `preloadRailPage(page: RailPage)`. That function starts the import for the rail pages that are lazy (`leads`, `market`, `settings`, `team`, `admin`) and does nothing for `queue`. It swallows a rejected import (`.catch(() => {})`): a failed preload must not log or throw, because the real navigation will surface the error through the boundary.
2. **`AppRoutes.tsx`** builds its `lazy(...)` pages from those import functions, so the preload and the route share the same module request.
3. **`IconRail`**: each page item calls `preloadRailPage(page)` on `onMouseEnter`, `onFocus` and `onPointerDown`. Keep the handlers small and add no state.
4. **Tests:**
   - `preloadRailPage` calls the right loader;
   - it does nothing for `queue`;
   - it survives a rejected import;
   - hovering or focusing a rail item triggers the preload (a spy on the module or a mocked import).
5. **Measure again:** in `measure-load.mjs`, the queue to All leads navigation hovers the rail item, waits 300 ms (a realistic hover-to-click gap), then clicks. Report `navMs` both with and without the hover; keep the old no-hover case as its own scenario.
