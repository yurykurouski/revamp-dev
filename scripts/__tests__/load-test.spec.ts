import { describe, expect, it } from 'vitest';
import {
  formatMarkdown,
  loadLeadUrl,
  parseLoadArgs,
  percentile,
  summarize,
  type MachineInfo,
} from '../lib/load-test';

// REV-216: the pure helpers of `npm run test:load` (scripts/load-test.ts); nothing here starts a process

describe('percentile', () => {
  const sorted = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  it('uses the nearest rank', () => {
    expect(percentile(sorted, 50)).toBe(50);
    expect(percentile(sorted, 95)).toBe(100);
    expect(percentile(sorted, 99)).toBe(100);
    expect(percentile(sorted, 10)).toBe(10);
    expect(percentile(sorted, 11)).toBe(20);
  });
  it('gives the one value for one sample', () => {
    expect(percentile([7], 50)).toBe(7);
    expect(percentile([7], 99)).toBe(7);
  });
  it('gives 0 for no samples', () => {
    expect(percentile([], 95)).toBe(0);
  });
  it('rejects a percentile outside 0..100', () => {
    expect(() => percentile(sorted, 101)).toThrow();
    expect(() => percentile(sorted, -1)).toThrow();
  });
});

describe('summarize', () => {
  it('computes the percentiles from unsorted samples and the error rate', () => {
    const samples = [5, 1, 3, 2, 4, 100, 6, 7, 8, 9];
    const s = summarize({
      name: 'x',
      samples,
      statuses: { 200: 8, 500: 2 },
      errors: 1,
      timeouts: 1,
      durationMs: 2000,
      expectedStatus: 200,
    });
    expect(s.requests).toBe(10);
    expect(s.p50).toBe(5);
    expect(s.p95).toBe(100);
    expect(s.max).toBe(100);
    expect(s.requestsPerSecond).toBe(5);
    expect(s.unexpectedStatuses).toEqual({ 500: 2 });
    expect(s.errorRate).toBeCloseTo((2 + 1 + 1) / 10);
  });
  it('does not change the samples it was given', () => {
    const samples = [3, 1, 2];
    summarize({
      name: 'x',
      samples,
      statuses: { 200: 3 },
      errors: 0,
      timeouts: 0,
      durationMs: 1000,
      expectedStatus: 200,
    });
    expect(samples).toEqual([3, 1, 2]);
  });
  it('has a zero error rate and no division by zero for an empty run', () => {
    const s = summarize({
      name: 'x',
      samples: [],
      statuses: {},
      errors: 0,
      timeouts: 0,
      durationMs: 0,
      expectedStatus: 200,
    });
    expect(s.requests).toBe(0);
    expect(s.errorRate).toBe(0);
    expect(s.requestsPerSecond).toBe(0);
  });
  it('counts a 429 as an error', () => {
    const s = summarize({
      name: 'login',
      samples: [1, 2],
      statuses: { 200: 1, 429: 1 },
      errors: 0,
      timeouts: 0,
      durationMs: 1000,
      expectedStatus: 200,
    });
    expect(s.errorRate).toBe(0.5);
  });
});

describe('parseLoadArgs', () => {
  it('has defaults', () => {
    const o = parseLoadArgs([]);
    expect(o).toMatchObject({
      durationSeconds: 20,
      connections: 20,
      loginRequests: 400,
      addLeadRate: 2,
      redisDb: 13,
      quick: false,
    });
    expect(o.out).toBeUndefined();
  });
  it('--quick shortens every scenario', () => {
    const o = parseLoadArgs(['--quick']);
    expect(o).toMatchObject({ durationSeconds: 3, loginRequests: 50, quick: true });
    expect(o.addLeadRate * o.durationSeconds).toBe(6);
  });
  it('reads the value flags', () => {
    const o = parseLoadArgs([
      '--duration',
      '5',
      '--connections',
      '8',
      '--redis-db',
      '5',
      '--out',
      'a.json',
    ]);
    expect(o).toMatchObject({ durationSeconds: 5, connections: 8, redisDb: 5, out: 'a.json' });
  });
  it('refuses Redis db 0', () => {
    expect(() => parseLoadArgs(['--redis-db', '0'])).toThrow(/0/);
  });
  it('refuses non-numbers, negatives, zero and fractions', () => {
    expect(() => parseLoadArgs(['--duration', 'abc'])).toThrow();
    expect(() => parseLoadArgs(['--duration', '-3'])).toThrow();
    expect(() => parseLoadArgs(['--connections', '0'])).toThrow();
    expect(() => parseLoadArgs(['--redis-db', '1.5'])).toThrow();
    expect(() => parseLoadArgs(['--redis-db', '16'])).toThrow();
  });
  it('refuses a flag without a value and an unknown flag', () => {
    expect(() => parseLoadArgs(['--duration'])).toThrow();
    expect(() => parseLoadArgs(['--nope'])).toThrow(/Unknown/);
  });
});

describe('loadLeadUrl', () => {
  it('is unique per request and per run', () => {
    const urls = new Set([loadLeadUrl('a', 1), loadLeadUrl('a', 2), loadLeadUrl('b', 1)]);
    expect(urls.size).toBe(3);
    expect(loadLeadUrl('abc', 7)).toBe('https://loadtest-abc-7.example/');
  });
});

describe('formatMarkdown', () => {
  const machine: MachineInfo = {
    cpuModel: 'Test CPU',
    cpuCount: 8,
    totalMemoryGb: 16,
    os: 'darwin 25.0',
    node: 'v20.0.0',
    loadAverageStart: 1.5,
    loadAverageEnd: 2.25,
  };
  const row = summarize({
    name: 'leads-list',
    samples: [1, 2, 3, 4],
    statuses: { 200: 4 },
    errors: 0,
    timeouts: 0,
    durationMs: 1000,
    expectedStatus: 200,
  });
  it('makes a table with one row per scenario and the machine block', () => {
    const md = formatMarkdown(machine, [row], { waiting: 6, active: 0 });
    const lines = md.split('\n');
    const header = lines.findIndex((l) => l.startsWith('| Scenario'));
    expect(header).toBeGreaterThanOrEqual(0);
    expect(lines[header + 1]).toMatch(/^\|[-| :]+\|$/);
    expect(lines[header + 2]).toContain('leads-list');
    expect(lines[header + 2]).toContain('4');
    expect(md).toContain('Test CPU');
    expect(md).toContain('1.50');
    expect(md).toContain('2.25');
    expect(md).toContain('waiting: 6');
  });
  it('names the leads created when given', () => {
    expect(formatMarkdown(machine, [row], undefined, 6)).toContain(
      'created by the add-lead scenario (read back from the API): 6',
    );
  });
  it('works without queue counts', () => {
    expect(formatMarkdown(machine, [row])).not.toContain('waiting');
  });
});
