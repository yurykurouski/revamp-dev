import { describe, expect, it } from 'vitest';
import { leadMarketingState } from '../emailMarketing.js';

const at = '2026-12-01T10:00:00.000Z';

describe('leadMarketingState (REV-298)', () => {
  it('blocks a Polish lead without the owner consent, whatever the checkbox says', () => {
    expect(leadMarketingState({ countryCode: 'PL' })).toEqual({
      rule: 'CONSENT_REQUIRED',
      outcome: 'CONSENT_REQUIRED',
      country: 'PL',
      ownerConsent: false,
    });
    expect(leadMarketingState({ countryCode: 'PL' }, true).outcome).toBe('CONSENT_REQUIRED');
  });

  it('allows a Polish or Lithuanian lead whose owner consented', () => {
    expect(leadMarketingState({ countryCode: 'PL', ownerConsentedAt: at })).toMatchObject({
      outcome: 'ALLOWED',
      ownerConsent: true,
    });
    expect(leadMarketingState({ countryCode: 'LT', ownerConsentedAt: at }).outcome).toBe('ALLOWED');
  });

  it('asks for the company confirmation in Lithuania until it is given', () => {
    expect(leadMarketingState({ countryCode: 'LT' }).outcome).toBe(
      'LEGAL_PERSON_CONFIRMATION_REQUIRED',
    );
    expect(leadMarketingState({ countryCode: 'LT' }, true).outcome).toBe('ALLOWED');
  });

  it('allows another country and an unknown one, naming the country only when known', () => {
    expect(leadMarketingState({ countryCode: 'DE' })).toMatchObject({
      rule: 'LEGITIMATE_INTEREST',
      outcome: 'ALLOWED',
      country: 'DE',
    });
    const unknown = leadMarketingState({});
    expect(unknown.outcome).toBe('ALLOWED');
    expect(unknown).not.toHaveProperty('country');
  });
});
