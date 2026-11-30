import { describe, expect, it } from 'vitest';
import { OWNER_REQUEST_STATUSES } from '@revamp/shared-types';
import {
  OWNER_REQUEST_EXPIRABLE,
  OWNER_REQUEST_TRANSITIONS,
  OwnerViewTokenParamsSchema,
  canOwnerRequestTransition,
  ownerRequestStatusesInto,
} from '../src/owner-request';
import { CreateOwnerCheckSchema } from '../src/index';

describe('owner request status table', () => {
  it('has an entry for every status, and the terminal ones have no moves (a FAILED one may only expire)', () => {
    expect(Object.keys(OWNER_REQUEST_TRANSITIONS).sort()).toEqual([...OWNER_REQUEST_STATUSES].sort());
    expect(OWNER_REQUEST_TRANSITIONS.FAILED).toEqual(['EXPIRED']);
    for (const status of ['WITHDRAWN', 'EXPIRED'] as const) {
      expect(OWNER_REQUEST_TRANSITIONS[status]).toEqual([]);
    }
  });

  it('lists the expirable statuses as the ones that may move to EXPIRED', () => {
    expect(ownerRequestStatusesInto('EXPIRED')).toEqual(['AUDITING', 'AUDITED', 'CONFIRMATION_SENT', 'CONFIRMED', 'FAILED']);
    expect([...OWNER_REQUEST_EXPIRABLE]).toEqual(ownerRequestStatusesInto('EXPIRED'));
  });

  it('refuses moves outside the table', () => {
    expect(canOwnerRequestTransition('CONSENTED', 'EXPIRED')).toBe(false);
    expect(canOwnerRequestTransition(undefined, 'AUDITED')).toBe(false);
    expect(canOwnerRequestTransition('AUDITING', 'AUDITED')).toBe(true);
    expect(ownerRequestStatusesInto('FAILED')).toEqual(['AUDITING']);
  });
});

describe('CreateOwnerCheckSchema', () => {
  const valid = { url: 'https://example.com', niche: 'dental', city: 'Vilnius', captchaToken: 'x' };

  it('accepts a valid body and trims the city', () => {
    expect(CreateOwnerCheckSchema.parse(valid)).toEqual(valid);
    expect(CreateOwnerCheckSchema.parse({ ...valid, city: '  Vilnius  ' }).city).toBe('Vilnius');
  });

  it('rejects bad input', () => {
    const bad = [
      { url: 'ftp://example.com' },
      { url: `https://example.com/${'a'.repeat(2048)}` },
      { city: '' },
      { city: 'c'.repeat(101) },
      { niche: 'unknown-niche' },
      { captchaToken: '' },
      { captchaToken: 'x'.repeat(2049) },
    ];
    for (const patch of bad) {
      expect(CreateOwnerCheckSchema.safeParse({ ...valid, ...patch }).success, JSON.stringify(patch).slice(0, 60)).toBe(false);
    }
  });

  it('accepts the boundary lengths', () => {
    expect(CreateOwnerCheckSchema.safeParse({ ...valid, city: 'c'.repeat(100), captchaToken: 'x'.repeat(2048) }).success).toBe(true);
  });
});

describe('OwnerViewTokenParamsSchema', () => {
  it('accepts exactly 43 base64url characters', () => {
    expect(OwnerViewTokenParamsSchema.safeParse({ viewToken: 'a'.repeat(43) }).success).toBe(true);
    expect(OwnerViewTokenParamsSchema.safeParse({ viewToken: 'A-_'.repeat(14) + 'a' }).success).toBe(true);
    for (const viewToken of ['a'.repeat(42), 'a'.repeat(44), 'a'.repeat(42) + '+', 'a'.repeat(42) + '/']) {
      expect(OwnerViewTokenParamsSchema.safeParse({ viewToken }).success).toBe(false);
    }
  });
});
