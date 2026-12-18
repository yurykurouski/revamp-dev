import mongoose, { Types } from 'mongoose';
import { Audit, type IAuditDocument } from './models/Audit.model.js';
import { Lead } from './models/Lead.model.js';

// REV-208: an audit is computed once per business and read by every studio that pursues it. A lead keeps the audits
// it ran itself (`leadId`); a lead that took another studio's audit at add time has none of its own.

export type LeadRef = { _id: Types.ObjectId | string; businessId?: Types.ObjectId | string | null };

/**
 * The audit to show or build from for a lead: its own newest audit first (any status, or COMPLETED only with
 * `completedOnly`), else the newest COMPLETED audit of its business. Another studio's retry or failed run is never
 * picked, because only COMPLETED business audits are shared. A lead without a business behaves as before the split.
 */
export async function findAuditForLead(
  lead: LeadRef,
  options: { completedOnly?: boolean } = {},
): Promise<IAuditDocument | null> {
  const own = await Audit.findOne({
    leadId: lead._id,
    ...(options.completedOnly ? { status: 'COMPLETED' } : {}),
  })
    .sort({ createdAt: -1 })
    .exec();
  if (own || !lead.businessId) return own;
  return Audit.findOne({ businessId: lead.businessId, status: 'COMPLETED' })
    .sort({ createdAt: -1 })
    .exec();
}

/** Whether this audit is the lead's own or one of its business: an audit id from a request is checked against it */
export async function auditBelongsToLead(
  auditId: Types.ObjectId | string,
  lead: LeadRef,
): Promise<boolean> {
  const owners: Record<string, unknown>[] = [{ leadId: lead._id }];
  if (lead.businessId) owners.push({ businessId: lead.businessId });
  return (await Audit.exists({ _id: auditId, $or: owners })) !== null;
}

/**
 * The audit to generate an MVP from for a known lead (REV-55, REV-208): the given audit when it is COMPLETED and is the
 * lead's own or one of its business, otherwise the lead's newest COMPLETED audit, else its business's. A failed or
 * unfinished audit has no site content to build from. Shared by the API (after it resolves the lead in the studio's
 * scope) and the workers (REV-68).
 */
export async function findGenerationAuditForLead(
  lead: LeadRef,
  auditId?: string | Types.ObjectId,
): Promise<IAuditDocument | null> {
  if (auditId && mongoose.isValidObjectId(auditId)) {
    const exact = await Audit.findById(auditId).exec();
    if (exact?.status === 'COMPLETED' && (await auditBelongsToLead(auditId, lead))) return exact;
  }
  return findAuditForLead(lead, { completedOnly: true });
}

/** The same for a lead id (the workers' jobs carry ids): the lead's business is read first. A missing lead has no business. */
export async function findGenerationAudit(
  leadId: string,
  auditId?: string,
): Promise<IAuditDocument | null> {
  const lead = await Lead.findById(leadId, { businessId: 1 }).lean().exec();
  return findGenerationAuditForLead({ _id: leadId, businessId: lead?.businessId }, auditId);
}
