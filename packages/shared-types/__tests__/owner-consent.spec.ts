import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  API_ERROR_CODES,
  CONTACT_RIGHT_SOURCES,
  LOT_WITHDRAW_REASONS,
  OPERATOR_LOCALES,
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

  it('the consent text v1 is a stored draft that has only the English text', () => {
    expect(OWNER_CONSENT_TEXTS.v1.draft).toBe(true);
    expect(OWNER_CONSENT_TEXTS.v1.texts).toBeUndefined();
  });

  it('renderOwnerConsentText puts the confirmed address in and leaves no placeholder', () => {
    const text = renderOwnerConsentText('v1', 'owner@shop.example');
    expect(text).toContain('owner@shop.example');
    expect(text).not.toContain('{email}');
  });

  it('v3 is the current, final version and points to the emailed withdrawal link', () => {
    expect(OWNER_CONSENT_TEXT_VERSION).toBe('v3');
    expect(OWNER_CONSENT_TEXTS.v3.draft).toBe(false);
    expect(OWNER_CONSENT_TEXTS.v3.pendingTicket).toBeUndefined();
    const text = renderOwnerConsentText('v3', 'a@b.test');
    expect(text.split('a@b.test')).toHaveLength(2);
    expect(text).toContain('confirmation email');
    expect(text).toContain('privacy notice');
    expect(text).not.toContain('request page');
  });

  it('v2 stays a stored draft with its own English text', () => {
    expect(OWNER_CONSENT_TEXT_VERSIONS).toContain('v2');
    expect(OWNER_CONSENT_TEXTS.v2.draft).toBe(true);
    expect(OWNER_CONSENT_TEXTS.v2.texts).toBeUndefined();
    const text = renderOwnerConsentText('v2', 'a@b.test');
    expect(text).toContain("withdrawal link in Revamp's confirmation email");
    expect(text).not.toContain('privacy notice');
  });

  it('v3 has one text per operator language, each with the address placeholder once', () => {
    const texts = OWNER_CONSENT_TEXTS.v3.texts;
    expect(texts).toBeDefined();
    expect(Object.keys(texts!).sort()).toEqual([...OPERATOR_LOCALES].sort());
    for (const language of OPERATOR_LOCALES) {
      const template = texts![language];
      expect(template.split('{email}')).toHaveLength(2);
      const rendered = renderOwnerConsentText('v3', 'x@y.test', language);
      expect(rendered).toContain('x@y.test');
      expect(rendered).not.toContain('{email}');
    }
    // the five texts are different from each other
    expect(new Set(OPERATOR_LOCALES.map((l) => texts![l])).size).toBe(OPERATOR_LOCALES.length);
  });

  it('v3 is byte-identical to the text the lawyer and native speakers approved (REV-300)', () => {
    // A wording change is a new version (v4), never an edit of v3: stored consents quote v3 exactly.
    const approved: Record<string, string> = {
      en: '3b5d6360bdd82828653ebea3fa62a5027057e4722a6c438268ca3e6f22ce7d9a',
      pl: 'efa05371a452da3d3c65c66e7694639f10138a02d798bbede154f410798b2f2a',
      lt: '7f62f6136452b6ec41a16d25008f31175c1bc3463544c47c5940cffecd54fd76',
      be: '9522659735132e78f28de9593a5f4a6d2a050b7761c7aa1d1079fd9706ebc131',
      ru: '5e02b0177a9e4dd3da6beac6fb00ef2f2450c22812e6405103c2254623d84a65',
    };
    for (const language of OPERATOR_LOCALES) {
      const hash = createHash('sha256')
        .update(OWNER_CONSENT_TEXTS.v3.texts![language], 'utf8')
        .digest('hex');
      expect(hash, `consent v3 (${language}) changed: add v4 instead`).toBe(approved[language]);
    }
  });

  it('the language defaults to English and v1/v2 ignore it', () => {
    expect(renderOwnerConsentText('v3', 'a@b.test')).toBe(
      renderOwnerConsentText('v3', 'a@b.test', 'en'),
    );
    expect(renderOwnerConsentText('v2', 'a@b.test', 'pl')).toBe(
      renderOwnerConsentText('v2', 'a@b.test', 'en'),
    );
  });

  it('an address that contains a dollar pattern is inserted literally', () => {
    expect(renderOwnerConsentText('v3', 'a$&b@c.test', 'lt')).toContain('a$&b@c.test');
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
