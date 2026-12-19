import {
  evaluateEmailMarketing,
  leadCountryOf,
  type EmailMarketingDecision,
} from '@revamp/validation';
import type { Types } from 'mongoose';
import { ownerConsentOf } from '../data/contact-rights.js';
import type { TenantScope } from '../data/tenant-scope.js';

// REV-298: what the country's marketing-email rule says about one lead of the studio. The rule table is in
// `@revamp/validation`; this reads the two facts it needs (the lead's country and the owner's consent).

interface LeadForMarketing {
  countryCode?: string;
  domain?: string;
  businessId?: Types.ObjectId | string;
}

export async function marketingDecisionFor(
  scope: TenantScope,
  lead: LeadForMarketing,
  recipientIsLegalPerson?: boolean,
): Promise<{ decision: EmailMarketingDecision; consentRequestId?: string }> {
  const consent = await ownerConsentOf(scope, lead.businessId);
  const decision = evaluateEmailMarketing({
    countryCode: leadCountryOf(lead),
    ownerConsent: Boolean(consent),
    recipientIsLegalPerson,
  });
  return { decision, ...(consent ? { consentRequestId: consent.ownerRequestId } : {}) };
}
