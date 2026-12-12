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
import { apiClient, senderApi, ILeadItem } from '../../api/client.js';
import { getTheme } from '../../theme/theme.js';
import { useLeadFilterStore } from '../../store/useLeadFilterStore.js';
import { useAuthStore } from '../../store/useAuthStore.js';
import { AppRoutes } from '../../routes/AppRoutes.js';
import { visuallyHidden } from '../ReviewQueuePage.js';

vi.mock('../../components/leadReview/LeadReview.js', () => ({
  LeadReview: () => React.createElement('div', { 'data-testid': 'review' }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LEADS: ILeadItem[] = [
  {
    id: 'n1',
    businessName: 'Harbor Dental',
    domain: 'n1.example',
    originalUrl: 'https://n1.example',
    niche: 'dental',
    city: 'Vilnius',
    status: 'NEEDS_APPROVAL',
    totalScore: 42,
    auditId: 'audit-n1',
    createdAt: '2026-09-25T09:00:00.000Z',
  },
];

describe('review queue layout (REV-245)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    useAuthStore.setState({
      session: {
        token: 'tok',
        user: { id: 'u1', email: 'owner@studio.test' },
        organization: { id: 'o1', name: 'Pixel Studio' },
        role: 'owner',
      },
    });
    vi.spyOn(apiClient, 'getLeads').mockResolvedValue({ leads: LEADS, total: LEADS.length });
    vi.spyOn(apiClient, 'getLeadStats').mockResolvedValue({
      total: 1,
      byStatus: { NEEDS_APPROVAL: 1 },
    });
    vi.spyOn(apiClient, 'getLlmProviders').mockResolvedValue({
      workersOnline: false,
      providers: [],
    });
    vi.spyOn(senderApi, 'get').mockResolvedValue({
      configured: true,
      name: 'Studio A',
      address: 'a@studio-a.test',
    });
    useLeadFilterStore.getState().resetFilters();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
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
              { initialEntries: ['/'] },
              React.createElement(AppRoutes),
            ),
          ),
        ),
      );
    });
    const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
    await flush();
    await flush();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('the visually hidden heading is 1px by 1px, not 100% (MUI reads a number of 1 as a fraction)', () => {
    const h1 = document.querySelector('h1')!;
    const style = getComputedStyle(h1);
    expect(style.width).toBe('1px');
    expect(style.height).toBe('1px');
  });

  it('the hidden style uses pixel strings', () => {
    expect(visuallyHidden.width).toMatch(/px$/);
    expect(visuallyHidden.height).toMatch(/px$/);
  });

  it('the list and the review scroll on their own', () => {
    const list = document.getElementById('queue-list')!;
    expect(getComputedStyle(list).overflowY).toBe('auto');
    expect(parseFloat(getComputedStyle(list).minHeight)).toBe(0);
    const section = document.querySelector('section[aria-label]')!;
    expect(parseFloat(getComputedStyle(section).minWidth)).toBe(0);
  });
});
