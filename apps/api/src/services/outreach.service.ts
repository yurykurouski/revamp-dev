import crypto from 'crypto';
import mongoose from 'mongoose';
import { isAddressSuppressed, isBusinessOptedOut } from '@revamp/db';
import {
  OUTREACH_APPROVABLE_STATUSES,
  OUTREACH_REJECTABLE_STATUSES,
  canApproveOutreach,
  legalBasisOf,
  requiresContactRight,
} from '@revamp/validation';
import type { IOutboxView } from '@revamp/shared-types';
import { LeadStatus, draftToHtml } from '@revamp/shared-types';
import { AppError } from '../middlewares/errorHandler.js';
import { approveOutreachWithCampaign } from '../models/EmailCampaign.model.js';
import { calculateDispatchDelay } from '../queues/email.queue.js';
import { enqueueEmailOrRevert } from './email-enqueue.js';
import { sendTestEmailJob } from '../queues/email-test.queue.js';
import { requireSender } from './sender.service.js';
import { queueUnavailable } from './queue-unavailable.js';
import { tenantIdOf, type TenantScope } from '../data/tenant-scope.js';
import { activeContactRight, latestContactRight } from '../data/contact-rights.js';
import { marketingDecisionFor } from './email-marketing.js';

export interface ApproveOutreachInput {
  subject: string;
  preheader?: string;
  body: string;
  approvedBy?: string;
  scheduleTime?: string | Date;
  /** REV-298: the operator confirms the business is a company, not a sole trader (Lithuania, no owner consent) */
  recipientIsLegalPerson?: boolean;
}

export interface TestEmailInput {
  testEmail: string;
  subject: string;
  preheader?: string;
  body: string;
}

export const notAwaitingApproval = (status?: LeadStatus): AppError =>
  new AppError(
    409,
    'LEAD_NOT_AWAITING_APPROVAL',
    `Only a lead awaiting approval can be approved; this lead is ${status ?? 'no longer awaiting approval'}.`,
  );

export const notRejectable = (status?: LeadStatus): AppError =>
  new AppError(
    409,
    'LEAD_NOT_REJECTABLE',
    `A lead can only be rejected before its outreach is approved; this lead is ${status ?? 'no longer rejectable'}.`,
  );

export const leadNotFound = (id: string): AppError =>
  new AppError(404, 'LEAD_NOT_FOUND', `Lead ${id} not found`);

export const invalidId = (): AppError =>
  new AppError(400, 'INVALID_ID', 'A valid 24-character hexadecimal ObjectId is required');

// A worker's failure reason that names the missing sender (REV-221); the API checks first, the sender may be gone by the time the job runs
export const SENDER_NOT_CONFIGURED_REASON = 'SENDER_NOT_CONFIGURED';

export class OutreachService {
  /**
   * The simulated email recorded for the lead (REV-221). Writes nothing: viewing it is not an open or a click, and
   * nothing in it is loaded from the network by the dashboard
   */
  static async getOutbox(scope: TenantScope, id: string): Promise<IOutboxView> {
    if (!mongoose.Types.ObjectId.isValid(id)) throw invalidId();

    const lead = await scope.leads.findById(id).exec();
    if (!lead) throw leadNotFound(id);

    const campaign = await scope.campaigns.findOne({ leadId: lead._id }).lean().exec();
    const outbox = campaign?.outbox;
    if (!campaign || !outbox) {
      throw new AppError(
        404,
        'OUTBOX_NOT_FOUND',
        'No email has been recorded in the outbox for this lead.',
      );
    }

    const rawHeaders = outbox.headers as unknown;
    const headers =
      rawHeaders instanceof Map
        ? Object.fromEntries(rawHeaders)
        : { ...(rawHeaders as Record<string, string> | undefined) };
    return {
      from: outbox.from,
      to: outbox.to,
      subject: outbox.subject,
      headers,
      html: outbox.html,
      text: outbox.text,
      deliveryMode: campaign.deliveryMode ?? 'SIMULATED',
      sentAt: new Date(campaign.sentAt ?? campaign.updatedAt).toISOString(),
    };
  }

  /** Leads whose draft awaits approval */
  static async listPending(scope: TenantScope) {
    return scope.leads
      .find({
        status: { $in: OUTREACH_APPROVABLE_STATUSES },
      })
      .sort({ updatedAt: -1 })
      .limit(50)
      .exec();
  }

  /** HITL Manual Approval Gate */
  static async approve(
    scope: TenantScope,
    organizationId: string,
    id: string,
    body: ApproveOutreachInput,
  ) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      throw invalidId();
    }

    const existing = await scope.leads.findById(id).exec();
    if (!existing) throw leadNotFound(id);

    // Outreach is approved only from the review state (REV-59)
    if (!canApproveOutreach(existing.status)) throw notAwaitingApproval(existing.status);

    // Outreach needs a real recipient; none is invented (REV-45)
    if (!existing.contactEmail) {
      throw new AppError(
        409,
        'NO_CONTACT_EMAIL',
        'This lead has no contact email. Add one before approving outreach.',
      );
    }

    // The studio sends under its own sender (REV-221); without one nothing is written and nothing is queued
    const sender = await requireSender(organizationId);

    // A business or an address that asked not to be contacted is closed to every studio (REV-227). Checked before the
    // right, because an opt-out also ends the right and its reason is the clearer one; the test send goes to the
    // operator and is not gated
    if (
      (await isBusinessOptedOut(existing.businessId)) ||
      (await isAddressSuppressed(existing.contactEmail))
    ) {
      throw new AppError(
        409,
        'BUSINESS_OPTED_OUT',
        'This business or its contact address asked not to be contacted.',
      );
    }

    // Outreach needs the studio's active right to contact this business (REV-226). Checked before the transaction, so
    // nothing is written and no job is queued; a test send goes to the operator and needs none
    if (
      requiresContactRight('SCHEDULED') &&
      !(await activeContactRight(scope, existing.businessId))
    ) {
      const latest = await latestContactRight(scope, existing.businessId);
      const expiredAt = latest ? (latest.endedAt ?? latest.expiresAt) : undefined;
      throw new AppError(
        409,
        'CONTACT_RIGHT_REQUIRED',
        "Your studio's right to contact this business has ended; outreach can no longer be approved.",
        expiredAt ? { expiredAt: expiredAt.toISOString() } : undefined,
      );
    }

    // The country's marketing rule (REV-298), after the right so a lead the studio may no longer contact says that first.
    // Poland needs the owner's consent; Lithuania needs it or the operator's confirmation of a company; a test send
    // goes to the operator and is not gated. Nothing is written when it refuses
    const { decision, consentRequestId } = await marketingDecisionFor(
      scope,
      existing,
      body.recipientIsLegalPerson,
    );
    if (decision.outcome === 'CONSENT_REQUIRED') {
      throw new AppError(
        409,
        'MARKETING_CONSENT_REQUIRED',
        "Poland requires the business owner's prior consent before a marketing email; this lead has none.",
        { country: decision.country },
      );
    }
    if (decision.outcome === 'LEGAL_PERSON_CONFIRMATION_REQUIRED') {
      throw new AppError(
        409,
        'LEGAL_PERSON_CONFIRMATION_REQUIRED',
        'Lithuania allows a marketing email without consent only to a company. Confirm the business is a company, not a sole trader.',
        { country: decision.country },
      );
    }
    const legalBasis = legalBasisOf(decision, {
      recipientIsLegalPerson: body.recipientIsLegalPerson,
      ...(consentRequestId ? { consentRequestId } : {}),
    });

    // 1. Store the draft exactly as the operator approved it; there is no default copy (REV-61). It is sent as
    // escaped HTML with its line breaks, plus the same text as the plain-text part, exactly like the test send (REV-72)
    const trackingToken = crypto.randomUUID().replace(/-/g, '');
    const { subject, preheader, body: draftBody } = body;

    // 2. The lead moves to SCHEDULED and its campaign is written in one transaction, only if the lead is still
    // awaiting approval, so two approvals at once can't both queue an email (REV-59, REV-203)
    const written = await approveOutreachWithCampaign(id, {
      status: 'SCHEDULED',
      senderEmail: sender.address,
      senderName: sender.name,
      recipientEmail: existing.contactEmail,
      subject,
      ...(preheader ? { previewText: preheader } : {}),
      bodyHtml: draftToHtml(draftBody, preheader),
      bodyPlainText: draftBody,
      trackingToken,
      requiresManualReview: false,
      legalBasis,
      approvedBy: body.approvedBy || 'operator',
      approvedAt: new Date(),
      scheduledAt: body.scheduleTime ? new Date(body.scheduleTime) : new Date(),
    });
    if (!written) throw notAwaitingApproval();
    const { lead, campaign } = written;

    // 3. Throttled dispatch delay with randomized jitter (15–45s)
    const delayMs = calculateDispatchDelay(0);

    // 4. Queue the send; a queue that fails or does not answer returns the lead to review with 503 (REV-203)
    const campaignId = campaign._id.toString();
    const { jobId } = await enqueueEmailOrRevert(
      {
        campaignId,
        leadId: lead._id.toString(),
        tenantId: tenantIdOf(scope),
      },
      delayMs,
    );

    return {
      campaignId,
      leadId: lead._id.toString(),
      jobId,
      delayMs,
      approvedAt: campaign?.approvedAt || new Date().toISOString(),
      subject: campaign?.subject || subject,
      preheader: campaign?.previewText || preheader,
    };
  }

  /** Reject a draft, only before outreach is approved */
  static async reject(scope: TenantScope, id: string, reason: string) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      throw invalidId();
    }

    // Reject only before outreach is approved; the status filter makes check and update atomic (REV-59)
    const lead = await scope.leads
      .findOneAndUpdate(
        { _id: id, status: { $in: OUTREACH_REJECTABLE_STATUSES } },
        { $set: { status: 'REJECTED' } },
        { new: true },
      )
      .exec();

    if (!lead) {
      const existing = await scope.leads.findById(id).exec();
      throw existing ? notRejectable(existing.status) : leadNotFound(id);
    }

    await scope.campaigns
      .findOneAndUpdate(
        { leadId: lead._id },
        {
          status: 'REJECTED',
          bounceReason: reason,
        },
      )
      .exec();
  }

  /**
   * Simulate sending the current draft to the operator (REV-60, REV-221). It goes to the operator, not the lead, so it
   * is not HITL-gated, it never changes the lead or its campaign, and nothing is delivered.
   */
  static async sendTest(
    scope: TenantScope,
    organizationId: string,
    id: string,
    body: TestEmailInput,
  ) {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw invalidId();
    }

    const lead = await scope.leads.findById(id).exec();
    if (!lead) throw leadNotFound(id);

    // Say so up front instead of queuing a test that cannot be rendered (REV-221)
    await requireSender(organizationId);

    const { testEmail, subject, preheader, body: draftBody } = body;
    const outcome = await sendTestEmailJob({
      leadId: id,
      tenantId: tenantIdOf(scope),
      to: testEmail,
      subject,
      preheader,
      body: draftBody,
    });

    if (outcome.status === 'unavailable') {
      throw queueUnavailable('The test email could not be queued. Try again in a moment.');
    }

    if (outcome.status === 'timeout') {
      throw new AppError(
        504,
        'EMAIL_TEST_TIMEOUT',
        'The workers did not confirm the test email in time. Check the outbox and that the workers are running.',
      );
    }

    if (outcome.status === 'failed') {
      // The sender may have gone between the check above and the job
      if (outcome.reason.startsWith(SENDER_NOT_CONFIGURED_REASON)) {
        throw new AppError(
          409,
          'SENDER_NOT_CONFIGURED',
          'This studio has no sender yet. The studio owner sets it in Settings.',
        );
      }
      throw new AppError(
        502,
        'EMAIL_SEND_FAILED',
        `The test email was not simulated: ${outcome.reason}`,
      );
    }

    return outcome.result;
  }
}
