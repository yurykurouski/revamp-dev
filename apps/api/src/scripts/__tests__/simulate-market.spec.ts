import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseSimulateArgs, runSimulateCli } from '../simulate-market.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('parseSimulateArgs', () => {
  it('uses the defaults', () => {
    expect(parseSimulateArgs([])).toEqual({
      params: { seed: 42, lots: 600, studios: 20, releases: 60 },
    });
  });

  it('reads every option', () => {
    expect(
      parseSimulateArgs([
        '--seed',
        '7',
        '--lots',
        '100',
        '--studios',
        '5',
        '--releases',
        '10',
        '--out',
        'a.md',
        '--json',
        'a.json',
      ]),
    ).toEqual({
      params: { seed: 7, lots: 100, studios: 5, releases: 10 },
      out: 'a.md',
      json: 'a.json',
    });
  });

  it('rejects an unknown option, a missing value and an out-of-range number', () => {
    expect(() => parseSimulateArgs(['--nope', '1'])).toThrow(/Unknown option/);
    expect(() => parseSimulateArgs(['--seed'])).toThrow(/needs a value/);
    expect(() => parseSimulateArgs(['--lots', '10'])).toThrow(/lots/);
    expect(() => parseSimulateArgs(['--seed', 'abc'])).toThrow(/seed/);
  });
});

describe('runSimulateCli', () => {
  it('prints the Markdown without --out', () => {
    let out = '';
    runSimulateCli(['--lots', '60', '--studios', '4', '--releases', '5'], (s) => (out += s));
    expect(out.startsWith('Synthetic simulation — not market data')).toBe(true);
  });

  it('writes the Markdown and JSON files, the same for the same seed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sim-'));
    dirs.push(dir);
    const args = ['--lots', '60', '--studios', '4', '--releases', '5'];
    runSimulateCli(
      [...args, '--out', join(dir, 'a.md'), '--json', join(dir, 'a.json')],
      () => undefined,
    );
    runSimulateCli(
      [...args, '--out', join(dir, 'b.md'), '--json', join(dir, 'b.json')],
      () => undefined,
    );
    expect(readFileSync(join(dir, 'a.md'), 'utf8')).toBe(readFileSync(join(dir, 'b.md'), 'utf8'));
    expect(readFileSync(join(dir, 'a.json'), 'utf8')).toBe(
      readFileSync(join(dir, 'b.json'), 'utf8'),
    );
    expect(JSON.parse(readFileSync(join(dir, 'a.json'), 'utf8')).scenarios).toHaveLength(16);
  });
});
