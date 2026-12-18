import { describe, it, expect } from 'vitest';
import { en } from '../locales/en.js';
import { ru } from '../locales/ru.js';
import { be } from '../locales/be.js';
import { pl } from '../locales/pl.js';
import { lt } from '../locales/lt.js';
import { NEED_LEVELS } from '@revamp/shared-types';
import { SUPPORTED_LANGUAGES } from '../languages.js';
import { NICHES } from '../niches.js';

type Tree = { [key: string]: string | Tree };

/** Every leaf as [dotted key, text] */
function leaves(tree: Tree, prefix = ''): Array<[string, string]> {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === 'string'
      ? [[`${prefix}${key}`, value] as [string, string]]
      : leaves(value, `${prefix}${key}.`),
  );
}

const placeholders = (text: string) => (text.match(/{{\s*\w+\s*}}/g) ?? []).sort();

const dictionaries = { en, ru, be, pl, lt } as const;

describe('Dashboard translations (REV-24)', () => {
  it('ships a dictionary for every supported language', () => {
    expect(Object.keys(dictionaries).sort()).toEqual([...SUPPORTED_LANGUAGES].sort());
  });

  const english = new Map(leaves(en));

  for (const [language, dictionary] of Object.entries(dictionaries)) {
    describe(language, () => {
      const entries = leaves(dictionary as Tree);

      it('has exactly the English keys', () => {
        expect(entries.map(([key]) => key).sort()).toEqual([...english.keys()].sort());
      });

      it('names no renderer the MVP no longer uses (REV-141)', () => {
        for (const [key, text] of entries) {
          expect(text, key).not.toMatch(/\bBento\b/i);
        }
      });

      it('has no empty texts', () => {
        for (const [key, text] of entries) {
          expect(text.trim(), key).not.toBe('');
        }
      });

      it('keeps the same interpolation placeholders as English', () => {
        for (const [key, text] of entries) {
          expect(placeholders(text), key).toEqual(placeholders(english.get(key)!));
        }
      });
    });
  }

  it('has its own level word for every lot signal and need level in every language (REV-238: the words agree in gender with the signal)', () => {
    const signals = Object.keys(en.market.lot.signals) as Array<keyof typeof en.market.lot.signals>;
    expect(signals.sort()).toEqual(['accessibility', 'lcp', 'siteEra', 'standards']);
    for (const [language, dictionary] of Object.entries(dictionaries)) {
      const lot = (dictionary as typeof en).market.lot as Record<string, unknown>;
      expect(lot['levels'], `${language} has no shared level words`).toBeUndefined();
      const table = lot['signalLevels'] as Record<string, Record<string, string>>;
      for (const signal of signals) {
        for (const level of NEED_LEVELS) {
          expect(table?.[signal]?.[level]?.trim(), `${language} ${signal} ${level}`).toBeTruthy();
        }
        // low, medium and high are three different words
        expect(
          new Set(NEED_LEVELS.map((level) => table[signal]![level])).size,
          `${language} ${signal}`,
        ).toBe(3);
      }
    }
  });

  it('has a table short label for every status, niche, site type and the retry button, never longer than the full one (REV-290; a cheap guard that a short label does not grow)', () => {
    for (const [language, dictionary] of Object.entries(dictionaries)) {
      const d = dictionary as typeof en;
      const short = d.grid.short;
      expect(Object.keys(short.statuses).sort(), language).toEqual(Object.keys(d.statuses).sort());
      expect(Object.keys(short.niches).sort(), language).toEqual(Object.keys(d.niches).sort());
      for (const [key, label] of Object.entries(short.statuses)) {
        const full = d.statuses[key as keyof typeof d.statuses];
        expect([...label].length, `${language} status ${key}`).toBeLessThanOrEqual(
          [...full].length,
        );
      }
      for (const [key, label] of Object.entries(short.niches)) {
        const full = d.niches[key as keyof typeof d.niches];
        expect([...label].length, `${language} niche ${key}`).toBeLessThanOrEqual([...full].length);
      }
      for (const [key, label] of Object.entries(short.siteComplexity)) {
        const full = d.siteComplexity.classes[key as keyof typeof d.siteComplexity.classes];
        expect([...label].length, `${language} site type ${key}`).toBeLessThanOrEqual(
          [...full].length,
        );
      }
      expect([...short.retryAudit].length, `${language} retry`).toBeLessThanOrEqual(
        [...d.auditFailure.retry].length,
      );
    }
  });

  it('labels every selectable niche in each niche list', () => {
    expect(NICHES).toContain('real_estate');
    for (const niche of NICHES) {
      expect(en.niches[niche]).toBeTruthy();
      expect(en.nichesPlural[niche]).toBeTruthy();
      expect(en.nichesDetailed[niche]).toBeTruthy();
    }
  });
});
