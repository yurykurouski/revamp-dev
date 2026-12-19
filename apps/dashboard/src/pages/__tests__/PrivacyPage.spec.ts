/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { ThemeProvider } from '@mui/material';
import { MemoryRouter } from 'react-router-dom';
import notice from '../../../../../docs/legal/privacy-notice.md?raw';
import i18n from '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { pl } from '../../i18n/locales/pl.js';
import { getTheme } from '../../theme/theme.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { PrivacyPage } from '../PrivacyPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('PrivacyPage (REV-176)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    useLanguageStore.getState().setLanguage('en');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useLanguageStore.getState().setLanguage('en');
    vi.unstubAllGlobals();
  });

  const mount = () =>
    act(async () =>
      root.render(
        React.createElement(
          ThemeProvider,
          { theme: getTheme('light') },
          React.createElement(MemoryRouter, null, React.createElement(PrivacyPage)),
        ),
      ),
    );

  const titleOf = (source: string) => /^# (.+)$/m.exec(source)![1]!;
  const headingsOf = (source: string) =>
    [...source.matchAll(/^## (.+)$/gm)].map((match) => match[1]!);

  it('shows the notice title as the one h1, and its version and effective date', async () => {
    await mount();
    const h1s = container.querySelectorAll('h1');
    expect(h1s).toHaveLength(1);
    expect(h1s[0]!.textContent).toBe(titleOf(notice));
    const version = /\*\*(Version [\d.]+)\*\*/.exec(notice)![1]!;
    const effective = /\*\*(Effective [\d-]+)\*\*/.exec(notice)![1]!;
    expect(container.textContent).toContain(version);
    expect(container.textContent).toContain(effective);
  });

  it('renders every ## heading of the file, in order, as an h2', async () => {
    await mount();
    const expected = headingsOf(notice);
    expect(expected.length).toBeGreaterThanOrEqual(10);
    expect([...container.querySelectorAll('h2')].map((h) => h.textContent)).toEqual(expected);
  });

  it('shows the lawyer review line, no draft banner, and the placeholders, never a real name or address', async () => {
    await mount();
    expect(container.textContent).toContain('Reviewed by a lawyer on 2026-12-19.');
    expect(container.textContent).not.toMatch(/not legal advice|is a draft/i);
    expect(container.textContent).toContain('[Operator legal name]');
    expect(container.textContent).toContain('[Operator address]');
    expect(container.textContent).toContain('[privacy contact email]');
  });

  it('renders the tables of the notice as tables, with a header row', async () => {
    await mount();
    const tables = container.querySelectorAll('table');
    expect(tables.length).toBeGreaterThanOrEqual(3);
    for (const table of tables) expect(table.querySelectorAll('th').length).toBeGreaterThan(0);
  });

  it('has no footer link to itself, no script and no non-http link', async () => {
    await mount();
    expect(container.querySelector('footer')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    for (const a of container.querySelectorAll('a'))
      expect(a.getAttribute('href')).toMatch(/^(https?:|mailto:)/);
  });

  it('shows no English-only note in English', async () => {
    await mount();
    expect(container.textContent).not.toContain(pl.legal.englishOnlyNote);
    expect(container.textContent).not.toContain(en.legal.englishOnlyNote);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('in Polish it shows the note that the notice is in English, and keeps the English text', async () => {
    await act(async () => useLanguageStore.getState().setLanguage('pl'));
    expect(i18n.language).toBe('pl');
    await mount();
    expect(container.querySelector('[role="alert"]')!.textContent).toBe(pl.legal.englishOnlyNote);
    expect(container.querySelector('h1')!.textContent).toBe(titleOf(notice));
    expect(container.querySelector('div[lang="en"]')!.textContent).toContain('Version');
  });
});
