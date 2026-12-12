import { describe, it, expect } from 'vitest';
import { hoursLabel, interestKey, parseMarketParams } from '../marketFormat.js';

const parse = (query: string) => parseMarketParams(new URLSearchParams(query));

describe('parseMarketParams (REV-238)', () => {
  it('reads valid filters and the page', () => {
    expect(parse('niche=dental&band=C&city=%20Warsaw%20&page=3')).toEqual({
      niche: 'dental',
      band: 'C',
      city: 'Warsaw',
      page: 3,
    });
  });

  it('drops invalid values instead of sending them', () => {
    expect(parse('niche=pirates&band=E&city=%20%20&page=0')).toEqual({
      niche: undefined,
      band: undefined,
      city: undefined,
      page: 1,
    });
    expect(parse('page=1.5').page).toBe(1);
    expect(parse('page=abc').page).toBe(1);
    expect(parse('').page).toBe(1);
  });

  it('cuts a city to the API limit of 100 characters', () => {
    expect(parse(`city=${'x'.repeat(150)}`).city).toHaveLength(100);
  });
});

describe('interestKey and hoursLabel (REV-238)', () => {
  it('meets spellings of a city on the same key, per niche', () => {
    expect(interestKey('dental', '  WARSAW ')).toBe(interestKey('dental', 'warsaw'));
    expect(interestKey('dental', 'Warsaw')).not.toBe(interestKey('auto', 'Warsaw'));
    expect(interestKey('dental', 'Łódź')).toBe(interestKey('dental', 'łódź'));
  });

  it('lists the UTC hours with minutes', () => {
    expect(hoursLabel([9, 15])).toBe('09:00, 15:00');
    expect(hoursLabel([])).toBe('');
  });
});
