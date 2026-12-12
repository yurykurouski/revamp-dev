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
import { en } from '../../i18n/locales/en.js';
import { apiClient, authApi, senderApi } from '../../api/client.js';
import { getTheme } from '../../theme/theme.js';
import { useLeadFilterStore } from '../../store/useLeadFilterStore.js';
import { useAuthStore } from '../../store/useAuthStore.js';
import { RoutedApp } from '../../App.js';

vi.mock('../../pages/SettingsPage.js', () => ({
  SettingsPage: () => {
    throw new Error('settings exploded');
  },
}));
vi.mock('../../pages/MvpPreviewPage.js', () => ({
  MvpPreviewPage: () => {
    throw new Error('preview exploded');
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SESSION = {
  token: 'tok',
  user: { id: 'u1', email: 'owner@studio.test' },
  organization: { id: 'o1', name: 'Pixel Studio' },
  role: 'owner' as const,
};

describe('error boundary placement (REV-212)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(apiClient, 'getLeads').mockResolvedValue({ leads: [], total: 0 });
    vi.spyOn(apiClient, 'getLeadStats').mockResolvedValue({ total: 0, byStatus: {} });
    vi.spyOn(apiClient, 'getLlmProviders').mockResolvedValue({
      workersOnline: false,
      providers: [],
    });
    vi.spyOn(senderApi, 'get').mockResolvedValue({
      configured: true,
      name: 'Studio A',
      address: 'a@studio-a.test',
    });
    vi.spyOn(authApi, 'me').mockResolvedValue({
      user: SESSION.user,
      organization: SESSION.organization,
      role: 'owner',
    });
    useLeadFilterStore.getState().resetFilters();
    useAuthStore.setState({ session: SESSION });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  const mount = async (path: string) => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(
            ThemeProvider,
            { theme: getTheme('dark', 'en') },
            React.createElement(
              MemoryRouter,
              { initialEntries: [path] },
              React.createElement(RoutedApp),
            ),
          ),
        ),
      );
    });
    await act(async () => new Promise((r) => setTimeout(r, 0)));
  };

  it('a page that throws inside the shell shows the section fallback and keeps the icon rail', async () => {
    await mount('/settings');
    const fallback = document.querySelector('[data-testid="error-fallback"]');
    expect(fallback?.getAttribute('data-variant')).toBe('section');
    expect(fallback?.textContent).toContain(en.errorBoundary.title);
    expect(document.querySelector('nav[aria-label]')).not.toBeNull();
    expect(document.querySelector('[data-rail="queue"]')).not.toBeNull();
    expect(document.querySelector('main')?.contains(fallback!)).toBe(true);
  });

  it('the full-window preview, outside the shell, shows the page fallback', async () => {
    await mount('/leads/l1/preview');
    const fallback = document.querySelector('[data-testid="error-fallback"]');
    expect(fallback?.getAttribute('data-variant')).toBe('page');
    expect(document.querySelector('nav[aria-label]')).toBeNull();
  });
});
