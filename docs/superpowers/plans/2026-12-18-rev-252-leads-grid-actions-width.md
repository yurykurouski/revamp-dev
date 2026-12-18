# REV-252: All leads table, the Actions column fits at 1440 px

- **Ticket:** [REV-252](https://linear.app/revamp-proect/issue/REV-252/all-leads-table-the-actions-column-is-cut-off-at-the-right-edge-at) (Bug).
- **Branch:** `ymorpheus/rev-252-leads-grid-actions-width`.
- **Worktree:** `../Revamp-dev-rev252`.

## Findings (Opus, 18 December 2026)

### The arithmetic

The grid's width at a 1440 px window:

> 1440 − 64 (`RAIL_WIDTH`, `IconRail.tsx`) − 2 × 28 (`<main>` padding `px: 3.5`, `Layout.tsx`) − 2 (grid border) ≈ **1318 px**.

`LeadsDataGrid.tsx` asks for more than that:

| Column | Today |
|---|---|
| business name | `flex: 1.5`, `minWidth` 240 |
| niche | 160 |
| status | 170 |
| score | 110 |
| site type | 160 |
| city | 140 |
| contact right | 170 (REV-229 needs it) |
| date added | 140 |
| actions | 180 |
| **Fixed columns** | **1230** |
| **With the business minimum** | **1470** |

That is 152 px too wide, so the last column falls off the right edge.

### The approach: lower the fixed widths

Pinning is Data Grid Pro only. Turning the informative columns into `flex` would take width from the business name at 1920 px, which the second acceptance criterion forbids.

So the fix keeps fixed widths and only lowers them. Every pixel saved goes to the business name, which gets **more** room at 1920 px than today: about 740 px instead of 570.

The actions keep their labelled buttons ("HITL Review", "MVP demo", Retry + reject icon), so nothing is hidden behind a menu or an icon.

**Starting widths.** Each value below is a starting point; the measurement in Change 2 decides the final number.

| Column | Today | Start |
|---|---|---|
| business name | flex 1.5, min 240 | unchanged |
| niche | 160 | 130 |
| status | 170 | 150 |
| score | 110 | 90 |
| site type | 160 | 130 |
| city | 140 | 110 |
| contact right | 170 | **170, fixed** (REV-229) |
| date added | 140 | 110 |
| actions | 180 | 170 |
| **Total with business minimum** | 1470 | **1300** (18 px spare at 1440) |

**Below about 1420 px** (for example 1280), the grid scrolls sideways, which the ticket accepts. The actions stay reachable by that scroll, and no control is hidden.

## Changes

### 1. `apps/dashboard/src/components/LeadsDataGrid.tsx`

- Export the widths as one constant so the test can read them:

  ```ts
  /**
   * Column widths of the All leads table (REV-252). The fixed columns plus the business name's minimum must fit the grid at a
   * 1440 px window (1440 − rail − page padding − border ≈ 1318 px), so the Actions column is never cut off; the business name
   * takes every pixel left over. Contact right keeps 170 px for its compact chip (REV-229).
   */
  export const LEADS_GRID_WIDTHS = {
    businessMin: 240,
    niche: 130,
    status: 150,
    score: 90,
    siteComplexity: 130,
    city: 110,
    contactRight: 170,
    createdAt: 110,
    actions: 170,
  } as const;
  ```

- Use it in every column.
- Contact right: drop its separate `minWidth: 160`, since the fixed width is what REV-229 needs, and make it `width: LEADS_GRID_WIDTHS.contactRight`.
- Nothing else in the component changes.

### 2. Measure before settling the numbers (required, report the table)

Use the Playwright fallback with a routed API. This needs no database and doesn't touch the shared dev data:

1. **Start the dashboard only:** `npm run dev:dashboard` in the worktree. Port 5173 must be free; check with `lsof -iTCP:5173 -sTCP:LISTEN` first, and if it is taken, use `--port 5174`.
2. **The script.** Write it in the scratchpad.
   - Load `playwright` through `createRequire('/Users/yurykurouski/code/ehu/Revamp-dev-rev252/apps/workers/package.json')`.
   - Set the session in `addInitScript`. Look at how the dashboard reads `localStorage.revamp_auth_session` (token, `user {id, email}`, `organization {id, name}`, role) in `apps/dashboard/src` and match it.
   - Route `**/api/v1/**`:
     - `GET /auth/me` answers the session;
     - `GET /leads` answers `{ success: true, data: [...], pagination: { total, totalPages } }`;
     - anything else answers an empty `{ success: true, data: [] }` or what the page needs to render without errors.
3. **The rows.** Use at least 8 leads, covering every Actions variant:
   - `NEEDS_APPROVAL` (HITL Review);
   - `AUDIT_FAILED` with an audit error (Retry + reject icon);
   - one with `previewUrl` (MVP demo);
   - `AUDITING` (Processing...).

   Also cover:
   - every niche;
   - a contact right that is active, one that has expired, and none;
   - each site type;
   - a long business name (60+ characters) with a long domain;
   - a long city name.
4. **What to measure.** Open `/leads`, click **Table** (the page opens on Board), and measure at 1440×900 in each of the five languages (`en`, `ru`, `pl`, `be`, `lt`). For each column, the widest cell content: the `scrollWidth` of each cell's first child against the cell's `clientWidth`, plus the header title's `scrollWidth`. Also measure the grid's `.MuiDataGrid-main` `clientWidth` and `.MuiDataGrid-virtualScroller` `scrollWidth`, which shows whether there is horizontal overflow.
5. **Adjust any starting width that truncates content** in any language. Truncated means content `scrollWidth` > cell `clientWidth` minus padding.
   - A header label may end in an ellipsis only if it already does so at 1920 today. Compare on `main`, which you can measure the same way first.
   - The total, including the business minimum, must stay at or below **1310**.
   - If it can't fit without truncating a cell, stop and report the numbers. Don't shrink the Actions buttons and don't switch to icons.
6. **Screenshots** of the Table view at 1280, 1440 and 1920, in light and dark, `en`. Also 1440 in the longest language for the Actions column. Save them in `/private/tmp/claude-501/s/294128955918/scratchpad/rev252-impl/`.
   - 1440 and 1920: no horizontal scrollbar, and the Actions column is fully visible.
   - 1280: the scroll reaches the actions.
7. **Business name check:** at 1920 the business column must be at least as wide as on `main`. Report both widths.
8. **Clean up:** stop the dev server you started, by its PID only.

### 3. Tests: `apps/dashboard/src/components/__tests__/LeadsDataGrid.spec.ts`

Add a `describe('LeadsDataGrid column widths (REV-252)')` with these tests:

- **The sum fits at 1440.** The fixed widths plus `businessMin` are ≤ 1440 − `RAIL_WIDTH` − 56 − 2. Import `RAIL_WIDTH` from `IconRail.tsx`. State the 56 (2 × 28 px page padding) and 2 (border) as named constants in the test, with a comment pointing at `Layout.tsx`.
- **Each column uses its width.** Render the grid as the existing test does. Read the rendered column headers' `data-field` and assert that the header widths in the DOM match the constant, if happy-dom exposes them (`style.width` / `--width` on `.MuiDataGrid-columnHeader`). If happy-dom doesn't, export a `leadsGridColumns(t, …)` factory, or test the `columns` array another way. Choose the smallest change that makes the column definitions testable and say which you chose.
- **Contact right is at least 170 px** (REV-229).
- **The business name has `flex` and `minWidth` 240.**

### 4. Docs inside the repo

- **`apps/dashboard/AGENTS.md`:** if it has a section on the All leads table or column widths, add one line: "All leads table: the fixed column widths plus the business minimum fit a 1440 px window (`LEADS_GRID_WIDTHS`, REV-252); a new column must keep that sum, or the Actions column is cut off."
- If there is no fitting section, add the line where the dashboard's layout rules are. Report where it went.

## Verification

1. The measurement table from Change 2, with the screenshots, in the report.
2. **Gates, all from the worktree root:**
   - `npm audit --audit-level=high`;
   - `npm run format:check`;
   - `npm run build:packages`;
   - `npm run typecheck`;
   - `npm run lint` (0 errors, 9 warnings);
   - `npm test`;
   - `npm run build`;
   - **`npm run test:e2e`**, because the dashboard changes. It needs Redis from the shared `revamp-dev` containers. Check `docker ps` for `revamp-redis`, and don't start or stop any container.
3. **Commit:** `fix(REV-252): All leads table, column widths fit a 1440 px window so the Actions column is never cut off`, with the Sonnet co-author line.

## Hard rules for the implementer

- Work only in `../Revamp-dev-rev252` on this branch. Never `git stash`. Never `npm ci` in the main checkout (in the worktree it's fine if `node_modules` is missing). Never read `.env`.
- Never touch `revamp-mongo`, `revamp-stack` or the dev data. No `npm run dev`, `setup` or `docker:up` in the worktree: only `dev:dashboard`.
- Use foreground or background Bash only, never Monitor. Kill only the PIDs you started.
- Temp files go in `/private/tmp/claude-501/s/294128955918/scratchpad/rev252-impl`.
- Don't push and don't touch Linear. Report every deviation from this plan.
