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
import { ErrorBoundary } from '../ErrorBoundary.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const Bomb: React.FC<{ explode: boolean }> = ({ explode }) => {
  if (explode) throw new Error('render exploded');
  return React.createElement('p', { 'data-testid': 'ok' }, 'fine');
};

describe('ErrorBoundary (REV-212)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  const show = (explode: boolean, resetKey = 'a', variant: 'page' | 'section' = 'page') =>
    act(() => {
      root.render(
        React.createElement(
          ThemeProvider,
          { theme: getTheme('dark', 'en') },
          React.createElement(
            ErrorBoundary,
            { variant, resetKey },
            React.createElement(Bomb, { explode }),
          ),
        ),
      );
    });
  const revampLogs = () => errorSpy.mock.calls.filter((c: unknown[]) => c[0] === '[revamp]');

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('renders its children when nothing throws', () => {
    show(false);
    expect(container.querySelector('[data-testid="ok"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="error-fallback"]')).toBeNull();
  });

  it('shows the fallback with both buttons and logs a render entry with the route', () => {
    window.history.pushState({}, '', '/leads/abc');
    show(true);
    const fallback = container.querySelector('[data-testid="error-fallback"]');
    expect(fallback).not.toBeNull();
    expect(fallback?.textContent).toContain(en.errorBoundary.title);
    expect(fallback?.textContent).toContain(en.errorBoundary.body);
    expect(fallback?.textContent).toContain(en.errorBoundary.reload);
    expect(fallback?.textContent).toContain(en.errorBoundary.backToQueue);
    const logs = revampLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0][1]).toBe('render');
    expect(logs[0][2]).toBe('render exploded');
    expect(logs[0][3]).toMatchObject({ route: '/leads/abc' });
    expect(logs[0][4]).toBeInstanceOf(Error);
  });

  it('Reload reloads the page', () => {
    show(true);
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...original, reload, pathname: original.pathname },
    });
    try {
      const button = [...container.querySelectorAll('button')].find(
        (b) => b.textContent === en.errorBoundary.reload,
      );
      act(() => button?.click());
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });

  it('Back to queue is a link to /', () => {
    show(true);
    const link = [...container.querySelectorAll('a')].find(
      (a) => a.textContent === en.errorBoundary.backToQueue,
    );
    expect(link?.getAttribute('href')).toBe('/');
  });

  it('recovers when resetKey changes', () => {
    show(true, 'a');
    expect(container.querySelector('[data-testid="error-fallback"]')).not.toBeNull();
    show(false, 'b');
    expect(container.querySelector('[data-testid="error-fallback"]')).toBeNull();
    expect(container.querySelector('[data-testid="ok"]')).not.toBeNull();
  });

  it('keeps the fallback while resetKey stays the same', () => {
    show(true, 'a');
    show(false, 'a');
    expect(container.querySelector('[data-testid="error-fallback"]')).not.toBeNull();
  });

  it('the section variant is not full window', () => {
    show(true, 'a', 'section');
    expect(
      container.querySelector('[data-testid="error-fallback"]')?.getAttribute('data-variant'),
    ).toBe('section');
  });
});
