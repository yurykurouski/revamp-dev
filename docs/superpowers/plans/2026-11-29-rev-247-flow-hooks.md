# REV-247: move flow logic out of the large screen components — implementation plan

Ticket: [REV-247](https://linear.app/revamp-proect/issue/REV-247). Branch: `ymorpheus/rev-247-flow-hooks`. Worktree: `../Revamp-dev-rev247`.

## Goal and limits

This is a refactor with no change in behavior. Each listed component ends up rendering only, and one hook per flow holds its state, effects, mutations and handlers. Each component file ends under ~250 lines. Existing component tests stay unchanged: they are the safety net.

| Component (lines on `main`) | Flow logic it holds | Extraction |
| -- | -- | -- |
| `components/DiscoveryDrawer.tsx` (538) | form state, validation, start, location detection, change search, search again, results-seen effect, close with blur | hook `useDiscoverySearch`, plus three render pieces |
| `pages/ReviewQueuePage.tsx` (525) | bucket from the URL, sorting, keeping the selected lead in place (REV-86), per-bucket filters, selection resolution, URL sync, scroll-into-view, shortcuts, the decision notice | hook `useReviewQueue`; `QueueItem` and `FilterChips` move to their own files |
| `components/leadReview/ReviewActionBar.tsx` (417) | dialog state, alerts, `runAction` error mapping, Approve arming delay, contact-right and sender checks, approve shortcut | hook `useReviewActions`; dialogs move to `ReviewActionDialogs.tsx` |
| `components/DiscoveryReview.tsx` (385) | visible rows, selection with pruning, toggles, import, open lead | hook `useDiscoverySelection`; `unavailableLabel` becomes a plain function |
| `components/KanbanBoard.tsx` (373) | **none**: no state, no effects, no drag (the ticket assumed drag) | split into `KanbanColumn` and `KanbanCard`; a plain `groupLeadsByStage` replaces the filter run per column |

## Rules

* **Hook placement:** hooks go in `apps/dashboard/src/hooks/` and take what the component took as props. They return plain values and handlers, never JSX. They may call `useTranslation` when they build user-facing text (the queue notice, error messages), as the components do now.
* **Code moves as is:** comments that give reasons stay with the code they explain. Delete only comments that restate the next line, and list each deleted comment in the report.
* **New files:** new render pieces go in feature folders: `components/discovery/` (new files only; existing `Discovery*.tsx` files stay where they are, to avoid churn), `components/queue/` and `components/kanban/`.
* **Exports:** keep every export the components have today (`QUEUE_LIST_WIDTH`, `visuallyHidden`, `APPROVE_ARM_DELAY_MS`, …), re-exported from the original file if the value moves, so tests and other importers don't change.
* **Commits:** one per component, in the order below. Run `npx vitest run apps/dashboard` from the worktree root before and after each move, and commit only when green: `refactor(REV-247): <component> flow in <hook>`.

## Hook test harness

There is no `renderHook` in the repo. Add `apps/dashboard/src/hooks/__tests__/renderHook.ts`. It is not a `.spec.ts`, so vitest doesn't run it as a test file:

```ts
export function renderHook<P, R>(hook: (props: P) => R, props: P, wrap?: (child: React.ReactElement) => React.ReactElement): { result: { current: R }; rerender: (next: P) => void; unmount: () => void }
```

It uses `createRoot` and `act`, as the existing specs do, plus a `Harness` component that stores the hook's return value in `result.current`. `wrap` adds `QueryClientProvider` / `MemoryRouter` where a hook needs them. Hook specs are `.spec.ts` files with `@vitest-environment happy-dom`.

## Steps

### 1. KanbanBoard (the warm-up: no logic)
* `utils/leadStages.ts`: add `groupLeadsByStage(leads): Record<LeadStage, ILeadItem[]>`, with the same filter as today (`leadStage(l.status) === col.id`). Test it in `utils/__tests__/leadStages.spec.ts`: every lead lands in exactly one stage, and the order inside a stage is kept.
* `components/kanban/KanbanColumn.tsx` (header, count chip, card list) and `components/kanban/KanbanCard.tsx` (one card). `KanbanBoard` maps `COLUMNS` over `groupLeadsByStage(leads)`.
* Existing tests that render `AllLeadsPage` / Kanban must pass unchanged.

### 2. DiscoveryReview → `useDiscoverySelection`
* `hooks/useDiscoverySelection.ts({ jobId, candidates })` returns `{ rows, counts, assessmentCounts, assessed, selected, toggle, toggleAll, allSelected, importable, showExisting, setShowExisting, showSkipped, setShowSkipped, assessmentFilter, setAssessmentFilter, sortBest, setSortBest, importSelected, importError, isImporting, openLead }`. The pruning effect, `defaultSelection` initial state and the store reads move with it. `searchOutcome` stays a pure call in the component.
* `utils/discovery.ts` (or the existing discovery utils file, whichever holds `visibleCandidates`): `unavailableLabel(t, language, unavailable)`, a pure function.
* `hooks/__tests__/useDiscoverySelection.spec.ts`:
  * the default selection skips poor-rated candidates;
  * a filter change prunes the selection to visible rows;
  * `toggleAll` selects and clears only importable rows;
  * `importSelected` calls the import API with the selected ids and stores the result; on failure it sets `importError`;
  * `openLead` closes the drawer and opens the lead.
  Use `vi.spyOn(apiClient, 'importDiscoveryCandidates')` and the discovery store, as `DiscoveryDrawer.spec.ts` does.

### 3. ReviewActionBar → `useReviewActions`
* `hooks/useReviewActions.ts(props)` takes the bar's props except `onBack` / `onNext`. It returns:
  * state: `{ isEmailStep, stepNumber, canWrite, canManageMembers, canApprove, canReject, rightState, rightBlocked, optedOut, senderMissing, approveArmed, successAlert, errorAlert, clearSuccess, clearError }`;
  * dialogs: `testDialog: { open, email, setEmail, show, close, submit }`, `rejectDialog: { open, reason, setReason, show, close, submit }`, `dataConfirm: { open, close, confirm }`;
  * actions: `approveSubmit`.
  `runAction`, the arming effect and the `useShortcuts` approve registration live in the hook.
* `components/leadReview/ReviewActionDialogs.tsx`: the three dialogs, driven by the hook's dialog objects.
* `APPROVE_ARM_DELAY_MS` stays exported from `ReviewActionBar.tsx` (re-export).
* `hooks/__tests__/useReviewActions.spec.ts`:
  * approve is ignored before arming and runs after `APPROVE_ARM_DELAY_MS` (fake timers);
  * critical data issues open the confirmation instead of approving;
  * `SENDER_NOT_CONFIGURED` calls `onSenderMissing` and sets the sender message;
  * `CONTACT_RIGHT_REQUIRED` calls `onRightRefused`;
  * any other error sets `email.actionFailed`;
  * a viewer (`canWrite` false) never approves.
  The five existing `ReviewActionBar*.spec.ts` files must pass unchanged.

### 4. ReviewQueuePage → `useReviewQueue`
* `hooks/useReviewQueue.ts()` holds everything from `const openLead` through `handleDecision` and `now` (L197–L284 on `main`). It returns `{ bucket, setBucket, counts, leads, isLoading, isError, bucketLeadsCount, selectedId, selectedLead, select, openLead, filters, filtering, filtersOpen, setFiltersOpen, updateFilters, clearFilters, statusOptions, bandOptions, listRef, onDecision, notice, clearNotice, now }`. `setBucket(b)` is today's `setQuery({ bucket: b, lead: null })`. The shortcuts registration and both URL-sync effects move into the hook.
* `components/queue/QueueItem.tsx` and `components/queue/FilterChips.tsx`: moved as is.
* `QUEUE_LIST_WIDTH` and `visuallyHidden` stay exported from `ReviewQueuePage.tsx`.
* `hooks/__tests__/useReviewQueue.spec.ts` (with `MemoryRouter` at `/?lead=…` and `QueryClientProvider`, leads from a spied `apiClient.getLeads`):
  * the bucket comes from the URL, or from the linked lead's bucket when `bucket` is absent;
  * `next` / `previous` move the selection and write it to the URL;
  * filters reset when the bucket changes;
  * **the selected lead stays selected and listed when a refetch moves it to another bucket (REV-86)**: refetch with the lead's status changed and assert `selectedId` is unchanged and the lead is still in `leads`. This is the behavior the reviewer praised;
  * after `onDecision('approved')` the next lead is selected once the decided lead leaves, and `notice` names the business.
  The existing `ReviewQueuePage.spec.ts` (including "keeps the selected lead while its regeneration moves it … (REV-86)") and `ReviewQueueLayout.spec.ts` must pass unchanged.

### 5. DiscoveryDrawer → `useDiscoverySearch`
* `hooks/useDiscoverySearch.ts()` holds the store reads, both mutations and queries, the form and error state, `isDetecting`, `step` / `stepIndex`, `status` / `finished`, the results-seen effect, `close` (with the blur), `setField`, `submit`, `detectLocation`, `changeSearch`, `againInput`, `searchAgain`, `searchAgainError` and `isStarting`. `locationRef` stays in the component, since it is DOM.
* `components/discovery/DiscoveryWhereForm.tsx` (the Where step's form), `components/discovery/DiscoverySearchSummary.tsx` (today's `renderSearchBar`) and `components/discovery/DiscoveryImportStep.tsx` (today's `renderImport`). `renderReview` stays inline if the file is under 250 lines; otherwise it moves to `components/discovery/DiscoveryReviewStep.tsx`.
* `hooks/__tests__/useDiscoverySearch.spec.ts`:
  * an invalid form sets the translated validation error and starts nothing;
  * a valid submit starts the job and sets it active;
  * a failed start shows the server message;
  * `detectLocation` fills the location, and its `LocationDetectError` maps to its key;
  * `changeSearch` refills the form from the finished job's params;
  * `searchAgain` excludes the checked domains;
  * the results-seen effect fires once the outcome shows.
  `DiscoveryDrawer.spec.ts` must pass unchanged.

### 6. Comments pass and docs
* Re-read the changed files and apply the comments rule.
* `apps/dashboard/AGENTS.md`: a short section "Screens render, hooks hold the flow (REV-247)". It names the four hooks and the `renderHook` helper, and states the rule: new flow logic in a screen goes into a hook in `hooks/`, and render pieces go in the feature folder.

## Gates and checks

* `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, no new warnings), `npm test`, `npm run build`.
* Report the line count of each of the five files, and the dashboard bundle JS size before and after.
* Browser (the caller does it, with the Playwright routed-API setup): `main` and the branch side by side.
  * **Queue:** run the same scripted session on both: select a bucket, filter, press `j`/`k`, open a lead, change a lead's status in the routed data and refetch (the card stays). Compare the screenshots, the URL after each step and the requests.
  * **Other screens:** Discovery (form errors, location button with geolocation denied), the action bar on the email step (Approve armed after the delay; a routed `SENDER_NOT_CONFIGURED` answer shows the message), Kanban on All leads.

## Docs

* `../Revamp-docs/frontend-expertise.md` §2 (structure: the hooks folder and the feature folders) and §11 (feature modules): update in the docs pass (the caller does it). List what changed under "Docs to update".

## Out of scope

Changing any behavior or text; moving the existing `Discovery*.tsx` files into `components/discovery/`; other large components not listed in the ticket.
