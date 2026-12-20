import { describe, expect, it } from 'vitest';
import { MvpPerformanceSchema } from '../src/index.js';

const base = { host: 'demo.example', measuredAt: '2026-10-10T12:00:00.000Z' };

describe('MvpPerformanceSchema (REV-303)', () => {
  it('accepts a failed measurement without webVitals', () => {
    expect(MvpPerformanceSchema.safeParse({ ...base, error: 'navigation timeout' }).success).toBe(
      true,
    );
  });

  it('still refuses a score without an LCP', () => {
    expect(MvpPerformanceSchema.safeParse({ ...base, score: 80 }).success).toBe(false);
    expect(
      MvpPerformanceSchema.safeParse({ ...base, webVitals: { cls: 0.1 }, score: 80 }).success,
    ).toBe(false);
  });

  it('accepts a full measurement', () => {
    expect(
      MvpPerformanceSchema.safeParse({ ...base, webVitals: { lcp: 1400, cls: 0.02 }, score: 95 })
        .success,
    ).toBe(true);
  });
});
