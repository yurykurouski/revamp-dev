/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { ThemeProvider } from '@mui/material';
import i18n from '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ApiError } from '../../api/client.js';
import { getTheme } from '../../theme/theme.js';
import { MvpLoadError, mvpLoadErrorMessage } from '../leadReview/MvpLoadError.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('mvpLoadErrorMessage (REV-243)', () => {
  it('returns the API message of an ApiError', () => {
    expect(mvpLoadErrorMessage(new ApiError('Storage is down', 500, 'INTERNAL'), i18n.t)).toBe(
      'Storage is down',
    );
  });
  it('never shows a raw network error', () => {
    expect(mvpLoadErrorMessage(new TypeError('Failed to fetch'), i18n.t)).toBe(
      en.mvpLoad.unreachable,
    );
  });
});

describe('MvpLoadError (REV-243)', () => {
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

  const render = (props: {
    retrying?: boolean;
    variant?: 'blocking' | 'details';
    onRetry?: () => void;
  }) => {
    act(() => {
      root.render(
        React.createElement(
          ThemeProvider,
          { theme: getTheme('light') },
          React.createElement(MvpLoadError, {
            error: new ApiError('Storage is down', 500, 'INTERNAL'),
            onRetry: props.onRetry ?? (() => undefined),
            retrying: props.retrying ?? false,
            variant: props.variant ?? 'blocking',
          }),
        ),
      );
    });
  };
  const alert = () => container.querySelector<HTMLElement>('[data-testid="mvp-load-error"]')!;
  const retry = () => container.querySelector<HTMLButtonElement>('[data-testid="mvp-load-retry"]')!;

  it('shows the message with a Retry button that calls onRetry', () => {
    const onRetry = vi.fn();
    render({ onRetry });
    expect(alert().getAttribute('role')).toBe('alert');
    expect(alert().textContent).toContain('Storage is down');
    expect(retry().textContent).toContain(en.mvpLoad.retry);
    act(() => retry().click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('disables Retry while retrying', () => {
    render({ retrying: true });
    expect(retry().disabled).toBe(true);
  });

  it('maps the variant to the severity', () => {
    render({ variant: 'blocking' });
    expect(alert().className).toContain('MuiAlert-colorError'); // v9: Alert severity class is MuiAlert-color<Severity> (was standard<Severity>)
    render({ variant: 'details' });
    expect(alert().className).toContain('MuiAlert-colorWarning'); // v9: Alert severity class is MuiAlert-color<Severity> (was standard<Severity>)
  });

  it('uses the details text for the details variant', () => {
    render({ variant: 'details' });
    expect(alert().textContent).toContain('Could not load the prototype details');
  });
});
