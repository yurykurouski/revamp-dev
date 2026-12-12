/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { ThemeProvider } from '@mui/material';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { getTheme } from '../../theme/theme.js';
import { VerifiedOwnerChip } from '../market/VerifiedOwnerChip.js';

describe('VerifiedOwnerChip (REV-259)', () => {
  afterEach(() => undefined);

  const html = renderToString(
    React.createElement(
      ThemeProvider,
      { theme: getTheme('light') },
      React.createElement(VerifiedOwnerChip),
    ),
  );

  it('says Verified owner request and is a success-colored outlined chip', () => {
    expect(html).toContain(en.market.lot.verifiedOwner);
    expect(html).toContain('MuiChip-colorSuccess');
    expect(html).toContain('MuiChip-outlined');
  });

  it('carries its hint as the accessible description, and names nothing of the business', () => {
    expect(html).toContain(en.market.lot.verifiedOwnerHint);
    expect(en.market.lot.verifiedOwner + en.market.lot.verifiedOwnerHint).not.toMatch(
      /\b(name|domain|email|phone)\b/i,
    );
  });
});
