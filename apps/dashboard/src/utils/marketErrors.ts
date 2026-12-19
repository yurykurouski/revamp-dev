import type { TFunction } from 'i18next';
import { ApiError } from '../api/client.js';
import { formatDateTime, type AppLanguage } from '../i18n/languages.js';
import { useLanguageStore } from '../store/useLanguageStore.js';

/** The API codes of the market and the admin page that have a localized text (REV-238) */
export const MARKET_ERROR_CODES = [
  'LOT_NOT_AVAILABLE',
  'RIGHTS_LIMIT_REACHED',
  'PAYMENTS_NOT_CONFIGURED',
  'PAYMENT_PROVIDER_ERROR',
  'RATE_LIMITED',
  'LISTINGS_UNAVAILABLE',
  'INTEREST_ALREADY_EXISTS',
  'INTEREST_LIMIT_REACHED',
  'RESERVATION_NOT_PENDING',
  'SCAN_ALREADY_ACTIVE',
  'RELEASE_TIME_NOT_ALLOWED',
  'LOT_NOT_ELIGIBLE',
  'LOT_ALREADY_LIVE',
  'NO_COMPLETED_PLATFORM_AUDIT',
  'LOT_NOT_PRICEABLE',
  'SCAN_TOO_RECENT',
  'AUDIT_QUEUE_UNAVAILABLE',
  'PRIVACY_ERASE_BLOCKED',
] as const;

type MarketErrorCode = (typeof MARKET_ERROR_CODES)[number];

const isMarketCode = (code: string | undefined): code is MarketErrorCode =>
  (MARKET_ERROR_CODES as readonly string[]).includes(code ?? '');

/** The seconds a rate limit asks to wait (at least one), or undefined for any other error */
export function retryAfterSeconds(error: unknown): number | undefined {
  if (!(error instanceof ApiError) || error.code !== 'RATE_LIMITED') return undefined;
  const seconds = (error.details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
  return typeof seconds === 'number' && Number.isFinite(seconds)
    ? Math.max(1, Math.ceil(seconds))
    : undefined;
}

/** The localized text of a market refusal by its `error.code`; any other error keeps the server's own message (REV-238) */
export function marketErrorMessage(
  t: TFunction,
  error: unknown,
  language: AppLanguage = useLanguageStore.getState().language,
): string {
  if (error instanceof ApiError && isMarketCode(error.code)) {
    if (error.code === 'SCAN_TOO_RECENT') {
      const at = (error.details as { availableAt?: unknown } | undefined)?.availableAt;
      return typeof at === 'string' && !Number.isNaN(Date.parse(at))
        ? t('marketErrors.SCAN_TOO_RECENT', { date: formatDateTime(at, language) })
        : t('marketErrors.scanTooRecentNoDate');
    }
    const seconds = retryAfterSeconds(error);
    if (error.code === 'RATE_LIMITED' && seconds === undefined)
      return t('marketErrors.rateLimitedShortly');
    return t(`marketErrors.${error.code}`, { seconds });
  }
  if (error instanceof Error && error.message) return error.message;
  return t('marketErrors.generic');
}
