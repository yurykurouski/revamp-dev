import { describe, expect, it } from 'vitest';
import { isBlockedAddress, rateLimitIpKey } from '../src/net-address.js';

describe('isBlockedAddress (REV-254)', () => {
  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '0.0.0.0',
    '0.1.2.3',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '100.127.255.255',
    '224.0.0.1',
    '239.255.255.255',
    '255.255.255.255',
    '240.0.0.1',
    '::',
    '::1',
    'fe80::1',
    'febf::1',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '::ffff:10.0.0.1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '::10.0.0.1',
    '64:ff9b::a00:1',
    '2002:7f00:1::1',
    'not an ip',
    '',
    '1.2.3',
    '1.2.3.256',
    '[::1]',
    // REV-260: strict parsing, a malformed address is never "public"
    '01.2.3.4',
    '1.2.3.4.5',
    '1::2::3',
    '12345::',
    '::ffff:1.2.3',
    '::ffff:1.2.3.256',
    '1:2:3:4:5:6:7:8:9',
    // REV-260: every range the ticket names, and the IPv4-mapped form of each (dotted and hex)
    '::ffff:172.16.0.1',
    '::ffff:ac10:1',
    '::ffff:192.168.1.1',
    '::ffff:c0a8:101',
    '::ffff:169.254.169.254',
    '::ffff:100.64.0.1',
    '::ffff:6440:1',
    '::ffff:0.0.0.0',
    '::ffff:224.0.0.1',
    '::ffff:e000:1',
    '::ffff:a00:1',
    'fe80::1%eth0',
  ])('blocks %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '172.15.255.255',
    '172.32.0.1',
    '100.63.255.255',
    '100.128.0.1',
    '193.0.0.1',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
    '::ffff:8.8.8.8',
    '64:ff9b::808:808',
  ])('allows the public address %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(false);
  });
});

describe('rateLimitIpKey (REV-254)', () => {
  it('keeps an IPv4 address as it is', () => {
    expect(rateLimitIpKey('203.0.113.9')).toBe('203.0.113.9');
  });

  it('folds an IPv4-mapped IPv6 address to the IPv4 address', () => {
    expect(rateLimitIpKey('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(rateLimitIpKey('::FFFF:cb00:7109')).toBe('203.0.113.9');
  });

  it('keys an IPv6 address by its /64, whatever the host part, spelling or case', () => {
    const key = rateLimitIpKey('2001:db8:aaaa:bbbb:1:2:3:4');
    expect(key).toBe('2001:db8:aaaa:bbbb::/64');
    expect(rateLimitIpKey('2001:DB8:AAAA:BBBB:ffff:ffff:ffff:ffff')).toBe(key);
    expect(rateLimitIpKey('2001:db8:aaaa:bbbb::1')).toBe(key);
    expect(rateLimitIpKey('2001:db8:aaaa:bbbc::1')).not.toBe(key);
    expect(rateLimitIpKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
  });

  it('answers a fixed key when there is no usable address', () => {
    expect(rateLimitIpKey(undefined)).toBe('unknown');
    expect(rateLimitIpKey('garbage')).toBe('unknown');
  });
});
