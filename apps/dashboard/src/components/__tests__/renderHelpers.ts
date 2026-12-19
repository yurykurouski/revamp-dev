/**
 * Shared mounting helpers of the pipeline-action component specs (REV-69). Not a spec: it holds no test.
 * Elements are built with React.createElement because Vitest collects only `*.spec.ts`.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import type { ILeadItem } from '../../api/client.js';
import { getTheme } from '../../theme/theme.js';
import { ROUTES, type LeadLocationState } from '../../routes/paths.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** An audited lead, the base of every fixture */
export const makeLead = (id: string, extra: Partial<ILeadItem> = {}): ILeadItem => ({
  id,
  businessName: `Clinic ${id}`,
  domain: `${id}.example`,
  originalUrl: `https://${id}.example`,
  niche: 'dental',
  status: 'AUDITED',
  createdAt: '2026-11-01T10:00:00.000Z',
  ...extra,
});

/** Lets React Query hand results to observers (it uses a zero-delay timer) */
export const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

/** Polls until `check` holds, flushing between tries; for MUI transitions that finish on a timer */
export const waitUntil = async (check: () => boolean, label: string, tries = 40) => {
  for (let i = 0; i < tries; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
  expect(check(), label).toBe(true);
};

/** What the lead route draws, so a test reads where a click went and where the lead returns to */
const LeadRouteProbe: React.FC = () => {
  const { id } = useParams();
  const state = useLocation().state as LeadLocationState | null;
  return React.createElement(
    'div',
    { 'data-testid': 'lead-route' },
    `${id ?? ''}|${state?.from ?? ''}`,
  );
};

export interface MountOptions {
  /** The page the element sits on; a lead opened from it returns here (default: All leads) */
  path?: string;
  client?: QueryClient;
}

/**
 * Registers the mount and clean-up hooks of one spec and returns its helpers. Call it inside a `describe`.
 * The element is rendered with the real theme, a real React Query client (no retries) and a router whose
 * `/leads/:id` route shows `lead-route`.
 */
export function useMountHarness() {
  let container: HTMLDivElement;
  let root: Root;
  let client: QueryClient;

  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
    client.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mount = async (element: React.ReactElement, options: MountOptions = {}) => {
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: options.client ?? client },
          React.createElement(
            ThemeProvider,
            { theme: getTheme('light') },
            React.createElement(
              MemoryRouter,
              { initialEntries: [options.path ?? ROUTES.leads] },
              React.createElement(
                Routes,
                null,
                React.createElement(Route, {
                  path: ROUTES.lead,
                  element: React.createElement(LeadRouteProbe),
                }),
                React.createElement(Route, { path: '*', element }),
              ),
            ),
          ),
        ),
      );
    });
    await flush();
  };

  const click = async (el: Element | null | undefined) => {
    expect(el).toBeTruthy();
    await act(async () => (el as HTMLElement).click());
    await flush();
  };

  /** Portals (dialogs) are under document.body, so the lookups start there */
  const buttonByText = (text: string) =>
    [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  const buttonByName = (name: string) =>
    [...document.body.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-label') === name,
    );
  const dialog = () => document.body.querySelector('[role="dialog"]');
  const alertText = () => document.body.querySelector('[role="alert"]')?.textContent;
  const leadRoute = () =>
    document.body.querySelector('[data-testid="lead-route"]')?.textContent ?? null;

  return {
    get container() {
      return container;
    },
    get client() {
      return client;
    },
    mount,
    click,
    buttonByText,
    buttonByName,
    dialog,
    alertText,
    leadRoute,
  };
}
