# REV-196: save the outreach draft, and an Analytics page

- **Ticket:** [REV-196](https://linear.app/revamp-proect/issue/REV-196/implement-the-planned-endpoints-put-outreachiddraft-and-get) (Feature).
- **Branch:** `ymorpheus/rev-196-draft-and-analytics`.
- **Worktree:** `../Revamp-dev-rev196`.
- **Product decision (user, 18 December 2026):** analytics get a new read-only **Analytics page** in the rail, for every role. It shows four metric tiles and a funnel bar per status.

## Findings (Opus, 18 December 2026)

- **The draft:** today it lives only in React state (`apps/dashboard/src/hooks/useEmailDraft.ts`).
  - Its fields are `subject`, `preheader` and `body`, as **template text** with `{{variables}}` (`demoUrl`, …).
  - `defaultEmailDraft()` builds the default.
  - Approve (`POST /outreach/:id/approve`, `ApproveOutreachSchema`) and the test send take the same three fields. The API renders HTML only at approval (`draftToHtml`).
- **Where to store it:** the ticket says `{ subject, bodyHtml }`. The plan stores `{ subject, preheader, body }` instead, unrendered: that is what the editor edits and what approval takes. Rendering earlier would lose the variables.
  - It goes on the **Lead**, not on `EmailCampaign`.
  - A campaign requires `senderEmail`, `recipientEmail` and `bodyHtml`, and its writes are the approval transaction (REV-201/203).
  - A draft exists before any of that.
- **Lead statuses:** `canApproveOutreach` and `OUTREACH_APPROVABLE_STATUSES` (`@revamp/validation`) define when the email step is editable.
- **Stats that already exist:** `GET /leads/stats` (`LeadService.getLeadStats`) already groups the studio's leads by status.
- **Metrics:** opens and clicks are on `EmailCampaign.metrics.openedAt` / `clickedAt`, written by `services/tracking.service.ts` from tracking events. The send is `EmailCampaign.sentAt`, written by the email worker; delivery is simulated (REV-221).
- **The audit score** is on the lead (`Lead.totalScore`).
- **Mounting:**
  - `/outreach` is mounted with `requireAuth, requireWriter`, so a viewer may GET but not PUT.
  - Analytics mounts the same way. It's GET only, so every role reads it.
- **The rail:** `routes/paths.ts` (`ROUTES`, `RailPage`, `activeRailPage`), `components/IconRail.tsx` (`RAIL_PAGES`, `PAGE_SHORTCUT`), `routes/lazyPages.ts`, `components/Layout.tsx` (shortcut handlers) and `utils/shortcuts.ts`. Shortcuts `1`–`4` are taken, and `5` is free.
- **OpenAPI:** the registry is `apps/api/src/openapi/operations/*.ts` (+ `index.ts`). The contract test is `apps/api/src/openapi/__tests__/contract.spec.ts`; every operation needs a call. `openapi.yaml` is generated, never hand-edited; find the generate script and run it.

## Changes

### 1. Shared types and validation

- **`@revamp/shared-types`:**
  - `IOutreachDraft { subject: string; preheader?: string; body: string; savedAt: Date | string }`, following how other dated fields are typed there;
  - `ILead.outreachDraft?: IOutreachDraft`;
  - `IAnalyticsOverview`:
    ```ts
    {
      leads: { total: number; byStatus: Record<LeadStatus, number> }; // every status present, 0 when none
      emails: { sent: number; opened: number; clicked: number; openRate: number; clickRate: number }; // rates 0..1, 0 when sent is 0
      score: { scoredLeads: number; average: number };                // average rounded to 1 decimal, 0 when no lead is scored
    }
    ```
- **`@revamp/validation`:**
  - `SaveOutreachDraftSchema = z.object({ subject: z.string().max(300), preheader: z.string().max(300).optional(), body: z.string().max(20000) }).strict()`. Empty strings are allowed: a draft may be unfinished. Approval keeps its own min-1 rules.
  - The response schemas for both endpoints.
  - `outreachDraft` (optional) on `LeadWireSchema` (`responses/leads.ts`).
  - The strict schema joins `schemas.property.spec.ts` (REV-215).
- **API error codes:** none new. Reuse `INVALID_ID`, `LEAD_NOT_FOUND` and `LEAD_NOT_AWAITING_APPROVAL`, plus the existing validation error code.

### 2. Database (`@revamp/db`)

`Lead` schema: an `outreachDraft` subdocument `{ subject, preheader, body, savedAt }`, `_id: false`. Undeclared fields are dropped by strict mode, so this is required. No index and no migration: the field is optional.

### 3. API

- **`PUT /outreach/:id/draft`** in `outreach.routes.ts`, with `validateBody(SaveOutreachDraftSchema)`. The route stays thin: it calls `saveOutreachDraft(scope, id, draft)` in a new `services/outreach-draft.service.ts`.
  - **Bad id:** 400 `INVALID_ID`.
  - **The write:** `req.tenant.leads.findOneAndUpdate({ _id, status: { $in: OUTREACH_APPROVABLE_STATUSES } }, { $set: { outreachDraft: { ...draft, savedAt: new Date() } } }, { new: true })`.
  - **No match:** a missing lead or another studio's gives 404 `LEAD_NOT_FOUND`. An existing lead not awaiting approval gives 409 `LEAD_NOT_AWAITING_APPROVAL`.
  - **Response:** 200 `{ success: true, data: { leadId, savedAt } }`.
  - **What it never touches:** `Lead.status`, the campaign and any queue. Nothing is sent (HITL).
- **`GET /analytics/overview`:** new `routes/analytics.routes.ts`, mounted as `router.use('/analytics', requireAuth, requireWriter, analyticsRoutes)`. It calls `services/analytics.service.ts → getAnalyticsOverview(scope)`, which runs three tenant-scoped aggregations:
  1. leads by status, every `LEAD_STATUSES` key filled with 0 (reuse `LeadService.getLeadStats` or the same `$group`);
  2. campaigns: `sent` = `sentAt` exists; `opened` = `metrics.openedAt` exists; `clicked` = `metrics.clickedAt` exists;
  3. leads with a numeric `totalScore`: count and average.
  - The rates are computed in code, not by a model (§3.2.2).
  - Use only aggregation stages the tenant scope allows.
- **Both routes:** `AppError` only, no `res.status(4xx)`.
- **OpenAPI:** a `putOutreachDraft` operation in `operations/outreach.ts`, and a new `operations/analytics.ts` (tag `Analytics`) registered in `index.ts`. Regenerate `openapi.yaml` with the repo's script.
- **The contract test:** a 2xx call for both operations. On the demo dataset, a lead in `NEEDS_APPROVAL` takes the draft.

### 4. Dashboard: the draft

- **The lead type:** carries `outreachDraft` (the dashboard's API types follow the wire schema; see the `apps/dashboard/AGENTS.md` rules for response types).
- **`api/` and a hook:** `saveOutreachDraft(leadId, draft)` and a React Query mutation. On success, update the cached lead (`setQueryData`, or invalidate the lead query) so leaving and coming back shows the saved draft.
- **`useEmailDraft`:**
  - It starts from `lead.outreachDraft` when present, else `defaultEmailDraft()`.
  - A restored body counts as edited: the signer-following default never overwrites it.
- **Autosave:**
  - Save 1 s after the last edit, and only when the fields differ from the last saved or restored value.
  - Never save just because a lead was opened, so the untouched default is never written.
  - Flush a pending save when the email step unmounts.
  - Only for roles that may write (the existing permission helper), and only while the lead awaits approval.
- **Status text** next to the editor: "Saving…", "Draft saved" or "Draft not saved". On an error the next edit retries. Use theme tokens and new i18n keys in all five locales.
- **What stays unchanged:** approve and the test send still send what the editor shows.

### 5. Dashboard: the Analytics page

- **The route:** `ROUTES.analytics = '/analytics'`, `RailPage` gains `analytics`, and `activeRailPage` covers it. A lazy page in `routes/lazyPages.ts`, at `pages/AnalyticsPage.tsx`.
- **The rail entry:** after Market (`InsightsOutlined`, or a similar icon from `@mui/icons-material`). The tooltip shows shortcut `5`, `goAnalytics`, handled in `Layout.tsx` and listed in `utils/shortcuts.ts` and the help overlay.
- **Data:** `useAnalyticsOverviewQuery` (React Query) → `GET /analytics/overview`.
- **The page,** theme tokens only, like the other pages' layout:
  - **heading;**
  - **four tiles:**
    - total leads;
    - open rate (`opened / sent`, with "of N" under it);
    - click rate;
    - average audit score (with "of N scored leads").
  - **Tiles with a zero denominator** show "—" and a short "no emails yet" or "no scored leads yet" line, not 0 % (not a stand-in value).
  - **Wording:** the sent count is described as simulated, with the same wording the outbox uses (REV-221: "Simulated – not delivered"). No text may say emails were delivered.
  - **The funnel:** one row per status in `LEAD_STATUSES` order. Each row has the status label and chip color the rest of the dashboard uses, a bar proportional to the largest count, and the count.
  - **States:** loading, error (the `ApiError` message plus Retry) and empty (no leads yet).
- **i18n:** every string in all five locales; the locale parity test must pass.

### 6. Tests

- **Validation:** the draft schema (valid, empty strings, over-long fields, unknown key), plus its property tests.
- **API routes** (the existing supertest suites' style):
  - **Draft:** 200 (and that status, campaign and queue are untouched); 400 for a bad id and a bad body; 404; 409 for a lead not awaiting approval; a viewer's PUT gives 403 like other writes.
  - **Analytics:** 200 with data; 200 with zeros on an empty studio.
- **The service:** on real MongoDB if the API has such a suite; otherwise unit tests with the scope mocked. Cover counts, rates, the average, and zeros.
- **Tenant isolation:** add both routes to `tenant-isolation.spec.ts`. Another studio's lead gives 404 on the draft, and its leads never count in the overview.
- **The contract test:** both operations.
- **Dashboard:**
  - `useEmailDraft`: restores a saved draft; autosaves after an edit (fake timers); never saves on open; flushes on unmount; no save for a viewer.
  - The Analytics page: renders the tiles and funnel in en and ru; "—" for zero denominators; the error state.
  - Rail and paths: `activeRailPage('/analytics')`, the rail entry and the shortcut.
- **e2e:** a read-only `e2e/analytics.e2e.ts`. Open Analytics from the rail and see the heading, the four tiles and the funnel on the demo data. Find elements by role and text; don't click any write action.

### 7. Docs inside the repo

- **README:** list the two endpoints where the API endpoints are described, and the Analytics page.
- **`apps/dashboard/AGENTS.md`:** the Analytics route and rail entry (shortcut `5`); the draft autosave rule (save only after an edit, never on open, writers only).
- **`apps/api/AGENTS.md`:** one line, if it lists outreach rules: the draft write filters on `OUTREACH_APPROVABLE_STATUSES` and never touches status, campaign or queue.
- **Revamp-docs** (`blueprint.md` §5, `spec.md`) is updated by Opus after the merge, so don't edit it.

## Verification

**Gates,** from the worktree root:
- `npm audit --audit-level=high`;
- `npm run format:check`;
- `npm run build:packages`;
- `npm run typecheck`;
- `npm run lint` (0 errors, 9 warnings);
- `npm test`;
- `npm run build`;
- `npm run test:e2e`. It needs `revamp-redis`; check with `docker ps` and never start or stop it.

The OpenAPI check passes (the generated file is committed and matches).

Opus does the browser check.

**Commit:** `feat(REV-196): save the outreach draft (PUT /outreach/:id/draft) and an Analytics page (GET /analytics/overview)`, with the Sonnet co-author line. Two commits (draft, analytics) are fine too.

## Hard rules for the implementer

- Work only in `../Revamp-dev-rev196` on this branch. Never `git stash`. Never `npm ci` in the main checkout (in the worktree it's fine if `node_modules` is missing). Never read `.env`.
- Never touch `revamp-mongo`, `revamp-stack` or the dev data. Tests use in-memory MongoDB. Don't start or stop containers.
- Use foreground or background Bash only, never Monitor. Kill only the PIDs you started, and no `pkill` by pattern.
- In zsh, quote globs, and a no-match glob aborts the command. Run vitest from the worktree root. Temp files go in `/private/tmp/claude-501/s/294128955918/scratchpad/rev196-impl`.
- No model calls and no mock data in runtime code (§3.2.2).
- Don't push and don't touch Linear or `../Revamp-docs`. Report every deviation from this plan.
