import type {
  EmailMarketingOutcome,
  EmailMarketingRule,
  IEmailLegalBasis,
} from '@revamp/shared-types';
import { normalizeCountryCode } from './lead-country.js';

// REV-298: the one place that says which country needs what before a marketing email to a business may be approved.
// Poland (Prawo komunikacji elektronicznej, art. 398): prior consent for every subscriber, companies included.
// Lithuania (Elektroninių ryšių įstatymas, art. 81): consent from natural persons (sole traders included); a legal
// person may be emailed with an easy opt-out. Every other or unknown country: GDPR legitimate interest with an opt-out
// (which every email carries, REV-227). A country's entry is added here and nowhere else.

export const COUNTRY_EMAIL_RULES: Readonly<Record<string, EmailMarketingRule>> = {
  PL: 'CONSENT_REQUIRED',
  LT: 'LEGAL_PERSON_ONLY',
};

export function emailMarketingRuleFor(countryCode: string | null | undefined): EmailMarketingRule {
  const code = normalizeCountryCode(countryCode);
  return (code && COUNTRY_EMAIL_RULES[code]) || 'LEGITIMATE_INTEREST';
}

export interface EmailMarketingInput {
  countryCode?: string | null;
  /** The studio holds a right on the business that the owner's own consent made (REV-257) */
  ownerConsent: boolean;
  /** The operator's confirmation that the business is a company and not a sole trader */
  recipientIsLegalPerson?: boolean;
}

export interface EmailMarketingDecision {
  rule: EmailMarketingRule;
  outcome: EmailMarketingOutcome;
  /** Absent when the lead's country is not known */
  country?: string;
}

/** What the country's rule decides for one lead; the owner's consent satisfies every rule */
export function evaluateEmailMarketing(input: EmailMarketingInput): EmailMarketingDecision {
  const country = normalizeCountryCode(input.countryCode);
  const rule = emailMarketingRuleFor(country);
  const base = { rule, ...(country ? { country } : {}) };
  if (rule === 'LEGITIMATE_INTEREST' || input.ownerConsent) return { ...base, outcome: 'ALLOWED' };
  if (rule === 'CONSENT_REQUIRED') return { ...base, outcome: 'CONSENT_REQUIRED' };
  return {
    ...base,
    outcome:
      input.recipientIsLegalPerson === true ? 'ALLOWED' : 'LEGAL_PERSON_CONFIRMATION_REQUIRED',
  };
}

/**
 * The legal basis stored on an approved campaign. `recipientIsLegalPerson` is kept only when the rule needed it (an
 * unconfirmed or unneeded flag is not a fact about the business); `consentRequestId` only when the owner consented.
 */
export function legalBasisOf(
  decision: EmailMarketingDecision,
  extra: { recipientIsLegalPerson?: boolean; consentRequestId?: string },
): IEmailLegalBasis {
  return {
    rule: decision.rule,
    ...(decision.country ? { country: decision.country } : {}),
    ...(extra.consentRequestId ? { consentRequestId: extra.consentRequestId } : {}),
    ...(!extra.consentRequestId &&
    decision.rule === 'LEGAL_PERSON_ONLY' &&
    extra.recipientIsLegalPerson === true
      ? { recipientIsLegalPerson: true }
      : {}),
  };
}
