import type {
  IOwnerCaptchaConfig,
  IOwnerCheckCreated,
  IOwnerCheckView,
  IOwnerConfirmationRecorded,
  IOwnerPreviewView,
  IOwnerWithdrawalView,
  OperatorLocale,
  OwnerConsentTextVersion,
} from '@revamp/shared-types';
import {
  ConfirmOwnerAddressSchema,
  CreateOwnerCheckSchema,
  CreateOwnerConfirmationSchema,
  OwnerConsentSchema,
  OwnerViewTokenParamsSchema,
  type CreateOwnerCheck,
} from '@revamp/validation';
import { API_BASE_URL, jsonInit, loggedFetch, readDataOrThrow } from './http.js';

/**
 * REV-258: the owner's withdrawal link. Public: the token in the link's fragment is the credential, so no session is
 * needed and no auth header is sent. The server validates the token (400 VALIDATION_ERROR / OWNER_WITHDRAWAL_INVALID).
 */
export const ownerWithdrawalApi = {
  /** What the link's page shows: the domain and whether there is a consent to take back */
  async lookup(token: string): Promise<IOwnerWithdrawalView> {
    return readDataOrThrow<IOwnerWithdrawalView>(
      await loggedFetch(`${API_BASE_URL}/public/withdrawals/lookup`, jsonInit('POST', { token })),
    );
  },

  /** Takes the consent back; a repeat answers the same */
  async withdraw(token: string): Promise<IOwnerWithdrawalView> {
    return readDataOrThrow<IOwnerWithdrawalView>(
      await loggedFetch(`${API_BASE_URL}/public/withdrawals`, jsonInit('POST', { token })),
    );
  },
};

/** A plain error (never an `ApiError`: only `http.ts` builds those) for a value the server would refuse anyway */
const invalid = (what: string): Error => new Error(`Invalid ${what}`);

function viewTokenOrThrow(viewToken: string): string {
  const parsed = OwnerViewTokenParamsSchema.safeParse({ viewToken });
  if (!parsed.success) throw invalid('request token');
  return encodeURIComponent(parsed.data.viewToken);
}

/**
 * REV-259: the owner's public check (no account, no auth header). The view token is the credential of one request; the
 * confirmation token comes from the emailed link. Each call validates its input with the shared schema first.
 */
export const ownerCheckApi = {
  /** The Turnstile site key; `503 CAPTCHA_NOT_CONFIGURED` when the check is closed */
  async captcha(): Promise<IOwnerCaptchaConfig> {
    return readDataOrThrow<IOwnerCaptchaConfig>(
      await loggedFetch(`${API_BASE_URL}/public/captcha`),
    );
  },

  /** Starts a check; the answer carries the view token once */
  async create(body: CreateOwnerCheck): Promise<IOwnerCheckCreated> {
    const parsed = CreateOwnerCheckSchema.safeParse(body);
    if (!parsed.success) throw invalid('check');
    return readDataOrThrow<IOwnerCheckCreated>(
      await loggedFetch(`${API_BASE_URL}/public/checks`, jsonInit('POST', parsed.data)),
    );
  },

  /** `language`: the language of the consent text the view carries (REV-176) */
  async view(viewToken: string, language: OperatorLocale = 'en'): Promise<IOwnerCheckView> {
    return readDataOrThrow<IOwnerCheckView>(
      await loggedFetch(
        `${API_BASE_URL}/public/checks/${viewTokenOrThrow(viewToken)}?lang=${language}`,
      ),
    );
  },

  /** Records the confirmation message (simulated: not delivered) */
  async requestConfirmation(viewToken: string, email: string): Promise<IOwnerConfirmationRecorded> {
    const token = viewTokenOrThrow(viewToken);
    const parsed = CreateOwnerConfirmationSchema.safeParse({ email });
    if (!parsed.success) throw invalid('address');
    return readDataOrThrow<IOwnerConfirmationRecorded>(
      await loggedFetch(
        `${API_BASE_URL}/public/checks/${token}/confirmations`,
        jsonInit('POST', parsed.data),
      ),
    );
  },

  async retryPreview(viewToken: string): Promise<IOwnerPreviewView> {
    return readDataOrThrow<IOwnerPreviewView>(
      await loggedFetch(
        `${API_BASE_URL}/public/checks/${viewTokenOrThrow(viewToken)}/preview/retry`,
        jsonInit('POST'),
      ),
    );
  },

  /** Consent to the shown text version in the language it was shown in (REV-176); the answer is the new view */
  async consent(
    viewToken: string,
    textVersion: OwnerConsentTextVersion,
    language: OperatorLocale,
  ): Promise<IOwnerCheckView> {
    const token = viewTokenOrThrow(viewToken);
    const parsed = OwnerConsentSchema.safeParse({ accepted: true, textVersion, language });
    if (!parsed.success) throw invalid('consent');
    return readDataOrThrow<IOwnerCheckView>(
      await loggedFetch(
        `${API_BASE_URL}/public/checks/${token}/consent`,
        jsonInit('POST', parsed.data),
      ),
    );
  },

  /** The emailed link's token; it works once */
  async confirm(token: string): Promise<{ status: 'CONFIRMED' }> {
    const parsed = ConfirmOwnerAddressSchema.safeParse({ token });
    if (!parsed.success) throw invalid('confirmation token');
    return readDataOrThrow<{ status: 'CONFIRMED' }>(
      await loggedFetch(`${API_BASE_URL}/public/confirm`, jsonInit('POST', parsed.data)),
    );
  },
};
