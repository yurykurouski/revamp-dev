import { describe, expect, it, vi } from 'vitest';

vi.mock('../lot.service.js', () => ({ requestPlatformAudit: vi.fn() }));
vi.mock('../../queues/connection.js', () => ({ redisConnection: {} }));

const { domainOfUrl, registrableDomainOf, rateLimitDomainOfUrl } =
  await import('../owner-check.service.js');

describe('domainOfUrl (REV-254)', () => {
  it('returns the canonical public domain', () => {
    expect(domainOfUrl('https://www.Example-Clinic.com/path?q=1')).toBe('example-clinic.com');
    expect(domainOfUrl('http://shop.example.co.uk:8080')).toBe('shop.example.co.uk');
    expect(domainOfUrl('https://münchen-zahnarzt.de')).toBe('xn--mnchen-zahnarzt-zvb.de');
    expect(domainOfUrl('https://clinic.xn--p1ai')).toBe('clinic.xn--p1ai');
  });

  it.each([
    'http://localhost',
    'http://localhost:4000',
    'http://127.0.0.1',
    'http://10.0.0.5/admin',
    'http://[::1]/',
    'http://a',
    'http://router.local',
    'http://db.internal',
    'http://1.2.3',
    'https://user@169.254.169.254/',
    'not a url',
  ])('is undefined for %s', (url) => {
    expect(domainOfUrl(url)).toBeUndefined();
  });
});

describe('registrableDomainOf / rateLimitDomainOfUrl (REV-261)', () => {
  it('gives subdomains and the apex one key', () => {
    expect(registrableDomainOf('a.example.com')).toBe('example.com');
    expect(registrableDomainOf('b.example.com')).toBe('example.com');
    expect(registrableDomainOf('example.com')).toBe('example.com');
    expect(rateLimitDomainOfUrl('https://a.example.com/x')).toBe('example.com');
    expect(rateLimitDomainOfUrl('https://www.example.com')).toBe('example.com');
  });

  it('respects multi-level public suffixes', () => {
    expect(registrableDomainOf('shop.example.co.uk')).toBe('example.co.uk');
    expect(registrableDomainOf('example.co.uk')).not.toBe(registrableDomainOf('other.co.uk'));
    expect(registrableDomainOf('x.y.example.com.au')).toBe('example.com.au');
    expect(registrableDomainOf('clinic.city.kawasaki.jp')).toBe('city.kawasaki.jp');
    expect(registrableDomainOf('a.shop.foo.kawasaki.jp')).toBe('shop.foo.kawasaki.jp');
  });

  it('counts the private section: shared website builders do not share a budget', () => {
    expect(registrableDomainOf('clinic-a.github.io')).toBe('clinic-a.github.io');
    expect(registrableDomainOf('clinic-b.github.io')).toBe('clinic-b.github.io');
    expect(registrableDomainOf('www.clinic-a.wixsite.com')).toBe('clinic-a.wixsite.com');
    expect(registrableDomainOf('clinic-b.wixsite.com')).toBe('clinic-b.wixsite.com');
  });

  it('works on punycode hosts', () => {
    expect(rateLimitDomainOfUrl('https://shop.münchen-zahnarzt.de')).toBe(
      'xn--mnchen-zahnarzt-zvb.de',
    );
    expect(rateLimitDomainOfUrl('https://a.клиника.рф')).toBe('xn--80apagcdp.xn--p1ai');
    expect(rateLimitDomainOfUrl('https://b.клиника.рф')).toBe('xn--80apagcdp.xn--p1ai');
  });

  it('keeps a key for an unknown top level', () => {
    const key = rateLimitDomainOfUrl('https://s1.test');
    expect(key).toBe('s1.test');
  });

  it('falls back to the host when the list gives no registrable domain', () => {
    expect(registrableDomainOf('co.uk')).toBe('co.uk');
  });

  it.each(['not a url', 'http://localhost', 'http://127.0.0.1', 'http://[::1]/', 'http://a'])(
    'is undefined for %s',
    (url) => {
      expect(rateLimitDomainOfUrl(url)).toBeUndefined();
    },
  );
});
