/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { ThemeProvider } from '@mui/material';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { getTheme } from '../../theme/theme.js';
import type { IOwnerPreviewView } from '@revamp/shared-types';
import { OwnerPreviewPanel } from '../owner/OwnerPreviewPanel.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SNIPPET = '<meta name="viewport" content="width=device-width, initial-scale=1">';

// REV-302: the request page shows the standards offer of a complex site instead of a prototype
const standardsPreview = (over: Partial<IOwnerPreviewView> = {}): IOwnerPreviewView => ({
  status: 'READY',
  attempts: 0,
  canRetry: false,
  offer: {
    reasons: ['complexity:internal_pages:32'],
    standards: {
      checks: { https: true, viewport: false, singleH1: false },
      failed: ['viewport', 'singleH1'],
      fixes: [{ check: 'viewport', snippet: SNIPPET }, { check: 'singleH1' }],
      scoreBefore: 70,
      scoreAfter: 90,
    },
  },
  ...over,
});

describe('OwnerPreviewPanel with a standards offer (REV-302)', () => {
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
    vi.unstubAllGlobals();
  });
  const mount = (preview: IOwnerPreviewView) =>
    act(() =>
      root.render(
        React.createElement(
          ThemeProvider,
          { theme: getTheme('light') },
          React.createElement(OwnerPreviewPanel, {
            preview,
            domain: 'example.test',
            busy: false,
            error: null,
            onRetry: () => undefined,
          }),
        ),
      ),
    );
  const text = () => container.textContent ?? '';

  it('shows the intro, the score, the snippet with a Copy button and the advice, and no frame or redesign', () => {
    mount(standardsPreview());
    expect(text()).toContain(en.ownerCheck.preview.standardsTitle);
    expect(text()).toContain(en.ownerCheck.preview.standardsIntro);
    expect(text()).toContain('many internal pages (32)');
    expect(text()).toContain('70/100 → 90/100');
    expect(container.querySelector('pre')?.textContent).toBe(SNIPPET);
    const copy = [...container.querySelectorAll('button')].filter((b) =>
      (b.getAttribute('aria-label') ?? '').includes(en.seo.checks.viewport),
    );
    expect(copy).toHaveLength(1);
    expect(text()).toContain(en.offer.advice.singleH1);
    expect(container.querySelector('iframe')).toBeNull();
    expect(text()).not.toContain(en.offer.view.redesign);
    expect(text()).not.toContain(en.ownerCheck.preview.missing);
  });

  it('uses the standards title as its heading, not "Your prototype"', () => {
    mount(standardsPreview());
    expect(container.querySelector('h2')?.textContent).toBe(en.ownerCheck.preview.standardsTitle);
    expect(container.querySelector('section')?.getAttribute('aria-label')).toBe(
      en.ownerCheck.preview.standardsTitle,
    );
    expect(container.querySelectorAll('h3')).toHaveLength(0);
    expect(text()).not.toContain(en.ownerCheck.preview.title);
  });

  it('copies a snippet', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    mount(standardsPreview());
    const button = [...container.querySelectorAll('button')].find((b) =>
      (b.getAttribute('aria-label') ?? '').includes(en.seo.checks.viewport),
    );
    await act(async () => button?.click());
    expect(writeText).toHaveBeenCalledWith(SNIPPET);
  });
});
