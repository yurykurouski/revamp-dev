/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, afterEach } from 'vitest';
import React, { act } from 'react';
import type { ICompletenessCheck, IMvpCompletenessReport } from '@revamp/shared-types';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ru } from '../../i18n/locales/ru.js';
import { formatDate } from '../../i18n/languages.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { CompletenessChecklist } from '../CompletenessChecklist.js';
import { useMountHarness } from './renderHelpers.js';

const check = (
  field: ICompletenessCheck['field'],
  tier: ICompletenessCheck['tier'],
  status: ICompletenessCheck['status'],
  extra: Partial<ICompletenessCheck> = {},
): ICompletenessCheck => ({ field, tier, status, ...extra });

const CHECKED_AT = '2026-12-10T14:30:00.000Z';
const DATE_OPTIONS = {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
} as const;

const report = (
  checks: ICompletenessCheck[],
  extra: Partial<IMvpCompletenessReport> = {},
): IMvpCompletenessReport => ({
  status: 'verified',
  score: 82,
  hasCriticalIssues: false,
  checks,
  checkedAt: CHECKED_AT,
  ...extra,
});

const allPresent = report([
  check('businessName', 'critical', 'present', {
    originalValue: 'Dr. Smile',
    mvpValue: 'Dr. Smile',
  }),
  check('phone', 'critical', 'present', { originalValue: '+48 123', mvpValue: '+48 123' }),
]);

describe('CompletenessChecklist (REV-69)', () => {
  const h = useMountHarness();
  const text = () => h.container.textContent ?? '';
  const mountReport = (value?: IMvpCompletenessReport | null) =>
    h.mount(React.createElement(CompletenessChecklist, { report: value }));
  const bodyRows = () => [...h.container.querySelectorAll('tbody tr')] as HTMLTableRowElement[];
  const fieldOf = (row: HTMLTableRowElement) => row.cells[0]!.firstElementChild!.textContent;

  afterEach(() => {
    act(() => useLanguageStore.getState().setLanguage('en'));
  });

  describe('without a verified report', () => {
    it.each([
      ['null', null],
      ['undefined', undefined],
    ])('a %s report says the MVP was not checked yet', async (_name, value) => {
      await mountReport(value);
      expect(text()).toContain(en.completeness.title);
      expect(text()).toContain(en.completeness.notChecked);
      expect(h.container.querySelector('table')).toBeNull();
      expect(text()).not.toContain('/100');
    });

    it('an unverified report warns to compare by eye and shows no table or score', async () => {
      await mountReport({
        status: 'unverified',
        hasCriticalIssues: false,
        checks: [],
        checkedAt: CHECKED_AT,
        error: 'boom',
        score: 50,
      });
      expect(text()).toContain(en.completeness.unverified);
      expect(text()).toContain(en.completeness.unverifiedBody);
      expect(h.container.querySelector('table')).toBeNull();
      expect(text()).not.toContain('/100');
    });
  });

  describe('a verified report', () => {
    it('shows the title and the score', async () => {
      await mountReport(allPresent);
      expect(text()).toContain(en.completeness.title);
      expect(text()).toContain(en.completeness.score.replace('{{score}}', '82'));
    });

    it('shows a score of 0 and leaves the score out when there is none', async () => {
      await mountReport({ ...allPresent, score: 0 });
      expect(text()).toContain(en.completeness.score.replace('{{score}}', '0'));
      await mountReport({ ...allPresent, score: undefined });
      expect(text()).not.toContain('/100');
    });

    it('lists the fields critical first and, in a tier, problems before what is fine', async () => {
      await mountReport(
        report([
          check('services', 'important', 'present'),
          check('phone', 'critical', 'present'),
          check('logo', 'informational', 'not_in_source'),
          check('email', 'critical', 'missing'),
          check('workingHours', 'important', 'altered'),
          check('address', 'critical', 'unsourced'),
        ]),
      );
      expect(bodyRows().map(fieldOf)).toEqual([
        en.completeness.fields.address,
        en.completeness.fields.email,
        en.completeness.fields.phone,
        en.completeness.fields.workingHours,
        en.completeness.fields.services,
        en.completeness.fields.logo,
      ]);
      expect(h.container.querySelectorAll('thead th')).toHaveLength(4);
      expect([...h.container.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual([
        en.completeness.field,
        en.completeness.original,
        en.completeness.mvp,
        en.completeness.status,
      ]);
    });

    it('shows each row with its tier, both values (a dash when empty) and its status', async () => {
      await mountReport(
        report([
          check('phone', 'critical', 'altered', { originalValue: '+48 123', mvpValue: '+48 999' }),
          check('email', 'critical', 'missing', { originalValue: 'a@b.pl' }),
          check('rating', 'informational', 'not_in_source'),
        ]),
      );
      // Within the critical tier a missing field sorts before a changed one
      const [email, phone, rating] = bodyRows();
      const cells = (row: HTMLTableRowElement) => [...row.cells].map((c) => c.textContent);
      expect(cells(email!)).toEqual([
        `${en.completeness.fields.email}${en.completeness.tiers.critical}`,
        'a@b.pl',
        '—',
        en.completeness.statuses.missing,
      ]);
      expect(cells(phone!)).toEqual([
        `${en.completeness.fields.phone}${en.completeness.tiers.critical}`,
        '+48 123',
        '+48 999',
        en.completeness.statuses.altered,
      ]);
      expect(cells(rating!)).toEqual([
        `${en.completeness.fields.rating}${en.completeness.tiers.informational}`,
        '—',
        '—',
        en.completeness.statuses.not_in_source,
      ]);
    });

    it('names who judged a row when the report says so', async () => {
      await mountReport(
        report([
          check('phone', 'critical', 'present', { judgedBy: 'llm' }),
          check('email', 'critical', 'present', { judgedBy: 'code' }),
          check('address', 'critical', 'present'),
        ]),
      );
      // All three are critical and present, so they keep the report's order
      expect(bodyRows().map((row) => row.cells[3]!.textContent)).toEqual([
        `${en.completeness.statuses.present}${en.completeness.judgedBy.llm}`,
        `${en.completeness.statuses.present}${en.completeness.judgedBy.code}`,
        en.completeness.statuses.present,
      ]);
    });

    it('prints when it was checked, in the current language', async () => {
      await mountReport(allPresent);
      expect(text()).toContain(
        en.completeness.checkedAt.replace('{{date}}', formatDate(CHECKED_AT, 'en', DATE_OPTIONS)),
      );
      act(() => useLanguageStore.getState().setLanguage('ru'));
      await mountReport(allPresent);
      expect(text()).toContain(
        ru.completeness.checkedAt.replace('{{date}}', formatDate(CHECKED_AT, 'ru', DATE_OPTIONS)),
      );
    });
  });

  describe('critical data', () => {
    it('names every critical field the MVP lost, changed or made up', async () => {
      await mountReport(
        report(
          [
            check('phone', 'critical', 'missing'),
            check('address', 'critical', 'unsourced'),
            check('email', 'critical', 'altered'),
            check('services', 'important', 'missing'),
          ],
          { hasCriticalIssues: true },
        ),
      );
      const alert = h.container.querySelector('[role="alert"]')!.textContent!;
      const [prefix] = en.completeness.criticalWarning.split('{{fields}}');
      expect(alert.startsWith(prefix!)).toBe(true);
      for (const field of ['phone', 'address', 'email'] as const) {
        expect(alert).toContain(en.completeness.fields[field]);
      }
      // An important field's gap is in the table, not in the critical warning
      expect(alert).not.toContain(en.completeness.fields.services);
      expect(text()).not.toContain(en.completeness.allCriticalPresent);
    });

    it('says all critical data is present when only other fields have gaps', async () => {
      await mountReport(
        report([check('phone', 'critical', 'present'), check('services', 'important', 'missing')]),
      );
      expect(h.container.querySelector('[role="alert"]')!.textContent).toBe(
        en.completeness.allCriticalPresent,
      );
    });
  });

  describe('who made the check (REV-37)', () => {
    const caption = (content: string) =>
      [...h.container.querySelectorAll('span, p')].find((el) =>
        el.textContent?.startsWith(content),
      );

    it('says the code checked it when the report has no method (an older report)', async () => {
      await mountReport(allPresent);
      const el = caption(en.completeness.method.deterministic)!;
      expect(el.textContent).toBe(en.completeness.method.deterministic);
      expect(el.getAttribute('aria-label') ?? '').toBe('');
    });

    it('names the model when an AI judged the fields', async () => {
      await mountReport({ ...allPresent, method: 'llm', model: 'gpt-test-1' });
      expect(text()).toContain(en.completeness.method.llm.replace('{{model}}', 'gpt-test-1'));
      expect(text()).not.toContain(en.completeness.method.deterministic);
    });

    it('shows a question mark for an AI report without a model name', async () => {
      await mountReport({ ...allPresent, method: 'llm' });
      expect(text()).toContain(en.completeness.method.llm.replace('{{model}}', '?'));
    });

    it('marks the code result as a fallback and gives the AI error in the tooltip', async () => {
      await mountReport({
        ...allPresent,
        method: 'deterministic',
        llmError: 'Model timed out',
      });
      const el = caption(en.completeness.method.deterministic)!;
      expect(el.textContent).toBe(`${en.completeness.method.deterministic} ⚠`);
      expect(el.getAttribute('aria-label')).toBe(
        en.completeness.llmFallback.replace('{{error}}', 'Model timed out'),
      );
    });
  });
});
