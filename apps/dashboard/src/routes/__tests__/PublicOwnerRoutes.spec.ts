/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import { MemoryRouter } from 'react-router-dom';
import '../../i18n/index.js';
import { getTheme } from '../../theme/theme.js';
import { useAuthStore } from '../../store/useAuthStore.js';
import { RoutedApp } from '../../App.js';

vi.mock('../../pages/OwnerCheckPage.js', async () => {
  const { createElement } = await import('react');
  return { OwnerCheckPage: () => createElement('h1', null, 'Check page') };
});
vi.mock('../../pages/OwnerRequestPage.js', async () => {
  const { createElement } = await import('react');
  return { OwnerRequestPage: () => createElement('h1', null, 'Request page') };
});
vi.mock('../../pages/OwnerConfirmPage.js', async () => {
  const { createElement } = await import('react');
  return { OwnerConfirmPage: () => createElement('h1', null, 'Confirm page') };
});
vi.mock('../../pages/OwnerWithdrawPage.js', async () => {
  const { createElement } = await import('react');
  return { OwnerWithdrawPage: () => createElement('h1', null, 'Withdraw page') };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('public owner routes (REV-259, REV-176)', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    useAuthStore.setState({ session: null });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const open = async (path: string) => {
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          React.createElement(
            ThemeProvider,
            { theme: getTheme('light') },
            React.createElement(
              MemoryRouter,
              { initialEntries: [path] },
              React.createElement(RoutedApp),
            ),
          ),
        ),
      );
    });
    // The lazy page (the privacy page bundles the notice) needs more than one macrotask to load, longer under load
    for (let i = 0; i < 100 && !container.querySelector('h1'); i += 1)
      await act(async () => new Promise((r) => setTimeout(r, 30)));
  };

  it.each([
    ['/check', 'Check page'],
    ['/check/r#' + 'x'.repeat(43), 'Request page'],
    ['/check/confirm#' + 'x'.repeat(43), 'Confirm page'],
    ['/check/withdraw#' + 'x'.repeat(43), 'Withdraw page'],
    ['/privacy', 'Revamp Privacy Notice'],
  ])(
    '%s renders its page signed out, never the sign-in page, with no rail',
    async (path, heading) => {
      await open(path);
      expect(container.querySelector('h1')!.textContent).toBe(heading);
      expect(container.querySelector('nav')).toBeNull();
      expect(container.querySelector('input[type="password"]')).toBeNull();
    },
  );
});
