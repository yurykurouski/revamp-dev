import { describe, it, expect } from 'vitest';
import { findPhone, looksLikeOpeningHours, looksLikePhone } from '../contact-fields.js';

describe('looksLikePhone and findPhone (REV-313)', () => {
  it.each([
    '23-12-2026',
    '23.12.2026',
    '23/12/2026',
    '2026-12-23',
    '2005–2026',
    '9.00-18.00',
    '12345',
  ])('%s is not a phone', (v) => expect(looksLikePhone(v)).toBe(false));

  it.each([
    '+370 5 263 9650',
    '8 5 263 9650',
    '+48 22 542 18 04',
    '(22) 123-45-67',
    '+7 (812) 333-22-11',
    '+370 612 34567',
    '+44 20 7946 0958',
    '+48111222333',
  ])('%s is a phone and is found whole', (v) => {
    expect(looksLikePhone(v)).toBe(true);
    expect(findPhone({ marked: [`Tel. ${v}`], general: [] })).toBe(v);
  });

  it('skips a date before the phone', () =>
    expect(
      findPhone({
        marked: [],
        general: ['News 23-12-2026 EHU strengthens', 'Call +370 5 263 9650'],
      }),
    ).toBe('+370 5 263 9650'));

  it('skips a date followed by a time', () =>
    expect(
      findPhone({ marked: [], general: ['Updated 23-12-2026 14:00', '23.12.2026 09.30'] }),
    ).toBeUndefined());

  it('prefers a marked element', () =>
    expect(findPhone({ marked: ['8 5 263 9650'], general: ['+48 22 542 18 04'] })).toBe(
      '8 5 263 9650',
    ));

  it.each([
    '+370 5 263 9650, +370 612 34567',
    '+370 5 263 9650 / 8 612 34567',
    '+370 5 263 9650 – 8 612 34567',
    '+370 5 263 9650\n8 612 34567',
  ])('takes the first of two phones in %j', (v) =>
    expect(findPhone({ marked: [v], general: [] })).toBe('+370 5 263 9650'),
  );

  it('keeps a number whose parts are divided by spaced dashes', () =>
    expect(findPhone({ marked: ['+48 - 22 - 542 18 04'], general: [] })).toBe(
      '+48 - 22 - 542 18 04',
    ));

  it.each([
    'NIP 525-21-12-345',
    'REGON: 012345678',
    'PVM kodas LT100001234567',
    '1 200 000 zł',
    'Copyright 2005–2026',
  ])('finds no phone in %s', (v) =>
    expect(findPhone({ marked: [], general: [v] })).toBeUndefined(),
  );
});

describe('looksLikeOpeningHours (REV-313)', () => {
  it.each(['Mon-Fri: 9am - 6pm', 'Pon-Pt: 09:00 – 19:00', 'I-V 9.00-18.00', 'Пн-Пт 9-18', '24/7'])(
    '%s is opening hours',
    (v) => expect(looksLikeOpeningHours(v)).toBe(true),
  );

  it.each([
    '14',
    '19:14:40',
    '9-18',
    'January 10-12',
    '2026-2027',
    '23-12-2026',
    'Centrum handlowe',
  ])('%s is not opening hours', (v) => expect(looksLikeOpeningHours(v)).toBe(false));
});
