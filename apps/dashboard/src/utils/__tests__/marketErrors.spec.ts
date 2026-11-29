import { describe, it, expect } from 'vitest';
import i18n from '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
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
    const text = marketErrorMessage(t, new ApiError('x', 429, 'RATE_LIMITED', { retryAfterSeconds: 17 }));
    expect(text).toContain('17');
  });

  it('keeps the server message for any other code and for plain errors', () => {
    expect(marketErrorMessage(t, new ApiError('Lot is odd', 400, 'VALIDATION_ERROR'))).toBe('Lot is odd');
    expect(marketErrorMessage(t, new ApiError('No code', 500))).toBe('No code');
    expect(marketErrorMessage(t, new Error('Failed to fetch'))).toBe('Failed to fetch');
    expect(marketErrorMessage(t, 'weird')).toBe(en.marketErrors.generic);
  });
});

describe('retryAfterSeconds (REV-238)', () => {
  it('reads the seconds of a rate limit, at least one', () => {
    expect(retryAfterSeconds(new ApiError('x', 429, 'RATE_LIMITED', { retryAfterSeconds: 9 }))).toBe(9);
    expect(retryAfterSeconds(new ApiError('x', 429, 'RATE_LIMITED', { retryAfterSeconds: 0 }))).toBe(1);
  });

  it('is undefined for another error or details without a number', () => {
    expect(retryAfterSeconds(new ApiError('x', 429, 'RATE_LIMITED', {}))).toBeUndefined();
    expect(retryAfterSeconds(new ApiError('x', 429, 'RATE_LIMITED', { retryAfterSeconds: 'soon' }))).toBeUndefined();
    expect(retryAfterSeconds(new ApiError('x', 503, 'LISTINGS_UNAVAILABLE'))).toBeUndefined();
    expect(retryAfterSeconds(new Error('x'))).toBeUndefined();
  });
});
