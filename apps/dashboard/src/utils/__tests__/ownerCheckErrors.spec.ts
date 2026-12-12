import { describe, it, expect } from 'vitest';
import i18n from '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ApiError } from '../../api/client.js';
import { ownerCheckErrorMessage } from '../ownerCheckErrors.js';

const t = i18n.getFixedT('en');
const e = en.ownerCheck.errors;

describe('ownerCheckErrorMessage (REV-259)', () => {
  it.each([
    ['CAPTCHA_NOT_CONFIGURED', 503, e.checksUnavailable],
    ['CAPTCHA_FAILED', 400, e.captchaFailed],
    ['CAPTCHA_UNAVAILABLE', 503, e.captchaUnavailable],
    ['CHECKS_UNAVAILABLE', 503, e.checksUnavailable],
    ['AUDIT_QUEUE_UNAVAILABLE', 503, e.checksUnavailable],
    ['OWNER_ADDRESS_NOT_ALLOWED', 409, e.addressNotAllowed],
    ['OWNER_REQUEST_WRONG_STATE', 409, e.wrongState],
    ['OWNER_PREVIEW_NOT_RETRYABLE', 409, e.previewNotRetryable],
    ['OWNER_PREVIEW_RETRY_LIMIT', 409, e.previewRetryLimit],
    ['OWNER_PREVIEW_QUEUE_UNAVAILABLE', 503, e.previewQueueUnavailable],
    ['OWNER_CONSENT_NOT_ALLOWED', 409, e.consentNotAllowed],
    ['OWNER_CONSENT_TEXT_OUTDATED', 409, en.ownerCheck.consent.textChanged],
    ['OWNER_CONSENT_UNAVAILABLE', 409, e.consentUnavailable],
  ] as const)('%s has its own text, not the server words', (code, status, text) => {
    expect(ownerCheckErrorMessage(t, new ApiError('server words', status, code))).toBe(text);
  });

  it('gives the minutes of a rate limit, rounded up', () => {
    expect(
      ownerCheckErrorMessage(t, new ApiError('x', 429, 'RATE_LIMITED', { retryAfterSeconds: 61 })),
    ).toBe(e.rateLimited.replace('{{minutes}}', '2'));
    expect(
      ownerCheckErrorMessage(t, new ApiError('x', 429, 'RATE_LIMITED', { retryAfterSeconds: 5 })),
    ).toBe(e.rateLimited.replace('{{minutes}}', '1'));
    expect(ownerCheckErrorMessage(t, new ApiError('x', 429, 'RATE_LIMITED'))).toBe(
      e.rateLimitedShortly,
    );
  });

  it('maps a validation error to its own text, never the server words (REV-259)', () => {
    expect(
      ownerCheckErrorMessage(t, new ApiError('City is required', 400, 'VALIDATION_ERROR')),
    ).toBe(e.validation);
  });

  it('a network error (TypeError) reads "could not be reached"', () => {
    expect(ownerCheckErrorMessage(t, new TypeError('Failed to fetch'))).toBe(e.network);
  });

  it('any other error is the generic text, never its English words', () => {
    expect(ownerCheckErrorMessage(t, new ApiError('Odd thing', 500, 'FORBIDDEN'))).toBe(e.generic);
    expect(ownerCheckErrorMessage(t, new Error('Invalid check'))).toBe(e.generic);
    expect(ownerCheckErrorMessage(t, new ApiError('', 500))).toBe(e.generic);
    expect(ownerCheckErrorMessage(t, 'weird')).toBe(e.generic);
  });
});
