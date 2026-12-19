import { SaveOutreachDraftSchema } from '@revamp/validation';
import type {
  IOutboxView,
  IOutreachDraftSaved,
  LeadStatus,
  Serialized,
} from '@revamp/shared-types';
import { API_BASE_URL, authFetch, readDataOrThrow } from './http.js';

/** An outreach draft with its variables substituted, as the preview shows it (REV-60, REV-72) */
export interface IEmailDraft {
  subject: string;
  preheader?: string;
  body: string;
}

/** What the operator adds to an approval (REV-298) */
export interface IApproveOptions {
  /** The operator confirmed the business is a company, not a sole trader */
  recipientIsLegalPerson?: boolean;
}

/** A test send is simulated (REV-221): the message that would have gone to the operator, nothing was delivered */
export interface ITestEmailResult {
  to: string;
  from: string;
  subject: string;
  simulated: true;
}

export const outreachApi = {
  /**
   * Approves lead outreach and transitions status to SCHEDULED (HITL Approval Gate). The draft is
   * required: the API sends only the text the operator approved (REV-61)
   */
  async approveOutreach(
    leadId: string,
    emailData: IEmailDraft,
    options: IApproveOptions = {},
  ): Promise<{ success: boolean; leadId: string; status: LeadStatus }> {
    const res = await authFetch(`${API_BASE_URL}/outreach/${encodeURIComponent(leadId)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        approvedBy: 'operator',
        ...emailData,
        // REV-298: sent only when the operator ticked it (Lithuania, no owner consent)
        ...(options.recipientIsLegalPerson ? { recipientIsLegalPerson: true } : {}),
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
  async sendTestEmail(
    leadId: string,
    testEmail: string,
    draft: IEmailDraft,
  ): Promise<ITestEmailResult> {
    const res = await authFetch(`${API_BASE_URL}/outreach/${encodeURIComponent(leadId)}/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ testEmail, ...draft }),
    });
    return readDataOrThrow<ITestEmailResult>(res);
  },

  /**
   * Saves the draft as the editor holds it, `{{variables}}` unrendered (REV-196). Only while the lead awaits approval
   * (409 LEAD_NOT_AWAITING_APPROVAL otherwise); nothing is sent and the lead's status is untouched.
   */
  async saveOutreachDraft(
    leadId: string,
    draft: { subject: string; preheader?: string; body: string },
  ): Promise<Serialized<IOutreachDraftSaved>> {
    const body = SaveOutreachDraftSchema.parse(draft);
    const res = await authFetch(`${API_BASE_URL}/outreach/${encodeURIComponent(leadId)}/draft`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return readDataOrThrow<Serialized<IOutreachDraftSaved>>(res);
  },

  /** The simulated email recorded for a lead (REV-221); 404 OUTBOX_NOT_FOUND for one sent before the outbox existed */
  async getOutbox(leadId: string): Promise<IOutboxView> {
    return readDataOrThrow<IOutboxView>(
      await authFetch(`${API_BASE_URL}/outreach/${encodeURIComponent(leadId)}/outbox`, {
        headers: { Accept: 'application/json' },
      }),
    );
  },
};
