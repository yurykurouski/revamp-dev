/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { ThemeProvider } from '@mui/material';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { getTheme } from '../../theme/theme.js';
import { RouteFallback, ROUTE_FALLBACK_DELAY_MS } from '../RouteFallback.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('RouteFallback (REV-248)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(
        React.createElement(
          ThemeProvider,
          { theme: getTheme('dark', 'en') },
          React.createElement(RouteFallback),
        ),
      );
    });
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('shows nothing before the delay, so a fast load does not flash', () => {
    act(() => {
      vi.advanceTimersByTime(ROUTE_FALLBACK_DELAY_MS - 1);
    });
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
  });

  it('shows a labelled progress bar after the delay', () => {
    act(() => {
      vi.advanceTimersByTime(ROUTE_FALLBACK_DELAY_MS);
    });
    const bar = container.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute('aria-label')).toBe(en.routeFallback.loading);
  });

  it('does not show after it unmounts before the delay', () => {
    act(() => root.unmount());
    expect(() => vi.advanceTimersByTime(ROUTE_FALLBACK_DELAY_MS)).not.toThrow();
    root = createRoot(container);
  });
});
