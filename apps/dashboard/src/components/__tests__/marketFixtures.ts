import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { IMaskedLot, Serialized } from '@revamp/shared-types';
import { getTheme } from '../../theme/theme.js';

/** Shared by the market specs (REV-238): a masked lot, and a small mounting harness with a router and a query client */
export const maskedLot = (extra: Partial<Serialized<IMaskedLot>> = {}): Serialized<IMaskedLot> => ({
  id: 'a'.repeat(24),
  niche: 'dental',
  city: 'Warsaw',
  band: 'A',
  priceCents: 4900,
  currency: 'USD',
  releaseAt: '2026-12-01T09:00:00.000Z',
  signals: [
    { signal: 'siteEra', level: 'high' },
    { signal: 'lcp', level: 'low' },
  ],
  verifiedOwnerRequest: false,
  offer: 'redesign',
  ...extra,
});

export const flushAll = () => act(async () => new Promise((r) => setTimeout(r, 0)));

/** Shows the router's current path and query so a test can read them */
export const LocationProbe: React.FC = () => {
  const location = useLocation();
  return React.createElement(
    'output',
    { 'data-testid': 'location' },
    `${location.pathname}${location.search}`,
  );
};

export interface Mounted {
  container: HTMLDivElement;
  root: Root;
  queryClient: QueryClient;
  unmount: () => void;
  location: () => string;
}

/** Renders `element` inside the providers every page needs; `unmount` cleans up the DOM */
export async function mountApp(
  element: React.ReactElement,
  initialEntry = '/',
  flush = true,
): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(
          ThemeProvider,
          { theme: getTheme('light') },
          React.createElement(
            MemoryRouter,
            { initialEntries: [initialEntry] },
            element,
            React.createElement(LocationProbe),
          ),
        ),
      ),
    );
  });
  if (flush) {
    await flushAll();
    await flushAll();
  }
  return {
    container,
    root,
    queryClient,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
      document.body.innerHTML = '';
      queryClient.clear();
    },
    location: () => container.querySelector('[data-testid="location"]')!.textContent ?? '',
  };
}

export const buttonByText = (scope: ParentNode, text: string | RegExp) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    typeof text === 'string'
      ? b.textContent === text || b.getAttribute('aria-label') === text
      : text.test(b.textContent ?? '') || text.test(b.getAttribute('aria-label') ?? ''),
  );

export const typeInto = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });

export const choose = (select: HTMLSelectElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
