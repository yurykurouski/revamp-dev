import { describe, expect, it } from 'vitest';
import {
  API_ERROR_CODES,
  CONTACT_RIGHT_SOURCES,
  LOT_WITHDRAW_REASONS,
  OWNER_CONSENT_TEXT_V1,
  OWNER_CONSENT_TEXT_VERSION,
  OWNER_CONSENT_TEXT_VERSIONS,
  OWNER_CONSENT_TEXTS,
  PURCHASED_RIGHT_SOURCES,
  renderOwnerConsentText,
} from '../src/index';

describe('owner consent constants (REV-257)', () => {
  it('the consent text v1 names the platform, one studio, the first email and how to withdraw', () => {
    for (const part of [
      'Revamp',
      'one web design studio',
      '{email}',
      'name in its first email',
      'withdraw',
    ]) {
      expect(OWNER_CONSENT_TEXT_V1).toContain(part);
    }
    expect(OWNER_CONSENT_TEXT_V1).toContain('one studio');
  });

  it('the consent text v1 is marked as a draft pending REV-176', () => {
    expect(OWNER_CONSENT_TEXTS.v1.draft).toBe(true);
    expect(OWNER_CONSENT_TEXTS.v1.pendingTicket).toBe('REV-176');
  });

  it('renderOwnerConsentText puts the confirmed address in and leaves no placeholder', () => {
    const text = renderOwnerConsentText('v1', 'owner@shop.example');
    expect(text).toContain('owner@shop.example');
    expect(text).not.toContain('{email}');
  });

  it('v2 is the current version and points to the emailed withdrawal link, not the request page', () => {
    expect(OWNER_CONSENT_TEXT_VERSION).toBe('v2');
    const text = renderOwnerConsentText('v2', 'a@b.test');
    expect(text.split('a@b.test')).toHaveLength(2);
    expect(text).toContain('confirmation email');
    expect(text).not.toContain('request page');
    expect(OWNER_CONSENT_TEXTS.v2.draft).toBe(true);
    expect(OWNER_CONSENT_TEXTS.v2.pendingTicket).toBe('REV-176');
  });

  it('v1 is still a known version and renders as before', () => {
    expect(OWNER_CONSENT_TEXT_VERSIONS).toContain('v1');
    expect(renderOwnerConsentText('v1', 'a@b.test')).toBe(
      OWNER_CONSENT_TEXT_V1.replace('{email}', 'a@b.test'),
    );
    expect(OWNER_CONSENT_TEXT_V1).toContain('withdrawal link on my request page');
  });

  it('PURCHASED_RIGHT_SOURCES are PURCHASE and INBOUND, both in CONTACT_RIGHT_SOURCES', () => {
    expect([...PURCHASED_RIGHT_SOURCES]).toEqual(['PURCHASE', 'INBOUND']);
    for (const s of PURCHASED_RIGHT_SOURCES) expect(CONTACT_RIGHT_SOURCES).toContain(s);
  });

  it('superseded_by_inbound is a lot withdraw reason', () => {
    expect(LOT_WITHDRAW_REASONS).toContain('superseded_by_inbound');
  });

  it('the three consent error codes are API error codes', () => {
    for (const c of [
      'OWNER_CONSENT_NOT_ALLOWED',
      'OWNER_CONSENT_TEXT_OUTDATED',
      'OWNER_CONSENT_UNAVAILABLE',
    ]) {
      expect(API_ERROR_CODES).toContain(c);
    }
  });
});
