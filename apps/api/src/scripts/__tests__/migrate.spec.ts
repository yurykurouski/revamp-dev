import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runMigrations = vi.fn();
const connect = vi.fn();
const disconnect = vi.fn();

vi.mock('@revamp/db', () => ({
  runMigrations: (...args: unknown[]) => runMigrations(...args),
  redactMongoUri: (uri: string) => uri.replace(/\/\/[^@]*@/, '//***@'),
}));
vi.mock('mongoose', () => ({
  default: {
    connect: (...args: unknown[]) => connect(...args),
    disconnect: () => disconnect(),
  },
}));
vi.mock('../../config/env.js', () => ({
  env: { MONGODB_URI: 'mongodb://revamp_app:secret@mongo:27017/revamp' },
}));

import { parseMigrateArgs, runMigrateCli } from '../migrate.js';

describe('migrate CLI (REV-276)', () => {
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    runMigrations.mockReset().mockResolvedValue({ pending: [], applied: [] });
    connect.mockReset().mockResolvedValue(undefined);
    disconnect.mockReset().mockResolvedValue(undefined);
    log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    process.exitCode = undefined;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it('parses flags', () => {
    expect(parseMigrateArgs([])).toEqual({ apply: false, release: 'unknown' });
    expect(parseMigrateArgs(['--apply', '--release', 'abc'])).toEqual({
      apply: true,
      release: 'abc',
    });
    expect(() => parseMigrateArgs(['--release'])).toThrow(/--release needs a value/);
    expect(() => parseMigrateArgs(['--release', '--apply'])).toThrow(/--release needs a value/);
  });

  it('runs a dry run by default', async () => {
    runMigrations.mockResolvedValue({ pending: ['m1'], applied: [] });
    await runMigrateCli([]);
    expect(runMigrations).toHaveBeenCalledWith(expect.objectContaining({ apply: false }));
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines).toContain('[Migrate] pending 1');
    expect(process.exitCode).toBeUndefined();
  });

  it('applies with the release and prints one line per migration', async () => {
    runMigrations.mockResolvedValue({
      pending: ['m1', 'm2'],
      applied: [
        { id: 'm1', note: 'a' },
        { id: 'm2', note: 'b' },
      ],
    });
    await runMigrateCli(['--apply', '--release', 'abc']);
    expect(runMigrations).toHaveBeenCalledWith(
      expect.objectContaining({ apply: true, release: 'abc' }),
    );
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines).toContain('[Migrate] m1: a');
    expect(lines).toContain('[Migrate] m2: b');
    expect(lines).toContain('[Migrate] applied 2');
    expect(disconnect).toHaveBeenCalled();
  });

  it('logs the URI redacted', async () => {
    await runMigrateCli([]);
    const text = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(text).not.toContain('secret');
    expect(text).toContain('[Migrate] mongodb://***@mongo:27017/revamp');
  });

  it('sets exit code 1 on a failed migration and on a bad flag', async () => {
    runMigrations.mockRejectedValue(new Error('boom'));
    await runMigrateCli(['--apply']);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    await runMigrateCli(['--release']);
    expect(process.exitCode).toBe(1);
    expect(runMigrations).toHaveBeenCalledTimes(1);
  });
});
