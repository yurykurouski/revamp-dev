/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { ThemeProvider } from '@mui/material';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { getTheme } from '../../theme/theme.js';

vi.mock('../../utils/turnstile.js', () => ({ loadTurnstile: vi.fn(), TURNSTILE_SCRIPT_URL: 'x' }));

import { loadTurnstile, type TurnstileApi } from '../../utils/turnstile.js';
import { TurnstileWidget } from '../owner/TurnstileWidget.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('TurnstileWidget (REV-259)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let api: {
    render: Mock<TurnstileApi['render']>;
    reset: Mock<TurnstileApi['reset']>;
    remove: Mock<TurnstileApi['remove']>;
  };
  const options = () =>
    api.render.mock.calls[0]![1] as Record<string, (...args: unknown[]) => void> &
      Record<string, unknown>;
  const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));

  beforeEach(() => {
    api = {
      render: vi.fn<TurnstileApi['render']>().mockReturnValue('widget-1'),
      reset: vi.fn<TurnstileApi['reset']>(),
      remove: vi.fn<TurnstileApi['remove']>(),
    };
    vi.mocked(loadTurnstile).mockReset().mockResolvedValue(api);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const mount = async (
    props: {
      resetKey?: number;
      onToken?: (t: string | null) => void;
      mode?: 'light' | 'dark';
    } = {},
  ) => {
    const onToken = props.onToken ?? vi.fn();
    const render = (resetKey: number) =>
      act(async () => {
        root.render(
          React.createElement(
            ThemeProvider,
            { theme: getTheme(props.mode ?? 'light') },
            React.createElement(TurnstileWidget, { siteKey: 'site-key', resetKey, onToken }),
          ),
        );
      });
    await render(props.resetKey ?? 0);
    await flush();
    return {
      onToken,
      rerender: async (key: number) => {
        await render(key);
        await flush();
      },
    };
  };

  it('renders with the site key, the theme mode and action public-check', async () => {
    await mount({ mode: 'dark' });
    expect(api.render).toHaveBeenCalledTimes(1);
    const [el, opts] = api.render.mock.calls[0]!;
    expect(el).toBeInstanceOf(HTMLElement);
    expect(opts).toMatchObject({
      sitekey: 'site-key',
      theme: 'dark',
      language: 'auto',
      action: 'public-check',
    });
  });

  it('calls onToken with the token from the callback', async () => {
    const { onToken } = await mount();
    act(() => options()['callback']!('the-token'));
    expect(onToken).toHaveBeenLastCalledWith('the-token');
  });

  it('calls onToken(null) on expired and on error, and shows the error text on error', async () => {
    const { onToken } = await mount();
    act(() => options()['expired-callback']!());
    expect(onToken).toHaveBeenLastCalledWith(null);
    expect(container.textContent).not.toContain(en.ownerCheck.captcha.failed);
    act(() => options()['error-callback']!());
    expect(onToken).toHaveBeenLastCalledWith(null);
    expect(container.textContent).toContain(en.ownerCheck.captcha.failed);
  });

  it('resets when resetKey changes and clears the token', async () => {
    const { onToken, rerender } = await mount({ resetKey: 0 });
    act(() => options()['callback']!('tok'));
    await rerender(1);
    expect(api.reset).toHaveBeenCalledWith('widget-1');
    expect(onToken).toHaveBeenLastCalledWith(null);
  });

  it('removes the widget on unmount', async () => {
    await mount();
    act(() => root.unmount());
    expect(api.remove).toHaveBeenCalledWith('widget-1');
    root = createRoot(container);
  });

  it('shows the load-failed text with Retry when the script cannot load, and Retry loads again', async () => {
    vi.mocked(loadTurnstile).mockRejectedValueOnce(new Error('blocked'));
    await mount();
    expect(container.textContent).toContain(en.ownerCheck.captcha.loadFailed);
    const retry = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === en.ownerCheck.captcha.retry,
    )!;
    expect(retry).toBeTruthy();
    await act(async () => retry.click());
    await flush();
    expect(api.render).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain(en.ownerCheck.captcha.loadFailed);
  });
});
