import type { EmailMarketingOutcome, EmailMarketingRule } from '@revamp/shared-types';
import { evaluateEmailMarketing } from '@revamp/validation';
import type { ILeadItem } from '../api/client.js';

// REV-298: the country rule for marketing email, as the review shows it. The rule table is `evaluateEmailMarketing`
// (`@revamp/validation`), the same function the API runs at approval; this only reads the lead the dashboard has. The
// country is the stored one: the API also reads a domain's country-code TLD for a lead that has none yet, and its refusal
// is shown if the two differ.

export interface LeadMarketingState {
  rule: EmailMarketingRule;
  outcome: EmailMarketingOutcome;
  /** Absent when the lead's country is not known ("country not checked") */
  country?: string;
  /** The owner consented to be contacted (REV-257): the lead of the studio that holds the right carries `ownerConsentedAt` */
  ownerConsent: boolean;
}

/**
 * What the country's rule says about approving the lead now. `recipientIsLegalPerson` is the operator's checkbox
 * (Lithuania without consent). The API checks again and stays the gate.
 */
export function leadMarketingState(
  lead: Pick<ILeadItem, 'countryCode' | 'ownerConsentedAt'>,
  recipientIsLegalPerson = false,
): LeadMarketingState {
  const ownerConsent = Boolean(lead.ownerConsentedAt);
  const decision = evaluateEmailMarketing({
    countryCode: lead.countryCode,
    ownerConsent,
    recipientIsLegalPerson,
  });
  return { ...decision, ownerConsent };
}
