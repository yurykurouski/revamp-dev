/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import '../../i18n/index.js';
import { IconRail } from '../../components/IconRail.js';
import {
  RAIL_PAGE_LOADERS,
  loadOwnerCheckPage,
  loadOwnerConfirmPage,
  loadOwnerRequestPage,
  loadOwnerWithdrawPage,
  preloadRailPage,
} from '../lazyPages.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('preloading lazy rail pages (REV-248)', () => {
  const original = { ...RAIL_PAGE_LOADERS };
  const leads = vi.fn(() => Promise.resolve({}));
  const settings = vi.fn(() => Promise.resolve({}));

  beforeEach(() => {
    leads.mockClear();
    settings.mockClear();
    RAIL_PAGE_LOADERS.leads = leads;
    RAIL_PAGE_LOADERS.settings = settings;
  });
  afterEach(() => {
    Object.assign(RAIL_PAGE_LOADERS, original);
  });

  it('starts the loader of the page it is given and no other', () => {
    preloadRailPage('leads');
    expect(leads).toHaveBeenCalledTimes(1);
    expect(settings).not.toHaveBeenCalled();
  });

  it('does nothing for the queue, which is in the entry chunk', () => {
    expect(RAIL_PAGE_LOADERS.queue).toBeUndefined();
    expect(() => preloadRailPage('queue')).not.toThrow();
    expect(leads).not.toHaveBeenCalled();
  });

  it('the public owner pages are lazy and are not rail pages (REV-259)', () => {
    for (const loader of [
      loadOwnerCheckPage,
      loadOwnerRequestPage,
      loadOwnerConfirmPage,
      loadOwnerWithdrawPage,
    ])
      expect(typeof loader).toBe('function');
    for (const loader of Object.values(RAIL_PAGE_LOADERS)) {
      expect([
        loadOwnerCheckPage,
        loadOwnerRequestPage,
        loadOwnerConfirmPage,
        loadOwnerWithdrawPage,
      ]).not.toContain(loader);
    }
  });

  it('survives a rejected import without an unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    RAIL_PAGE_LOADERS.leads = () => Promise.reject(new Error('chunk failed'));
    expect(() => preloadRailPage('leads')).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  describe('from the rail', () => {
    let container: HTMLDivElement;
    let root: Root;
    beforeEach(() => {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      act(() => {
        root.render(
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(IconRail, {
              activePage: 'queue',
              needsYouCount: 0,
              discovery: 'idle',
              onOpenDiscovery: () => {},
              onOpenShortcuts: () => {},
              onSignOut: () => {},
            }),
          ),
        );
      });
    });
    afterEach(() => {
      act(() => root.unmount());
      container.remove();
    });

    const item = (key: string) => container.querySelector<HTMLElement>(`[data-rail="${key}"]`)!;

    it('hover, focus and pointer down on an item preload its page', () => {
      act(() => {
        item('leads').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      expect(leads).toHaveBeenCalledTimes(1);
      act(() => {
        item('leads').dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      });
      expect(leads).toHaveBeenCalledTimes(2);
      act(() => {
        item('settings').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      });
      expect(settings).toHaveBeenCalledTimes(1);
    });
  });
});
