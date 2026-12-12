import { describe, expect, it } from 'vitest';
import { logNormal, mulberry32, normal, pick, shuffle } from '../random.js';

describe('mulberry32', () => {
  it('gives the pinned sequence for seed 42', () => {
    const rng = mulberry32(42);
    expect([rng(), rng(), rng()]).toEqual([
      0.6011037519201636, 0.44829055899754167, 0.8524657934904099,
    ]);
  });

  it('is the same for the same seed and different for another', () => {
    const a = mulberry32(7);
    const b = mulberry32(7);
    const c = mulberry32(8);
    const seqA = [a(), a(), a()];
    expect(seqA).toEqual([b(), b(), b()]);
    expect(seqA).not.toEqual([c(), c(), c()]);
  });

  it('stays in [0, 1)', () => {
    const rng = mulberry32(1);
    for (let i = 0; i < 5000; i++) {
      const v = rng();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('distributions', () => {
  it('logNormal has a mean of about 1', () => {
    const rng = mulberry32(3);
    let sum = 0;
    for (let i = 0; i < 10000; i++) sum += logNormal(rng, 0.5);
    expect(Math.abs(sum / 10000 - 1)).toBeLessThan(0.05);
  });

  it('normal has mean about 0 and spread about 1', () => {
    const rng = mulberry32(4);
    const xs = Array.from({ length: 10000 }, () => normal(rng));
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const variance = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length;
    expect(Math.abs(mean)).toBeLessThan(0.05);
    expect(Math.abs(variance - 1)).toBeLessThan(0.07);
  });

  it('consumes exactly two draws per normal', () => {
    const a = mulberry32(5);
    const b = mulberry32(5);
    normal(a);
    b();
    b();
    expect(a()).toBe(b());
  });

  it('pick and shuffle are seeded and shuffle keeps every item', () => {
    const items = [1, 2, 3, 4, 5, 6];
    expect(pick(mulberry32(1), items)).toBe(pick(mulberry32(1), items));
    const s = shuffle(mulberry32(2), items);
    expect([...s].sort()).toEqual(items);
    expect(s).toEqual(shuffle(mulberry32(2), items));
    expect(items).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
