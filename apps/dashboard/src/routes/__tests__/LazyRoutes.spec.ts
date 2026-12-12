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
import { ROUTE_FALLBACK_DELAY_MS } from '../../components/RouteFallback.js';

// The chunks of two pages wait for a gate the test opens, so the time before the page exists is observable
const gates = vi.hoisted(() => {
  const gate = () => {
    let open!: () => void;
    const promise = new Promise<void>((resolve) => (open = resolve));
    return { promise, open };
  };
  return { leads: gate(), invite: gate() };
});

vi.mock('../../pages/AllLeadsPage.js', async () => {
  await gates.leads.promise;
  const { createElement } = await import('react');
  return { AllLeadsPage: () => createElement('h1', null, 'All leads loaded') };
});
vi.mock('../../pages/InvitePage.js', async () => {
  await gates.invite.promise;
  const { createElement } = await import('react');
  return { InvitePage: () => createElement('h1', null, 'Invite loaded') };
});
// A chunk that fails to load: the module factory throws, so the dynamic import rejects
vi.mock('../../pages/TeamPage.js', () => {
  throw new Error('Failed to fetch dynamically imported module: TeamPage');
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SESSION = {
  token: 'tok',
  user: { id: 'u1', email: 'owner@studio.test' },
  organization: { id: 'o1', name: 'Pixel Studio' },
  role: 'owner' as const,
};

describe('lazy routes (REV-248)', () => {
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
  };
  const wait = (ms: number) => act(async () => new Promise((r) => setTimeout(r, ms)));
  const heading = () => document.querySelector('h1')?.textContent;
  const progress = () => document.querySelector('[role="progressbar"]');

  it('keeps the shell while a page inside it loads, shows the fallback after a pause, then the page', async () => {
    await mount('/leads');
    await wait(0);
    expect(document.querySelector('[data-rail="queue"]')).not.toBeNull();
    expect(heading()).toBeUndefined();
    expect(progress()).toBeNull();

    await wait(ROUTE_FALLBACK_DELAY_MS + 50);
    expect(document.querySelector('main')?.contains(progress())).toBe(true);
    expect(progress()?.getAttribute('aria-label')).toBe(en.routeFallback.loading);

    gates.leads.open();
    await wait(0);
    expect(heading()).toBe('All leads loaded');
    expect(progress()).toBeNull();
    expect(document.querySelector('[data-rail="leads"]')?.getAttribute('aria-current')).toBe(
      'page',
    );
  });

  it('waits for a page outside the shell the same way', async () => {
    await mount('/invite/tok');
    await wait(ROUTE_FALLBACK_DELAY_MS + 50);
    expect(document.querySelector('nav[aria-label]')).toBeNull();
    expect(progress()).not.toBeNull();

    gates.invite.open();
    await wait(0);
    expect(heading()).toBe('Invite loaded');
    expect(progress()).toBeNull();
  });

  it('shows the section error with Reload, and keeps the rail, when a page chunk fails to load', async () => {
    await mount('/team');
    await wait(0);
    const fallback = document.querySelector('[data-testid="error-fallback"]');
    expect(fallback?.getAttribute('data-variant')).toBe('section');
    expect(fallback?.textContent).toContain(en.errorBoundary.reload);
    expect(document.querySelector('[data-rail="queue"]')).not.toBeNull();
    expect(document.querySelector('main')?.contains(fallback!)).toBe(true);
  });
});
