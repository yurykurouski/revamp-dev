/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '@mui/material';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { getTheme } from '../../theme/theme.js';
import type { ILeadItem } from '../../api/client.js';
import { LeadsDataGrid, LEADS_GRID_WIDTHS, LEADS_GRID_BUSINESS_LAYOUT } from '../LeadsDataGrid.js';
import { RAIL_WIDTH } from '../IconRail.js';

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
  });

  it('shows the right of each lead, and nothing for a lead without one', async () => {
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
      expect.stringMatching(/^Until .*2026$/),
      en.contactRight.expired,
    ]);
    expect(chips[0]!.className).toContain('MuiChip-colorSuccess');
  });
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
