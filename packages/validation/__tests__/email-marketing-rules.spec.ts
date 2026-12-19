import { describe, expect, it } from 'vitest';
import {
  ApproveOutreachSchema,
  COUNTRY_EMAIL_RULES,
  emailMarketingRuleFor,
  evaluateEmailMarketing,
  legalBasisOf,
} from '../src/index';

const none = { ownerConsent: false };
const consent = { ownerConsent: true };

describe('the rule table (REV-298)', () => {
  it('lists only Poland and Lithuania', () => {
    expect(COUNTRY_EMAIL_RULES).toEqual({ PL: 'CONSENT_REQUIRED', LT: 'LEGAL_PERSON_ONLY' });
  });
  it('gives every other or unknown country legitimate interest', () => {
    for (const country of ['DE', 'LV', 'BY', 'GB', undefined, null, '', 'Poland'])
      expect(emailMarketingRuleFor(country)).toBe('LEGITIMATE_INTEREST');
  });
  it('reads the code in any case', () => {
    expect(emailMarketingRuleFor('pl')).toBe('CONSENT_REQUIRED');
  });
});

describe('evaluateEmailMarketing (REV-298)', () => {
  describe('Poland', () => {
    it('refuses without the owner consent, whatever the operator confirms', () => {
      expect(evaluateEmailMarketing({ countryCode: 'PL', ...none })).toEqual({
        rule: 'CONSENT_REQUIRED',
        outcome: 'CONSENT_REQUIRED',
        country: 'PL',
      });
      expect(
        evaluateEmailMarketing({ countryCode: 'PL', ...none, recipientIsLegalPerson: true })
          .outcome,
      ).toBe('CONSENT_REQUIRED');
    });
    it('allows with the owner consent', () => {
      expect(evaluateEmailMarketing({ countryCode: 'PL', ...consent }).outcome).toBe('ALLOWED');
    });
  });

  describe('Lithuania', () => {
    it('asks for the company confirmation without consent', () => {
      expect(evaluateEmailMarketing({ countryCode: 'LT', ...none })).toEqual({
        rule: 'LEGAL_PERSON_ONLY',
        outcome: 'LEGAL_PERSON_CONFIRMATION_REQUIRED',
        country: 'LT',
      });
      expect(
        evaluateEmailMarketing({ countryCode: 'LT', ...none, recipientIsLegalPerson: false })
          .outcome,
      ).toBe('LEGAL_PERSON_CONFIRMATION_REQUIRED');
    });
    it('allows after the confirmation, or with the owner consent', () => {
      expect(
        evaluateEmailMarketing({ countryCode: 'LT', ...none, recipientIsLegalPerson: true })
          .outcome,
      ).toBe('ALLOWED');
      expect(evaluateEmailMarketing({ countryCode: 'LT', ...consent }).outcome).toBe('ALLOWED');
    });
  });

  describe('other and unknown countries', () => {
    it('allows, with or without consent or confirmation', () => {
      for (const countryCode of ['DE', undefined, null]) {
        expect(evaluateEmailMarketing({ countryCode, ...none }).outcome).toBe('ALLOWED');
        expect(evaluateEmailMarketing({ countryCode, ...consent }).outcome).toBe('ALLOWED');
      }
    });
    it('leaves the country out when it is unknown', () => {
      expect(evaluateEmailMarketing({ ...none })).toEqual({
        rule: 'LEGITIMATE_INTEREST',
        outcome: 'ALLOWED',
      });
    });
  });
});

describe('legalBasisOf (REV-298)', () => {
  it('stores the consent request when the owner consented, and no confirmation', () => {
    const decision = evaluateEmailMarketing({ countryCode: 'LT', ...consent });
    expect(
      legalBasisOf(decision, { consentRequestId: 'req-1', recipientIsLegalPerson: true }),
    ).toEqual({ rule: 'LEGAL_PERSON_ONLY', country: 'LT', consentRequestId: 'req-1' });
  });
  it('stores the confirmation only where the rule asked for it', () => {
    const lt = evaluateEmailMarketing({ countryCode: 'LT', ...none, recipientIsLegalPerson: true });
    expect(legalBasisOf(lt, { recipientIsLegalPerson: true })).toEqual({
      rule: 'LEGAL_PERSON_ONLY',
      country: 'LT',
      recipientIsLegalPerson: true,
    });
    const de = evaluateEmailMarketing({ countryCode: 'DE', ...none });
    expect(legalBasisOf(de, { recipientIsLegalPerson: true })).toEqual({
      rule: 'LEGITIMATE_INTEREST',
      country: 'DE',
    });
  });
});

describe('ApproveOutreachSchema and the confirmation (REV-298)', () => {
  const draft = { subject: 'Hi', body: 'Hello' };
  it('accepts it as an optional boolean', () => {
    expect(ApproveOutreachSchema.safeParse(draft).success).toBe(true);
    expect(ApproveOutreachSchema.parse({ ...draft, recipientIsLegalPerson: true })).toMatchObject({
      recipientIsLegalPerson: true,
    });
  });
  it('refuses a value that is not a boolean', () => {
    expect(
      ApproveOutreachSchema.safeParse({ ...draft, recipientIsLegalPerson: 'yes' }).success,
    ).toBe(false);
  });
});
