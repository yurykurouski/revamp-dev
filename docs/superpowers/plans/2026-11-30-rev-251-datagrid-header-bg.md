# REV-251: DataGrid header background after the Data Grid v9 upgrade

Ticket: https://linear.app/revamp-proect/issue/REV-251. Branch `ymorpheus/rev-251-datagrid-header-bg`.

## Cause

`apps/dashboard/src/theme/theme.ts` (`MuiDataGrid.styleOverrides.root`) sets `'--DataGrid-containerBackground': tk.surface.sunken`. Data Grid v8 and later no longer read that variable. v9 derives its colors in `@mui/x-data-grid/material/variables.js` (`transformTheme`):

- header background = `palette.DataGrid.headerBg ?? backgroundBase`
- pinned background = `palette.DataGrid.pinnedBg ?? backgroundBase`
- `backgroundBase` = `palette.DataGrid.bg ?? (dark ? color-mix(paper 95%, #fff) : paper)`; in dark mode the rows are therefore lighter than our paper token unless `bg` is set
- border base = `divider` lightened 0.88 (light) or darkened 0.68 (dark); `--DataGrid-rowBorderColor` is still read (GridRootStyles), so our root override keeps working for row borders

The typings come from `@mui/x-data-grid/themeAugmentation` (already imported in theme.ts): `PaletteOptions.DataGrid?: Partial<{ bg, headerBg, pinnedBg }>`.

## Steps

1. In `getTheme()`'s `palette`, add
   ```ts
   DataGrid: { bg: tk.background.paper, headerBg: tk.surface.sunken, pinnedBg: tk.background.paper },
   ```
   with a one-line comment saying why (v9 reads the grid colors from the palette, not from `--DataGrid-containerBackground`).
2. Remove `'--DataGrid-containerBackground'` from `MuiDataGrid.styleOverrides.root`. Keep `'--DataGrid-rowBorderColor'`.
3. Tests in `apps/dashboard/src/theme/__tests__/theme.spec.ts` (the `describe.each(MODES)` block, test "styles the leads DataGrid from the tokens"):
   - `theme.palette.DataGrid` equals `{ bg: tk.background.paper, headerBg: tk.surface.sunken, pinnedBg: tk.background.paper }` in both modes;
   - the root override no longer has `--DataGrid-containerBackground` and still has `--DataGrid-rowBorderColor`.
   Add one render test only if cheap: render a `DataGrid` with the theme in happy-dom and assert the root's inline/computed `--DataGrid-t-header-background-base` equals the token. Skip it if the grid does not render its variables in happy-dom; the browser check covers it.
4. Gates: `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 existing warnings), `npm test`, `npm run build`.

## Verification (Opus, after the implementer)

Playwright Chromium with the routed API (as for REV-249). All leads, Table view opened with `button[value="table"]`, 1440 and 1920 px, light and dark, compared pixel by pixel with the v6 build in `../Revamp-dev-v6check`. The header must match; if the header or row borders still differ visibly, set `'--DataGrid-t-color-border-base': tk.border.subtle` on the root and re-compare. Text shifts of about a pixel are expected after the major upgrade.

## Out of scope

The Actions column cut off at 1440 px (same on v6).
