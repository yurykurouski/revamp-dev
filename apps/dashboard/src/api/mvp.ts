import { GenerateMvpSchema, UpdateMvpTokensSchema } from '@revamp/validation';
import type {
  ILlmProvidersResponse,
  IMvpControlsUpdate,
  IMvpPageJobResult,
  IMvpProject,
  LeadStatus,
  LlmProviderId,
  Serialized,
} from '@revamp/shared-types';
import { API_BASE_URL, authFetch, operatorLocale, readDataOrThrow } from './http.js';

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

export const mvpApi = {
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
    const res = await authFetch(
      `${API_BASE_URL}/mvp/${encodeURIComponent(mvpId)}/versions/${n}/restore`,
      { method: 'POST' },
    );
    return readDataOrThrow<IMvpPageResult>(res);
  },

  /** By lead id, MVP id or slug; null while no MVP was generated for the lead */
  async getMvp(idOrLeadId: string): Promise<IMvpProjectDetail | null> {
    const res = await authFetch(`${API_BASE_URL}/mvp/${encodeURIComponent(idOrLeadId)}`);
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
    options: {
      forceRegenerate?: boolean;
      /** Redesign a complex site instead of building its standards offer (REV-124) */
      forceRedesign?: boolean;
      provider?: LlmProviderId;
      model?: string;
      leadId?: string;
    } = {},
  ): Promise<{ success: boolean; status: LeadStatus }> {
    // Validated before the request, so an invalid provider/model never reaches the API
    const payload = GenerateMvpSchema.parse({
      auditId,
      // Names the lead, so an audit another studio's lead ran is built for this one (REV-208)
      leadId: options.leadId,
      forceRegenerate: options.forceRegenerate ?? false,
      ...(options.forceRedesign ? { forceRedesign: true } : {}),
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

  /** LLM providers/models for MVP generation and which the workers can run right now (REV-32) */
  async getLlmProviders(): Promise<ILlmProvidersResponse> {
    const res = await authFetch(`${API_BASE_URL}/mvp/providers`, {
      headers: { Accept: 'application/json' },
    });
    return readDataOrThrow<ILlmProvidersResponse>(res);
  },
};
