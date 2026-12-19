/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from '@mui/material';
import type { IOwnerWithdrawalView } from '@revamp/shared-types';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ru } from '../../i18n/locales/ru.js';
import { be } from '../../i18n/locales/be.js';
import { pl } from '../../i18n/locales/pl.js';
import { lt } from '../../i18n/locales/lt.js';
import { ApiError } from '../../api/client.js';
import { ownerWithdrawalApi } from '../../api/owner.js';
import { getTheme } from '../../theme/theme.js';
import { OwnerWithdrawPage } from '../OwnerWithdrawPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = 'k'.repeat(43);
const CONSENTED: IOwnerWithdrawalView = {
  state: 'CONSENTED',
  domain: 'example-clinic.test',
  consentedAt: '2026-12-05T10:00:00.000Z',
};
const WITHDRAWN: IOwnerWithdrawalView = {
  ...CONSENTED,
  state: 'WITHDRAWN',
  withdrawnAt: '2026-12-07T10:00:00.000Z',
};

describe('OwnerWithdrawPage (REV-258)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    vi.spyOn(ownerWithdrawalApi, 'lookup').mockResolvedValue(CONSENTED);
    vi.spyOn(ownerWithdrawalApi, 'withdraw').mockResolvedValue(WITHDRAWN);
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

  const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
  const mount = async (path = `/check/withdraw#${TOKEN}`) => {
    await act(async () => {
      root.render(
        React.createElement(
          ThemeProvider,
          { theme: getTheme('light') },
          React.createElement(
            MemoryRouter,
            { initialEntries: [path] },
            React.createElement(
              Routes,
              null,
              React.createElement(Route, {
                path: '/check/withdraw',
                element: React.createElement(OwnerWithdrawPage),
              }),
            ),
          ),
        ),
      );
    });
    await flush();
    await flush();
  };
  const body = () => container.textContent ?? '';
  const button = () =>
    [...container.querySelectorAll('button')].find(
      (b) => b.textContent === en.ownerWithdraw.button,
    ) as HTMLButtonElement | undefined;
  const alert = () => container.querySelector('[role="alert"]')?.textContent ?? '';
  const dialog = () => document.querySelector('[role="dialog"]');
  const dialogButton = (label: string) =>
    [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent === label,
    ) as HTMLButtonElement | undefined;
  /** Opens the confirmation and answers Yes */
  const withdrawNow = async () => {
    await act(async () => button()!.click());
    await flush();
    await act(async () => dialogButton(en.ownerWithdraw.confirmYes)!.click());
    await flush();
  };

  it('reads the token from the hash and removes it from the address bar', async () => {
    const replace = vi.spyOn(window.history, 'replaceState');
    await mount();
    expect(ownerWithdrawalApi.lookup).toHaveBeenCalledWith(TOKEN);
    expect(replace).toHaveBeenCalled();
    const url = String(replace.mock.calls[replace.mock.calls.length - 1]![2]);
    expect(url).not.toContain('#');
    expect(url).not.toContain(TOKEN);
  });

  it('shows the domain, the consent date and a Withdraw consent button while CONSENTED', async () => {
    await mount();
    expect(container.querySelector('h1')!.textContent).toBe(en.ownerWithdraw.title);
    expect(body()).toContain('example-clinic.test');
    expect(body()).toContain('2026');
    expect(button()).toBeDefined();
    expect(body()).toContain(en.ownerWithdraw.explain);
    // never names a studio or a refund
    expect(body()).not.toMatch(/refund|studio's name/i);
  });

  it('does not move the focus to the heading when the link finishes loading (REV-259)', async () => {
    await mount();
    expect(document.activeElement).not.toBe(container.querySelector('h1'));
  });

  it('the confirmation uses neutral words that hint at no studio holding the business (REV-259)', () => {
    expect(en.ownerWithdraw.explain).not.toMatch(/already|holds/i);
    expect(ru.ownerWithdraw.explain).not.toMatch(/уже есть/);
    expect(be.ownerWithdraw.explain).not.toMatch(/ужо ёсць/);
    expect(pl.ownerWithdraw.explain).not.toMatch(/już ma/);
    expect(lt.ownerWithdraw.explain).not.toMatch(/jau turi/);
  });

  it('Withdraw consent opens a confirmation and does not withdraw yet', async () => {
    await mount();
    expect(dialog()).toBeNull();
    await act(async () => button()!.click());
    await flush();
    expect(dialog()).not.toBeNull();
    expect(dialog()!.textContent).toContain(en.ownerWithdraw.confirmTitle);
    expect(dialog()!.textContent).toContain(en.ownerWithdraw.explain);
    expect(ownerWithdrawalApi.withdraw).not.toHaveBeenCalled();
  });

  it('Cancel closes it without a request', async () => {
    await mount();
    await act(async () => button()!.click());
    await flush();
    await act(async () => dialogButton(en.ownerWithdraw.confirmCancel)!.click());
    await act(async () => new Promise((r) => setTimeout(r, 400)));
    expect(dialog()).toBeNull();
    expect(ownerWithdrawalApi.withdraw).not.toHaveBeenCalled();
    expect(button()).toBeDefined();
  });

  it('Yes, withdraw withdraws and shows the withdrawn state with the date', async () => {
    await mount();
    await withdrawNow();
    expect(ownerWithdrawalApi.withdraw).toHaveBeenCalledWith(TOKEN);
    expect(body()).toContain(en.ownerWithdraw.done);
    expect(body()).toContain('2026');
    expect(button()).toBeUndefined();
    await act(async () => new Promise((r) => setTimeout(r, 400)));
    expect(dialog()).toBeNull();
  });

  const hrefs = () => [...container.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'));

  it('has no link but the privacy notice, in particular none to /check (REV-176)', async () => {
    await mount();
    expect(hrefs()).toEqual(['/privacy']);
    vi.mocked(ownerWithdrawalApi.lookup).mockResolvedValue(WITHDRAWN);
    act(() => root.unmount());
    root = createRoot(container);
    await mount();
    expect(hrefs()).toEqual(['/privacy']);
  });

  it('shows the withdrawn state straight away for a link that was already used', async () => {
    vi.mocked(ownerWithdrawalApi.lookup).mockResolvedValue(WITHDRAWN);
    await mount();
    expect(body()).toContain(en.ownerWithdraw.done);
    expect(button()).toBeUndefined();
  });

  it('NOT_CONSENTED shows that there is nothing to withdraw, with no button', async () => {
    vi.mocked(ownerWithdrawalApi.lookup).mockResolvedValue({
      state: 'NOT_CONSENTED',
      domain: 'example-clinic.test',
    });
    await mount();
    expect(body()).toContain(en.ownerWithdraw.notConsented);
    expect(button()).toBeUndefined();
  });

  it('an invalid link (400 OWNER_WITHDRAWAL_INVALID) or no token shows the invalid-link message', async () => {
    vi.mocked(ownerWithdrawalApi.lookup).mockRejectedValue(
      new ApiError('x', 400, 'OWNER_WITHDRAWAL_INVALID'),
    );
    await mount();
    expect(alert()).toBe(en.ownerWithdraw.invalid);
    expect(button()).toBeUndefined();
    act(() => root.unmount());
    root = createRoot(container);
    vi.mocked(ownerWithdrawalApi.lookup).mockClear();
    await mount('/check/withdraw');
    expect(ownerWithdrawalApi.lookup).not.toHaveBeenCalled();
    expect(alert()).toBe(en.ownerWithdraw.invalid);
    act(() => root.unmount());
    root = createRoot(container);
    await mount('/check/withdraw#abc%E0');
    expect(ownerWithdrawalApi.lookup).not.toHaveBeenCalled();
    expect(alert()).toBe(en.ownerWithdraw.invalid);
    act(() => root.unmount());
    root = createRoot(container);
    await mount('/check/withdraw#not-a-token');
    expect(ownerWithdrawalApi.lookup).not.toHaveBeenCalled();
    expect(alert()).toBe(en.ownerWithdraw.invalid);
  });

  it('a 429 on the lookup and on the withdrawal reads as a rate limit (REV-259)', async () => {
    const limited = new ApiError('slow', 429, 'RATE_LIMITED', { retryAfterSeconds: 120 });
    const text = en.ownerCheck.errors.rateLimited.replace('{{minutes}}', '2');
    vi.mocked(ownerWithdrawalApi.lookup).mockRejectedValueOnce(limited);
    await mount();
    expect(alert()).toBe(text);
    act(() => root.unmount());
    root = createRoot(container);
    await mount();
    vi.mocked(ownerWithdrawalApi.withdraw).mockRejectedValueOnce(limited);
    await withdrawNow();
    expect(alert()).toBe(text);
  });

  it('a failed request shows an error with a retry, never a stand-in result', async () => {
    vi.mocked(ownerWithdrawalApi.lookup).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await mount();
    expect(alert()).toBe(en.ownerWithdraw.error);
    expect(button()).toBeUndefined();
    const retry = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === en.ownerWithdraw.retry,
    )!;
    await act(async () => retry.click());
    await flush();
    expect(body()).toContain('example-clinic.test');
    expect(button()).toBeDefined();
  });

  it('a withdrawal that fails shows the error and keeps the button', async () => {
    vi.mocked(ownerWithdrawalApi.withdraw).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await mount();
    await withdrawNow();
    expect(alert()).toBe(en.ownerWithdraw.error);
    expect(button()).toBeDefined();
    expect(body()).not.toContain(en.ownerWithdraw.done);
  });

  it('every ownerWithdraw key exists in all five locales', () => {
    const keys = Object.keys(en.ownerWithdraw).sort();
    expect(keys).toEqual([
      'button',
      'confirmCancel',
      'confirmTitle',
      'confirmYes',
      'consentedOn',
      'done',
      'error',
      'explain',
      'invalid',
      'loading',
      'notConsented',
      'retry',
      'title',
      'withdrawing',
      'withdrawnOn',
    ]);
    for (const locale of [ru, be, pl, lt])
      expect(Object.keys(locale.ownerWithdraw).sort()).toEqual(keys);
  });
});
