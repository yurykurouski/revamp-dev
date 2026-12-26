import { describe, expect, it } from 'vitest';
import {
  IMAGE_SIZE_BUDGETS_MB,
  checkImageSizes,
  exitCode,
  formatSizeTable,
  unpackedSize,
} from '../lib/docker-size.mjs';

const MB = 1_000_000;
const sizes = (workers: number | null, api: number | null = 216 * MB) => ({
  'revamp-api': api,
  'revamp-workers': workers,
  'revamp-dashboard': 60 * MB,
});
const row = (rows: ReturnType<typeof checkImageSizes>, repository: string) =>
  rows.find((r) => r.repository === repository);

describe('image size budgets (REV-305)', () => {
  it('budgets are the documented values', () => {
    expect(IMAGE_SIZE_BUDGETS_MB).toEqual({
      'revamp-api': 300,
      'revamp-workers': 1000,
      'revamp-dashboard': 100,
    });
  });

  it('marks an image over its budget', () => {
    const rows = checkImageSizes(sizes(1_020_000_000));
    expect(row(rows, 'revamp-workers')).toMatchObject({
      status: 'over',
      sizeMb: 1020,
      headroomMb: -20,
    });
    expect(exitCode(rows)).toBe(1);
  });

  it('warns within 10 % of the budget', () => {
    const rows = checkImageSizes(sizes(950 * MB));
    expect(row(rows, 'revamp-workers')?.status).toBe('warn');
    expect(exitCode(rows)).toBe(0);
  });

  it('a missing image fails', () => {
    const rows = checkImageSizes(sizes(null));
    expect(row(rows, 'revamp-workers')).toMatchObject({
      status: 'missing',
      sizeMb: null,
      headroomMb: null,
    });
    expect(exitCode(rows)).toBe(1);
  });

  it('is ok well under budget', () => {
    const rows = checkImageSizes(sizes(800 * MB));
    expect(row(rows, 'revamp-api')).toMatchObject({ status: 'ok', sizeMb: 216, headroomMb: 84 });
    expect(exitCode(rows)).toBe(0);
  });

  it('formats the table in budget order', () => {
    const lines = formatSizeTable(checkImageSizes(sizes(null))).split('\n');
    expect(lines[0]).toBe('| Image | Size (MB) | Budget (MB) | Headroom (MB) | Status |');
    expect(lines.slice(2).map((line) => line.split('|')[1]?.trim())).toEqual(
      Object.keys(IMAGE_SIZE_BUDGETS_MB),
    );
    expect(lines[2]).toBe('| revamp-api | 216 | 300 | 84 | ok |');
    expect(lines[3]).toBe('| revamp-workers | - | 1000 | - | missing |');
  });
});

describe('unpacked image size (REV-305)', () => {
  it('sums the layer sizes of `docker history --human=false`, empty layers included', () => {
    expect(unpackedSize('0\n1380000\n0\n593000000\n97200000\n', 691_580_000)).toBe(691_580_000);
  });

  it('counts the unpacked layers when inspect reports the smaller compressed size (containerd store)', () => {
    expect(unpackedSize('100000000\n246000000\n', 120_000_000)).toBe(346_000_000);
  });

  it('refuses a sum below the inspect size: a layer that is not unpacked is listed as 0', () => {
    expect(() => unpackedSize('0\n1000\n', 120_000_000)).toThrow(/not unpacked/);
  });

  it.each(['', '\n', '12MB\n', '-1\n', '0\n0\n'])('refuses the history output %j', (text) => {
    expect(() => unpackedSize(text, 0)).toThrow();
  });
});
