import { env } from '../config/env.js';
import { AppError } from '../middlewares/errorHandler.js';

// REV-254: Cloudflare Turnstile, verified server-side. A real provider with no stand-in: without the secret the public
// check is closed (503), and when Turnstile cannot be reached the request is refused, never waved through.

export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const DEFAULT_TIMEOUT_MS = 5000;

export interface TurnstileDeps {
  secret?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Resolves when the token verifies; throws 503 CAPTCHA_NOT_CONFIGURED, 503 CAPTCHA_UNAVAILABLE or 400 CAPTCHA_FAILED */
export async function verifyTurnstile(
  token: string,
  remoteIp: string | undefined,
  deps: TurnstileDeps = {},
): Promise<void> {
  const secret = 'secret' in deps ? deps.secret : env.TURNSTILE_SECRET_KEY;
  if (!secret)
    throw new AppError(
      503,
      'CAPTCHA_NOT_CONFIGURED',
      'The check is not available: the captcha is not configured',
    );

  const body = new URLSearchParams({ secret, response: token });
  if (remoteIp) body.set('remoteip', remoteIp);

  let result: unknown;
  try {
    const response = await (deps.fetch ?? fetch)(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Turnstile answered ${response.status}`);
    result = await response.json();
  } catch (error) {
    console.error(
      '[Captcha] Turnstile could not be reached:',
      error instanceof Error ? error.message : error,
    );
    throw new AppError(503, 'CAPTCHA_UNAVAILABLE', 'The captcha could not be verified; try again');
  }
  if (!(
    result &&
    typeof result === 'object' &&
    (result as { success?: unknown }).success === true
  )) {
    throw new AppError(400, 'CAPTCHA_FAILED', 'The captcha could not be verified');
  }
}
