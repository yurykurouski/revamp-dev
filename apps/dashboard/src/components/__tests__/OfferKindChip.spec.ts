/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { ThemeProvider } from '@mui/material';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { getTheme } from '../../theme/theme.js';
import { OfferKindChip } from '../OfferKindChip.js';
import { LotCard } from '../market/LotCard.js';
import { maskedLot } from './marketFixtures.js';

/** renderToString escapes the ampersand of "SEO & standards" */
const escaped = (text: string) => text.replace(/&/g, '&amp;');

const render = (element: React.ReactElement) =>
  renderToString(React.createElement(ThemeProvider, { theme: getTheme('light') }, element));

describe('OfferKindChip (REV-124)', () => {
  it('renders nothing for a redesign, no offer, or no kind', () => {
    expect(render(React.createElement(OfferKindChip, { kind: 'redesign' }))).not.toContain(
      'MuiChip',
    );
    expect(render(React.createElement(OfferKindChip, { kind: undefined }))).not.toContain(
      'MuiChip',
    );
  });

  it('shows an info chip for a standards offer, short or full', () => {
    const full = render(React.createElement(OfferKindChip, { kind: 'standards' }));
    expect(full).toContain(escaped(en.offer.chip));
    expect(full).toContain('MuiChip-colorInfo');
    const short = render(React.createElement(OfferKindChip, { kind: 'standards', short: true }));
    expect(short).toContain(en.offer.chipShort);
  });
});

describe('LotCard offer kind (REV-124)', () => {
  it('shows the chip for a standards lot only', () => {
    const standards = render(
      React.createElement(LotCard, {
        lot: maskedLot({ offer: 'standards' }),
        matchesInterest: false,
      }),
    );
    expect(standards).toContain(escaped(en.offer.chip));
    const redesign = render(
      React.createElement(LotCard, {
        lot: maskedLot({ offer: 'redesign' }),
        matchesInterest: false,
      }),
    );
    expect(redesign).not.toContain(escaped(en.offer.chip));
  });
});
