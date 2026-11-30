import { describe, expect, it } from 'vitest';
import { OWNER_REQUEST_STATUSES } from '@revamp/shared-types';
import {
  OWNER_REQUEST_EXPIRABLE,
  OWNER_REQUEST_TRANSITIONS,
  OwnerViewTokenParamsSchema,
  canOwnerRequestTransition,
  ownerRequestStatusesInto,
} from '../src/owner-request';
import { ConfirmOwnerAddressSchema, CreateOwnerCheckSchema, CreateOwnerConfirmationSchema, isOwnerAddressAllowed } from '../src/index';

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

describe('owner request resend edge (REV-255)', () => {
  it('lets a confirmation be sent from AUDITED and again from CONFIRMATION_SENT, and confirmed only from CONFIRMATION_SENT', () => {
    expect(ownerRequestStatusesInto('CONFIRMATION_SENT')).toEqual(['AUDITED', 'CONFIRMATION_SENT']);
    expect(ownerRequestStatusesInto('CONFIRMED')).toEqual(['CONFIRMATION_SENT']);
  });
});

describe('isOwnerAddressAllowed', () => {
  it('allows an address at the business domain or a subdomain, in any letter case and trimmed', () => {
    expect(isOwnerAddressAllowed('info@example.com', 'example.com')).toBe(true);
    expect(isOwnerAddressAllowed('x@sub.example.com', 'example.com')).toBe(true);
    expect(isOwnerAddressAllowed('x@a.b.example.com', 'example.com')).toBe(true);
    expect(isOwnerAddressAllowed(' x@EXAMPLE.COM ', 'example.com')).toBe(true);
    expect(isOwnerAddressAllowed('x@example.com', 'EXAMPLE.com')).toBe(true);
  });

  it('refuses look-alike domains', () => {
    expect(isOwnerAddressAllowed('x@evil-example.com', 'example.com')).toBe(false);
    expect(isOwnerAddressAllowed('x@example.com.evil.net', 'example.com')).toBe(false);
    expect(isOwnerAddressAllowed('x@notexample.com', 'example.com')).toBe(false);
    expect(isOwnerAddressAllowed('x@com', 'example.com')).toBe(false);
    expect(isOwnerAddressAllowed('x@y@example.com', 'example.com')).toBe(false);
  });

  it('allows the address the audit found on the site even at another domain, and only that one', () => {
    expect(isOwnerAddressAllowed('clinic@gmail.com', 'example.com', 'Clinic@Gmail.com')).toBe(true);
    expect(isOwnerAddressAllowed('other@gmail.com', 'example.com', 'clinic@gmail.com')).toBe(false);
    expect(isOwnerAddressAllowed('clinic@gmail.com', 'example.com', undefined)).toBe(false);
  });

  it('refuses an empty address and one without a domain', () => {
    expect(isOwnerAddressAllowed('', 'example.com')).toBe(false);
    expect(isOwnerAddressAllowed('   ', 'example.com', '')).toBe(false);
    expect(isOwnerAddressAllowed('nobody', 'example.com')).toBe(false);
    expect(isOwnerAddressAllowed('x@', 'example.com')).toBe(false);
  });
});

describe('CreateOwnerConfirmationSchema', () => {
  it('trims and lowercases a valid address', () => {
    expect(CreateOwnerConfirmationSchema.parse({ email: '  Info@Example.COM ' })).toEqual({ email: 'info@example.com' });
  });

  it('rejects a bad address, a missing one and one over 254 characters', () => {
    for (const email of ['', 'nope', 'a@', '@b.com', `${'a'.repeat(250)}@b.co`]) {
      expect(CreateOwnerConfirmationSchema.safeParse({ email }).success, email.slice(0, 20)).toBe(false);
    }
    expect(CreateOwnerConfirmationSchema.safeParse({}).success).toBe(false);
  });
});

describe('ConfirmOwnerAddressSchema', () => {
  it('accepts exactly 43 base64url characters', () => {
    expect(ConfirmOwnerAddressSchema.safeParse({ token: 'a'.repeat(43) }).success).toBe(true);
    for (const token of ['a'.repeat(42), 'a'.repeat(44), 'a'.repeat(42) + '+', '']) {
      expect(ConfirmOwnerAddressSchema.safeParse({ token }).success).toBe(false);
    }
    expect(ConfirmOwnerAddressSchema.safeParse({}).success).toBe(false);
  });
});
