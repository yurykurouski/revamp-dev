import { describe, expect, it } from 'vitest';
import { en } from '../locales/en.js';
import { be } from '../locales/be.js';
import { lt } from '../locales/lt.js';
import { pl } from '../locales/pl.js';
import { ru } from '../locales/ru.js';

// REV-298: the country rule texts exist in all five locales, with the same placeholders
describe('marketing-email rule texts (REV-298)', () => {
  const locales = { en, ru, be, pl, lt };
  const keys = Object.keys(en.marketing) as (keyof typeof en.marketing)[];

  it.each(Object.entries(locales))('%s has every text, non-empty', (_name, locale) => {
    expect(Object.keys(locale.marketing).sort()).toEqual([...keys].sort());
    for (const key of keys) expect(locale.marketing[key].trim().length).toBeGreaterThan(10);
    expect(locale.refusals.marketingConsentRequired.length).toBeGreaterThan(10);
    expect(locale.refusals.legalPersonConfirmationRequired.length).toBeGreaterThan(10);
  });

  it.each(Object.entries(locales))(
    '%s keeps the {{country}} placeholder where English has it',
    (_n, locale) => {
      for (const key of ['countryNote', 'consentOnFile'] as const)
        expect(locale.marketing[key]).toContain('{{country}}');
    },
  );
});
