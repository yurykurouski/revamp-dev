import { describe, expect, it } from 'vitest';
import {
  countryFromAddress,
  countryFromDomain,
  deriveLeadCountry,
  leadCountryOf,
  leadFieldsFromAudit,
  normalizeCountryCode,
} from '../src/index';

describe('normalizeCountryCode (REV-298)', () => {
  it('keeps a two-letter code in upper case', () => {
    expect(normalizeCountryCode('pl')).toBe('PL');
    expect(normalizeCountryCode(' LT ')).toBe('LT');
  });
  it('reads UK as GB', () => {
    expect(normalizeCountryCode('uk')).toBe('GB');
  });
  it.each(['', 'P', 'POL', 'P1', 'Poland', undefined, null, 5])('refuses %j', (value) => {
    expect(normalizeCountryCode(value)).toBeUndefined();
  });
});

describe('countryFromDomain (REV-298)', () => {
  it.each([
    ['klinika.pl', 'PL'],
    ['www.firma.com.pl', 'PL'],
    ['AUTO.LT', 'LT'],
    ['shop.co.uk', 'GB'],
    ['example.de.', 'DE'],
  ])('%s is %s', (domain, code) => {
    expect(countryFromDomain(domain)).toBe(code);
  });
  it.each([
    'example.com',
    'site.org',
    'x.eu',
    'brand.io',
    'tool.ai',
    'shop.co',
    'tv.me',
    'localhost',
    '',
  ])('%j names no country', (domain) => {
    expect(countryFromDomain(domain)).toBeUndefined();
  });
  it('refuses a missing domain', () => {
    expect(countryFromDomain(undefined)).toBeUndefined();
    expect(countryFromDomain(null)).toBeUndefined();
  });
});

describe('countryFromAddress (REV-298)', () => {
  it.each([
    ['ul. Marszałkowska 1, 00-001 Warszawa, Polska', 'PL'],
    ['Złota 44, 00-120 Warszawa', 'PL'],
    ['Gedimino pr. 9, LT-01103 Vilnius', 'LT'],
    ['Gedimino pr. 9, Vilnius, Lietuva', 'LT'],
    ['Main street 1, Vilnius, Lithuania', 'LT'],
    ['Unter den Linden 1, 10117 Berlin, Deutschland', 'DE'],
    ['1 High Street, London, United Kingdom', 'GB'],
  ])('%s is %s', (address, code) => {
    expect(countryFromAddress(address)).toBe(code);
  });
  it('does not take a bare five-digit code or another country format for a country', () => {
    expect(countryFromAddress('Rue de Rivoli 1, 75001 Paris')).toBeUndefined();
    expect(countryFromAddress('Rua Augusta 1, 1000-001 Lisboa')).toBeUndefined();
    expect(countryFromAddress('Tel 12-345-678, Main street')).toBeUndefined();
  });
  it('does not match a country name inside a longer word', () => {
    expect(countryFromAddress('Polskanowa Street 5')).toBeUndefined();
  });
  it('is ambiguous, so undefined, when two countries appear', () => {
    expect(
      countryFromAddress('00-001 Warszawa, Polska, branch in Vilnius, Lietuva'),
    ).toBeUndefined();
  });
  it('refuses an empty address', () => {
    expect(countryFromAddress('')).toBeUndefined();
    expect(countryFromAddress(undefined)).toBeUndefined();
  });
});

describe('deriveLeadCountry (REV-298)', () => {
  it('takes the discovery result first', () => {
    expect(
      deriveLeadCountry({ discoveryCountry: 'lt', address: '00-001 Warszawa', domain: 'a.pl' }),
    ).toEqual({ countryCode: 'LT', source: 'discovery' });
  });
  it('takes the address second', () => {
    expect(deriveLeadCountry({ address: 'Gedimino 9, LT-01103 Vilnius', domain: 'a.pl' })).toEqual({
      countryCode: 'LT',
      source: 'address',
    });
  });
  it('takes the ccTLD last', () => {
    expect(deriveLeadCountry({ address: 'Main street 1', domain: 'a.pl' })).toEqual({
      countryCode: 'PL',
      source: 'domain',
    });
  });
  it('skips a discovery value that is not a code', () => {
    expect(deriveLeadCountry({ discoveryCountry: 'Poland', domain: 'a.lt' })).toEqual({
      countryCode: 'LT',
      source: 'domain',
    });
  });
  it('answers nothing for a generic TLD and no address', () => {
    expect(deriveLeadCountry({ domain: 'clinic.com' })).toBeUndefined();
    expect(deriveLeadCountry({})).toBeUndefined();
  });
});

describe('leadCountryOf (REV-298)', () => {
  it('prefers the stored country, then the domain', () => {
    expect(leadCountryOf({ countryCode: 'de', domain: 'a.pl' })).toBe('DE');
    expect(leadCountryOf({ domain: 'a.pl' })).toBe('PL');
    expect(leadCountryOf({ domain: 'a.com' })).toBeUndefined();
  });
});

describe('leadFieldsFromAudit and the country (REV-298)', () => {
  it('gives a lead without a country the audit address country', () => {
    const { set } = leadFieldsFromAudit(
      { extractedContacts: { address: 'Gedimino 9, LT-01103 Vilnius' } },
      { domain: 'clinic.com' },
    );
    expect(set['countryCode']).toBe('LT');
  });
  it('falls back to the domain TLD', () => {
    const { set } = leadFieldsFromAudit({ extractedContacts: {} }, { domain: 'klinika.pl' });
    expect(set['countryCode']).toBe('PL');
  });
  it('keeps the country the lead already has (discovery)', () => {
    const { set } = leadFieldsFromAudit(
      { extractedContacts: { address: '00-001 Warszawa' } },
      { domain: 'clinic.com', countryCode: 'LT' },
    );
    expect(set).not.toHaveProperty('countryCode');
  });
  it('sets nothing when no source names a country', () => {
    const { set } = leadFieldsFromAudit({ extractedContacts: {} }, { domain: 'clinic.com' });
    expect(set).not.toHaveProperty('countryCode');
  });
});
