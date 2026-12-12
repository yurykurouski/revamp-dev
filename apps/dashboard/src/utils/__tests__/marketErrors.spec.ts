import { describe, it, expect } from 'vitest';
import i18n from '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { formatDateTime } from '../../i18n/languages.js';
import { ApiError } from '../../api/client.js';
import { MARKET_ERROR_CODES, marketErrorMessage, retryAfterSeconds } from '../marketErrors.js';

const t = i18n.getFixedT('en');

describe('marketErrorMessage (REV-238)', () => {
  it('has a localized text for every market code', () => {
    for (const code of MARKET_ERROR_CODES) {
      const text = marketErrorMessage(t, new ApiError('server words', 409, code));
      expect(text, code).not.toBe('server words');
      expect(text, code).not.toMatch(/marketErrors\./);
    }
  });

  it('puts the seconds into the rate limit text', () => {
    const text = marketErrorMessage(
      t,
      new ApiError('x', 429, 'RATE_LIMITED', { retryAfterSeconds: 17 }),
    );
    expect(text).toContain('17');
  });

  it('says when a recently scanned area can be scanned again, in the UI language', () => {
    const availableAt = '2026-12-03T10:30:00.000Z';
    const error = new ApiError('x', 409, 'SCAN_TOO_RECENT', { availableAt });
    expect(marketErrorMessage(t, error, 'en')).toBe(
      en.marketErrors.SCAN_TOO_RECENT.replace('{{date}}', formatDateTime(availableAt, 'en')),
    );
    expect(marketErrorMessage(t, error, 'pl')).toContain(formatDateTime(availableAt, 'pl'));
    expect(marketErrorMessage(t, new ApiError('x', 409, 'SCAN_TOO_RECENT'))).toBe(
      en.marketErrors.scanTooRecentNoDate,
    );
    expect(
      marketErrorMessage(t, new ApiError('x', 409, 'SCAN_TOO_RECENT', { availableAt: 'soon' })),
    ).toBe(en.marketErrors.scanTooRecentNoDate);
  });

  it('says in words that the audit queue is unavailable', () => {
    expect(marketErrorMessage(t, new ApiError('server', 503, 'AUDIT_QUEUE_UNAVAILABLE'))).toBe(
      en.marketErrors.AUDIT_QUEUE_UNAVAILABLE,
    );
  });

  it('keeps the server message for any other code and for plain errors', () => {
    expect(marketErrorMessage(t, new ApiError('Lot is odd', 400, 'VALIDATION_ERROR'))).toBe(
      'Lot is odd',
    );
    expect(marketErrorMessage(t, new ApiError('No code', 500))).toBe('No code');
    expect(marketErrorMessage(t, new Error('Failed to fetch'))).toBe('Failed to fetch');
    expect(marketErrorMessage(t, 'weird')).toBe(en.marketErrors.generic);
  });
});

describe('retryAfterSeconds (REV-238)', () => {
  it('reads the seconds of a rate limit, at least one', () => {
    expect(
      retryAfterSeconds(new ApiError('x', 429, 'RATE_LIMITED', { retryAfterSeconds: 9 })),
    ).toBe(9);
    expect(
      retryAfterSeconds(new ApiError('x', 429, 'RATE_LIMITED', { retryAfterSeconds: 0 })),
    ).toBe(1);
  });

  it('is undefined for another error or details without a number', () => {
    expect(retryAfterSeconds(new ApiError('x', 429, 'RATE_LIMITED', {}))).toBeUndefined();
    expect(
      retryAfterSeconds(new ApiError('x', 429, 'RATE_LIMITED', { retryAfterSeconds: 'soon' })),
    ).toBeUndefined();
    expect(retryAfterSeconds(new ApiError('x', 503, 'LISTINGS_UNAVAILABLE'))).toBeUndefined();
    expect(retryAfterSeconds(new Error('x'))).toBeUndefined();
  });
});
