import { describe, expect, it } from 'vitest';
import {
  IMAGE_SIZE_BUDGETS_MB,
  checkImageSizes,
  exitCode,
  formatSizeTable,
  createTarSizeCounter,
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

/** A ustar header block; `size` as a number is written in octal, a Buffer is written as it is */
function header(name: string, size: number | Buffer, type = '0'): Buffer {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100);
  if (typeof size === 'number') block.write(size.toString(8).padStart(11, '0'), 124, 'ascii');
  else size.copy(block, 124);
  block.write(type, 156, 'ascii');
  block.write('ustar', 257, 'ascii');
  return block;
}
const pad = (data: Buffer) =>
  Buffer.concat([data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
const file = (name: string, length: number, type = '0') =>
  Buffer.concat([header(name, length, type), pad(Buffer.alloc(length, 7))]);
const paxRecord = (key: string, value: string) => {
  const body = ` ${key}=${value}\n`;
  let length = body.length + 1;
  while (`${length}${body}`.length !== length) length = `${length}${body}`.length;
  return `${length}${body}`;
};
const extension = (type: string, text: string) =>
  Buffer.concat([header('ext', Buffer.byteLength(text), type), pad(Buffer.from(text))]);
const END = Buffer.alloc(1024);

const measure = (parts: Buffer[], chunkSize = Infinity) => {
  const tar = Buffer.concat(parts);
  const counter = createTarSizeCounter();
  for (let at = 0; at < tar.length; at += chunkSize) {
    counter.write(tar.subarray(at, Math.min(at + chunkSize, tar.length)));
  }
  return counter.total();
};

describe('apparent size of an exported image (REV-305)', () => {
  it('sums a regular file, typeflag 0 or NUL', () => {
    expect(measure([file('a', 1000), END])).toBe(1000);
    expect(measure([file('a', 1000), file('b', 5, '\0'), END])).toBe(1005);
  });

  it('counts no directory, symlink or hard link (the linked file is counted once)', () => {
    const parts = [header('d/', 0, '5'), header('l', 0, '2'), file('a', 10), header('h', 0, '1')];
    expect(measure([...parts, END])).toBe(10);
  });

  it('takes a PAX size override for the next entry, to count and to skip', () => {
    const big = Buffer.concat([header('big', 0), pad(Buffer.alloc(3000, 7))]);
    const pax = extension('x', paxRecord('path', 'big') + paxRecord('size', '3000'));
    expect(measure([pax, big, file('b', 1), END])).toBe(3001);
  });

  it('keeps the PAX override across a GNU long name, and counts neither header', () => {
    const big = Buffer.concat([header('big', 0), pad(Buffer.alloc(600, 7))]);
    const long = extension('L', `${'n'.repeat(700)}\0`);
    expect(measure([extension('x', paxRecord('size', '600')), long, big, END])).toBe(600);
  });

  it('reads a base-256 size', () => {
    const size = Buffer.alloc(12);
    size[0] = 0x80;
    size.writeUInt32BE(70_000, 8);
    const parts = [header('a', size), pad(Buffer.alloc(70_000, 7)), file('b', 2), END];
    expect(measure(parts)).toBe(70_002);
  });

  it.each([1, 7, 100, 511, 513, 1000])('gives the same total in chunks of %i bytes', (chunk) => {
    const parts = [
      extension('x', paxRecord('size', '900')),
      Buffer.concat([header('p', 0), pad(Buffer.alloc(900, 7))]),
      header('d/', 0, '5'),
      file('a', 513),
      file('b', 512),
      END,
    ];
    expect(measure(parts, chunk)).toBe(1925);
  });

  it('ignores whatever follows the end of the archive', () => {
    expect(measure([file('a', 3), END, Buffer.alloc(9216)])).toBe(3);
  });

  it('refuses a truncated archive, an empty one and a header it cannot read', () => {
    expect(() => measure([file('a', 3)])).toThrow(/truncated/);
    expect(() => measure([header('a', 5000), Buffer.alloc(512)])).toThrow(/truncated/);
    expect(() => measure([])).toThrow(/truncated/);
    expect(() => measure([END])).toThrow(/no files/);
    expect(() => measure([header('a', Buffer.from('not a size!!')), END])).toThrow(/size/);
  });
});
