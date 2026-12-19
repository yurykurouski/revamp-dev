/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { ThemeProvider } from '@mui/material';
import { MemoryRouter } from 'react-router-dom';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { getTheme } from '../../theme/theme.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { PublicPageShell } from '../owner/PublicPageShell.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('PublicPageShell (REV-259)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    useLanguageStore.setState({ language: 'en' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const mount = (
    props: { title?: string; focusKey?: string; wide?: boolean; hidePrivacyLink?: boolean } = {},
  ) =>
    act(async () => {
      root.render(
        React.createElement(
          ThemeProvider,
          { theme: getTheme('light') },
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(
              PublicPageShell,
              {
                title: props.title ?? 'A title',
                focusKey: props.focusKey,
                wide: props.wide,
                hidePrivacyLink: props.hidePrivacyLink,
              },
              React.createElement('p', null, 'body text'),
            ),
          ),
        ),
      );
    });

  it('renders a main landmark with one h1, the logo, the language select and the children, and no link but the privacy notice', async () => {
    await mount();
    expect(container.querySelectorAll('main')).toHaveLength(1);
    expect(container.querySelectorAll('h1')).toHaveLength(1);
    expect(container.querySelector('h1')!.textContent).toBe('A title');
    expect(container.querySelector('[data-testid="revamp-logo"]')).toBeTruthy();
    expect(container.querySelector('select')).toBeTruthy();
    expect(container.textContent).toContain('body text');
    expect([...container.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'))).toEqual([
      '/privacy',
    ]);
    expect(container.querySelector('nav')).toBeNull();
  });

  it('the footer link to the privacy notice has the right text and opens in a new tab (REV-176)', async () => {
    await mount();
    const link = container.querySelector('footer a')!;
    expect(link.textContent).toBe(en.legal.privacyLink);
    expect(link.getAttribute('href')).toBe('/privacy');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('hidePrivacyLink leaves the footer out, as on the privacy page itself (REV-176)', async () => {
    await mount({ hidePrivacyLink: true });
    expect(container.querySelectorAll('a[href]')).toHaveLength(0);
    expect(container.querySelector('footer')).toBeNull();
  });

  it('changing the language calls setLanguage', async () => {
    await mount();
    const select = container.querySelector('select')!;
    await act(async () => {
      select.value = 'pl';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(useLanguageStore.getState().language).toBe('pl');
  });

  it('moves focus to the h1 when focusKey changes, not on the first render', async () => {
    await mount({ focusKey: 'a' });
    const h1 = container.querySelector('h1')!;
    expect(document.activeElement).not.toBe(h1);
    await mount({ focusKey: 'b' });
    expect(document.activeElement).toBe(h1);
    expect(h1.getAttribute('tabindex')).toBe('-1');
  });
});
