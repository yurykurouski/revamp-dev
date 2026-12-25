/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ru } from '../../i18n/locales/ru.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { getTheme } from '../../theme/theme.js';
import type { ILeadItem } from '../../api/client.js';
import { LeadsDataGrid, LEADS_GRID_WIDTHS, LEADS_GRID_BUSINESS_LAYOUT } from '../LeadsDataGrid.js';
import { RAIL_WIDTH } from '../IconRail.js';
import { apiClient } from '../../api/client.js';
import { ROUTES } from '../../routes/paths.js';
import { useMountHarness } from './renderHelpers.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lead = (id: string, extra: Partial<ILeadItem>): ILeadItem => ({
  id,
  businessName: `Clinic ${id}`,
  domain: `${id}.example`,
  originalUrl: `https://${id}.example`,
  niche: 'dental',
  status: 'NEEDS_APPROVAL',
  createdAt: '2026-11-01T10:00:00.000Z',
  ...extra,
});

describe('LeadsDataGrid contact right column (REV-228)', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it.each(['2026-06-15T12:00:00Z', '2026-12-28T12:00:00Z'])(
    'shows the right of each lead, and nothing for a lead without one (now = %s)',
    async (now) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(now));
      const soon = new Date(Date.now() + 10 * 86_400_000).toISOString();
      const past = new Date(Date.now() - 86_400_000).toISOString();
      await act(async () => {
        root.render(
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(
              ThemeProvider,
              { theme: getTheme('dark', 'en') },
              React.createElement(LeadsDataGrid, {
                leads: [
                  lead('a', { contactRight: { expiresAt: soon, active: true } }),
                  lead('b', { contactRight: { expiresAt: past, active: false } }),
                  lead('c', { contactRight: null }),
                ],
              }),
            ),
          ),
        );
      });
      expect(container.textContent).toContain(en.contactRight.column);
      const chips = [...container.querySelectorAll('[data-testid="contact-right-chip"]')];
      expect(chips.map((c) => c.textContent)).toEqual([
        expect.stringMatching(new RegExp(`^Until .*${new Date(soon).getUTCFullYear()}$`)),
        en.contactRight.expired,
      ]);
      expect(chips[0]!.className).toContain('MuiChip-colorSuccess');
    },
  );
});

// Layout.tsx: <main> has px: 3.5 (2 x 28 px); the grid has a 1 px border on each side
const PAGE_PADDING_X = 56;
const GRID_BORDER_X = 2;
const WINDOW_WIDTH = 1440;

describe('LeadsDataGrid column widths (REV-252)', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const headerWidth = (field: string): number => {
    const header = container.querySelector(`[role="columnheader"][data-field="${field}"]`);
    expect(header, `header ${field}`).not.toBeNull();
    return parseFloat(
      (header as HTMLElement).style.width || (header as HTMLElement).style.minWidth,
    );
  };

  const render = async () => {
    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            ThemeProvider,
            { theme: getTheme('dark', 'en') },
            React.createElement(LeadsDataGrid, { leads: [lead('a', {})] }),
          ),
        ),
      );
    });
  };

  it('the fixed widths plus the business minimum fit a 1440 px window', () => {
    const { businessMin, ...fixed } = LEADS_GRID_WIDTHS;
    const sum = businessMin + Object.values(fixed).reduce((a, b) => a + b, 0);
    expect(sum).toBeLessThanOrEqual(WINDOW_WIDTH - RAIL_WIDTH - PAGE_PADDING_X - GRID_BORDER_X);
  });

  it('each fixed column renders at its width', async () => {
    await render();
    expect(headerWidth('niche')).toBe(LEADS_GRID_WIDTHS.niche);
    expect(headerWidth('status')).toBe(LEADS_GRID_WIDTHS.status);
    expect(headerWidth('totalScore')).toBe(LEADS_GRID_WIDTHS.score);
    expect(headerWidth('siteComplexity')).toBe(LEADS_GRID_WIDTHS.siteComplexity);
    expect(headerWidth('city')).toBe(LEADS_GRID_WIDTHS.city);
    expect(headerWidth('contactRight')).toBe(LEADS_GRID_WIDTHS.contactRight);
    expect(headerWidth('createdAt')).toBe(LEADS_GRID_WIDTHS.createdAt);
    expect(headerWidth('actions')).toBe(LEADS_GRID_WIDTHS.actions);
  });

  it('contact right keeps at least 170 px for its compact chip (REV-229)', () => {
    expect(LEADS_GRID_WIDTHS.contactRight).toBeGreaterThanOrEqual(170);
  });

  it('the business name has flex and a 240 px minimum', () => {
    expect(LEADS_GRID_BUSINESS_LAYOUT.flex).toBeGreaterThan(0);
    expect(LEADS_GRID_BUSINESS_LAYOUT.minWidth).toBe(240);
    expect(LEADS_GRID_WIDTHS.businessMin).toBe(240);
  });
});

describe('LeadsDataGrid short labels (REV-290)', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => useLanguageStore.getState().setLanguage('ru'));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    act(() => useLanguageStore.getState().setLanguage('en'));
  });

  it('shows the short label in the table and keeps the full one for the tooltip', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(
              ThemeProvider,
              { theme: getTheme('dark', 'ru') },
              React.createElement(LeadsDataGrid, {
                leads: [
                  lead('a', { siteComplexity: 'SMALL_MULTI_PAGE', status: 'ENGAGED' }),
                  lead('b', { status: 'AUDIT_FAILED', auditError: 'boom' }),
                ],
              }),
            ),
          ),
        ),
      );
    });
    const text = container.textContent ?? '';
    expect(text).toContain(ru.grid.short.siteComplexity.SMALL_MULTI_PAGE);
    expect(text).not.toContain(ru.siteComplexity.classes.SMALL_MULTI_PAGE);
    expect(text).toContain(ru.grid.short.statuses.ENGAGED);
    expect(text).not.toContain(ru.statuses.ENGAGED);
    expect(text).toContain(ru.grid.short.niches.dental);
    const retry = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === ru.grid.short.retryAudit,
    );
    expect(retry, 'short Retry button').toBeDefined();
    expect(retry!.getAttribute('aria-label')).toBe(ru.auditFailure.retry);
  });
});

describe('LeadsDataGrid opening a lead (REV-69)', () => {
  const h = useMountHarness();

  const leads: ILeadItem[] = [
    lead('a', { status: 'NEEDS_APPROVAL', city: 'Warsaw', totalScore: 40 }),
    lead('b', { status: 'SENT', previewUrl: 'about:blank#mvp-b' }),
    lead('c', { status: 'AUDIT_FAILED', auditError: 'boom' }),
    lead('d', { status: 'QUEUED' }),
  ];
  const grid = (items = leads) => React.createElement(LeadsDataGrid, { leads: items });
  const rows = () => [...document.body.querySelectorAll<HTMLElement>('[role="row"][data-id]')];
  const row = (id: string) => rows().find((r) => r.getAttribute('data-id') === id)!;
  const cell = (id: string, field: string) =>
    row(id).querySelector<HTMLElement>(`[role="gridcell"][data-field="${field}"]`)!;

  it('draws one row per lead with its business, domain and status label', async () => {
    await h.mount(grid());
    expect(rows().map((r) => r.getAttribute('data-id'))).toEqual(['a', 'b', 'c', 'd']);
    for (const l of leads) {
      expect(cell(l.id, 'businessName').textContent).toContain(l.businessName);
      expect(cell(l.id, 'businessName').textContent).toContain(l.domain);
      expect(cell(l.id, 'status').textContent).toBe(en.grid.short.statuses[l.status]);
    }
  });

  it('draws no row for no leads', async () => {
    await h.mount(grid([]));
    expect(rows()).toHaveLength(0);
  });

  it('a click on a row opens /leads/<id> and remembers the page it was opened from', async () => {
    await h.mount(grid(), { path: ROUTES.leads });
    expect(h.leadRoute()).toBeNull();
    await h.click(cell('b', 'city'));
    expect(h.leadRoute()).toBe(`b|${ROUTES.leads}`);
  });

  it('the business name is a link to the lead and opens it once', async () => {
    await h.mount(grid(), { path: ROUTES.leads });
    const name = [...cell('d', 'businessName').querySelectorAll('a')].find(
      (a) => a.textContent === 'Clinic d',
    )!;
    expect(name.getAttribute('href')).toBe('/leads/d');
    await h.click(name);
    expect(h.leadRoute()).toBe(`d|${ROUTES.leads}`);
  });

  it('HITL Review in the Actions column opens the lead awaiting review', async () => {
    await h.mount(grid(), { path: ROUTES.leads });
    const review = cell('a', 'actions').querySelector('button')!;
    expect(review.textContent).toBe(en.grid.hitlReview);
    await h.click(review);
    expect(h.leadRoute()).toBe(`a|${ROUTES.leads}`);
  });

  it('only a lead awaiting review has the HITL Review button', async () => {
    await h.mount(grid());
    const reviewButtons = [...document.body.querySelectorAll('button')].filter(
      (b) => b.textContent === en.grid.hitlReview,
    );
    expect(reviewButtons).toHaveLength(1);
  });

  it('the MVP demo and the website buttons are links that do not open the lead', async () => {
    await h.mount(grid(), { path: ROUTES.leads });
    const demo = cell('b', 'actions').querySelector('a')!;
    expect(demo.textContent).toBe(en.grid.mvpDemo);
    expect(demo.getAttribute('href')).toBe('about:blank#mvp-b');
    const original = cell('d', 'businessName').querySelector('a[target="_blank"]')!;
    expect(original.getAttribute('href')).toBe('https://d.example');
    // A click on a link inside the row keeps its own action; the row's click does not open the lead
    await act(async () => {
      demo.addEventListener('click', (event) => event.preventDefault());
      demo.click();
    });
    expect(h.leadRoute()).toBeNull();
  });

  it('Retry audit on a failed lead acts without opening the lead', async () => {
    const retry = vi
      .spyOn(apiClient, 'retryAudit')
      .mockResolvedValue({ success: true, status: 'QUEUED' });
    await h.mount(grid(), { path: ROUTES.leads });
    const button = [...cell('c', 'actions').querySelectorAll('button')].find(
      (b) => b.textContent === en.grid.short.retryAudit,
    );
    await h.click(button);
    expect(retry).toHaveBeenCalledWith('c');
    expect(h.leadRoute()).toBeNull();
  });
});
