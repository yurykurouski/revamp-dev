# REV-69: component tests for the dashboard's pipeline actions

Ticket: [REV-69](https://linear.app/revamp-proect/issue/REV-69/add-component-tests-for-the-main-dashboard-screens)
Branch: `ymorpheus/rev-69-dashboard-component-tests`

Tests only. No change to runtime code; if a test exposes a real bug, stop and report it instead of fixing it here.

## What already exists (do not duplicate)

* `components/__tests__/permissions.spec.ts`: Generate / Regenerate / `AuditFailedActions` render or hide **by role** only. Reuse its mounting pattern (createRoot + `act`, `QueryClientProvider` with `retry: false`, `ThemeProvider getTheme('light')`, `MemoryRouter`, `useAuthStore` session, `localStorage` stub, `IS_REACT_ACT_ENVIRONMENT`).
* `components/__tests__/AddLeadModal.spec.ts`: refusal messages (REV-228) only.
* `components/__tests__/LeadsDataGrid.spec.ts`: right column, widths, short labels; no row click.
* `components/__tests__/DiscoveryDrawer.spec.ts`: one happy path through Review (deselect one, import). `hooks/__tests__/useDiscoverySelection.spec.ts` covers the hook logic.
* No tests at all: `KanbanBoard` (+ `kanban/KanbanColumn`, `kanban/KanbanCard`), `CompletenessChecklist`, the actions of `GenerateMvpButton`, `RegenerateMvpButton`, `AuditFailedActions`.

## Rules for every new spec

* File names `*.spec.ts` (never `.spec.tsx`; build elements with `React.createElement`), header `@vitest-environment happy-dom`, in `apps/dashboard/src/components/__tests__/`.
* Real i18n (`import '../../i18n/index.js'`), assert visible text through `en.*` keys, find elements by role / label / text / existing `data-testid`, never CSS class selectors.
* Mock the network at `apiClient` (`vi.spyOn(apiClient, 'retryAudit')` etc.), not the hooks, so the hooks, the React Query mutation and the component are exercised together. Flush React Query on a macrotask after a click (`await act(async () => { await new Promise((r) => setTimeout(r, 0)); })`), as in existing specs.
* Any iframe `src` in fixtures uses `about:blank#…`.
* Write role: owner (`useAuthStore.setState(sessionAs('owner'))` pattern from `permissions.spec.ts`).
* For "opens the lead": render inside `MemoryRouter initialEntries={['/leads-list-path']}` plus a `Routes` with a `path="/leads/:id"` element that prints the id and `useLocation().state?.from`; assert both after the click (`useOpenLead` sends `{ from: pathname }`). Use the real path constants from `routes/paths.ts`.
* A shared helper module is allowed (`components/__tests__/renderHelpers.ts`, not a spec) if it removes real duplication between the new files; do not refactor existing specs onto it.

## New specs

1. **`AuditFailedActions.spec.ts`** (retry audit)
   * Retry calls `apiClient.retryAudit('lead-1')` once; while pending both buttons are disabled (use a deferred promise).
   * Reject opens the confirmation dialog; Cancel closes it without a call; Confirm calls `apiClient.rejectLead('lead-1', <auditFailureRejectReason(lead.auditError)>)`.
   * A failed retry shows the error snackbar with the error message.
   * `compact`: the short label is shown and the full label is the tooltip / accessible name (check what the component actually renders; follow `tableLabel`).
2. **`GenerateMvpButton.spec.ts`** (generate and regenerate; one file, two `describe`s)
   * Generate: click opens `MvpGenerationDialog` with the business name in the body; Cancel → no call; Confirm → `apiClient.generateMvp('audit-1', expect.objectContaining({ leadId: 'lead-1' }))` without `forceRegenerate`; falls back to the lead id when `auditId` is missing; error → snackbar with `generate.failed`.
   * The click does not bubble: a parent `onClick` spy is not called (the Kanban card relies on this).
   * Regenerate: hidden for a status where `canRegenerateMvp` is false (pick one from the hook, e.g. `QUEUED`), shown for `NEEDS_APPROVAL`; both `variant="icon"` (accessible name `regenerate.action`) and `variant="button"`; Confirm calls `generateMvp` with `forceRegenerate: true`; Cancel → no call; error snackbar.
   * Read `MvpGenerationDialog` to see what the confirm sends by default (provider/model choice) and assert only what is stable.
3. **`AddLeadModal.spec.ts`** (extend; new `describe('adding a lead (REV-69)')`)
   * Valid URL without protocol (`example.com`) → `apiClient.createLead` called with `{ url: 'https://example.com', niche: 'other' }` (plus `contactEmail` when filled), then the modal closes (`useLeadsStore`/modal store `isAddModalOpen` false, or the dialog leaves the DOM) and the fields reset on reopen.
   * Invalid input (e.g. `not a url` or an invalid email) → the validation message, no API call.
   * While pending, closing is ignored (the dialog stays open).
4. **`DiscoveryReview.spec.ts`** (discovery import selection, the component alone)
   * Fixture `IDiscoveryJobResult` with candidates of several statuses (`new` ×3 with different assessment verdicts, `existing_lead`, `duplicate`, `no_website`).
   * Only `new` rows are listed by default; the existing-leads toggle shows the existing lead row (not importable).
   * Select all selects only the listed rows; with an assessment filter active, select all + import sends only the filtered ids (`apiClient.importDiscoveryCandidates(jobId, ids)`).
   * The import button is disabled with nothing selected and shows the selected count (`en.discovery.import` with `{{selected}}`).
   * Import failure shows the error; Back calls `onBack`; while importing Back is disabled.
   * Read `useDiscoverySelection` first so the fixtures match what it filters on; mount with the discovery store reset like `DiscoveryDrawer.spec.ts`.
5. **`CompletenessChecklist.spec.ts`**
   * `report` null / undefined → the empty / not-checked state (whatever the component renders; assert its `en` text).
   * `status: 'verified'` with a score → title and score; rows ordered as `sortCompletenessChecks` orders them (assert the field order in the table); each row shows original value, MVP value and status chip label.
   * A missing critical field → `completeness.criticalWarning` naming it; all critical present → `completeness.allCriticalPresent`.
   * Method caption: deterministic vs LLM with model name vs LLM fallback with error (from `completenessMethodInfo`).
   * `checkedAt` date rendered through `formatDate` in the current language.
   * Build fixtures from `IMvpCompletenessReport` in `@revamp/shared-types`; keep them typed.
6. **`KanbanBoard.spec.ts`** (Kanban renders per status and opens the lead)
   * Leads with statuses covering several stages (`QUEUED`, `AUDITING`, `NEEDS_APPROVAL`, `SENT`, `REJECTED`, `AUDIT_FAILED` – check which stage `LEAD_STATUS_STAGE` gives each); the board shows the 8 columns in order, and each lead's business name appears inside its stage's column (scope queries to the column, by its heading text or an existing test id; if the column has no accessible handle, use `within` on the column found by its title text).
   * Clicking the card's open action navigates to `/leads/<id>` with `state.from` = the board's path.
   * The Generate button on an audited card does not open the lead (stopPropagation), if the card shows it.
7. **`LeadsDataGrid.spec.ts`** (extend; new `describe('opening a lead (REV-69)')`)
   * One row per lead with its status label; a row click (and the open button at line ~245 of the component) navigates to `/leads/<id>` with `state.from`.
   * Reuse the file's existing fixture and mount helpers.

## Verification

* `npx vitest run apps/dashboard/src/components/__tests__` from the repo root; report each new file's duration (`--reporter=verbose` or the summary). Each new file should take under ~3 s alone on an idle machine; if one is slower, find out why (MUI DataGrid virtualisation, real timers) and fix the test, not the component.
* `npm test` total time compared with main (note load average with `uptime`); "not noticeably slower" = the dashboard project grows by seconds, not tens of seconds.
* Gates: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 warnings), `npm test`, `npm run build`. Coverage floor is unaffected (tests only add coverage). No `test:e2e` or browser check (no runtime change).

## Docs

* `apps/dashboard/AGENTS.md`: one sentence under testing naming the new specs as the reference for pipeline-action component tests (mock at `apiClient`, real hooks).
* Revamp-docs: `testing-expertise.md` if it lists untested dashboard components (check via `INDEX.md`); update that line.
