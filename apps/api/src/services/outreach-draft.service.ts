import { OUTREACH_APPROVABLE_STATUSES } from '@revamp/validation';
import type { SaveOutreachDraftDto } from '@revamp/validation';
import type { IOutreachDraftSaved } from '@revamp/shared-types';
import type { TenantScope } from '../data/tenant-scope.js';
import { AppError } from '../middlewares/errorHandler.js';

/**
 * Saves the operator's outreach draft on the lead (REV-196). The write is filtered on the statuses that can still be
 * approved, so check and write are one atomic step. It writes `outreachDraft` only: never `Lead.status`, the campaign
 * or a queue, so nothing is sent and the approval gate (HITL) is untouched. A lead of another studio is a missing one.
 */
export async function saveOutreachDraft(
  scope: TenantScope,
  leadId: string,
  draft: SaveOutreachDraftDto,
): Promise<IOutreachDraftSaved> {
  const savedAt = new Date();
  const lead = await scope.leads
    .findOneAndUpdate(
      { _id: leadId, status: { $in: OUTREACH_APPROVABLE_STATUSES } },
      { $set: { outreachDraft: { ...draft, savedAt } } },
      { returnDocument: 'after' },
    )
    .exec();

  if (!lead) {
    const existing = await scope.leads.findById(leadId).exec();
    if (!existing) throw new AppError(404, 'LEAD_NOT_FOUND', `Lead ${leadId} not found`);
    throw new AppError(
      409,
      'LEAD_NOT_AWAITING_APPROVAL',
      `A draft can only be saved while the lead awaits approval; this lead is ${existing.status}.`,
    );
  }
  return { leadId: lead._id.toString(), savedAt };
}
