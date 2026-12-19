/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '@mui/material';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ApiError } from '../../api/client.js';
import { ownerCheckApi } from '../../api/owner.js';
import { getTheme } from '../../theme/theme.js';
import { useAuthStore } from '../../store/useAuthStore.js';
import { useOwnerCheckStore } from '../../store/useOwnerCheckStore.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { pl } from '../../i18n/locales/pl.js';
import { NICHES } from '../../i18n/niches.js';

vi.mock('../../utils/turnstile.js', () => ({ loadTurnstile: vi.fn(), TURNSTILE_SCRIPT_URL: 'x' }));

import { loadTurnstile } from '../../utils/turnstile.js';
import { OwnerCheckPage } from '../OwnerCheckPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('OwnerCheckPage (REV-259)', () => {
  let container: HTMLDivElement;
  let root: Root;
  const api = { render: vi.fn().mockReturnValue('w1'), reset: vi.fn(), remove: vi.fn() };

  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    useOwnerCheckStore.setState({ lastCheck: null });
    api.render.mockClear();
    vi.mocked(loadTurnstile).mockReset().mockResolvedValue(api);
    vi.spyOn(ownerCheckApi, 'captcha').mockResolvedValue({ siteKey: 'site-key' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mount = async () => {
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
          React.createElement(
            ThemeProvider,
            { theme: getTheme('light') },
            React.createElement(
              MemoryRouter,
              { initialEntries: ['/check'] },
              React.createElement(OwnerCheckPage),
            ),
          ),
        ),
      );
    });
    await act(async () => new Promise((r) => setTimeout(r, 0)));
  };

  it('shows the form with URL, niche (all NICHES, default other), city, the widget and Check my site', async () => {
    await mount();
    expect(container.querySelector('h1')!.textContent).toBe(en.ownerCheck.title);
    expect(container.querySelector('input[name="url"]')).toBeTruthy();
    expect(container.querySelector('input[name="city"]')).toBeTruthy();
    const niche = container.querySelector('select[name="niche"]') as HTMLSelectElement;
    expect([...niche.options].map((o) => o.value)).toEqual([...NICHES]);
    expect(niche.value).toBe('other');
    expect(api.render).toHaveBeenCalledTimes(1);
    const submit = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === en.ownerCheck.submit,
    )!;
    expect(submit).toBeTruthy();
    expect(submit.disabled).toBe(true);
  });

  it('enables Check my site once the widget gives a token and the fields are filled', async () => {
    await mount();
    const url = container.querySelector('input[name="url"]') as HTMLInputElement;
    const city = container.querySelector('input[name="city"]') as HTMLInputElement;
    const setNative = (input: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    await act(async () => {
      setNative(url, 'example.com');
      setNative(city, 'Vilnius');
    });
    await act(async () => api.render.mock.calls[0]![1].callback('tok'));
    const submit = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === en.ownerCheck.submit,
    )!;
    expect(submit.disabled).toBe(false);
  });

  it('shows Checks are not available and no form when the check is closed', async () => {
    vi.mocked(ownerCheckApi.captcha).mockRejectedValue(
      new ApiError('no', 503, 'CAPTCHA_NOT_CONFIGURED'),
    );
    await mount();
    expect(container.textContent).toContain(en.ownerCheck.unavailable);
    expect(container.querySelector('form')).toBeNull();
    expect(container.querySelector('input')).toBeNull();
    expect(loadTurnstile).not.toHaveBeenCalled();
  });

  it('shows Continue your check of {domain} with Forget when a fresh check is remembered', async () => {
    useOwnerCheckStore.getState().remember('r'.repeat(43), 'old.example');
    await mount();
    const link = [...container.querySelectorAll('a')].find(
      (a) => a.textContent === en.ownerCheck.continue.replace('{{domain}}', 'old.example'),
    )!;
    expect(link.getAttribute('href')).toBe(`/check/r#${'r'.repeat(43)}`);
    const forget = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === en.ownerCheck.forget,
    )!;
    await act(async () => forget.click());
    expect(container.textContent).not.toContain('old.example');
    expect(useOwnerCheckStore.getState().lastCheck).toBeNull();
  });

  it('leaves the focus on the URL field when the form appears (REV-259)', async () => {
    await mount();
    expect(document.activeElement).toBe(container.querySelector('input[name="url"]'));
  });

  it('a 429 on the captcha config reads as a rate limit, not as an unreachable server (REV-259)', async () => {
    vi.mocked(ownerCheckApi.captcha).mockRejectedValue(
      new ApiError('slow', 429, 'RATE_LIMITED', { retryAfterSeconds: 120 }),
    );
    await mount();
    expect(container.textContent).toContain(
      en.ownerCheck.errors.rateLimited.replace('{{minutes}}', '2'),
    );
    expect(container.textContent).not.toContain(en.ownerCheck.errors.network);
  });

  it('an error shown on the form follows a language switch (REV-259)', async () => {
    vi.spyOn(ownerCheckApi, 'create').mockRejectedValue(
      new ApiError('slow', 429, 'RATE_LIMITED', { retryAfterSeconds: 120 }),
    );
    await mount();
    const setNative = (input: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    await act(async () => {
      setNative(container.querySelector('input[name="url"]') as HTMLInputElement, 'example.com');
      setNative(container.querySelector('input[name="city"]') as HTMLInputElement, 'Vilnius');
    });
    await act(async () => api.render.mock.calls[0]![1].callback('tok'));
    const submit = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === en.ownerCheck.submit,
    )!;
    await act(async () => submit.click());
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(container.textContent).toContain(
      en.ownerCheck.errors.rateLimited.replace('{{minutes}}', '2'),
    );
    await act(async () => useLanguageStore.getState().setLanguage('pl'));
    expect(container.textContent).toContain(
      pl.ownerCheck.errors.rateLimited.replace('{{minutes}}', '2'),
    );
    await act(async () => useLanguageStore.getState().setLanguage('en'));
  });

  it('renders signed out and links nowhere into the studio app, only to the privacy notice (REV-176)', async () => {
    useAuthStore.setState({ session: null });
    await mount();
    expect(container.querySelector('input[name="url"]')).toBeTruthy();
    const links = [...container.querySelectorAll('a[href]')];
    expect(links.map((a) => [a.getAttribute('href'), a.textContent])).toEqual([
      ['/privacy', en.legal.privacyLink],
    ]);
  });
});
