import mongoose from 'mongoose';
import { Audit, IAuditDocument, findGenerationAuditForLead } from '../models/Audit.model.js';
import type { ILeadDocument } from '../models/Lead.model.js';
import type { TenantScope } from '../data/tenant-scope.js';

/**
 * The audit to generate an MVP from (REV-55) and the lead it is for. The dashboard sends an audit id or, when it
 * has none, the lead id. A lead collects one audit per retry, so this takes the given audit when it is COMPLETED,
 * otherwise the newest COMPLETED one of the lead.
 *
 * REV-208: a lead id gives the lead's own completed audit, else the completed audit of its business, and the lead
 * returned is always the one asked about: a lead that took another studio's audit is not confused with the lead
 * that ran it. A request that names its lead (`leadId`) always gets that lead; an audit id alone is refused when
 * several leads read the audit.
 *
 * REV-68: the rule itself (the given audit when it is COMPLETED and belongs to the lead or its business, else the
 * lead's newest completed audit) lives in `@revamp/db` and is shared with the workers; this function only resolves
 * the lead in the studio's scope, which `@revamp/db` knows nothing about.
 */
export async function findGenerationAudit(
  scope: TenantScope,
  auditOrLeadId: string,
  leadId?: string,
): Promise<{ audit: IAuditDocument; lead: ILeadDocument } | null> {
  if (!mongoose.isValidObjectId(auditOrLeadId)) return null;

  // The request names its lead: the lead is that one, and the audit is the given one when it is the lead's own or one
  // of its business, else the lead's own or its business's completed audit (REV-208)
  if (leadId) {
    if (!mongoose.isValidObjectId(leadId)) return null;
    const named = await scope.leads.findById(leadId).exec();
    if (!named) return null;
    const audit = await findGenerationAuditForLead(
      named,
      auditOrLeadId !== leadId ? auditOrLeadId : undefined,
    );
    return audit ? { audit, lead: named } : null;
  }

  const asLead = await scope.leads.findById(auditOrLeadId).exec();
  if (asLead) {
    const audit = await findGenerationAuditForLead(asLead);
    return audit ? { audit, lead: asLead } : null;
  }

  const exact = await Audit.findById(auditOrLeadId).exec();
  if (!exact) return null;
  // An audit that more than one lead of the studio reads says nothing about whose lead is meant: the request must name
  // its lead then (the dashboard always does). Audits are shared, so the lead is looked up in the studio only: an
  // audit no lead of the studio reads answers like a missing one (REV-209). A platform audit has no `leadId` (REV-232):
  // `{ _id: undefined }` would be dropped by Mongoose and match every lead, so the `$or` is built without it.
  const readerFilters = [
    ...(exact.leadId ? [{ _id: exact.leadId }] : []),
    ...(exact.businessId ? [{ businessId: exact.businessId }] : []),
  ];
  // An audit that names neither a lead nor a business has no reader: an empty `$or` is invalid, so it answers as missing
  if (readerFilters.length === 0) return null;
  const readers = await scope.leads.find({ $or: readerFilters }).limit(2).exec();
  if (readers.length !== 1) return null;
  const lead = readers[0]!;
  // The lead was found as a reader of this audit, so it belongs to the lead: a completed one is returned as is
  const audit = await findGenerationAuditForLead(lead, exact._id);
  return audit ? { audit, lead } : null;
}
