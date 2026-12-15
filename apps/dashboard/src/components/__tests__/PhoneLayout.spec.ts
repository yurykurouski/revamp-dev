/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { ThemeProvider } from '@mui/material';
import { MemoryRouter } from 'react-router-dom';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { getTheme } from '../../theme/theme.js';
import { useLeadFilterStore } from '../../store/useLeadFilterStore.js';
import { FloatingToolsPanel, TOOLS_PANEL_STORAGE_KEY } from '../leadReview/FloatingToolsPanel.js';
import { TopBar } from '../TopBar.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A window of the given kind: `phone` matches the theme's `down('sm')` query, `desktop` matches nothing */
function mockWindow(kind: 'phone' | 'desktop') {
  window.matchMedia = ((query: string) => ({
    matches: kind === 'phone' && query.includes('max-width'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

describe('phone layout (REV-214)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.sessionStorage.clear();
    useLeadFilterStore.setState({ searchQuery: '' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  const render = (element: React.ReactElement) =>
    act(() => {
      root.render(
        React.createElement(
          ThemeProvider,
          { theme: getTheme('light') },
          React.createElement(MemoryRouter, null, element),
        ),
      );
    });

  const panel = () => container.querySelector<HTMLElement>('[data-testid="mvp-tools-panel"]')!;
  const tools = () =>
    React.createElement(
      'div',
      null,
      React.createElement(
        FloatingToolsPanel,
        null,
        React.createElement('button', { 'data-testid': 'tool' }, 'tool'),
      ),
    );

  describe('Design tools panel', () => {
    it('docks at the bottom, collapsed, without a drag handle on a phone', () => {
      mockWindow('phone');
      render(tools());
      expect(panel().dataset.docked).toBe('true');
      expect(panel().dataset.collapsed).toBe('true');
      // Docked: no inline floating position, no handle, no reset button
      expect(panel().style.left).toBe('');
      expect(container.querySelector('[data-testid="mvp-tools-handle"]')).toBeNull();
      expect(
        container.querySelector(`button[aria-label="${en.mvpTools.resetPosition}"]`),
      ).toBeNull();
      expect(container.querySelector('[data-testid="tool"]')).toBeNull();
    });

    it('opens on demand through the expand button', () => {
      mockWindow('phone');
      render(tools());
      act(() => {
        container
          .querySelector<HTMLButtonElement>(`button[aria-label="${en.mvpTools.expand}"]`)!
          .click();
      });
      expect(panel().dataset.collapsed).toBe('false');
      expect(container.querySelector('[data-testid="tool"]')).not.toBeNull();
    });

    it('keeps a choice the operator already made in this session', () => {
      mockWindow('phone');
      window.sessionStorage.setItem(
        TOOLS_PANEL_STORAGE_KEY,
        JSON.stringify({ position: null, collapsed: false }),
      );
      render(tools());
      expect(panel().dataset.collapsed).toBe('false');
    });

    it('floats and starts open on a desktop, as before', () => {
      mockWindow('desktop');
      render(tools());
      expect(panel().dataset.docked).toBe('false');
      expect(panel().dataset.collapsed).toBe('false');
      expect(container.querySelector('[data-testid="mvp-tools-handle"]')).not.toBeNull();
    });
  });

  describe('top bar search', () => {
    const bar = () =>
      React.createElement(TopBar, { discovery: 'idle' as never, discoveryNewCount: 0 });
    const field = () => container.querySelector<HTMLInputElement>('input[type="search"]');
    const iconButton = (label: string) =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

    it('is an icon on a phone and opens a search row on tap', () => {
      mockWindow('phone');
      render(bar());
      expect(field()).toBeNull();
      act(() => iconButton(en.topBar.openSearch)!.click());
      expect(field()).not.toBeNull();
      expect(iconButton(en.topBar.closeSearch)).not.toBeNull();
    });

    it('closing the search row clears the query', () => {
      mockWindow('phone');
      useLeadFilterStore.setState({ searchQuery: 'bistro' });
      render(bar());
      // A query in force keeps the field visible
      expect(field()?.value).toBe('bistro');
      act(() => iconButton(en.topBar.closeSearch)!.click());
      expect(useLeadFilterStore.getState().searchQuery).toBe('');
      expect(field()).toBeNull();
    });

    it('opens on a `/` press (searchFocusRequest)', () => {
      mockWindow('phone');
      render(
        React.createElement(TopBar, {
          discovery: 'idle' as never,
          discoveryNewCount: 0,
          searchFocusRequest: 0,
        }),
      );
      expect(field()).toBeNull();
      render(
        React.createElement(TopBar, {
          discovery: 'idle' as never,
          discoveryNewCount: 0,
          searchFocusRequest: 1,
        }),
      );
      expect(field()).not.toBeNull();
    });

    it('is the full field on a desktop, with no open or close icon', () => {
      mockWindow('desktop');
      render(bar());
      expect(field()).not.toBeNull();
      expect(iconButton(en.topBar.openSearch)).toBeNull();
      expect(iconButton(en.topBar.closeSearch)).toBeNull();
    });
  });
});
