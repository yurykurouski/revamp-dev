# REV-64: API layering for audit, mvp and outreach

Ticket: [REV-64](https://linear.app/revamp-proect/issue/REV-64/api-layering-move-business-logic-out-of-route-files-into-controllers)
Branch: `ymorpheus/rev-64-api-layering`

## Goal

`audit.routes.ts`, `mvp.routes.ts` and `outreach.routes.ts` only wire middleware to controller functions. Controllers turn HTTP into a service call and the service result into the response; services hold the rules, the queries and the enqueueing. The behavior does not change at all: same status codes, error codes, messages, bodies, headers, call order of the model and queue functions.

`track.routes.ts` already delegates every handler to `trackingService` / `getTrackerScript` (REV-209 era) and stays as it is. `public.routes.ts` is out of scope.

## Pattern to follow

`routes/lead.routes.ts` → `controllers/lead.controller.ts` → `services/lead.service.ts`:

* controller: `export const name = async (req, res, next) => { try { … res.status(…).json(…) } catch (error) { next(error); } }`; reads `req.tenant!`, `req.auth!.organizationId`, `req.params`, `req.body`; owns the response `message` strings and the response shape.
* service: `export class XService { static async … }`; first argument is the `TenantScope`; throws `AppError`; returns plain data. No `Request` / `Response` in a service.

## Files

### New

* `apps/api/src/services/audit.service.ts`: `AuditService`
  * `triggerAudit(scope, leadId): Promise<{ leadId: string; auditId: string; jobId: string; status: 'QUEUED' }>`: the whole body of today's `POST /audits/trigger` handler (lead lookup, `LEAD_NOT_AUDITABLE` check, REV-44 requeue with the atomic filter, `Audit.create`, `enqueueAuditOrFail`).
  * `getAudit(scope, id)`: today's `GET /audits/:id` lookup including the REV-232 reader filter rule (no `{ _id: undefined }`); throws `AUDIT_NOT_FOUND`.
* `apps/api/src/controllers/audit.controller.ts`: `triggerAudit`, `getAudit` (202 / 200 with today's bodies and `message: 'Audit job queued'`).
* `apps/api/src/services/mvp.service.ts`: `MvpService`
  * `listProviders()`: `getLlmProviders(redisConnection, env.NODE_ENV)`.
  * `generate(scope, input: { auditId?, leadId?, forceRegenerate?, provider?, model?, operatorLocale? })`: provider dev-only check (`LLM_PROVIDER_NOT_ALLOWED`), `findGenerationAudit`, `mvpGenerationMode` (blocked → `MVP_GENERATION_NOT_ALLOWED`, regenerate without force → `MVP_ALREADY_GENERATED`), atomic claim to `GENERATING` with `$unset` of `generationError` / `generationFailure`, `addAiGenerationJob` with exactly today's payload. Returns `{ leadId, auditId, jobId, status: 'GENERATING' }`.
  * `findMvp(scope, id)`: by `_id`/`leadId` when an ObjectId, else by `previewSlug`; throws `MVP_NOT_FOUND`.
  * `previewUrl(slug)`: `bySecret.mvpBySlug(slug)` → `fullPreviewUrl`, throws `PREVIEW_NOT_FOUND`.
  * `loadChangeableMvp(scope, id)`: moved as is (INVALID_ID, MVP_NOT_FOUND, MVP_PREVIOUS_GENERATOR, LEAD_NOT_FOUND, MVP_EDIT_NOT_ALLOWED).
  * `runPageChange(scope, id, job, waitMs): Promise<{ result; mvp }>`: today's `runPageChange` minus the `res` writing: timeout (two messages by `running`), failed, `unusable_version`, other not-applied reasons; on success reads the saved MVP and returns it with the result.
  * `changePage(scope, id, { instruction, operatorLocale })`, `updateTokens(scope, id, controls)`, `restoreVersion(scope, id, n)`: `loadChangeableMvp` then `runPageChange` with today's actions and wait times; `restoreVersion` keeps the `MVP_VERSION_NOT_FOUND` check. The `MvpVersionParamsSchema.parse` of `:n` stays in the controller (request parsing; its `ZodError` still answers 400 through the error handler).
* `apps/api/src/controllers/mvp.controller.ts`: `listProviders`, `generateMvp`, `getMvp`, `previewMvp` (sets the same CSP and `X-Frame-Options` headers **before** the lookup, then redirects), `changeMvp`, `updateMvpTokens`, `restoreMvpVersion`. The three page-change controllers share one helper that writes `200 { success, message: applied ? 'Change applied; the published MVP was re-published' : 'Nothing was changed', data: { ...result, mvp } }`.
* `apps/api/src/services/outreach.service.ts`: `OutreachService`
  * `getOutbox(scope, id)`, `listPending(scope)` (returns the leads; controller adds `total`), `approve(scope, organizationId, id, body)`, `reject(scope, id, reason)`, `sendTest(scope, organizationId, id, body)`.
  * `approve` keeps today's exact order: id check → lead → `canApproveOutreach` → contact email → `requireSender` → opt-out / suppression → contact right (`CONTACT_RIGHT_REQUIRED` with `expiredAt`) → `approveOutreachWithCampaign` → `calculateDispatchDelay(0)` → `enqueueEmailOrRevert`. Returns everything the controller needs for today's body (`campaignId`, `leadId`, `jobId`, `delayMs`, `approvedAt`, `subject`, `preheader`).
  * `reject`: atomic `OUTREACH_REJECTABLE_STATUSES` filter, `LEAD_NOT_REJECTABLE` / `LEAD_NOT_FOUND`, then the campaign update.
  * `sendTest`: lead, `requireSender`, `sendTestEmailJob`, the timeout / `SENDER_NOT_CONFIGURED` / `EMAIL_SEND_FAILED` mapping; returns `outcome.result`.
  * The error helpers (`notAwaitingApproval`, `notRejectable`, `leadNotFound`, `invalidId`) and `SENDER_NOT_CONFIGURED_REASON` move here.
* `apps/api/src/controllers/outreach.controller.ts`: `getSender` (calls `readSender`), `getOutbox`, `listPending`, `saveDraft` (calls the existing `saveOutreachDraft`, keeps its id check), `approveOutreach`, `rejectOutreach`, `sendTestEmail`. Response bodies and messages exactly as today (`Email approved by operator and queued for sending`, `Campaign draft rejected`, `` `Test email simulated for ${testEmail}` ``; approve's `approvedBy` echoes `req.body.approvedBy`; reject's `campaignId` is the lead id as today).
* Tests (Vitest, `services/__tests__/`), mocking the models and queues the way `lead.service.spec.ts` does (`scope-passthrough.ts`):
  * `audit.service.spec.ts`: trigger on QUEUED without error (no requeue), on AUDIT_FAILED (requeue with filter and `$unset`), 409 for a lead further along, 409 when the requeue loses the race, 404; getAudit by lead id, by audit id with a reader, platform audit without leadId and businessId → 404, invalid id → 404.
  * `mvp.service.spec.ts`: generation mode: AUDITED → generate (`forceRegenerate: false`, `previousStatus`), NEEDS_APPROVAL with and without `forceRegenerate`, SCHEDULED → blocked, dev-only provider in production → 400, lost claim → 409, no audit → 404, provider/model/operatorLocale passed through; `loadChangeableMvp` errors; `runPageChange` mapping (timeout running / not running, failed, unusable_version, other reason, unchanged, applied); `restoreVersion` unknown version → 404.
  * `outreach.service.spec.ts`: approve: wrong status, no email, opted out, suppressed address, no right with and without `expiredAt`, lost race (`approveOutreachWithCampaign` → null), success payload and the enqueue call; reject: success writes the campaign, rejectable-but-raced → `LEAD_NOT_REJECTABLE`, missing → 404, invalid id → 400; sendTest: timeout, sender gone, failed, sent; getOutbox: no campaign → `OUTBOX_NOT_FOUND`, Map headers flattened.

### Changed

* `routes/audit.routes.ts`, `routes/mvp.routes.ts`, `routes/outreach.routes.ts`: only `Router`, the validation middleware and the controller imports; same paths, same order of registration (it matters: `/sender`, `/pending` before `/:id/...`; `/providers` before `/:id`), same comments per route.
* `apps/api/AGENTS.md` line 51: the audit reader lookup now lives in `services/audit.service.ts`, not `routes/audit.routes.ts`. Add one line under the API rules: route files only wire middleware to controllers; rules and queries go in a service (REV-64).

### Not changed

* `routes/__tests__/api.routes.spec.ts` and every other existing spec: **must pass without any edit**. They mock modules by path (`models/*`, `queues/*`, `services/sender.service.js`, `data/contact-rights.js`, `@revamp/db`), so the services must import exactly those modules (not a new wrapper), otherwise the mocks stop applying. If a spec needs a change, stop and report it as a deviation.
* OpenAPI registry, response schemas, `openapi.yaml`: no route or shape changes.

## Steps

1. `AuditService` + controller + routes; `audit.service.spec.ts`; run `npx vitest run apps/api` from the repo root.
2. `MvpService` + controller + routes; `mvp.service.spec.ts`; same run.
3. `OutreachService` + controller + routes; `outreach.service.spec.ts`; same run.
4. `apps/api/AGENTS.md`.
5. Gates in the worktree: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 warnings as on main), `npm test`, `npm run build`, `npm run test:e2e` (dashboard review flow reads these routes).
6. One commit per step is fine: `refactor(REV-64): …`.

## Checks for the review

* `git diff main -- apps/api/src/routes/__tests__` is empty.
* `grep -nE "scope\.|req\.tenant!\.(leads|mvps|campaigns)|Audit\.|findOneAndUpdate|add[A-Z][a-zA-Z]*Job|enqueue" apps/api/src/routes/{audit,mvp,outreach}.routes.ts` finds nothing.
* `tenant-guard.spec.ts` still passes (services use the scope only).

## After merge (Opus)

* Revamp-docs: `architecture-review.md` (REV-64 item resolved), `backend-expertise.md` §"Честно о границе слоёв" (all route files now go through controllers), `database-expertise.md` `emailcampaigns` row (`outreach.service.ts`); `npm run docs:index`.
