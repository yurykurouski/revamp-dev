import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ownerCheckApi, ownerWithdrawalApi } from '../owner.js';
import { useAuthStore } from '../../store/useAuthStore.js';

const TOKEN = 'A'.repeat(43);
const jsonRes = (body: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

describe('ownerWithdrawalApi (REV-258)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    useAuthStore.setState({
      session: {
        token: 'studio-token',
        user: { id: 'u', email: 'a@b.test' },
        organization: { id: 'o', name: 'O' },
        role: 'owner',
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('lookup and withdraw POST the token in the body to /public/withdrawals/lookup and /public/withdrawals, with no auth header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonRes({
        success: true,
        data: { state: 'CONSENTED', domain: 'x.test', consentedAt: '2026-12-05T10:00:00.000Z' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    expect(await ownerWithdrawalApi.lookup(TOKEN)).toMatchObject({
      state: 'CONSENTED',
      domain: 'x.test',
    });
    expect(await ownerWithdrawalApi.withdraw(TOKEN)).toMatchObject({ state: 'CONSENTED' });
    const [lookupUrl, lookupInit] = fetchMock.mock.calls[0]!;
    const [withdrawUrl, withdrawInit] = fetchMock.mock.calls[1]!;
    expect(String(lookupUrl)).toMatch(/\/public\/withdrawals\/lookup$/);
    expect(String(withdrawUrl)).toMatch(/\/public\/withdrawals$/);
    for (const init of [lookupInit, withdrawInit]) {
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body)).toEqual({ token: TOKEN });
      expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i);
    }
  });

  it('turns an error answer into an ApiError with its code', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonRes(
            { success: false, error: { code: 'OWNER_WITHDRAWAL_INVALID', message: 'nope' } },
            400,
          ),
        ),
    );
    await expect(ownerWithdrawalApi.lookup(TOKEN)).rejects.toMatchObject({
      status: 400,
      code: 'OWNER_WITHDRAWAL_INVALID',
    });
  });
});

describe('ownerCheckApi (REV-259)', () => {
  const VIEW = 'v'.repeat(43);
  const CONFIRM = 'c'.repeat(43);
  const callOf = (fetchMock: ReturnType<typeof vi.fn>, i = 0) => {
    const [url, init] = fetchMock.mock.calls[i]!;
    return {
      url: String(url),
      init: init as RequestInit & { body?: string; headers?: Record<string, string> },
    };
  };
  const stub = (data: unknown, status = 200) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonRes(status < 300 ? { success: true, data } : { success: false, error: data }, status),
      );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    useAuthStore.setState({
      session: {
        token: 'studio-token',
        user: { id: 'u', email: 'a@b.test' },
        organization: { id: 'o', name: 'O' },
        role: 'owner',
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('captcha GETs /public/captcha and returns the site key', async () => {
    const fetchMock = stub({ siteKey: 'site-key' });
    expect(await ownerCheckApi.captcha()).toEqual({ siteKey: 'site-key' });
    const { url, init } = callOf(fetchMock);
    expect(url).toMatch(/\/public\/captcha$/);
    expect(init.method ?? 'GET').toBe('GET');
  });

  it('captcha turns a 503 into an ApiError with CAPTCHA_NOT_CONFIGURED', async () => {
    stub({ code: 'CAPTCHA_NOT_CONFIGURED', message: 'no' }, 503);
    await expect(ownerCheckApi.captcha()).rejects.toMatchObject({
      status: 503,
      code: 'CAPTCHA_NOT_CONFIGURED',
    });
  });

  it('create POSTs the body to /public/checks', async () => {
    const fetchMock = stub({ viewToken: VIEW, status: 'AUDITING' });
    const body = {
      url: 'https://example.com',
      niche: 'dental' as const,
      city: 'Vilnius',
      captchaToken: 'tok',
    };
    expect(await ownerCheckApi.create(body)).toMatchObject({ viewToken: VIEW });
    const { url, init } = callOf(fetchMock);
    expect(url).toMatch(/\/public\/checks$/);
    expect([init.method, JSON.parse(init.body!)]).toEqual(['POST', body]);
  });

  it('create refuses an invalid body before any request', async () => {
    const fetchMock = stub({});
    await expect(
      ownerCheckApi.create({ url: '', niche: 'dental', city: '', captchaToken: '' }),
    ).rejects.toThrow(/Invalid/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('view GETs /public/checks/<token> and refuses a malformed token before any request', async () => {
    const fetchMock = stub({ status: 'AUDITING' });
    await ownerCheckApi.view(VIEW);
    expect(callOf(fetchMock).url).toMatch(new RegExp(`/public/checks/${VIEW}\\?lang=en$`));
    await ownerCheckApi.view(VIEW, 'pl');
    expect(callOf(fetchMock, 1).url).toMatch(new RegExp(`/public/checks/${VIEW}\\?lang=pl$`));
    await expect(ownerCheckApi.view('short')).rejects.toThrow(/Invalid/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('requestConfirmation, retryPreview, consent and confirm use the right method, path and body', async () => {
    const fetchMock = stub({ status: 'CONFIRMATION_SENT' });
    await ownerCheckApi.requestConfirmation(VIEW, 'a@b.test');
    await ownerCheckApi.retryPreview(VIEW);
    await ownerCheckApi.consent(VIEW, 'v3', 'lt');
    await ownerCheckApi.confirm(CONFIRM);
    const calls = [0, 1, 2, 3].map((i) => callOf(fetchMock, i));
    expect(calls.map((c) => [c.init.method, c.url.replace(/^.*\/public/, '')])).toEqual([
      ['POST', `/checks/${VIEW}/confirmations`],
      ['POST', `/checks/${VIEW}/preview/retry`],
      ['POST', `/checks/${VIEW}/consent`],
      ['POST', '/confirm'],
    ]);
    expect(JSON.parse(calls[0]!.init.body!)).toEqual({ email: 'a@b.test' });
    expect(calls[1]!.init.body).toBeUndefined();
    expect(JSON.parse(calls[2]!.init.body!)).toEqual({
      accepted: true,
      textVersion: 'v3',
      language: 'lt',
    });
    expect(JSON.parse(calls[3]!.init.body!)).toEqual({ token: CONFIRM });
  });

  it('refuses an invalid address or token before any request', async () => {
    const fetchMock = stub({});
    await expect(ownerCheckApi.requestConfirmation(VIEW, 'not-an-address')).rejects.toThrow(
      /Invalid/,
    );
    await expect(ownerCheckApi.retryPreview('x')).rejects.toThrow(/Invalid/);
    await expect(ownerCheckApi.consent('x', 'v3', 'en')).rejects.toThrow(/Invalid/);
    await expect(ownerCheckApi.confirm('x')).rejects.toThrow(/Invalid/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends no Authorization header on any call', async () => {
    const fetchMock = stub({});
    await ownerCheckApi.captcha();
    await ownerCheckApi.view(VIEW);
    await ownerCheckApi.requestConfirmation(VIEW, 'a@b.test');
    await ownerCheckApi.retryPreview(VIEW);
    await ownerCheckApi.consent(VIEW, 'v3', 'en');
    await ownerCheckApi.confirm(CONFIRM);
    await ownerCheckApi.create({
      url: 'https://example.com',
      niche: 'dental',
      city: 'Vilnius',
      captchaToken: 'tok',
    });
    for (let i = 0; i < fetchMock.mock.calls.length; i++)
      expect(JSON.stringify(callOf(fetchMock, i).init.headers ?? {})).not.toMatch(/authorization/i);
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });
});
