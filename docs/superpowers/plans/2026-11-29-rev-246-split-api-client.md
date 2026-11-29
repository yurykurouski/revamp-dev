# REV-246: split `api/client.ts` into a shared transport and per-area modules — implementation plan

Ticket: [REV-246](https://linear.app/revamp-proect/issue/REV-246). Branch: `ymorpheus/rev-246-split-api-client`. Worktree: `../Revamp-dev-rev246`.

**Starts after REV-212 is merged.** Rebase this branch onto `main` first. REV-212 adds `loggedFetch` to `client.ts`, which moves to `http.ts` here.

## Goal and limits

This is a refactor with no change in behavior. `apps/dashboard/src/api/client.ts` (923 lines) holds the transport, error parsing, mappers and every area's requests. After the split:
* `client.ts` only re-exports, so the 84 files that import from `../api/client.js` stay unchanged in this ticket;
* every request keeps its URL, method, headers, Zod validation and return type;
* `vi.spyOn(apiClient, 'getMvp')` and the other spies in tests keep working. 65 spies target `apiClient`, and 106 target the named area objects.

## Target layout (`apps/dashboard/src/api/`)

| File | Holds (moved as is, from `client.ts`) |
| -- | -- |
| `http.ts` | `getApiBaseUrl`, `API_BASE_URL` (exported), `loggedFetch` (REV-212), `authFetch`, `refreshSessionContext` with its `refreshingToken` guard, a new `fetchAuthContext()` (the `GET /auth/me` request, used by `refreshSessionContext` and `authApi.me`; this breaks the `http ↔ auth` import cycle), `ApiError`, `readDataOrThrow`, `readOkOrThrow`, `readPaged`, `requireIds`, `queryString`, `jsonInit`, `operatorLocale` (used by leads, MVP and discovery), `IPaged` |
| `leads.ts` | `ILeadItem`, `IServerLead`, `mapServerLead`, `LeadListFilters`, `LEADS_PAGE_SIZE`, `MAX_LEAD_PAGES`, `fetchAllLeadPages`, `fetchLeadStats`, and `leadsApi = { getLeads, getLeadStats, createLead, rejectLead, retryAudit }` |
| `audit.ts` | `IAuditDetail`, `IServerAudit`, `mapServerAudit`, `auditApi = { getAudit }` |
| `mvp.ts` | `IMvpProjectDetail`, `IMvpPageResult`, `mvpApi = { getMvp, generateMvp, updateMvpTokens, editMvp, restoreMvpVersion, getLlmProviders }` |
| `outreach.ts` | `IEmailDraft`, `ITestEmailResult`, `outreachApi = { approveOutreach, sendTestEmail, getOutbox }` |
| `discovery.ts` | `discoveryApi = { startDiscovery, getDiscoveryStatus, importDiscoveryCandidates, reverseGeocode }` |
| `auth.ts` | `authApi`, `invitationApi` (the public join flow) |
| `team.ts` | `organizationApi` |
| `sender.ts` | `senderApi` |
| `market.ts` | `IMaskedLotPage`, `LotListQuery`, `marketApi` |
| `admin.ts` | `adminApi` |
| `client.ts` | `export * from './http.js'` … for every module above, plus the façade `export const apiClient = { ...leadsApi, ...auditApi, ...mvpApi, ...outreachApi, ...discoveryApi };` with a comment saying it keeps the original single object for existing callers. |

Rules:
* Only `http.ts` calls `fetch`. Area modules use `authFetch` / `loggedFetch` and the readers. None of them builds error objects or parses error JSON.
* The façade works because no method uses `this` (checked: the only `this.` in the file is inside `ApiError`'s constructor). Callers call `apiClient.getMvp(...)`, so a spy on the façade property still intercepts. A test locks this in (step 1).
* Keep the existing `api/__tests__/client.spec.ts`, `auth-client.spec.ts` and `market-client.spec.ts` unchanged; they import from `../client.js`. Only fix an import path if a test imports a non-exported internal. Report it if that happens.
* Area modules import each other only for types (`import type`). The only runtime dependency is on `http.ts`, plus `@revamp/validation`, `@revamp/shared-types` and the stores that `http.ts` already uses.
* If an area module ends up over ~200 lines (likely `leads.ts` with `createLead`), split helpers out only where it is natural. Otherwise record the line count in the report; don't force it.

## Comments

In the moved code, keep every comment that gives a reason (ticket refs, edge cases, "why"). Delete comments that restate the next line, for example `/** Fetches MVP project details by leadId, mvpId, or slug */` over `getMvp`, `// No MVP generated yet for this lead` over a 404 check whose JSDoc already says so, and the duplicated `IEmailDraft` doc comments (L508–510: three stacked comments, one of them stray). List every deleted comment in the report.

## Steps

1. **Lock in behavior first, with tests that pass before any move** (safe-refactor: they must be green on the old file):
   * `api/__tests__/client-surface.spec.ts`: the exact sorted list of names that `../client.js` exports, written out in the test, and the exact sorted list of `Object.keys(apiClient)`. A refactor that drops or renames an export fails here.
   * The same file: `vi.spyOn(apiClient, 'getMvp').mockResolvedValue(null)`, then a hook-level call (`useMvpQuery` via `renderHook`-style `createElement` with a `QueryClientProvider`, as other hook tests do) sees `null`. This proves the façade keeps spies working.
   * `api/__tests__/transport.spec.ts`, which the ticket asks for, through public functions:
     * 2xx → data;
     * 4xx → `ApiError` with code and message;
     * 5xx → `ApiError` plus a REV-212 `request` log;
     * network error → the original error rethrown plus a `network` log;
     * 401 on an authed call → `useAuthStore` signed out;
     * 403 → `refreshSessionContext` calls `/auth/me` once and updates the session.
   Run these on `main`'s `client.ts`; all must pass.
2. Create `http.ts` and move the transport. `client.ts` re-exports it. Run the dashboard tests.
3. Move one area at a time, in this order: auth/invitation → sender → team → market → admin → audit → outreach → discovery → MVP → leads. After each move, `client.ts` re-exports the new module and the façade spreads its object. Run `npx vitest run apps/dashboard` from the worktree root after each area, and commit each green step (`refactor(REV-246): move <area> requests to api/<file>.ts`).
4. When `client.ts` has only re-exports and the façade, add `api/__tests__/boundaries.spec.ts`, which reads the source files with `fs`:
   * no file in `src/api/` except `http.ts` contains `fetch(` that isn't `authFetch(` / `loggedFetch(`;
   * no area file contains `new ApiError(` or `.json()` outside `http.ts`. If an area legitimately reads JSON, for example `fetchAllLeadPages`, which reads `pagination`, move that reading into a reader in `http.ts` (like `readPaged`) or allow-list it in the test with a comment saying why;
   * `client.ts` has no `function`, `async` or `=>` bodies except the façade line.
5. Comments pass, as described above.
6. All five gates.

## Gates and checks

* `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, no new warnings), `npm test`, `npm run build`. The dashboard bundle size should be within ±1% of `main`: compare `apps/dashboard/dist/assets/*.js` sizes before and after, and record them in the report.
* Browser (the caller does it): sign-in, queue, a lead card, the preview, market and settings load. The Network tab shows the same requests as on `main`, and there are no new console errors.

## Docs

* `apps/dashboard/AGENTS.md`: a section "API layer (REV-246)" with the table above in short form. Rules: only `http.ts` talks to `fetch`; new requests go in their area module; new code may import from the area module directly; `client.ts` stays a barrel; the `apiClient` façade covers leads, audit, MVP, outreach and discovery.
* `../Revamp-docs/frontend-expertise.md`: §2 (layers) names the modules; §11 changes "no feature modules" for the API layer. Then `npm run docs:index`.

## Out of scope

Rewriting the 84 importers to import area modules directly; splitting `apiClient` callers by area; changing any request. These can be a follow-up if wanted.
