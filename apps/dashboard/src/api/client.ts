import { logClientError } from '../utils/logger.js';
import {
  QuickAddLeadInput,
  QuickAddLeadSchema,
  ImportDiscoverySchema,
  StartDiscoveryInput,
  StartDiscoverySchema,
  GenerateMvpSchema,
  TriggerAuditSchema,
  UpdateMvpTokensSchema,
} from '@revamp/validation';
import {
  ApiErrorCode,
  IApiError,
  IAuthContext,
  IAuthSession,
  ICreatedInvitation,
  IInvitationPreview,
  IOrganizationMembers,
  IOutboxView,
  ISenderView,
  ISimulationParams,
  ISimulationReport,
  IStudioSender,
  OrganizationRole,
  IAudit,
  IMeasurementError,
  IStandardsChecks,
  ICriticalFlaw,
  IInterest,
  IInterestDemand,
  ILead,
  ILot,
  IMaskedLot,
  IPlatformScan,
  IReleaseSchedule,
  IReservationView,
  IReserveLotResponse,
  LotBandCode,
  LotStatus,
  ReservationStatus,
  ScanStatus,
  IMvpProject,
  IMvpRenderFailure,
  Serialized,
  IDiscoveryImportResult,
  IDiscoveryJobStatus,
  ILlmProvidersResponse,
  LlmProviderId,
  IMvpCompletenessSummary,
  IContactRightView,
  ILeadOutreachError,
  IMvpControlsUpdate,
  IMvpPageJobResult,
  IReverseGeocodeResult,
  ILeadStats,
  LeadStatus,
  NicheType,
  SiteComplexityClass,
} from '@revamp/shared-types';
import { ComplexityFilter } from '../utils/siteComplexity.js';
import { getAuthToken, useAuthStore } from '../store/useAuthStore.js';
import { useLanguageStore } from '../store/useLanguageStore.js';

export interface ILeadItem {
  id: string;
  businessName: string;
  domain: string;
  originalUrl: string;
  niche: NicheType;
  city?: string;
  phone?: string;
  totalScore?: number;
  status: LeadStatus;
  auditId?: string;
  previewUrl?: string;
  comparisonBannerUrl?: string;
  /** When the current MVP was deployed; cache-busts the preview after a regeneration (REV-31) */
  mvpGeneratedAt?: string;
  /** Why the last MVP generation failed, if it did (REV-31) */
  generationError?: string;
  /** The code and reason when the model gave no page (REV-132, REV-140) */
  generationFailure?: Serialized<IMvpRenderFailure>;
  /** Why the last audit failed for good, if it did (REV-44) */
  auditError?: string;
  /** How much of the original site's key data the MVP kept (REV-36) */
  completeness?: IMvpCompletenessSummary;
  /** Complexity class from the latest audit (REV-38) */
  siteComplexity?: SiteComplexityClass;
  /** The studio's newest right on the lead's business; null when it has none (REV-228) */
  contactRight?: IContactRightView | null;
  /** Why outreach was returned to review at send time (REV-226) */
  outreachError?: Serialized<ILeadOutreachError>;
  createdAt: string;
}

// Initial realistic dataset including the real Listonosz target from REV-7 -> REV-13
const getApiBaseUrl = (): string => {
  if (typeof window !== 'undefined' && (window as unknown as { __REVAMP_API_URL__?: string }).__REVAMP_API_URL__) {
    return (window as unknown as { __REVAMP_API_URL__?: string }).__REVAMP_API_URL__!;
  }
  try {
    if (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_URL) {
      return import.meta.env.VITE_API_URL;
    }
  } catch {
    // import.meta is unavailable outside Vite; use the local API
  }
  return 'http://localhost:4000/api/v1';
};

const API_BASE_URL = getApiBaseUrl();

/** The request's path without origin or query string: a search text or filter must never reach a log (REV-212) */
function logPath(input: string): string {
  try {
    return new URL(input, typeof window !== 'undefined' ? window.location.origin : 'http://localhost').pathname;
  } catch {
    return '';
  }
}

/**
 * `fetch` that records failures the operator cannot see (REV-212): a thrown network error and a 5xx answer go to
 * `logClientError` with method, path (no query), status and error code, never the token or a body. 4xx answers are
 * expected (validation, 404, 409, ...) and are not logged. The response is returned untouched; its error code is read
 * from a clone without making the caller wait. Every request goes through this or `authFetch`, never a bare `fetch`.
 */
export async function loggedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch (error) {
    logClientError('network', error instanceof Error ? error.message : 'Network error', { method, path: logPath(input) }, error);
    throw error;
  }
  if (res.status >= 500) {
    const context = { method, path: logPath(input), status: res.status };
    const log = (code?: string) => logClientError('request', `${method} ${context.path} answered ${res.status}`, { ...context, code });
    try {
      void res
        .clone()
        .json()
        .then(
          (body: { error?: { code?: unknown } } | null) => log(typeof body?.error?.code === 'string' ? body.error.code : undefined),
          () => log(),
        );
    } catch {
      log();
    }
  }
  return res;
}

/**
 * `fetch` that sends the session token (REV-206). A 401 to a signed-in request means the token expired or is no
 * longer valid, so it signs out and the route guard shows the sign-in page. Signed out, the request goes unchanged.
 */
export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const token = getAuthToken();
  if (!token) return loggedFetch(input, init);
  const res = await loggedFetch(input, {
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) useAuthStore.getState().signOut();
  // 403 means the role changed since the session was stored (REV-207): take the current one, so the dashboard stops offering it
  if (res.status === 403) void refreshSessionContext();
  return res;
}

let refreshingToken: string | null = null;

/**
 * Asks the server who the user is now and updates the session; one at a time per token, and a failure changes
 * nothing. An answer for a session that was replaced meanwhile (an invitation switched the studio) is dropped, so it
 * never lands on the new session's token.
 */
export async function refreshSessionContext(): Promise<void> {
  const token = getAuthToken();
  if (!token || refreshingToken === token) return;
  refreshingToken = token;
  try {
    const context = await authApi.me();
    if (getAuthToken() === token) useAuthStore.getState().updateSession(context);
  } catch {
    // A 401 already signed out; anything else leaves the stored session as it is
  } finally {
    if (refreshingToken === token) refreshingToken = null;
  }
}

/** The dashboard's language when the request is made: the model writes its design changes in it (REV-162) */
const operatorLocale = () => useLanguageStore.getState().language;

/**
 * A lead as `GET /leads` returns it: the serialized document plus the MVP completeness summary the
 * list adds for the card (REV-36, REV-67)
 */
export type IServerLead = Serialized<ILead> & { completeness?: IMvpCompletenessSummary };

/** Maps a lead from the API; a lead without an id is a malformed response, never given a made-up one (REV-67) */
export const mapServerLead = (l: IServerLead): ILeadItem => {
  if (!l._id) throw new Error('Malformed server response: lead without an id');

  return {
    id: l._id,
    businessName: l.businessName,
    domain: l.domain,
    originalUrl: l.originalUrl,
    niche: l.niche,
    city: l.city,
    phone: l.contactPhone,
    totalScore: l.totalScore,
    status: l.status,
    previewUrl: l.previewUrl,
    comparisonBannerUrl: l.comparisonBannerUrl,
    mvpGeneratedAt: l.mvpGeneratedAt,
    generationError: l.generationError,
    generationFailure: l.generationFailure,
    auditError: l.auditError,
    completeness: l.completeness,
    siteComplexity: l.siteComplexity,
    contactRight: l.contactRight,
    outreachError: l.outreachError,
    createdAt: l.createdAt,
  };
};

export interface LeadListFilters {
  search?: string;
  status?: string;
  niche?: string;
  complexity?: ComplexityFilter;
}

/** Largest page the API serves (`GetLeadsQuerySchema.limit`) */
export const LEADS_PAGE_SIZE = 100;
/** Stops a runaway loop if the total keeps growing while paging */
const MAX_LEAD_PAGES = 50;

/**
 * Loads every lead matching the filters by walking the API's pages; the Kanban and the table both
 * need the full set, not the API's default first page of 20 (REV-43)
 */
export async function fetchAllLeadPages(filters?: LeadListFilters): Promise<{ leads: ILeadItem[]; total: number }> {
  const leads: ILeadItem[] = [];
  let total = 0;

  for (let page = 1; page <= MAX_LEAD_PAGES; page++) {
    const params = new URLSearchParams({ page: String(page), limit: String(LEADS_PAGE_SIZE) });
    if (filters?.status && filters.status !== 'ALL') params.append('status', filters.status);
    if (filters?.niche && filters.niche !== 'ALL') params.append('niche', filters.niche);
    if (filters?.complexity && filters.complexity !== 'ALL') params.append('complexity', filters.complexity);
    const search = filters?.search?.trim();
    if (search) params.append('search', search);

    const res = await authFetch(`${API_BASE_URL}/leads?${params.toString()}`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`Failed to load leads (HTTP ${res.status})`);
    const body = (await res.json()) as {
      success?: boolean;
      data?: IServerLead[];
      pagination?: { total?: number; totalPages?: number };
    };
    if (!body.success || !Array.isArray(body.data)) throw new Error('Unexpected leads response');

    leads.push(...body.data.map(mapServerLead));
    total = body.pagination?.total ?? leads.length;
    const totalPages = body.pagination?.totalPages ?? 1;
    if (page >= totalPages || body.data.length === 0) break;
  }

  return { leads, total };
}

/** Pipeline-wide counts by status, independent of the list filters (REV-43); feeds the rail's Needs-you badge (REV-76) */
export async function fetchLeadStats(): Promise<ILeadStats> {
  const res = await authFetch(`${API_BASE_URL}/leads/stats`, { headers: { Accept: 'application/json' } });
  return readDataOrThrow<ILeadStats>(res);
}

export const apiClient = {
  /**
   * Fetches every lead matching the status, niche, complexity and text filters, plus the pipeline KPIs
   */
  async getLeads(filters?: LeadListFilters): Promise<{ leads: ILeadItem[]; total: number }> {
    return fetchAllLeadPages(filters);
  },

  /** Pipeline-wide counts by status (REV-43) */
  async getLeadStats(): Promise<ILeadStats> {
    return fetchLeadStats();
  },

  /**
   * Adds a new website for automated audit & MVP generation
   */
  async createLead(input: QuickAddLeadInput): Promise<ILeadItem> {
    const validated = QuickAddLeadSchema.parse(input);

    let targetUrl = validated.url;
    if (!/^https?:\/\//i.test(targetUrl)) {
      targetUrl = `https://${targetUrl}`;
    }

    const domain = new URL(targetUrl).hostname.replace(/^www\./, '');
    const capitalizedDomain = domain.split('.')[0] ?? 'Website';
    const businessName =
      validated.businessName ||
      capitalizedDomain.charAt(0).toUpperCase() + capitalizedDomain.slice(1);

    const res = await authFetch(`${API_BASE_URL}/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        businessName,
        originalUrl: targetUrl,
        // Without an email the audit takes the one published on the site; none is invented (REV-45)
        ...(validated.contactEmail ? { contactEmail: validated.contactEmail } : {}),
        niche: validated.niche || 'other',
        operatorLocale: operatorLocale(),
      }),
    });
    const data = await readDataOrThrow<{ id?: string; auditId?: string }>(res);
    const createdId = data.id;
    if (!createdId) throw new Error('Malformed server response');

    return {
      id: createdId,
      businessName,
      domain,
      originalUrl: targetUrl,
      niche: validated.niche || 'other',
      status: 'QUEUED',
      auditId: data.auditId,
      createdAt: new Date().toISOString(),
    };
  },

  /**
   * Fetches audit diagnostics and critique details for Side-by-Side Inspector
   */
  async getAudit(auditId: string): Promise<IAuditDetail> {
    const res = await authFetch(`${API_BASE_URL}/audits/${encodeURIComponent(auditId)}`);
    return mapServerAudit(await readDataOrThrow<IServerAudit>(res), auditId);
  },

  /**
   * Approves lead outreach and transitions status to SCHEDULED (HITL Approval Gate). The draft is
   * required: the API sends only the text the operator approved (REV-61)
   */
  async approveOutreach(
    leadId: string,
    emailData: IEmailDraft,
  ): Promise<{ success: boolean; leadId: string; status: LeadStatus }> {
    const res = await authFetch(`${API_BASE_URL}/outreach/${encodeURIComponent(leadId)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        approvedBy: 'operator',
        ...emailData,
      }),
    });
    await readDataOrThrow<unknown>(res);
    return { success: true, leadId, status: 'SCHEDULED' };
  },

  /**
   * Simulates sending the current draft to the operator's own address (REV-60, REV-221). Resolves once the workers
   * rendered it from the studio sender; nothing is delivered. A studio without a sender rejects with
   * SENDER_NOT_CONFIGURED.
   */
  async sendTestEmail(leadId: string, testEmail: string, draft: IEmailDraft): Promise<ITestEmailResult> {
    const res = await authFetch(`${API_BASE_URL}/outreach/${encodeURIComponent(leadId)}/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ testEmail, ...draft }),
    });
    return readDataOrThrow<ITestEmailResult>(res);
  },

  /** The simulated email recorded for a lead (REV-221); 404 OUTBOX_NOT_FOUND for one sent before the outbox existed */
  async getOutbox(leadId: string): Promise<IOutboxView> {
    return readDataOrThrow<IOutboxView>(
      await authFetch(`${API_BASE_URL}/outreach/${encodeURIComponent(leadId)}/outbox`, { headers: { Accept: 'application/json' } }),
    );
  },

  /**
   * Rejects outreach draft and transitions status to REJECTED
   */
  async rejectLead(
    leadId: string,
    reason: string,
  ): Promise<{ success: boolean; leadId: string; status: LeadStatus }> {
    const res = await authFetch(`${API_BASE_URL}/outreach/${encodeURIComponent(leadId)}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
    await readDataOrThrow<unknown>(res);
    return { success: true, leadId, status: 'REJECTED' };
  },

  /**
   * Publishes the operator's colors and fonts over a model-designed page (REV-139, REV-140); `null` drops a group.
   * Checked before the request, so a low-contrast set never reaches the API. Answers once the page is re-published.
   */
  async updateMvpTokens(mvpId: string, body: IMvpControlsUpdate): Promise<IMvpPageResult> {
    const payload = UpdateMvpTokensSchema.parse(body);
    const res = await authFetch(`${API_BASE_URL}/mvp/${encodeURIComponent(mvpId)}/tokens`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return readDataOrThrow<IMvpPageResult>(res);
  },

  /**
   * Asks the model for a change to the page in the operator's own words (REV-85, REV-139). Answers once the page is
   * re-published as a new version, or with why nothing was.
   */
  async editMvp(mvpId: string, instruction: string): Promise<IMvpPageResult> {
    const res = await authFetch(`${API_BASE_URL}/mvp/${encodeURIComponent(mvpId)}/edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction, operatorLocale: operatorLocale() }),
    });
    return readDataOrThrow<IMvpPageResult>(res);
  },

  /** Publishes version `n` of the page again, with the current colors and fonts, as a new version (REV-139) */
  async restoreMvpVersion(mvpId: string, n: number): Promise<IMvpPageResult> {
    const res = await authFetch(`${API_BASE_URL}/mvp/${encodeURIComponent(mvpId)}/versions/${n}/restore`, { method: 'POST' });
    return readDataOrThrow<IMvpPageResult>(res);
  },

  /**
   * Fetches MVP project details by leadId, mvpId, or slug
   */
  async getMvp(idOrLeadId: string): Promise<IMvpProjectDetail | null> {
    const res = await authFetch(`${API_BASE_URL}/mvp/${encodeURIComponent(idOrLeadId)}`);
    // No MVP generated yet for this lead
    if (res.status === 404) return null;
    return readDataOrThrow<IMvpProjectDetail>(res);
  },

  /**
   * Triggers MVP generation for an audited lead, or regenerates an existing MVP with
   * `forceRegenerate` (REV-31). Server rejections (e.g. 409 once outreach is scheduled) and an
   * unreachable backend are thrown.
   */
  async generateMvp(
    auditId: string,
    options: { forceRegenerate?: boolean; provider?: LlmProviderId; model?: string; leadId?: string } = {},
  ): Promise<{ success: boolean; status: LeadStatus }> {
    // Validated before the request, so an invalid provider/model never reaches the API
    const payload = GenerateMvpSchema.parse({
      auditId,
      // Names the lead, so an audit another studio's lead ran is built for this one (REV-208)
      leadId: options.leadId,
      forceRegenerate: options.forceRegenerate ?? false,
      provider: options.provider,
      model: options.model,
      operatorLocale: operatorLocale(),
    });
    const res = await authFetch(`${API_BASE_URL}/mvp/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    await readDataOrThrow<unknown>(res);
    return { success: true, status: 'GENERATING' };
  },

  /**
   * Re-queues the audit of a lead whose audit failed (REV-44). The lead goes back to QUEUED;
   * server rejections and an unreachable backend are thrown.
   */
  async retryAudit(leadId: string): Promise<{ success: boolean; status: LeadStatus }> {
    const payload = TriggerAuditSchema.parse({ leadId });
    const res = await authFetch(`${API_BASE_URL}/audits/trigger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    await readDataOrThrow<unknown>(res);
    return { success: true, status: 'QUEUED' };
  },

  /**
   * LLM providers/models for MVP generation and which the workers can run right now (REV-32)
   */
  async getLlmProviders(): Promise<ILlmProvidersResponse> {
    const res = await authFetch(`${API_BASE_URL}/mvp/providers`, { headers: { Accept: 'application/json' } });
    return readDataOrThrow<ILlmProvidersResponse>(res);
  },

  /**
   * Queues a maps-provider search that imports local businesses as leads (REV-26/27)
   */
  async startDiscovery(input: StartDiscoveryInput): Promise<{ jobId: string }> {
    const validated = StartDiscoverySchema.parse(input);
    const res = await authFetch(`${API_BASE_URL}/discovery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validated),
    });
    const data = await readDataOrThrow<{ jobId: string }>(res);
    return { jobId: data.jobId };
  },

  /**
   * Polls a discovery job for its state and import summary
   */
  async getDiscoveryStatus(jobId: string): Promise<IDiscoveryJobStatus> {
    const res = await authFetch(`${API_BASE_URL}/discovery/${encodeURIComponent(jobId)}`, {
      headers: { Accept: 'application/json' },
    });
    return readDataOrThrow<IDiscoveryJobStatus>(res);
  },

  /**
   * Imports the operator's selection from a finished discovery job as leads (REV-29)
   */
  async importDiscoveryCandidates(jobId: string, externalIds: string[]): Promise<IDiscoveryImportResult> {
    const res = await authFetch(`${API_BASE_URL}/discovery/${encodeURIComponent(jobId)}/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ImportDiscoverySchema.parse({ externalIds, operatorLocale: operatorLocale() })),
    });
    return readDataOrThrow<IDiscoveryImportResult>(res);
  },

  /**
   * Resolves browser coordinates to a "City, Country" name in the given language (REV-28)
   */
  async reverseGeocode(lat: number, lng: number, lang?: string): Promise<IReverseGeocodeResult> {
    const params = new URLSearchParams({ lat: String(lat), lng: String(lng) });
    if (lang) params.set('lang', lang);
    const res = await authFetch(`${API_BASE_URL}/discovery/reverse-geocode?${params.toString()}`, {
      headers: { Accept: 'application/json' },
    });
    return readDataOrThrow<IReverseGeocodeResult>(res);
  },
};

/** Returns the `data` of a JSON API response, turning non-2xx responses into an Error with the server's message */
/** The draft as the operator sees it in the preview, with its variables substituted */
/** An outreach draft with its variables substituted, as the preview shows it (REV-60, REV-72) */
export interface IEmailDraft {
  subject: string;
  preheader?: string;
  body: string;
}

/** A test send is simulated (REV-221): the message that would have gone to the operator, nothing was delivered */
export interface ITestEmailResult {
  to: string;
  from: string;
  subject: string;
  simulated: true;
}

/** An error response from the API, with its `error.code` for callers that branch on it (REV-63) */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: ApiErrorCode,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Register and login need no token, so they use `loggedFetch` rather than `authFetch`: a 401 here is a wrong password, not an expired session */
export const authApi = {
  async register(body: {
    email: string;
    password: string;
    organizationName?: string;
    name?: string;
    /** Joins the invited organization instead of creating one (REV-207) */
    invitationToken?: string;
  }): Promise<IAuthSession> {
    const res = await loggedFetch(`${API_BASE_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return readDataOrThrow<IAuthSession>(res);
  },

  /** The user, organization and role as they are now (REV-207) */
  async me(): Promise<IAuthContext> {
    const res = await authFetch(`${API_BASE_URL}/auth/me`, { headers: { Accept: 'application/json' } });
    return readDataOrThrow<IAuthContext>(res);
  },

  async login(body: { email: string; password: string }): Promise<IAuthSession> {
    const res = await loggedFetch(`${API_BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return readDataOrThrow<IAuthSession>(res);
  },
};

/** The studio sender (REV-221): every role reads it, only the owner saves it */
export const senderApi = {
  async get(): Promise<ISenderView> {
    return readDataOrThrow<ISenderView>(await authFetch(`${API_BASE_URL}/outreach/sender`, { headers: { Accept: 'application/json' } }));
  },

  async save(body: IStudioSender): Promise<ISenderView> {
    const res = await authFetch(`${API_BASE_URL}/organization/sender`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return readDataOrThrow<ISenderView>(res);
  },
};

/** Members and invitations (REV-207); owners only, the API answers 403 FORBIDDEN to other roles */
export const organizationApi = {
  async getMembers(): Promise<IOrganizationMembers> {
    return readDataOrThrow<IOrganizationMembers>(await authFetch(`${API_BASE_URL}/organization/members`, { headers: { Accept: 'application/json' } }));
  },

  /** The token comes back once, here; the link to send is built from it */
  async createInvitation(body: { email: string; role: OrganizationRole }): Promise<ICreatedInvitation> {
    const res = await authFetch(`${API_BASE_URL}/organization/invitations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return readDataOrThrow<ICreatedInvitation>(res);
  },

  async revokeInvitation(id: string): Promise<void> {
    await readOkOrThrow(await authFetch(`${API_BASE_URL}/organization/invitations/${encodeURIComponent(id)}`, { method: 'DELETE' }));
  },

  async changeMemberRole(userId: string, role: OrganizationRole): Promise<void> {
    const res = await authFetch(`${API_BASE_URL}/organization/members/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    });
    await readOkOrThrow(res);
  },

  async removeMember(userId: string): Promise<void> {
    await readOkOrThrow(await authFetch(`${API_BASE_URL}/organization/members/${encodeURIComponent(userId)}`, { method: 'DELETE' }));
  },
};

export const invitationApi = {
  /** Public: the token in the link is the secret, so the join page needs no session */
  async preview(token: string): Promise<IInvitationPreview> {
    const res = await loggedFetch(`${API_BASE_URL}/invitations/${encodeURIComponent(token)}`, { headers: { Accept: 'application/json' } });
    return readDataOrThrow<IInvitationPreview>(res);
  },

  /** The invitee has an account: its password proves it, and the invitation is accepted (REV-207); public like the preview */
  async join(token: string, password: string): Promise<IAuthSession> {
    const res = await loggedFetch(`${API_BASE_URL}/invitations/${encodeURIComponent(token)}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    return readDataOrThrow<IAuthSession>(res);
  },

  /** A signed-in user joins the invited organization; returns the session for it */
  async accept(token: string): Promise<IAuthSession> {
    const res = await authFetch(`${API_BASE_URL}/invitations/${encodeURIComponent(token)}/accept`, { method: 'POST' });
    return readDataOrThrow<IAuthSession>(res);
  },
};

/** A page of a list answered with `pagination` (the admin lists) */
export interface IPaged<T> {
  items: T[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

/** The listed lots as `GET /lots` answers (REV-233): masked, one page */
export interface IMaskedLotPage {
  items: Serialized<IMaskedLot>[];
  total: number;
  page: number;
  limit: number;
}

export interface LotListQuery {
  niche?: NicheType;
  city?: string;
  band?: LotBandCode;
  page: number;
  limit: number;
}

/** A query string from the values that are set; empty text and undefined are left out */
const queryString = (params: Record<string, string | number | undefined>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    const text = String(value).trim();
    if (text) search.set(key, text);
  }
  const text = search.toString();
  return text ? `?${text}` : '';
};

const jsonInit = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

/** A record without its id is a malformed response, never given a made-up one (REV-67) */
function requireIds<T>(rows: T[], key: keyof T & string, what: string): T[] {
  if (!Array.isArray(rows) || rows.some((row) => !row || !(row as Record<string, unknown>)[key])) {
    throw new Error(`Malformed server response: ${what} without an id`);
  }
  return rows;
}

async function readPaged<T>(res: Response, key: keyof T & string, what: string): Promise<IPaged<T>> {
  let body: { error?: Partial<IApiError>; data?: T[]; pagination?: IPaged<T>['pagination'] } | null = null;
  try {
    body = await res.json();
  } catch {
    // Non-JSON body; fall through to the status-based message
  }
  if (!res.ok) {
    const error = body?.error;
    throw new ApiError(error?.message || `Server error (${res.status})`, res.status, error?.code, error?.details);
  }
  if (!body || !Array.isArray(body.data) || !body.pagination) throw new Error('Malformed server response');
  return { items: requireIds(body.data, key, what), pagination: body.pagination };
}

/** The market (REV-238): masked listings, buying, reservations and the studio's interests. Every call needs a session */
export const marketApi = {
  async listLots(query: LotListQuery): Promise<IMaskedLotPage> {
    const res = await authFetch(
      `${API_BASE_URL}/lots${queryString({ niche: query.niche, city: query.city, band: query.band, page: query.page, limit: query.limit })}`,
      { headers: { Accept: 'application/json' } },
    );
    const page = await readDataOrThrow<IMaskedLotPage>(res);
    requireIds(page.items, 'id', 'lot');
    return page;
  },

  async releases(): Promise<IReleaseSchedule> {
    return readDataOrThrow<IReleaseSchedule>(await authFetch(`${API_BASE_URL}/lots/releases`, { headers: { Accept: 'application/json' } }));
  },

  /** Reserves the lot and creates the payment; the client secret comes back once */
  async reserve(lotId: string): Promise<IReserveLotResponse> {
    return readDataOrThrow<IReserveLotResponse>(await authFetch(`${API_BASE_URL}/lots/${encodeURIComponent(lotId)}/reserve`, jsonInit('POST')));
  },

  async reservation(id: string): Promise<Serialized<IReservationView>> {
    const view = await readDataOrThrow<Serialized<IReservationView>>(
      await authFetch(`${API_BASE_URL}/reservations/${encodeURIComponent(id)}`, { headers: { Accept: 'application/json' } }),
    );
    requireIds([view], 'id', 'reservation');
    // The secret is useful only while the payment is open; the poll cache must not hold it longer
    if (view.status === 'PENDING') return view;
    const rest = { ...view };
    delete rest.clientSecret;
    return rest;
  },

  /** The API answers only the new status, not the reservation */
  async cancelReservation(id: string): Promise<{ status: ReservationStatus }> {
    return readDataOrThrow<{ status: ReservationStatus }>(await authFetch(`${API_BASE_URL}/reservations/${encodeURIComponent(id)}/cancel`, jsonInit('POST')));
  },

  async interests(): Promise<Serialized<IInterest>[]> {
    const rows = await readDataOrThrow<Serialized<IInterest>[]>(await authFetch(`${API_BASE_URL}/interests`, { headers: { Accept: 'application/json' } }));
    return requireIds(rows, 'id', 'interest');
  },

  async addInterest(body: { niche: NicheType; city: string }): Promise<Serialized<IInterest>> {
    const row = await readDataOrThrow<Serialized<IInterest>>(await authFetch(`${API_BASE_URL}/interests`, jsonInit('POST', body)));
    requireIds([row], 'id', 'interest');
    return row;
  },

  async deleteInterest(id: string): Promise<void> {
    await readOkOrThrow(await authFetch(`${API_BASE_URL}/interests/${encodeURIComponent(id)}`, { method: 'DELETE' }));
  },
};

/** The platform admin's calls (REV-238); the API answers 403 FORBIDDEN to anyone else */
export const adminApi = {
  async demand(query: { niche?: NicheType; minStudios?: number }): Promise<Serialized<IInterestDemand>[]> {
    return readDataOrThrow<Serialized<IInterestDemand>[]>(
      await authFetch(`${API_BASE_URL}/admin/demand${queryString({ niche: query.niche, minStudios: query.minStudios })}`, { headers: { Accept: 'application/json' } }),
    );
  },

  async scans(query: { status?: ScanStatus; page: number; limit: number }): Promise<IPaged<Serialized<IPlatformScan>>> {
    const res = await authFetch(`${API_BASE_URL}/admin/scans${queryString({ status: query.status, page: query.page, limit: query.limit })}`, {
      headers: { Accept: 'application/json' },
    });
    return readPaged<Serialized<IPlatformScan>>(res, '_id', 'scan');
  },

  async startScan(body: { niche: NicheType; city: string }): Promise<Serialized<IPlatformScan>> {
    return readDataOrThrow<Serialized<IPlatformScan>>(await authFetch(`${API_BASE_URL}/admin/scans`, jsonInit('POST', body)));
  },

  async lots(query: { status?: LotStatus; page: number; limit: number }): Promise<IPaged<Serialized<ILot>>> {
    const res = await authFetch(`${API_BASE_URL}/admin/lots${queryString({ status: query.status, page: query.page, limit: query.limit })}`, {
      headers: { Accept: 'application/json' },
    });
    return readPaged<Serialized<ILot>>(res, '_id', 'lot');
  },

  /** An empty body opens the lot at the next release slot */
  async openLot(id: string): Promise<Serialized<ILot>> {
    return readDataOrThrow<Serialized<ILot>>(await authFetch(`${API_BASE_URL}/admin/lots/${encodeURIComponent(id)}/open`, jsonInit('POST', {})));
  },

  async withdrawLot(id: string): Promise<Serialized<ILot>> {
    return readDataOrThrow<Serialized<ILot>>(await authFetch(`${API_BASE_URL}/admin/lots/${encodeURIComponent(id)}/withdraw`, jsonInit('POST')));
  },

  /** REV-239: a synthetic, seeded market simulation; the same numbers always give the same report */
  async simulate(body: ISimulationParams): Promise<ISimulationReport> {
    return readDataOrThrow<ISimulationReport>(await authFetch(`${API_BASE_URL}/admin/simulations`, jsonInit('POST', body)));
  },
};

/** For calls that answer `{ success: true }` and no data */
async function readOkOrThrow(res: Response): Promise<void> {
  if (res.ok) return;
  let error: Partial<IApiError> | undefined;
  try {
    error = ((await res.json()) as { error?: Partial<IApiError> }).error;
  } catch {
    // Non-JSON body; fall through to the status-based message
  }
  throw new ApiError(error?.message || `Server error (${res.status})`, res.status, error?.code, error?.details);
}

async function readDataOrThrow<T>(res: Response): Promise<T> {
  let body: { error?: Partial<IApiError>; data?: T } | null = null;
  try {
    body = await res.json();
  } catch {
    // Non-JSON body; fall through to the status-based message
  }
  if (!res.ok) {
    const error = body?.error;
    throw new ApiError(error?.message || `Server error (${res.status})`, res.status, error?.code, error?.details);
  }
  if (body?.data === undefined) {
    throw new Error('Malformed server response');
  }
  return body.data;
}

/**
 * An MVP project as `GET /mvp/:id` returns it (REV-67). Only the lead and the preview URL are certain;
 * the rest is optional so a record written by an older version still renders.
 */
export type IMvpProjectDetail = Pick<Serialized<IMvpProject>, 'leadId' | 'fullPreviewUrl'> &
  Partial<Serialized<IMvpProject>> & {
    /** Copy of `_id` the API's JSON transform adds */
    id?: string;
  };

/** What a change, colors and fonts, or a restore returns (REV-139): the worker's answer and the MVP as saved after it */
export type IMvpPageResult = IMvpPageJobResult & { mvp: IMvpProjectDetail };

/**
 * An audit as the inspector shows it. Values the audit did not measure stay undefined, so the UI
 * shows them as missing instead of a made-up number (REV-45).
 */
export interface IAuditDetail {
  id: string;
  /** Absent when the audit was run by the platform, not by a lead (REV-232) */
  leadId?: string;
  desktopScreenshotUrl?: string;
  mobileScreenshotUrl?: string;
  /** Full-page captures of the original site; absent for audits made before REV-21 */
  desktopFullScreenshotUrl?: string;
  mobileFullScreenshotUrl?: string;
  lcpSeconds?: number;
  /** Cumulative layout shift as measured; undefined when not measured (REV-119) */
  cls?: number;
  a11yScore?: number;
  a11yViolationsCount?: number;
  visualHierarchyRating?: number;
  mobileFriendlinessRating?: number;
  criticalFlaws: ICriticalFlaw[];
  quickWins: string[];
  colorPalette: {
    primary?: string;
    secondary?: string;
    accent?: string;
  };
  /** Services the crawler found on the original site; undefined when it did not extract them (REV-81) */
  originalServiceCount?: number;
  /** Measurements the audit could not take; their values are undefined and the total is partial (REV-100) */
  measurementErrors: Serialized<IMeasurementError>[];
  /** The design critique is the worker's template, not the Vision model's; its ratings are undefined (REV-101) */
  designCritiqueFallback: boolean;
  /** The original site's standards and SEO checks; undefined when they were not measured (REV-118) */
  standardsChecks?: IStandardsChecks;
  /** Their score as the audit stored it */
  standardsScore?: number;
}

/**
 * An audit as `GET /audits/:id` returns it (REV-67). A queued or failed audit has not filled in its
 * sections yet, so everything is optional.
 */
export type IServerAudit = Partial<Serialized<IAudit>>;

/** Maps an audit from the API, keeping unmeasured values undefined */
export const mapServerAudit = (a: IServerAudit, auditId: string): IAuditDetail => {
  const measurementErrors = a.measurementErrors ?? [];
  // A templated critique carries made-up ratings; only its flaws and quick wins are shown (REV-101)
  const designCritiqueFallback = measurementErrors.some((failure) => failure.measurement === 'design');
  return {
    id: a._id || auditId,
    leadId: a.leadId,
    desktopScreenshotUrl: a.screenshotUrls?.desktopOriginal || undefined,
    mobileScreenshotUrl: a.screenshotUrls?.mobileOriginal || undefined,
    desktopFullScreenshotUrl: a.screenshotUrls?.desktopFull || undefined,
    mobileFullScreenshotUrl: a.screenshotUrls?.mobileFull || undefined,
    // webVitals.lcp is in milliseconds
    lcpSeconds: a.webVitals?.lcp != null ? a.webVitals.lcp / 1000 : undefined,
    cls: a.webVitals?.cls ?? undefined,
    a11yScore: a.scores?.accessibility ?? undefined,
    a11yViolationsCount: a.a11ySummary?.violationsCount ?? undefined,
    visualHierarchyRating: designCritiqueFallback ? undefined : (a.designCritique?.visualHierarchyRating ?? undefined),
    mobileFriendlinessRating: designCritiqueFallback ? undefined : (a.designCritique?.mobileFriendlinessRating ?? undefined),
    criticalFlaws: a.designCritique?.criticalFlaws ?? [],
    quickWins: a.designCritique?.quickWins ?? [],
    colorPalette: {
      primary: a.extractedBrandTokens?.primaryColor || undefined,
      secondary: a.extractedBrandTokens?.secondaryColor || undefined,
      accent: a.extractedBrandTokens?.accentColor || undefined,
    },
    originalServiceCount: a.extractedServices?.length ?? a.extractedContent?.serviceItems?.length ?? undefined,
    measurementErrors,
    designCritiqueFallback,
    standardsChecks: a.standardsChecks ?? undefined,
    standardsScore: a.scores?.standards ?? undefined,
  };
};
