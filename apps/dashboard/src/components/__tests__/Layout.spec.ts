/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from '@mui/material';
import { MemoryRouter } from 'react-router-dom';
import '../../i18n/index.js';
import { getTheme } from '../../theme/theme.js';
import { MAIN_FILL_HEIGHT, MAIN_MIN_HEIGHT } from '../Layout.js';
import { TopBar, TOP_BAR_HEIGHT } from '../TopBar.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('page-fill height (REV-245)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('MAIN_FILL_HEIGHT is the viewport less the top bar, its 1px border and the 48px padding', () => {
    expect(TOP_BAR_HEIGHT).toBe(56);
    expect(MAIN_FILL_HEIGHT).toBe('calc(100vh - 57px - 48px)');
    expect(MAIN_MIN_HEIGHT).toBe(480);
  });

  it('the toolbar is TOP_BAR_HEIGHT tall at a desktop width', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(
          ThemeProvider,
          { theme: getTheme('dark', 'en') },
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(TopBar, {
              discovery: { state: 'idle' } as never,
              discoveryNewCount: 0,
            }),
          ),
        ),
      );
    });
    const toolbar = container.querySelector('.MuiToolbar-root')!;
    expect(getComputedStyle(toolbar).minHeight).toBe('56px');
    act(() => root.unmount());
  });
});
