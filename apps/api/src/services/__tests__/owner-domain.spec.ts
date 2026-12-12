import { describe, expect, it, vi } from 'vitest';

vi.mock('../lot.service.js', () => ({ requestPlatformAudit: vi.fn() }));
vi.mock('../../queues/connection.js', () => ({ redisConnection: {} }));

const { domainOfUrl } = await import('../owner-check.service.js');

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
