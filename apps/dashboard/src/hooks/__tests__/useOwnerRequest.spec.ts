/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider, environmentManager } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { IOwnerCheckView, IOwnerPreviewView } from '@revamp/shared-types';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ApiError } from '../../api/client.js';
import { ownerCheckApi } from '../../api/owner.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { useOwnerCheckStore } from '../../store/useOwnerCheckStore.js';
import { OWNER_POLL_LIMIT_MS } from '../../utils/ownerCheck.js';
import { useOwnerRequest } from '../useOwnerRequest.js';
import { renderHook } from './renderHook.js';

const TOKEN = 'q'.repeat(43);
const view = (over: Partial<IOwnerCheckView> = {}): IOwnerCheckView => ({
  status: 'AUDITING',
  domain: 'example.test',
  niche: 'dental',
  city: 'Vilnius',
  expiresAt: '2027-01-01T00:00:00.000Z',
  audit: { status: 'RUNNING', measurementErrors: [] } as unknown as IOwnerCheckView['audit'],
  ...over,
});
const preview = (over: Partial<IOwnerPreviewView> = {}): IOwnerPreviewView => ({
  status: 'GENERATING',
  attempts: 1,
  canRetry: false,
  ...over,
});
const confirmed = (over: Partial<IOwnerCheckView> = {}) =>
  view({
    status: 'CONFIRMED',
    canConsent: true,
    consentOffer: { textVersion: 'v3', language: 'en', text: 'I agree for a@b.test' },
    confirmation: {
      email: 'a@b.test',
      expiresAt: '2026-12-12T00:00:00.000Z',
      confirmedAt: '2026-12-10T00:00:00.000Z',
    },
    ...over,
  });

let client: QueryClient;
const wrap = (path: string) => (child: React.ReactElement) =>
  React.createElement(
    QueryClientProvider,
    { client },
    React.createElement(MemoryRouter, { initialEntries: [path] }, child),
  );
const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe('useOwnerRequest (REV-259)', () => {
  const wasServer = environmentManager.isServer();
  beforeAll(() => environmentManager.setIsServer(() => false));
  afterAll(() => environmentManager.setIsServer(() => wasServer));

  beforeEach(() => {
    vi.useFakeTimers();
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    useOwnerCheckStore.setState({ lastCheck: null });
    vi.spyOn(ownerCheckApi, 'view').mockResolvedValue(view());
  });
  afterEach(() => {
    client.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const open = async (path = `/check/r#${TOKEN}`) => {
    const hook = renderHook(useOwnerRequest, undefined, wrap(path));
    await tick(0);
    return hook;
  };

  it.each(['/check/r', '/check/r#short', `/check/r#${TOKEN}x`])(
    'no or malformed fragment (%s): screen invalid and no request',
    async (path) => {
      const hook = await open(path);
      expect(hook.result.current.screen).toBe('invalid');
      expect(hook.result.current.token).toBeNull();
      expect(ownerCheckApi.view).not.toHaveBeenCalled();
    },
  );

  it("keeps the fragment in the address bar (it is the owner's way back)", async () => {
    const replace = vi.spyOn(window.history, 'replaceState');
    const hook = await open();
    expect(replace).not.toHaveBeenCalled();
    expect(hook.result.current.token).toBe(TOKEN);
    expect(ownerCheckApi.view).toHaveBeenCalledWith(TOKEN, 'en');
  });

  it('AUDITING polls every 10 s; AUDITED stops polling', async () => {
    vi.mocked(ownerCheckApi.view)
      .mockResolvedValueOnce(view())
      .mockResolvedValueOnce(view())
      .mockResolvedValue(view({ status: 'AUDITED' }));
    const hook = await open();
    expect(hook.result.current.screen).toBe('auditing');
    await tick(10_000);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(2);
    await tick(10_000);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(3);
    expect(hook.result.current.screen).toBe('pickAddress');
    await tick(120_000);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(3);
  });

  it('CONFIRMED with a GENERATING preview polls every 15 s; READY stops', async () => {
    vi.mocked(ownerCheckApi.view)
      .mockResolvedValueOnce(confirmed({ preview: preview() }))
      .mockResolvedValue(
        confirmed({ preview: preview({ status: 'READY', url: 'https://f.test/p.html' }) }),
      );
    await open();
    await tick(14_000);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(1);
    await tick(1_000);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(2);
    await tick(300_000);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(2);
  });

  it('stops after OWNER_POLL_LIMIT_MS in one state and exposes stalled; checkAgain refetches and restarts the clock', async () => {
    const hook = await open();
    expect(hook.result.current.stalled).toBe(false);
    await tick(OWNER_POLL_LIMIT_MS + 1_000);
    expect(hook.result.current.stalled).toBe(true);
    const calls = vi.mocked(ownerCheckApi.view).mock.calls.length;
    await tick(60_000);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(calls);
    act(() => hook.result.current.checkAgain());
    await tick(0);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(calls + 1);
    expect(hook.result.current.stalled).toBe(false);
    await tick(10_000);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(calls + 2);
  });

  it('a 429 stops polling and refetches once after retryAfterSeconds; a second 429 waits for the button', async () => {
    vi.mocked(ownerCheckApi.view)
      .mockRejectedValueOnce(
        new ApiError('slow down', 429, 'RATE_LIMITED', { retryAfterSeconds: 30 }),
      )
      .mockRejectedValueOnce(
        new ApiError('slow down', 429, 'RATE_LIMITED', { retryAfterSeconds: 30 }),
      )
      .mockResolvedValue(view({ status: 'AUDITED' }));
    const hook = await open();
    expect(hook.result.current.screen).toBe('error');
    await tick(29_000);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(1);
    await tick(1_000);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(2);
    expect(hook.result.current.stalled).toBe(true);
    await tick(120_000);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(2);
    act(() => hook.result.current.checkAgain());
    await tick(0);
    expect(hook.result.current.screen).toBe('pickAddress');
    expect(hook.result.current.stalled).toBe(false);
  });

  it('404 gives screen expired and forgets the remembered check of this token', async () => {
    useOwnerCheckStore.getState().remember(TOKEN, 'example.test');
    vi.mocked(ownerCheckApi.view).mockRejectedValue(
      new ApiError('gone', 404, 'OWNER_REQUEST_NOT_FOUND'),
    );
    const hook = await open();
    expect(hook.result.current.screen).toBe('expired');
    expect(useOwnerCheckStore.getState().lastCheck).toBeNull();
  });

  it('a 404 for another token leaves the remembered check', async () => {
    useOwnerCheckStore.getState().remember('z'.repeat(43), 'other.test');
    vi.mocked(ownerCheckApi.view).mockRejectedValue(
      new ApiError('gone', 404, 'OWNER_REQUEST_NOT_FOUND'),
    );
    await open();
    expect(useOwnerCheckStore.getState().lastCheck?.domain).toBe('other.test');
  });

  it('EXPIRED status is the expired screen; any other failure is the error screen, and retry reads again', async () => {
    vi.mocked(ownerCheckApi.view).mockResolvedValueOnce(view({ status: 'EXPIRED' }));
    expect((await open()).result.current.screen).toBe('expired');
    client.clear();
    vi.mocked(ownerCheckApi.view)
      .mockReset()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(view({ status: 'AUDITED' }));
    const hook = await open();
    expect(hook.result.current.screen).toBe('error');
    act(() => hook.result.current.retry());
    await tick(0);
    expect(hook.result.current.screen).toBe('pickAddress');
  });

  it('requestConfirmation posts the address and refetches; OWNER_ADDRESS_NOT_ALLOWED becomes the form error', async () => {
    vi.mocked(ownerCheckApi.view).mockResolvedValue(view({ status: 'AUDITED' }));
    vi.spyOn(ownerCheckApi, 'requestConfirmation').mockResolvedValue({
      status: 'CONFIRMATION_SENT',
      confirmation: { email: 'a@example.test', expiresAt: '2026-12-12T00:00:00.000Z' },
    });
    const hook = await open();
    await act(async () => hook.result.current.requestConfirmation('a@example.test'));
    await tick(0);
    expect(ownerCheckApi.requestConfirmation).toHaveBeenCalledWith(TOKEN, 'a@example.test');
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(2);
    vi.mocked(ownerCheckApi.requestConfirmation).mockRejectedValue(
      new ApiError('no', 409, 'OWNER_ADDRESS_NOT_ALLOWED'),
    );
    await act(async () => hook.result.current.requestConfirmation('x@evil.test'));
    await tick(0);
    expect(hook.result.current.confirmationError).toBe(en.ownerCheck.errors.addressNotAllowed);
    expect(hook.result.current.confirmationBusy).toBe(false);
  });

  it('retryPreview posts and refetches; OWNER_PREVIEW_RETRY_LIMIT shows its text', async () => {
    vi.mocked(ownerCheckApi.view).mockResolvedValue(
      confirmed({ preview: preview({ status: 'FAILED', canRetry: true }) }),
    );
    vi.spyOn(ownerCheckApi, 'retryPreview').mockResolvedValue(preview({ status: 'QUEUED' }));
    const hook = await open();
    await act(async () => hook.result.current.retryPreview());
    await tick(0);
    expect(ownerCheckApi.retryPreview).toHaveBeenCalledWith(TOKEN);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(2);
    vi.mocked(ownerCheckApi.retryPreview).mockRejectedValue(
      new ApiError('limit', 409, 'OWNER_PREVIEW_RETRY_LIMIT'),
    );
    await act(async () => hook.result.current.retryPreview());
    await tick(0);
    expect(hook.result.current.previewError).toBe(en.ownerCheck.errors.previewRetryLimit);
  });

  it('consent sends consentOffer.textVersion and language and shows the answer at once, without another read', async () => {
    vi.mocked(ownerCheckApi.view).mockResolvedValue(confirmed());
    const consented = view({
      status: 'CONSENTED',
      consent: {
        at: '2026-12-10T10:00:00.000Z',
        textVersion: 'v3',
        language: 'en',
        email: 'a@b.test',
        text: 'I agree for a@b.test',
      },
      canWithdraw: true,
    });
    vi.spyOn(ownerCheckApi, 'consent').mockResolvedValue(consented);
    const hook = await open();
    await act(async () => hook.result.current.consent());
    await tick(0);
    expect(ownerCheckApi.consent).toHaveBeenCalledWith(TOKEN, 'v3', 'en');
    expect(hook.result.current.screen).toBe('consented');
    expect(hook.result.current.view).toEqual(consented);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(1);
  });

  it('reads the view in the interface language and again when it changes; a consent sends the language of the text it shows (REV-176)', async () => {
    const offer = (language: 'en' | 'pl', text: string) =>
      confirmed({ consentOffer: { textVersion: 'v3', language, text } });
    vi.mocked(ownerCheckApi.view).mockImplementation(async (_token, language) =>
      language === 'pl' ? offer('pl', 'Zgoda dla a@b.test') : offer('en', 'I agree for a@b.test'),
    );
    const consented = view({ status: 'CONSENTED' });
    vi.spyOn(ownerCheckApi, 'consent').mockResolvedValue(consented);
    try {
      const hook = await open();
      expect(ownerCheckApi.view).toHaveBeenLastCalledWith(TOKEN, 'en');
      expect(hook.result.current.view?.consentOffer?.text).toBe('I agree for a@b.test');

      await act(async () => useLanguageStore.getState().setLanguage('pl'));
      await tick(0);
      expect(ownerCheckApi.view).toHaveBeenLastCalledWith(TOKEN, 'pl');
      expect(hook.result.current.view?.consentOffer?.text).toBe('Zgoda dla a@b.test');

      await act(async () => hook.result.current.consent());
      await tick(0);
      expect(ownerCheckApi.consent).toHaveBeenCalledWith(TOKEN, 'v3', 'pl');
    } finally {
      await act(async () => useLanguageStore.getState().setLanguage('en'));
    }
  });

  it('OWNER_CONSENT_TEXT_OUTDATED refetches and sets textChanged, which the next consent clears', async () => {
    vi.mocked(ownerCheckApi.view).mockResolvedValue(confirmed());
    vi.spyOn(ownerCheckApi, 'consent').mockRejectedValueOnce(
      new ApiError('old', 409, 'OWNER_CONSENT_TEXT_OUTDATED', { textVersion: 'v3' }),
    );
    const hook = await open();
    expect(hook.result.current.textChanged).toBe(false);
    await act(async () => hook.result.current.consent());
    await tick(0);
    expect(hook.result.current.textChanged).toBe(true);
    expect(ownerCheckApi.view).toHaveBeenCalledTimes(2);
    expect(hook.result.current.consentError).toBeNull();
    vi.mocked(ownerCheckApi.consent).mockRejectedValueOnce(
      new ApiError('no', 409, 'OWNER_CONSENT_NOT_ALLOWED'),
    );
    await act(async () => hook.result.current.consent());
    await tick(0);
    expect(hook.result.current.textChanged).toBe(false);
    expect(hook.result.current.consentError).toBe(en.ownerCheck.errors.consentNotAllowed);
  });
});
