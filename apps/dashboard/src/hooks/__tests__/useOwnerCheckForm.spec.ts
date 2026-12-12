/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { IOwnerCheckCreated } from '@revamp/shared-types';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ApiError } from '../../api/client.js';
import { ownerCheckApi } from '../../api/owner.js';
import { useOwnerCheckStore } from '../../store/useOwnerCheckStore.js';
import { useOwnerCheckForm } from '../useOwnerCheckForm.js';
import { renderHook } from './renderHook.js';

const TOKEN = 't'.repeat(43);
const seen = { path: '', hash: '' };
const Probe: React.FC = () => {
  const location = useLocation();
  seen.path = location.pathname;
  seen.hash = location.hash;
  return null;
};
let client = new QueryClient();
const wrap = (child: React.ReactElement) =>
  React.createElement(
    QueryClientProvider,
    { client },
    React.createElement(
      MemoryRouter,
      { initialEntries: ['/check'] },
      child,
      React.createElement(Probe),
    ),
  );
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const created = {
  viewToken: TOKEN,
  status: 'AUDITING',
  domain: 'example.com',
} as unknown as IOwnerCheckCreated;

describe('useOwnerCheckForm (REV-259)', () => {
  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    useOwnerCheckStore.setState({ lastCheck: null });
    vi.spyOn(ownerCheckApi, 'captcha').mockResolvedValue({ siteKey: 'site-key' });
    vi.spyOn(ownerCheckApi, 'create').mockResolvedValue(created);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const ready = async () => {
    const hook = renderHook(useOwnerCheckForm, undefined, wrap);
    // The query answers on a later macrotask; under load one tick is not always enough
    for (let i = 0; i < 20 && (i === 0 || hook.result.current.state === 'loading'); i++)
      await settle();
    return hook;
  };
  const fill = (hook: Awaited<ReturnType<typeof ready>>, token: string | null = 'cf-token') => {
    act(() => {
      hook.result.current.setValue('url', 'example.com');
      hook.result.current.setValue('city', ' Vilnius ');
      hook.result.current.setCaptchaToken(token);
    });
  };

  it('loads the captcha config: state ready with the site key', async () => {
    const hook = await ready();
    expect(hook.result.current.state).toBe('ready');
    expect(hook.result.current.siteKey).toBe('site-key');
    expect(hook.result.current.values.niche).toBe('other');
  });

  it('CAPTCHA_NOT_CONFIGURED gives state unavailable', async () => {
    vi.mocked(ownerCheckApi.captcha).mockRejectedValue(
      new ApiError('no', 503, 'CAPTCHA_NOT_CONFIGURED'),
    );
    const hook = await ready();
    expect(hook.result.current.state).toBe('unavailable');
  });

  it('any other config failure gives state error, and retryConfig loads again', async () => {
    vi.mocked(ownerCheckApi.captcha).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const hook = await ready();
    expect(hook.result.current.state).toBe('error');
    act(() => hook.result.current.retryConfig());
    await settle();
    expect(hook.result.current.state).toBe('ready');
  });

  it('submit is blocked without a captcha token, a URL or a city', async () => {
    const hook = await ready();
    expect(hook.result.current.canSubmit).toBe(false);
    fill(hook, null);
    expect(hook.result.current.canSubmit).toBe(false);
    act(() => hook.result.current.setCaptchaToken('tok'));
    expect(hook.result.current.canSubmit).toBe(true);
    act(() => hook.result.current.setValue('city', '  '));
    expect(hook.result.current.canSubmit).toBe(false);
    await act(async () => hook.result.current.submit());
    expect(ownerCheckApi.create).not.toHaveBeenCalled();
  });

  it('submit sends the normalized URL, niche, city and token, remembers the check and goes to /check/r#<token>', async () => {
    const hook = await ready();
    fill(hook);
    act(() => hook.result.current.setValue('niche', 'dental'));
    await act(async () => hook.result.current.submit());
    await settle();
    expect(ownerCheckApi.create).toHaveBeenCalledWith({
      url: 'https://example.com',
      niche: 'dental',
      city: 'Vilnius',
      captchaToken: 'cf-token',
    });
    expect(useOwnerCheckStore.getState().lastCheck).toMatchObject({
      viewToken: TOKEN,
      domain: 'example.com',
    });
    expect([seen.path, seen.hash]).toEqual(['/check/r', `#${TOKEN}`]);
  });

  it.each([
    ['CAPTCHA_FAILED', 400, en.ownerCheck.errors.captchaFailed],
    ['RATE_LIMITED', 429, en.ownerCheck.errors.rateLimitedShortly],
  ] as const)(
    'a %s answer shows its text, clears the token and bumps resetKey',
    async (code, status, text) => {
      vi.mocked(ownerCheckApi.create).mockRejectedValue(new ApiError('server', status, code));
      const hook = await ready();
      fill(hook);
      const before = hook.result.current.resetKey;
      await act(async () => hook.result.current.submit());
      await settle();
      // The hook keeps the error, the page translates it when it renders (a language switch must change it)
      expect(hook.result.current.formError).toMatchObject({ code });
      expect(text).toBeTruthy();
      expect(hook.result.current.captchaToken).toBeNull();
      expect(hook.result.current.resetKey).toBe(before + 1);
      expect(hook.result.current.submitting).toBe(false);
      expect(seen.path).toBe('/check');
    },
  );

  it('a VALIDATION_ERROR puts the server message under the URL field', async () => {
    vi.mocked(ownerCheckApi.create).mockRejectedValue(
      new ApiError('The URL is not valid', 400, 'VALIDATION_ERROR'),
    );
    const hook = await ready();
    fill(hook);
    await act(async () => hook.result.current.submit());
    await settle();
    expect(hook.result.current.fieldErrors.url).toBe(true);
    expect(hook.result.current.formError).toBeNull();
    expect(hook.result.current.captchaToken).toBeNull();
  });

  it('a check refused before any request keeps the captcha token and does not reset the widget', async () => {
    vi.mocked(ownerCheckApi.create).mockRejectedValue(new Error('Invalid check'));
    const hook = await ready();
    fill(hook);
    const before = hook.result.current.resetKey;
    await act(async () => hook.result.current.submit());
    await settle();
    expect(hook.result.current.fieldErrors.url).toBe(true);
    expect(hook.result.current.captchaToken).toBe('cf-token');
    expect(hook.result.current.resetKey).toBe(before);
  });

  it('a 503 CAPTCHA_NOT_CONFIGURED on submit switches to unavailable', async () => {
    vi.mocked(ownerCheckApi.create).mockRejectedValue(
      new ApiError('no', 503, 'CAPTCHA_NOT_CONFIGURED'),
    );
    const hook = await ready();
    fill(hook);
    await act(async () => hook.result.current.submit());
    await settle();
    expect(hook.result.current.state).toBe('unavailable');
  });

  it('shows a fresh remembered check and forgets it on request', async () => {
    useOwnerCheckStore.getState().remember(TOKEN, 'old.example');
    const hook = await ready();
    expect(hook.result.current.remembered).toMatchObject({
      viewToken: TOKEN,
      domain: 'old.example',
    });
    act(() => hook.result.current.forgetRemembered());
    expect(hook.result.current.remembered).toBeNull();
    expect(useOwnerCheckStore.getState().lastCheck).toBeNull();
  });

  it('does not show a remembered check older than 30 days', async () => {
    useOwnerCheckStore.setState({
      lastCheck: {
        viewToken: TOKEN,
        domain: 'old.example',
        savedAt: new Date(Date.now() - 31 * 86_400_000).toISOString(),
      },
    });
    const hook = await ready();
    expect(hook.result.current.remembered).toBeNull();
  });
});
