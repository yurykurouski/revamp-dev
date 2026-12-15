# REV-214: the dashboard at 375 px: audit, fixes, a layout guard and screenshots

Ticket: [REV-214](https://linear.app/revamp-proect/issue/REV-214/dashboard-check-and-fix-the-mobile-layout-at-375-px-on-every-page) (Improvement, High). Branch `ymorpheus/rev-214-mobile-layout`, worktree `../Revamp-dev-rev214`.

## The audit (done, 2026-12-15)

**Method.** A temporary Playwright spec ran on the REV-213 throw-away system (`npm run test:e2e`, seeded demo studio). It covered 18 page states at 375×812 and at 1440×900:
- login, register, an invalid invite, the owner check;
- the queue and the open lead (Audit, Prototype, Email);
- leads as Kanban and as a table;
- the lead page and the MVP preview with the Design tools;
- market, settings and team;
- the Discovery drawer and the Add lead dialog.

For each state it took a full-page screenshot and measured three things:
- the document's horizontal overflow;
- the outermost elements whose right edge passes the viewport;
- every visible control smaller than 44×44.

**Results:**
1. **No page scrolls sideways** at 375 px (document overflow 0 everywhere). The Kanban board and the leads table (DataGrid) scroll inside their own frames by design. The queue tabs are MUI scrollable tabs.
2. **The lead review on the queue page (`/`) is clipped at 375 px.**
   - What's cut off: the chip row ("Contact right until…", "Original score"), the step tabs, the screenshot card, the metric texts, the SEO table's MVP column, the critical-flaw texts, the Prototype step's viewport toggle and the Email step's subject field.
   - Cause: the review `section` (`ReviewQueuePage.tsx`) is a flex column. Its child keeps `min-width: auto`, so it can't shrink below its content's min-content width, and the outer box's `overflow: hidden` cuts the rest.
   - `/leads/:id` renders the same review almost entirely; only the chip row passes the edge, which points to a `nowrap` row.
3. **Top bar at 375 px:** the search field shrinks to an unusable stub ("S /").
4. **MVP preview (`/leads/:id/preview`) at 375 px:**
   - the "Back to the review" link wraps to three lines;
   - the title is cut to "Demo Fi…";
   - the floating Design tools panel covers the whole preview.
5. **Touch targets:** nearly every control is under 44 px. These are MUI's default sizes:
   - buttons 24–36 px high, icon buttons 26–31 px, tabs 40 px;
   - toggle buttons 31 px, inputs and selects 38–40 px, clickable chips 22 px;
   - brand color swatches 22 px.
   - Inline text links ("Create a studio") are 16 px. WCAG 2.5.8 exempts links inside a sentence.
6. **Unaffected:** the navigation rail stays visible and reachable (about 56 px). Login, register, market, settings, team, the Discovery drawer (full width) and the Add lead dialog fit.

## Decisions

1. **Touch targets: one theme rule.**
   - In the MUI theme's `components` overrides, under `@media (pointer: coarse)`, give these a minimum of 44 px:
     - `minHeight` (and `minWidth` for icon-only) on `MuiButton`, `MuiIconButton`, `MuiTab`, `MuiToggleButton`, the clickable `MuiChip`, `MuiInputBase` root, `MuiSelect`, `MuiMenuItem`, `MuiListItemButton` and `MuiPaginationItem`;
     - the MVP brand swatches and color-role buttons, through their own `sx`, under the same query.
   - The desktop (fine pointer) layout doesn't change by a pixel.
   - Pointer, not width, is the signal: a narrow desktop window has a mouse; a phone has a finger.
   - Inline text links inside sentences stay as they are (the WCAG 2.5.8 inline exception).
2. **Queue review clipping:** give the review section's flex children `minWidth: 0`, at the section or `QueueDetail` root. Let the chip row wrap (`flexWrap: 'wrap'`).
   - Then fix whatever the guard (decision 5) still finds inside the review, using theme breakpoints only. No hard-coded widths that break at 375 px.
3. **Top bar at `xs`:** the search field becomes an icon button. It opens a full-width search row (or the existing search in a dialog, whichever the component allows with the least code). `/` still focuses search.
   - Add lead and Find businesses may collapse to icon buttons with their labels as `aria-label`, if the guard shows the bar doesn't fit.
4. **MVP preview at `xs`:**
   - the back link shows only its arrow, with an `aria-label`;
   - the title is allowed to truncate;
   - the Design tools panel starts collapsed and docks full width at the bottom instead of floating, so the preview is visible and the panel opens on demand.
   - The desktop floating and dragging behaviour stays unchanged.
5. **A permanent layout guard in the e2e suite:** `e2e/mobile-layout.e2e.ts`, run by `npm run test:e2e` and the CI E2E job.
   - Mobile emulation: 375×812, `isMobile`, `hasTouch`, so `pointer: coarse` matches.
   - For every page state of the audit, it asserts three things:
     - no horizontal document scroll;
     - no visible element passes the viewport's right edge, unless an ancestor scrolls horizontally (`overflow-x: auto|scroll`: Kanban, DataGrid, scrollable tabs);
     - every visible enabled control (button, link with role button, tab, input root, select, checkbox or switch hit area, chip with an action) measures at least 44×44, except links inside running text.
   - A desktop pass at 1440×900 asserts the first two.
   - Read-only: it opens dialogs and drawers and closes them, and never submits or approves.
   - Helpers go in `e2e/layout.ts`, named functions with a short message per failure: page, element and size.
6. **Screenshots for the submission:**
   - The same spec saves a full-page screenshot of every state at both widths when `E2E_SCREENSHOTS_DIR` is set, as `npm run screenshots`. It runs the same orchestrator with the variable set and the guard's assertions still on.
   - Opus commits the images to `../Revamp-docs/assets/screenshots/` as `<page>-375.png` and `<page>-1440.png`.
7. **Unit tests** for any breakpoint- or pointer-dependent rendering logic added: the collapsed search, the docked tools panel and the icon-only back link. Use the existing happy-dom pattern with a mocked `matchMedia`.

## Changes

- `apps/dashboard/src/theme/*`: the coarse-pointer overrides, and a theme unit test asserting they exist and sit only under `(pointer: coarse)`.
- `apps/dashboard/src/pages/ReviewQueuePage.tsx`, the review components (chip row and anything the guard finds), the top bar component, `MvpPreviewPage`, the Design tools panel, and their tests.
- `e2e/mobile-layout.e2e.ts`, `e2e/layout.ts`; `scripts/e2e.ts` passes `E2E_SCREENSHOTS_DIR` through; `package.json` gets `screenshots`.
- **README:** the e2e section mentions the layout guard and `npm run screenshots`.
- **`apps/dashboard/AGENTS.md`:**
  - the touch-target rule (coarse-pointer theme overrides; never a hard-coded size below 44 px for a control);
  - flex children that may shrink get `minWidth: 0`;
  - the layout guard must stay green.

## Docs in `../Revamp-docs` (Opus)

- `frontend-expertise.md` §9 (responsiveness): the audit, the fixes, the guard and the screenshot set. §13 item 14 marked done.
- `assets/screenshots/`: the images, with a short index in §9.
- Run `docs:index`.

## Steps for the implementer (Sonnet)

1. **Write the guard first**, and see it fail on today's code. Expect the clipping, the search stub, the preview and the touch targets.
2. **Fix in this order:** the theme rule, the queue review, the top bar, the preview. Rerun `npm run test:e2e` until green.
   - Look at the 375 px screenshots of every state yourself; the guard catches overflow, not ugliness.
   - Report any state that looks wrong but passes.
3. **Desktop must not change:** compare 1440 px screenshots before and after for the queue, the lead review and the preview. Report any visible difference.
4. **Gates:** `npm audit --audit-level=high`, `format:check`, `build:packages`, `typecheck`, `lint` (0 errors, 9 warnings), `npm test`, `build`, and `npm run test:e2e` (3 green runs).
5. **Commit** `feat(REV-214): …` with the Sonnet co-author line. Don't push. Leave the final screenshot set in `/private/tmp/claude-501/s/294128955918/scratchpad/rev214-shots/` (`npm run screenshots`).

**Rules:**
- Foreground or background Bash only, never Monitor. Kill only your own PIDs.
- No `git stash`, and no `npm ci` in the main checkout.
- Never touch `revamp-mongo` or the dev data.
- Never read `.env`.
- No ports 4000, 5173, 4100 or 5174.
- Report every deviation.
- Delete the temporary audit spec `e2e/zz-layout-audit.e2e.ts`. It's uncommitted, and the guard replaces it.

## Verification (Opus)

- All gates are green, and the CI E2E job is green with the guard.
- I look through the 375 px and 1440 px screenshot set myself.
- **Chrome** (chrome-devtools, emulated 375×812 touch) on the dev dashboard: the queue, a lead's three steps, the preview with the tools, the top bar search. No new console errors at either width.

## Out of scope

- Redesigning the navigation into a bottom bar.
- Tablet-specific layouts.
- Dark-mode contrast at mobile.
