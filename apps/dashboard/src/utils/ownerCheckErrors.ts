import type { TFunction } from 'i18next';
import { ApiError } from '../api/client.js';
import { retryAfterSeconds } from './marketErrors.js';

/**
 * The text of a refusal on the public owner pages, by `error.code` (REV-259): always one of our own locale texts, never
 * the server's English words. A network failure reads "could not be reached"; nothing here names a studio, a right or a price.
 */
export function ownerCheckErrorMessage(t: TFunction, error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'CAPTCHA_NOT_CONFIGURED':
      case 'CHECKS_UNAVAILABLE':
      case 'AUDIT_QUEUE_UNAVAILABLE':
        return t('ownerCheck.errors.checksUnavailable');
      case 'CAPTCHA_FAILED':
        return t('ownerCheck.errors.captchaFailed');
      case 'CAPTCHA_UNAVAILABLE':
        return t('ownerCheck.errors.captchaUnavailable');
      case 'RATE_LIMITED': {
        const seconds = retryAfterSeconds(error);
        return seconds === undefined
          ? t('ownerCheck.errors.rateLimitedShortly')
          : t('ownerCheck.errors.rateLimited', { minutes: Math.ceil(seconds / 60) });
      }
      case 'OWNER_ADDRESS_NOT_ALLOWED':
        return t('ownerCheck.errors.addressNotAllowed');
      case 'OWNER_REQUEST_WRONG_STATE':
        return t('ownerCheck.errors.wrongState');
      case 'OWNER_PREVIEW_NOT_RETRYABLE':
        return t('ownerCheck.errors.previewNotRetryable');
      case 'OWNER_PREVIEW_RETRY_LIMIT':
        return t('ownerCheck.errors.previewRetryLimit');
      case 'OWNER_PREVIEW_QUEUE_UNAVAILABLE':
        return t('ownerCheck.errors.previewQueueUnavailable');
      case 'OWNER_CONSENT_NOT_ALLOWED':
        return t('ownerCheck.errors.consentNotAllowed');
      case 'OWNER_CONSENT_TEXT_OUTDATED':
        return t('ownerCheck.consent.textChanged');
      case 'OWNER_CONSENT_UNAVAILABLE':
        return t('ownerCheck.errors.consentUnavailable');
      case 'VALIDATION_ERROR':
        return t('ownerCheck.errors.validation');
      default:
        return t('ownerCheck.errors.generic');
    }
  }
  if (error instanceof TypeError) return t('ownerCheck.errors.network');
  return t('ownerCheck.errors.generic');
}
