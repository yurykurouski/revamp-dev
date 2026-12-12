/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { ThemeProvider } from '@mui/material';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { getTheme } from '../../theme/theme.js';
import { OwnerConsentPanel } from '../owner/OwnerConsentPanel.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OFFER = {
  textVersion: 'v2' as const,
  text: 'I speak for this business.\nOnly at a@b.test, "quoted" & <b>.',
};

describe('OwnerConsentPanel (REV-259)', () => {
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

  const mount = (
    props: {
      onConsent?: () => void;
      busy?: boolean;
      error?: string | null;
      textChanged?: boolean;
      offer?: typeof OFFER;
    } = {},
  ) =>
    act(() =>
      root.render(
        React.createElement(
          ThemeProvider,
          { theme: getTheme('light') },
          React.createElement(OwnerConsentPanel, {
            offer: props.offer ?? OFFER,
            onConsent: props.onConsent ?? vi.fn(),
            busy: props.busy ?? false,
            error: props.error ?? null,
            textChanged: props.textChanged ?? false,
          }),
        ),
      ),
    );
  const agree = () =>
    [...container.querySelectorAll('button')].find(
      (b) => b.textContent === en.ownerCheck.consent.agree,
    ) as HTMLButtonElement;
  const tick = () => container.querySelector('input[type="checkbox"]') as HTMLInputElement;

  it('shows the offered text exactly, its version, and marks it English', () => {
    mount();
    const block = container.querySelector('blockquote[lang="en"]')!;
    expect(block.textContent).toBe(OFFER.text);
    expect(container.textContent).toContain(
      en.ownerCheck.consent.textLabel.replace('{{version}}', 'v2'),
    );
  });

  it('I agree is disabled until the checkbox is ticked, then calls onConsent once', () => {
    const onConsent = vi.fn();
    mount({ onConsent });
    expect(agree().disabled).toBe(true);
    act(() => tick().click());
    expect(tick().checked).toBe(true);
    expect(agree().disabled).toBe(false);
    act(() => agree().click());
    expect(onConsent).toHaveBeenCalledTimes(1);
  });

  it('is disabled while busy, even when ticked', () => {
    mount({ busy: true });
    act(() => tick().click());
    expect(agree()?.disabled ?? true).toBe(true);
  });

  it('shows the text-changed alert and an unticked box when the text changed', () => {
    mount();
    act(() => tick().click());
    expect(tick().checked).toBe(true);
    mount({ textChanged: true });
    expect(container.textContent).toContain(en.ownerCheck.consent.textChanged);
    expect(tick().checked).toBe(false);
    expect(agree().disabled).toBe(true);
  });

  it('unticks when a new text is offered', () => {
    mount();
    act(() => tick().click());
    mount({ offer: { textVersion: 'v2', text: 'A new text for a@b.test' } });
    expect(tick().checked).toBe(false);
  });

  it('shows an error in an alert', () => {
    mount({ error: 'Consent is not possible' });
    expect(container.querySelector('[role="alert"]')!.textContent).toContain(
      'Consent is not possible',
    );
  });
});
