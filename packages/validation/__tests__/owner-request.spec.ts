import { describe, expect, it } from 'vitest';
import { OWNER_PREVIEW_STATUSES, OWNER_REQUEST_STATUSES } from '@revamp/shared-types';
import {
  OWNER_PREVIEW_TRANSITIONS,
  OWNER_REQUEST_EXPIRABLE,
  OWNER_REQUEST_TRANSITIONS,
  OwnerViewTokenParamsSchema,
  canOwnerPreviewTransition,
  canOwnerRequestTransition,
  OWNER_PREVIEW_PENDING,
  ownerPreviewStatusesInto,
  ownerRequestStatusesInto,
} from '../src/owner-request';
import {
  OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES,
  OWNER_PREVIEW_REQUEST_STATUSES,
  OWNER_WITHDRAWABLE,
  OwnerWithdrawalTokenSchema,
  ConfirmOwnerAddressSchema,
  CreateOwnerCheckSchema,
  OWNER_CONSENTABLE,
  OwnerConsentSchema,
  OwnerCheckQuerySchema,
  CreateOwnerConfirmationSchema,
  FREE_MAIL_DOMAINS,
  isOwnerAddressAllowed,
} from '../src/index';

describe('owner request status table', () => {
  it('has an entry for every status, and the terminal ones have no moves (a FAILED one may only expire)', () => {
    expect(Object.keys(OWNER_REQUEST_TRANSITIONS).sort()).toEqual(
      [...OWNER_REQUEST_STATUSES].sort(),
    );
    expect(OWNER_REQUEST_TRANSITIONS.FAILED).toEqual(['EXPIRED']);
    for (const status of ['WITHDRAWN', 'EXPIRED'] as const) {
      expect(OWNER_REQUEST_TRANSITIONS[status]).toEqual([]);
    }
  });

  it('lists the expirable statuses as the ones that may move to EXPIRED', () => {
    expect(ownerRequestStatusesInto('EXPIRED')).toEqual([
      'AUDITING',
      'AUDITED',
      'CONFIRMATION_SENT',
      'CONFIRMED',
      'FAILED',
    ]);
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
      expect(
        CreateOwnerCheckSchema.safeParse({ ...valid, ...patch }).success,
        JSON.stringify(patch).slice(0, 60),
      ).toBe(false);
    }
  });

  it('accepts the boundary lengths', () => {
    expect(
      CreateOwnerCheckSchema.safeParse({
        ...valid,
        city: 'c'.repeat(100),
        captchaToken: 'x'.repeat(2048),
      }).success,
    ).toBe(true);
  });
});

describe('OwnerViewTokenParamsSchema', () => {
  it('accepts exactly 43 base64url characters', () => {
    expect(OwnerViewTokenParamsSchema.safeParse({ viewToken: 'a'.repeat(43) }).success).toBe(true);
    expect(
      OwnerViewTokenParamsSchema.safeParse({ viewToken: 'A-_'.repeat(14) + 'a' }).success,
    ).toBe(true);
    for (const viewToken of [
      'a'.repeat(42),
      'a'.repeat(44),
      'a'.repeat(42) + '+',
      'a'.repeat(42) + '/',
    ]) {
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

describe('isOwnerAddressAllowed: IDN and free-mail domains (REV-255 review)', () => {
  it('compares in the punycode form, for the address and the business domain', () => {
    expect(isOwnerAddressAllowed('info@xn--e1afmkfd.xn--p1ai', 'xn--e1afmkfd.xn--p1ai')).toBe(true);
    expect(isOwnerAddressAllowed('info@пример.рф', 'xn--e1afmkfd.xn--p1ai')).toBe(true);
    expect(isOwnerAddressAllowed('info@xn--e1afmkfd.xn--p1ai', 'пример.рф')).toBe(true);
    expect(isOwnerAddressAllowed('info@sub.пример.рф', 'xn--e1afmkfd.xn--p1ai')).toBe(true);
    expect(isOwnerAddressAllowed('info@evil-пример.рф', 'xn--e1afmkfd.xn--p1ai')).toBe(false);
  });

  it('lists the free-mail providers', () => {
    for (const d of ['gmail.com', 'mail.ru', 'tut.by', 'wp.pl', 'protonmail.com', 'inbox.lv'])
      expect(FREE_MAIL_DOMAINS).toContain(d);
  });

  it('for a free-mail business domain allows only the exact site email', () => {
    expect(isOwnerAddressAllowed('anyone@gmail.com', 'gmail.com')).toBe(false);
    expect(isOwnerAddressAllowed('x@mail.gmail.com', 'gmail.com')).toBe(false);
    expect(isOwnerAddressAllowed('anyone@gmail.com', 'gmail.com', 'shop@gmail.com')).toBe(false);
    expect(isOwnerAddressAllowed('Shop@Gmail.com', 'gmail.com', 'shop@gmail.com')).toBe(true);
    expect(isOwnerAddressAllowed('x@yandex.ru', 'www.yandex.ru')).toBe(false);
  });
});

describe('CreateOwnerConfirmationSchema', () => {
  it('accepts IDN addresses and outputs the punycode form', () => {
    expect(CreateOwnerConfirmationSchema.parse({ email: 'info@xn--e1afmkfd.xn--p1ai' })).toEqual({
      email: 'info@xn--e1afmkfd.xn--p1ai',
    });
    expect(CreateOwnerConfirmationSchema.parse({ email: ' Info@Пример.РФ ' })).toEqual({
      email: 'info@xn--e1afmkfd.xn--p1ai',
    });
  });

  it('rejects quoted local parts, double @, a bare domain, an IP, a trailing dot and bad dots', () => {
    for (const email of [
      '"a b"@example.com',
      'a@@b.com',
      'a@b',
      'a@1.2.3.4',
      'a@b.com.',
      '.a@b.com',
      'a.@b.com',
      'a..b@b.com',
      `${'a'.repeat(65)}@b.com`,
      'a@b.localhost',
      'a@[1.2.3.4]',
      'a b@b.com',
      'a@b.com/x',
    ]) {
      expect(CreateOwnerConfirmationSchema.safeParse({ email }).success, email).toBe(false);
    }
    expect(
      CreateOwnerConfirmationSchema.safeParse({ email: `${'a'.repeat(64)}@b.com` }).success,
    ).toBe(true);
  });

  it('trims and lowercases a valid address', () => {
    expect(CreateOwnerConfirmationSchema.parse({ email: '  Info@Example.COM ' })).toEqual({
      email: 'info@example.com',
    });
  });

  it('rejects a bad address, a missing one and one over 254 characters', () => {
    for (const email of ['', 'nope', 'a@', '@b.com', `${'a'.repeat(250)}@b.co`]) {
      expect(CreateOwnerConfirmationSchema.safeParse({ email }).success, email.slice(0, 20)).toBe(
        false,
      );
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

describe('OWNER_PREVIEW_TRANSITIONS (REV-256)', () => {
  it('lists an entry for every preview status', () => {
    expect(Object.keys(OWNER_PREVIEW_TRANSITIONS).sort()).toEqual(
      [...OWNER_PREVIEW_STATUSES].sort(),
    );
  });
  it('allows the generation path and the retry', () => {
    expect(canOwnerPreviewTransition('QUEUED', 'GENERATING')).toBe(true);
    expect(canOwnerPreviewTransition('QUEUED', 'READY')).toBe(true); // reuse
    expect(canOwnerPreviewTransition('QUEUED', 'WAITING')).toBe(true); // cap
    expect(canOwnerPreviewTransition('WAITING', 'GENERATING')).toBe(true);
    expect(canOwnerPreviewTransition('GENERATING', 'READY')).toBe(true);
    expect(canOwnerPreviewTransition('FAILED', 'QUEUED')).toBe(true); // retry
  });
  it('never leaves READY except to DELETED, and DELETED is final', () => {
    expect([...OWNER_PREVIEW_PENDING]).toEqual(['QUEUED', 'WAITING']);
    expect(ownerPreviewStatusesInto('DELETED').sort()).toEqual([
      'FAILED',
      'GENERATING',
      'QUEUED',
      'READY',
      'WAITING',
    ]);
    expect(OWNER_PREVIEW_TRANSITIONS.READY).toEqual(['DELETED']);
    expect(OWNER_PREVIEW_TRANSITIONS.DELETED).toEqual([]);
    expect(canOwnerPreviewTransition('READY', 'QUEUED')).toBe(false);
  });
  it('lets a stalled run start again', () => {
    expect(canOwnerPreviewTransition('GENERATING', 'GENERATING')).toBe(true);
  });
  it('rejects unknown statuses', () => {
    expect(canOwnerPreviewTransition(undefined, 'QUEUED')).toBe(false);
    expect(canOwnerPreviewTransition('NOPE', 'QUEUED')).toBe(false);
  });
});

describe('OwnerConsentSchema (REV-257, REV-176)', () => {
  it('accepts { accepted: true, textVersion } for every known version (v3 is current: REV-176)', () => {
    for (const textVersion of ['v1', 'v2', 'v3']) {
      expect(OwnerConsentSchema.safeParse({ accepted: true, textVersion }).success).toBe(true);
    }
  });

  it('the language is optional and must be an operator language', () => {
    for (const language of ['en', 'pl', 'lt', 'be', 'ru']) {
      const parsed = OwnerConsentSchema.safeParse({ accepted: true, textVersion: 'v3', language });
      expect(parsed.success).toBe(true);
    }
    expect(
      OwnerConsentSchema.safeParse({ accepted: true, textVersion: 'v3', language: 'de' }).success,
    ).toBe(false);
    expect(
      OwnerConsentSchema.safeParse({ accepted: true, textVersion: 'v3', language: 'PL' }).success,
    ).toBe(false);
    expect(
      OwnerConsentSchema.safeParse({ accepted: true, textVersion: 'v3', language: 5 }).success,
    ).toBe(false);
  });

  it('refuses accepted false, a missing version, an unknown version and extra keys', () => {
    expect(OwnerConsentSchema.safeParse({ accepted: false, textVersion: 'v1' }).success).toBe(
      false,
    );
    expect(OwnerConsentSchema.safeParse({ accepted: true }).success).toBe(false);
    expect(OwnerConsentSchema.safeParse({ accepted: true, textVersion: 'v4' }).success).toBe(false);
    expect(
      OwnerConsentSchema.safeParse({ accepted: true, textVersion: 'v1', email: 'a@b.c' }).success,
    ).toBe(false);
  });

  it('OWNER_CONSENTABLE is CONFIRMED only', () => {
    expect([...OWNER_CONSENTABLE]).toEqual(['CONFIRMED']);
  });

  it('CONSENTED is not expirable and moves only to WITHDRAWN', () => {
    expect(OWNER_REQUEST_EXPIRABLE).not.toContain('CONSENTED');
    expect(OWNER_REQUEST_TRANSITIONS.CONSENTED).toEqual(['WITHDRAWN']);
  });
});

describe('owner withdrawal (REV-258)', () => {
  it('OWNER_WITHDRAWABLE is CONSENTED only', () => {
    expect([...OWNER_WITHDRAWABLE]).toEqual(['CONSENTED']);
  });

  it('OwnerWithdrawalTokenSchema accepts a 43-character base64url token and refuses others and extra keys', () => {
    const token = 'A'.repeat(43);
    expect(OwnerWithdrawalTokenSchema.safeParse({ token }).success).toBe(true);
    expect(OwnerWithdrawalTokenSchema.safeParse({ token: 'A'.repeat(42) }).success).toBe(false);
    expect(OwnerWithdrawalTokenSchema.safeParse({ token: 'A'.repeat(44) }).success).toBe(false);
    expect(OwnerWithdrawalTokenSchema.safeParse({ token: `${'A'.repeat(42)}+` }).success).toBe(
      false,
    );
    expect(OwnerWithdrawalTokenSchema.safeParse({}).success).toBe(false);
    expect(OwnerWithdrawalTokenSchema.safeParse({ token, extra: 1 }).success).toBe(false);
  });

  it('OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES are EXPIRED and WITHDRAWN, both final', () => {
    expect([...OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES]).toEqual(['EXPIRED', 'WITHDRAWN']);
    for (const s of OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES)
      expect(OWNER_REQUEST_TRANSITIONS[s]).toEqual([]);
  });

  it('OWNER_PREVIEW_REQUEST_STATUSES still leaves WITHDRAWN out', () => {
    expect(OWNER_PREVIEW_REQUEST_STATUSES).not.toContain('WITHDRAWN');
  });
});

describe('OwnerCheckQuerySchema (REV-176)', () => {
  it('defaults the language to en and accepts each operator language', () => {
    expect(OwnerCheckQuerySchema.parse({})).toEqual({ lang: 'en' });
    for (const lang of ['en', 'pl', 'lt', 'be', 'ru']) {
      expect(OwnerCheckQuerySchema.parse({ lang })).toEqual({ lang });
    }
  });

  it('refuses an unknown language and ignores other keys', () => {
    expect(OwnerCheckQuerySchema.safeParse({ lang: 'de' }).success).toBe(false);
    expect(OwnerCheckQuerySchema.safeParse({ lang: '' }).success).toBe(false);
    expect(OwnerCheckQuerySchema.parse({ lang: 'pl', x: '1' })).toEqual({ lang: 'pl' });
  });
});
