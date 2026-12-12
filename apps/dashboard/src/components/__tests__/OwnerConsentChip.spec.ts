/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ru } from '../../i18n/locales/ru.js';
import { be } from '../../i18n/locales/be.js';
import { pl } from '../../i18n/locales/pl.js';
import { lt } from '../../i18n/locales/lt.js';
import { OwnerConsentChip } from '../OwnerConsentChip.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('OwnerConsentChip (REV-257)', () => {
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
  const render = (lead: React.ComponentProps<typeof OwnerConsentChip>['lead']) =>
    act(() => root.render(React.createElement(OwnerConsentChip, { lead })));
  const chip = () => container.querySelector('[data-testid="owner-consent-chip"]');

  it('renders "Owner consented" in success color with the address and date in the tooltip when ownerConsentedAt is set', () => {
    render({
      ownerConsentedAt: '2026-12-05T10:00:00.000Z',
      ownerConsentEmail: 'owner@shop.example',
    });
    expect(chip()!.textContent).toBe(en.contactRight.ownerConsented);
    expect(chip()!.textContent).toBe('Owner consented');
    expect(chip()!.className).toContain('MuiChip-colorSuccess');
    // The tooltip title is the chip's accessible label
    expect(chip()!.getAttribute('aria-label')).toContain('owner@shop.example');
    expect(chip()!.getAttribute('aria-label')).toContain('2026');
  });

  it('renders nothing without ownerConsentedAt', () => {
    render({});
    expect(chip()).toBeNull();
    render({ ownerConsentEmail: 'owner@shop.example' });
    expect(chip()).toBeNull();
  });

  it('has the label and the tooltip in all five locales', () => {
    for (const locale of [en, ru, be, pl, lt]) {
      expect(locale.contactRight.ownerConsented.length).toBeGreaterThan(3);
      expect(locale.contactRight.ownerConsentedTooltip).toContain('{{email}}');
      expect(locale.contactRight.ownerConsentedTooltip).toContain('{{date}}');
    }
  });
});
