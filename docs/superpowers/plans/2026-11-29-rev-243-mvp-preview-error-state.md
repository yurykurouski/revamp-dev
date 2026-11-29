# REV-243: tell a missing MVP from a failed request — implementation plan

Ticket: [REV-243](https://linear.app/revamp-proect/issue/REV-243). Branch: `ymorpheus/rev-243-mvp-preview-error-state`. Worktree: `../Revamp-dev-rev243`.

## Root cause

`apiClient.getMvp` (`apps/dashboard/src/api/client.ts` L401) returns `null` on 404 and throws on any other failure (`ApiError` for a non-2xx answer, `TypeError` from `fetch` when the API is unreachable). The callers ignore the error:

* `pages/MvpPreviewPage.tsx` `LeadMvpPreview`: `if (!previewUrl && !isMvpLoading)` → "This lead has no MVP yet." for a failed request too.
* `components/leadReview/LeadReview.tsx` L61 `const { data: mvp } = useMvpQuery(lead.id)` → `PrototypeStep` gets `undefined`. With no `lead.previewUrl` it shows the "generating" spinner forever. With a `lead.previewUrl` the page shows, but the versions, grounding flags and change summary are silently missing.

The app's `QueryClient` retries once (`App.tsx` L15), so the error state appears after that retry.

## Behavior to build

| `useMvpQuery` result | `lead.previewUrl` | Preview page | Prototype step |
| -- | -- | -- | -- |
| loading | none | spinner (as now) | spinner (as now) |
| `null` (404) | none | info "This lead has no MVP yet." + Back to review (as now) | as now (generation spinner / failure card) |
| error | none | **error notice**: "Could not load the prototype: {{message}}" + **Retry** + Back to review | **error block** in place of the spinner: same text + Retry |
| error | present | page shows from `lead.previewUrl`; **warning bar** above the viewport: "Could not load the prototype details (versions, flags, change summary): {{message}}" + Retry | same warning bar at the top of the card (where `MvpGenerationFailure` sits) |
| data | any | as now | as now |

`{{message}}`: `error instanceof ApiError ? error.message : t('mvpLoad.unreachable')` — a raw `Failed to fetch` is never shown. Retry calls `refetch()` of the MVP query; while refetching, the Retry button is disabled and shows a small `CircularProgress`.

A generation in progress keeps its busy state: when `isPreviewBusy` and there is no preview URL, the generation spinner wins over the error block (the MVP does not exist yet, a failed read of it says nothing new). Rule: in the Prototype step, `failed` (generation failure) > `isPreviewBusy` spinner > MVP-load error > default spinner.

## Design

1. **New component** `apps/dashboard/src/components/leadReview/MvpLoadError.tsx`:
   ```ts
   export const mvpLoadErrorMessage = (error: unknown, t: TFunction): string
   export const MvpLoadError: React.FC<{ error: unknown; onRetry: () => void; retrying: boolean; variant: 'blocking' | 'details' }>
   ```
   An MUI `Alert` (`severity="error"` for `blocking`, `"warning"` for `details`), `role="alert"`, `data-testid="mvp-load-error"`, action = `Button` "Retry" (`data-testid="mvp-load-retry"`, `color="inherit"`, `size="small"`, disabled + spinner while `retrying`). Theme tokens only. The page's `Notice` stays for the other cases; the preview page renders `MvpLoadError variant="blocking"` inside the same full-window `Box` as `Notice`, plus the Back to review button as a second action (wrap both buttons in a `Box` with `gap: 1`).
2. **`MvpPreviewPage.tsx`**: take `error, refetch, isFetching` from `useMvpQuery`. Order: `if (!previewUrl && mvpError)` → blocking error; then the existing no-MVP notice; in the main layout, render `<MvpLoadError variant="details">` between the header and the viewport when `mvpError && previewUrl`.
3. **`LeadReview.tsx`**: pass `mvpError`, `onRetryMvp` (`refetch`) and `isMvpRetrying` (`isFetching`) to `PrototypeStep`. Keep `mvp` as is for the Audit and Email steps.
4. **`PrototypeStep.tsx`**: new optional props `mvpError?: unknown; onRetryMvp?: () => void; isMvpRetrying?: boolean`. Details bar at the top of the stage when `mvpError && previewUrl`; in the no-preview branch apply the order from "Behavior to build". Optional props keep other callers (tests) compiling.
5. **i18n**: new section `mvpLoad` in all five locales (`apps/dashboard/src/i18n/locales/{en,ru,be,pl,lt}.ts`):
   * `failed`: en "Could not load the prototype: {{message}}" · ru "Не удалось загрузить прототип: {{message}}" · be "Не ўдалося загрузіць прататып: {{message}}" · pl "Nie udało się wczytać prototypu: {{message}}" · lt "Nepavyko įkelti prototipo: {{message}}"
   * `detailsFailed`: en "Could not load the prototype details (versions, flags, change summary): {{message}}" · ru "Не удалось загрузить данные прототипа (версии, отметки, сводку изменений): {{message}}" · be "Не ўдалося загрузіць даныя прататыпа (версіі, адзнакі, зводку змен): {{message}}" · pl "Nie udało się wczytać danych prototypu (wersje, oznaczenia, podsumowanie zmian): {{message}}" · lt "Nepavyko įkelti prototipo duomenų (versijų, žymų, pakeitimų santraukos): {{message}}"
   * `unreachable`: en "the server could not be reached" · ru "сервер недоступен" · be "сервер недаступны" · pl "serwer jest niedostępny" · lt "serveris nepasiekiamas"
   * `retry`: en "Retry" · ru "Повторить" · be "Паўтарыць" · pl "Ponów" · lt "Bandyti dar kartą"
   The typed `en` object drives the `i18next.d.ts` types; the locale-parity test (if present in `i18n/__tests__`) must stay green.

## Steps (each test fails first)

1. `components/__tests__/MvpLoadError.spec.ts` (`.spec.ts`, `createElement` — `.spec.tsx` is not run): `mvpLoadErrorMessage` returns the `ApiError` message, and `unreachable` for a `TypeError`; the Retry button calls `onRetry`, is disabled while `retrying`; `variant` maps to error / warning severity. Then build the component.
2. `pages/__tests__/MvpPreviewPage.spec.ts`: extend `render` so `mvpDoc` may be an `Error` (`mockRejectedValue`); the existing `waitFor` already accepts `[role="alert"]`. Cases:
   * 404 (`null`) and no `lead.previewUrl` → the no-MVP text, no `mvp-load-retry`;
   * `new ApiError('Storage is down', 500, 'INTERNAL_ERROR')` and no `lead.previewUrl` → `mvp-load-error` contains "Storage is down", Retry present, no "no MVP yet" text;
   * `new TypeError('Failed to fetch')` → text contains `en.mvpLoad.unreachable`, never "Failed to fetch";
   * Retry: the `getMvp` spy rejects once, then resolves `mvp` → after clicking Retry and flushing, the iframe shows and the error is gone;
   * error with `lead.previewUrl` set → iframe shown and a `details` warning with Retry.
   Then change the page.
3. `components/__tests__/PrototypeMvpLoadError.spec.ts` (render `PrototypeStep` directly, as `PrototypeGenerationFailure.spec.ts` does): error + no preview → error block, not the generation spinner text; error + `lead.status === 'GENERATING'` → generation spinner; error + preview URL → iframe and the details warning; Retry calls `onRetryMvp`. Then change `PrototypeStep`.
4. `components/__tests__/LeadReview.spec.ts`: one case: `getMvp` rejects with an `ApiError` → the Prototype tab shows `mvp-load-error`; Retry refetches (spy called twice). Then wire `LeadReview`.
5. Run the dashboard tests from the repo root (`npx vitest run apps/dashboard`), never inside `apps/dashboard`.

## Gates and checks

* `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.
* Chrome (chrome-devtools MCP; a worktree needs `.env` copied per root AGENTS.md §3.1.1; use the main checkout's running dev stack only for reading, never approve leads): on a seeded lead with an MVP, block `*/api/v1/mvp/*` with DevTools request blocking (or `emulate` offline for that pattern) → open `/leads/<id>/preview` → with a lead that has `previewUrl`, the details warning; on a lead without one, the blocking error; click Retry after unblocking → the preview loads. A lead without an MVP → the no-MVP notice. The Prototype step of the same leads shows the matching states. Screenshot each; console shows only the expected failed request.

## Docs

* `apps/dashboard/AGENTS.md`, "API responses" section: one rule — a query that can answer "none" (404 → `null`) must also show its failure with Retry, never fold it into the empty state (REV-243); `MvpLoadError` is the component for the MVP.
* `../Revamp-docs/frontend-expertise.md` §8 (error handling): the same rule in one sentence. Then `npm run docs:index`.

## Out of scope

The lead query on the preview page already separates failure (`leadsPage.loadFailed`) from not found; no change. Global error logging is REV-212.
