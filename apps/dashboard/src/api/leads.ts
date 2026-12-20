import { QuickAddLeadInput, QuickAddLeadSchema, TriggerAuditSchema } from '@revamp/validation';
import { EMAIL_GUESSED_TAG } from '@revamp/shared-types';
import type {
  ILead,
  ILeadOffer,
  ILeadOutreachError,
  ILeadStats,
  IOutreachDraft,
  IContactRightView,
  IMvpCompletenessSummary,
  IMvpRenderFailure,
  LeadStatus,
  NicheType,
  Serialized,
  SiteComplexityClass,
} from '@revamp/shared-types';
import type { ComplexityFilter } from '../utils/siteComplexity.js';
import { API_BASE_URL, authFetch, operatorLocale, readDataOrThrow } from './http.js';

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
  /** What the lead is offered: a redesign MVP or, for a complex site, the SEO and web-standards offer (REV-124) */
  offer?: Serialized<ILeadOffer>;
  /** The studio's newest right on the lead's business; null when it has none (REV-228) */
  contactRight?: IContactRightView | null;
  /** Why outreach was returned to review at send time (REV-226) */
  outreachError?: Serialized<ILeadOutreachError>;
  /** The draft the operator saved while the lead awaited approval (REV-196) */
  outreachDraft?: Serialized<IOutreachDraft>;
  /** REV-257: the owner asked to be contacted; set only on the lead of the studio that holds the right */
  ownerConsentedAt?: string;
  ownerConsentEmail?: string;
  /** REV-298: ISO 3166-1 alpha-2; decides the country's marketing-email rule at approval */
  countryCode?: string;
  /** REV-301: where approval sends; absent when the lead has no address */
  contactEmail?: string;
  ownerName?: string;
  /** REV-301: `contactEmail` is an `info@<domain>` guess the audit replaces (`EMAIL_GUESSED_TAG`) */
  emailGuessed?: boolean;
  createdAt: string;
}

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
    offer: l.offer,
    contactRight: l.contactRight,
    outreachError: l.outreachError,
    outreachDraft: l.outreachDraft,
    ownerConsentedAt: l.ownerConsentedAt,
    ownerConsentEmail: l.ownerConsentEmail,
    countryCode: l.countryCode,
    contactEmail: l.contactEmail,
    ownerName: l.ownerName,
    emailGuessed: l.tags.includes(EMAIL_GUESSED_TAG),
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
export async function fetchAllLeadPages(
  filters?: LeadListFilters,
): Promise<{ leads: ILeadItem[]; total: number }> {
  const leads: ILeadItem[] = [];
  let total = 0;

  for (let page = 1; page <= MAX_LEAD_PAGES; page++) {
    const params = new URLSearchParams({ page: String(page), limit: String(LEADS_PAGE_SIZE) });
    if (filters?.status && filters.status !== 'ALL') params.append('status', filters.status);
    if (filters?.niche && filters.niche !== 'ALL') params.append('niche', filters.niche);
    if (filters?.complexity && filters.complexity !== 'ALL')
      params.append('complexity', filters.complexity);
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
  const res = await authFetch(`${API_BASE_URL}/leads/stats`, {
    headers: { Accept: 'application/json' },
  });
  return readDataOrThrow<ILeadStats>(res);
}

export const leadsApi = {
  /** Every lead matching the status, niche, complexity and text filters */
  async getLeads(filters?: LeadListFilters): Promise<{ leads: ILeadItem[]; total: number }> {
    return fetchAllLeadPages(filters);
  },

  /** Pipeline-wide counts by status (REV-43) */
  async getLeadStats(): Promise<ILeadStats> {
    return fetchLeadStats();
  },

  /** Adds a new website for automated audit and MVP generation */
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

  /** Rejects the outreach draft; the lead goes to REJECTED */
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
};
