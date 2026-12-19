import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const envMock = vi.hoisted(() => ({ JWT_SECRET: 'a'.repeat(40) }));
vi.mock('../../config/env.js', () => ({ env: envMock }));

import { hashTrackingIp, ipHashKey, privacySubjectKey, trackingIpKey } from '../ip-hash.js';

describe('hashTrackingIp (REV-296)', () => {
  beforeEach(() => {
    envMock.JWT_SECRET = 'a'.repeat(40);
  });

  it('gives the same hash for the same IP and 32 hex characters', () => {
    expect(hashTrackingIp('192.168.1.1')).toBe(hashTrackingIp('192.168.1.1'));
    expect(hashTrackingIp('192.168.1.1')).toMatch(/^[a-f0-9]{32}$/);
  });

  it('gives different hashes for different IPs', () => {
    expect(hashTrackingIp('192.168.1.1')).not.toBe(hashTrackingIp('10.0.0.1'));
  });

  it('returns an empty string for an empty IP', () => {
    expect(hashTrackingIp('')).toBe('');
  });

  it('changes with JWT_SECRET', () => {
    const before = hashTrackingIp('203.0.113.7');
    envMock.JWT_SECRET = 'b'.repeat(40);
    expect(hashTrackingIp('203.0.113.7')).not.toBe(before);
  });

  it('is not the old unkeyed hash with the public default salt', () => {
    const old = createHash('sha256')
      .update('203.0.113.7_revamp_telemetry_salt')
      .digest('hex')
      .slice(0, 32);
    expect(hashTrackingIp('203.0.113.7')).not.toBe(old);
  });

  it('uses a key separate from the owner-check key', () => {
    expect(trackingIpKey()).not.toBe(ipHashKey());
  });
});

describe('privacySubjectKey (REV-295)', () => {
  it('is a key of its own, derived from JWT_SECRET and changing with it', () => {
    envMock.JWT_SECRET = 'a'.repeat(40);
    const key = privacySubjectKey();
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(key).not.toBe(ipHashKey());
    expect(key).not.toBe(trackingIpKey());
    envMock.JWT_SECRET = 'b'.repeat(40);
    expect(privacySubjectKey()).not.toBe(key);
  });
});
