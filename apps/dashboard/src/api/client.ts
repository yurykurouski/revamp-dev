/**
 * The dashboard's API layer as one import (REV-246). The transport and error handling live in `http.ts`, the requests
 * in one module per area; this file only re-exports them, so existing imports of `api/client.js` keep working.
 * New code may import from the area module directly.
 */
import { auditApi } from './audit.js';
import { discoveryApi } from './discovery.js';
import { leadsApi } from './leads.js';
import { mvpApi } from './mvp.js';
import { outreachApi } from './outreach.js';

export { ApiError, authFetch, loggedFetch, refreshSessionContext } from './http.js';
export type { IPaged } from './http.js';
export { authApi, invitationApi } from './auth.js';
export { senderApi } from './sender.js';
export { organizationApi } from './team.js';
export { marketApi } from './market.js';
export type { IMaskedLotPage, LotListQuery } from './market.js';
export { adminApi } from './admin.js';
export type { PrivacySubjectBody } from './admin.js';
export { mapServerAudit } from './audit.js';
export type { IAuditDetail, IServerAudit } from './audit.js';
export type { IApproveOptions, IEmailDraft, ITestEmailResult } from './outreach.js';
export type { IMvpPageResult, IMvpProjectDetail } from './mvp.js';
export { LEADS_PAGE_SIZE, fetchAllLeadPages, fetchLeadStats, mapServerLead } from './leads.js';
export type { ILeadItem, IServerLead, LeadListFilters } from './leads.js';

/** The leads, audit, MVP, outreach and discovery requests as the single object callers (and their test spies) have always used; no method uses `this` */
export const apiClient = { ...leadsApi, ...auditApi, ...mvpApi, ...outreachApi, ...discoveryApi };
