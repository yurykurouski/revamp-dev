/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '@mui/material';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ApiError } from '../../api/client.js';
import { ownerCheckApi } from '../../api/owner.js';
import { getTheme } from '../../theme/theme.js';
import { useAuthStore } from '../../store/useAuthStore.js';
import { useOwnerCheckStore } from '../../store/useOwnerCheckStore.js';
import { OwnerConfirmPage } from '../OwnerConfirmPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = 'k'.repeat(43);
const VIEW = 'v'.repeat(43);
const c = en.ownerCheck;

describe('OwnerConfirmPage (REV-259)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    useOwnerCheckStore.setState({ lastCheck: null });
    vi.spyOn(ownerCheckApi, 'confirm').mockResolvedValue({ status: 'CONFIRMED' });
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

  const mount = async (path = `/check/confirm#${TOKEN}`) => {
    await act(async () => {
      root.render(
        React.createElement(
          ThemeProvider,
          { theme: getTheme('light') },
          React.createElement(
            MemoryRouter,
            { initialEntries: [path] },
            React.createElement(OwnerConfirmPage),
          ),
        ),
      );
    });
    await act(async () => new Promise((r) => setTimeout(r, 0)));
  };
  const text = () => container.textContent ?? '';

  it('confirmed: says so and tells the owner to go back to the page where the check started', async () => {
    await mount();
    expect(text()).toContain(c.confirm.done);
    expect(text()).toContain(c.confirm.goBack);
    expect(
      [...container.querySelectorAll('a')].some((a) => a.textContent === c.confirm.openRequest),
    ).toBe(false);
  });

  it('Open your request links to the request page only when a fresh check is remembered', async () => {
    useOwnerCheckStore.getState().remember(VIEW, 'example.test');
    await mount();
    const link = [...container.querySelectorAll('a')].find(
      (a) => a.textContent === c.confirm.openRequest,
    )!;
    expect(link.getAttribute('href')).toBe(`/check/r#${VIEW}`);
  });

  it('does not offer a check older than 30 days', async () => {
    useOwnerCheckStore.setState({
      lastCheck: {
        viewToken: VIEW,
        domain: 'example.test',
        savedAt: new Date(Date.now() - 31 * 86_400_000).toISOString(),
      },
    });
    await mount();
    expect(
      [...container.querySelectorAll('a')].some((a) => a.textContent === c.confirm.openRequest),
    ).toBe(false);
  });

  it('invalid: the not-valid text, for a bad fragment and for a refused token', async () => {
    await mount('/check/confirm');
    expect(text()).toContain(c.confirm.invalid);
    expect(ownerCheckApi.confirm).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    root = createRoot(container);
    vi.mocked(ownerCheckApi.confirm).mockRejectedValue(
      new ApiError('used', 400, 'OWNER_CONFIRMATION_INVALID'),
    );
    await mount();
    expect(text()).toContain(c.confirm.invalid);
  });

  it('error: shows the network text with Retry', async () => {
    vi.mocked(ownerCheckApi.confirm).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await mount();
    expect(text()).toContain(c.errors.network);
    const retry = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === c.errors.retry,
    )!;
    await act(async () => retry.click());
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(text()).toContain(c.confirm.done);
  });

  it('a 429 reads as a rate limit, not as an unreachable server (REV-259)', async () => {
    vi.mocked(ownerCheckApi.confirm).mockRejectedValue(
      new ApiError('slow', 429, 'RATE_LIMITED', { retryAfterSeconds: 60 }),
    );
    await mount();
    expect(text()).toContain(c.errors.rateLimited.replace('{{minutes}}', '1'));
    expect(text()).not.toContain(c.errors.network);
  });

  it('renders signed out', async () => {
    useAuthStore.setState({ session: null });
    await mount();
    expect(container.querySelector('h1')).toBeTruthy();
    expect(text()).toContain(c.confirm.done);
  });
});
