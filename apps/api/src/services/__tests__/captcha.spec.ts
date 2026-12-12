import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../middlewares/errorHandler.js';
import { TURNSTILE_VERIFY_URL, verifyTurnstile } from '../captcha.js';

const answer = (body: unknown, status = 200) =>
  vi.fn().mockResolvedValue({ ok: status >= 200 && status < 300, status, json: async () => body });
const failure = async (promise: Promise<unknown>): Promise<AppError> => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
};

describe('verifyTurnstile (REV-254)', () => {
  it('resolves when Turnstile says success and posts the secret, the token and the IP as a form', async () => {
    const fetch = answer({ success: true });
    await expect(
      verifyTurnstile('tok', '203.0.113.9', { secret: 's3cret', fetch }),
    ).resolves.toBeUndefined();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(TURNSTILE_VERIFY_URL);
    expect(init.method).toBe('POST');
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
      secret: 's3cret',
      response: 'tok',
      remoteip: '203.0.113.9',
    });
  });

  it('leaves remoteip out when there is no IP', async () => {
    const fetch = answer({ success: true });
    await verifyTurnstile('tok', undefined, { secret: 's', fetch });
    expect((fetch.mock.calls[0]![1].body as URLSearchParams).has('remoteip')).toBe(false);
  });

  it('answers 400 CAPTCHA_FAILED when success is false', async () => {
    const error = await failure(
      verifyTurnstile('tok', undefined, {
        secret: 's',
        fetch: answer({ success: false, 'error-codes': ['invalid-input-response'] }),
      }),
    );
    expect([error.statusCode, error.code]).toEqual([400, 'CAPTCHA_FAILED']);
  });

  it('answers 503 CAPTCHA_UNAVAILABLE for a 500 answer, a thrown fetch and a timeout', async () => {
    const down = await failure(
      verifyTurnstile('tok', undefined, { secret: 's', fetch: answer({}, 500) }),
    );
    const thrown = await failure(
      verifyTurnstile('tok', undefined, {
        secret: 's',
        fetch: vi.fn().mockRejectedValue(new Error('ECONNRESET')),
      }),
    );
    const slow = await failure(
      verifyTurnstile('tok', undefined, {
        secret: 's',
        timeoutMs: 20,
        fetch: ((_url: string, init: RequestInit) =>
          new Promise((_, reject) =>
            init.signal!.addEventListener('abort', () => reject(new Error('aborted'))),
          )) as unknown as typeof fetch,
      }),
    );
    for (const error of [down, thrown, slow])
      expect([error.statusCode, error.code]).toEqual([503, 'CAPTCHA_UNAVAILABLE']);
  });

  it('answers 503 CAPTCHA_NOT_CONFIGURED without a secret and never calls fetch', async () => {
    const fetch = answer({ success: true });
    for (const secret of [undefined, '']) {
      const error = await failure(verifyTurnstile('tok', undefined, { secret, fetch }));
      expect([error.statusCode, error.code]).toEqual([503, 'CAPTCHA_NOT_CONFIGURED']);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
