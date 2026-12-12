/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@mui/material';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ApiError, apiClient, ILeadItem } from '../../api/client.js';
import { getTheme } from '../../theme/theme.js';
import { PrototypeStep } from '../leadReview/PrototypeStep.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lead: ILeadItem = {
  id: 'lead-1',
  businessName: 'Harbor Dental',
  domain: 'harbor.example',
  originalUrl: 'https://harbor.example',
  niche: 'dental',
  status: 'AUDITED',
  auditId: 'audit-1',
  createdAt: '2026-09-27T10:00:00.000Z',
};
const error = new ApiError('Storage is down', 500, 'INTERNAL');

describe('Prototype step: a failed MVP request (REV-243)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.spyOn(apiClient, 'getLlmProviders').mockResolvedValue({
      defaultProvider: 'claude',
      providers: [],
    } as never);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  const render = (reviewed: ILeadItem, onRetryMvp = vi.fn()) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    act(() => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(
            ThemeProvider,
            { theme: getTheme('light') },
            React.createElement(PrototypeStep, {
              lead: reviewed,
              audit: null,
              mvp: undefined,
              mvpError: error,
              onRetryMvp,
              isMvpRetrying: false,
            }),
          ),
        ),
      );
    });
    return onRetryMvp;
  };
  const alert = () => container.querySelector<HTMLElement>('[data-testid="mvp-load-error"]');
  const retry = () => container.querySelector<HTMLButtonElement>('[data-testid="mvp-load-retry"]');

  it('shows the error block instead of the generation spinner when there is no preview', () => {
    render(lead);
    expect(alert()!.textContent).toContain('Storage is down');
    expect(container.textContent).not.toContain(en.inspector.generatingTitle);
  });

  it('keeps the generation spinner while a generation is in progress', () => {
    render({ ...lead, status: 'GENERATING' });
    expect(container.textContent).toContain(en.inspector.generatingTitle);
    expect(alert()).toBeNull();
  });

  it('shows the preview with a details warning when the lead has a preview URL', () => {
    render({ ...lead, previewUrl: 'about:blank#mvp' });
    expect(container.querySelector('iframe')).not.toBeNull();
    expect(alert()!.className).toContain('MuiAlert-colorWarning'); // v9: Alert severity class is MuiAlert-color<Severity> (was standard<Severity>)
  });

  it('calls onRetryMvp from Retry', () => {
    const onRetryMvp = render(lead);
    act(() => retry()!.click());
    expect(onRetryMvp).toHaveBeenCalledTimes(1);
  });
});
