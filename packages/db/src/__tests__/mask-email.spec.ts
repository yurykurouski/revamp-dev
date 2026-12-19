import { describe, it, expect } from 'vitest';
import { maskEmail } from '../mask-email.js';

describe('maskEmail (REV-297)', () => {
  it('keeps the first character of the local part and the full domain', () => {
    expect(maskEmail('jane.doe@example.com')).toBe('j***@example.com');
  });
  it('masks a one-character local part completely', () => {
    expect(maskEmail('a@example.com')).toBe('*@example.com');
  });
  it('trims the address', () => {
    expect(maskEmail('  jane@example.com \n')).toBe('j***@example.com');
  });
  it('returns *** without an @ or for an empty value', () => {
    expect(maskEmail('not-an-address')).toBe('***');
    expect(maskEmail('')).toBe('***');
    expect(maskEmail('   ')).toBe('***');
    expect(maskEmail('@example.com')).toBe('***');
    expect(maskEmail('jane@')).toBe('***');
  });
  it('keeps an uppercase or IDN domain as given', () => {
    expect(maskEmail('Jane@Example.COM')).toBe('J***@Example.COM');
    expect(maskEmail('jane@bücher.example')).toBe('j***@bücher.example');
  });
  it('splits at the last @ so a quoted local part never leaks', () => {
    expect(maskEmail('"a@b"@example.com')).toBe('"***@example.com');
  });
  it('never throws on non-string input', () => {
    expect(maskEmail(undefined as unknown as string)).toBe('***');
    expect(maskEmail(null as unknown as string)).toBe('***');
  });
});
