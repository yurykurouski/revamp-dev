import type { NextFunction, Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../errorHandler.js';
import {
  createKeyedRateLimiter,
  createTenantRateLimiter,
  throttledStoreErrorLog,
  redisRateLimitStore,
  type RateLimitStore,
} from '../rateLimit.js';

const memoryStore = (): RateLimitStore => {
  const counts = new Map<string, number>();
  return {
    async hit(key) {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return n;
    },
  };
};

const call = async (mw: ReturnType<typeof createTenantRateLimiter>, org = 'orgA') => {
  const headers: Record<string, string> = {};
  const res = {
    setHeader: (k: string, v: string | number) => void (headers[k] = String(v)),
  } as unknown as Response;
  const req = { auth: { userId: 'u', organizationId: org, role: 'owner' } } as unknown as Request;
  const error = await new Promise<unknown>((resolve) => {
    mw(req, res, ((e?: unknown) => resolve(e)) as NextFunction);
  });
  return { headers, error };
};

afterEach(() => vi.useRealTimers());

describe('createTenantRateLimiter (REV-233)', () => {
  it('allows `limit` requests, sets the rate headers, then answers 429 with Retry-After', async () => {
    const t = { ms: 1_000_000_000 + 10_000 }; // 10 s into a 60 s window
    const mw = createTenantRateLimiter({
      name: 'lots',
      limit: 3,
      windowSeconds: 60,
      store: memoryStore(),
      now: () => t.ms,
    });
    const remaining: string[] = [];
    for (let i = 0; i < 3; i++) {
      const { headers, error } = await call(mw);
      expect(error).toBeUndefined();
      expect(headers['RateLimit-Limit']).toBe('3');
      remaining.push(headers['RateLimit-Remaining']!);
    }
    expect(remaining).toEqual(['2', '1', '0']);
    const { headers, error } = await call(mw);
    expect(error).toBeInstanceOf(AppError);
    const e = error as AppError;
    expect(e.statusCode).toBe(429);
    expect(e.code).toBe('RATE_LIMITED');
    const retry = (e.details as { retryAfterSeconds: number }).retryAfterSeconds;
    expect(retry).toBeGreaterThanOrEqual(1);
    expect(headers['Retry-After']).toBe(String(retry));
  });

  it('separates studios and rolls over with the window', async () => {
    const t = { ms: 120_000 };
    const mw = createTenantRateLimiter({
      name: 'lots',
      limit: 1,
      windowSeconds: 60,
      store: memoryStore(),
      now: () => t.ms,
    });
    expect((await call(mw, 'A')).error).toBeUndefined();
    expect(((await call(mw, 'A')).error as AppError).statusCode).toBe(429);
    expect((await call(mw, 'B')).error).toBeUndefined();
    t.ms += 60_000;
    expect((await call(mw, 'A')).error).toBeUndefined();
  });

  it('refuses with 503 LISTINGS_UNAVAILABLE when the store throws', async () => {
    const mw = createTenantRateLimiter({
      name: 'lots',
      limit: 1,
      windowSeconds: 60,
      store: {
        hit: async () => {
          throw new Error('down');
        },
      },
    });
    const { error } = await call(mw);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(503);
    expect((error as AppError).code).toBe('LISTINGS_UNAVAILABLE');
  });

  it('refuses with 503 when the store never answers (500 ms)', async () => {
    vi.useFakeTimers();
    const mw = createTenantRateLimiter({
      name: 'lots',
      limit: 1,
      windowSeconds: 60,
      store: { hit: () => new Promise<number>(() => {}) },
      timeoutMs: 500,
    });
    const pending = call(mw);
    await vi.advanceTimersByTimeAsync(500);
    const { error } = await pending;
    expect((error as AppError).code).toBe('LISTINGS_UNAVAILABLE');
  });
});

describe('createKeyedRateLimiter (REV-254)', () => {
  const callWith = async (mw: ReturnType<typeof createKeyedRateLimiter>, ip?: string) => {
    const res = { setHeader: () => undefined } as unknown as Response;
    const req = { ip } as unknown as Request;
    return new Promise<unknown>((resolve) =>
      mw(req, res, ((e?: unknown) => resolve(e)) as NextFunction),
    );
  };
  const unavailable = {
    code: 'CHECKS_UNAVAILABLE',
    message: 'Checks are temporarily unavailable',
  } as const;

  it('counts per key: two IPs do not share a budget, and the key is rl:<name>:<key>:<window>', async () => {
    const keys: string[] = [];
    const store: RateLimitStore = {
      hit: async (key) => (keys.push(key), keys.filter((k) => k === key).length),
    };
    const mw = createKeyedRateLimiter({
      name: 'public-check-ip',
      limit: 1,
      windowSeconds: 60,
      store,
      key: (r) => r.ip,
      unavailable,
      now: () => 120_000,
    });
    expect(await callWith(mw, '1.1.1.1')).toBeUndefined();
    expect(((await callWith(mw, '1.1.1.1')) as AppError).code).toBe('RATE_LIMITED');
    expect(await callWith(mw, '2.2.2.2')).toBeUndefined();
    expect(keys[0]).toBe('rl:public-check-ip:1.1.1.1:2');
  });

  it('passes a request without a key and does not count it', async () => {
    const hit = vi.fn();
    const mw = createKeyedRateLimiter({
      name: 'd',
      limit: 1,
      windowSeconds: 60,
      store: { hit },
      key: () => undefined,
      unavailable,
    });
    expect(await callWith(mw)).toBeUndefined();
    expect(hit).not.toHaveBeenCalled();
  });

  it('refuses with the given 503 code when the store errors', async () => {
    const mw = createKeyedRateLimiter({
      name: 'd',
      limit: 1,
      windowSeconds: 60,
      store: {
        hit: async () => {
          throw new Error('down');
        },
      },
      key: () => 'k',
      unavailable,
    });
    const error = (await callWith(mw)) as AppError;
    expect(error.statusCode).toBe(503);
    expect(error.code).toBe('CHECKS_UNAVAILABLE');
  });
});

describe('createKeyedRateLimiter failOpen (REV-211)', () => {
  const callWith = async (mw: ReturnType<typeof createKeyedRateLimiter>) => {
    const res = { setHeader: () => undefined } as unknown as Response;
    return new Promise<unknown>((resolve) =>
      mw({ ip: '1.1.1.1' } as unknown as Request, res, ((e?: unknown) =>
        resolve(e)) as NextFunction),
    );
  };
  const unavailable = { code: 'AUTH_UNAVAILABLE', message: 'x' } as const;

  it('lets the request through and reports the store failure when the store errors', async () => {
    const onStoreError = vi.fn();
    const mw = createKeyedRateLimiter({
      name: 'login',
      limit: 1,
      windowSeconds: 60,
      store: {
        hit: async () => {
          throw new Error('down');
        },
      },
      key: (r) => r.ip,
      unavailable,
      failOpen: true,
      onStoreError,
    });
    expect(await callWith(mw)).toBeUndefined();
    expect(onStoreError).toHaveBeenCalledWith('login', expect.any(Error));
  });

  it('still answers 429 over the limit while the store works', async () => {
    const counts = new Map<string, number>();
    const store: RateLimitStore = {
      hit: async (key) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key)!,
    };
    const mw = createKeyedRateLimiter({
      name: 'login',
      limit: 1,
      windowSeconds: 60,
      store,
      key: (r) => r.ip,
      unavailable,
      failOpen: true,
    });
    expect(await callWith(mw)).toBeUndefined();
    expect(((await callWith(mw)) as AppError).code).toBe('RATE_LIMITED');
  });

  it('fails closed by default', async () => {
    const mw = createKeyedRateLimiter({
      name: 'x',
      limit: 1,
      windowSeconds: 60,
      store: {
        hit: async () => {
          throw new Error('down');
        },
      },
      key: (r) => r.ip,
      unavailable,
    });
    expect(((await callWith(mw)) as AppError).code).toBe('AUTH_UNAVAILABLE');
  });
});

describe('createKeyedRateLimiter skip (REV-195)', () => {
  const unavailable = { code: 'CHECKS_UNAVAILABLE', message: 'unavailable' } as const;
  const callWith = (mw: ReturnType<typeof createKeyedRateLimiter>, path: string) =>
    new Promise<unknown>((resolve) =>
      mw(
        { ip: '1.1.1.1', path } as unknown as Request,
        { setHeader: () => undefined } as unknown as Response,
        ((e?: unknown) => resolve(e)) as NextFunction,
      ),
    );

  it('lets a skipped request through without counting it', async () => {
    const hit = vi.fn().mockResolvedValue(1);
    const mw = createKeyedRateLimiter({
      name: 'api-ip',
      limit: 1,
      windowSeconds: 60,
      store: { hit },
      key: (r) => r.ip,
      skip: (r) => r.path === '/payments/webhook',
      unavailable,
    });
    expect(await callWith(mw, '/payments/webhook')).toBeUndefined();
    expect(hit).not.toHaveBeenCalled();
    expect(await callWith(mw, '/leads')).toBeUndefined();
    expect(hit).toHaveBeenCalledTimes(1);
  });
});

describe('throttledStoreErrorLog (REV-195)', () => {
  it('logs the first store failure of a limiter, then at most once a minute per limiter', () => {
    const t = { ms: 1_000 };
    const warn = vi.fn();
    const onStoreError = throttledStoreErrorLog(warn, () => t.ms);
    onStoreError('api-ip', new Error('down'));
    onStoreError('api-ip', new Error('down'));
    t.ms += 59_000;
    onStoreError('api-ip', new Error('down'));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('api-ip', expect.any(Error));
    onStoreError('track-ip', new Error('down'));
    expect(warn).toHaveBeenCalledTimes(2);
    t.ms += 1_000;
    onStoreError('api-ip', new Error('down'));
    expect(warn).toHaveBeenCalledTimes(3);
  });
});

describe('redisRateLimitStore (REV-233)', () => {
  it('rejects without touching Redis while the connection is not ready', async () => {
    const multi = vi.fn();
    const store = redisRateLimitStore({ status: 'connecting', multi } as never, 500);
    await expect(store.hit('k', 60)).rejects.toThrow();
    expect(multi).not.toHaveBeenCalled();
  });

  it('runs INCR and a plain EXPIRE (Redis 6 has no NX) in one MULTI and returns the count', async () => {
    const exec = vi.fn().mockResolvedValue([
      [null, 4],
      [null, 0],
    ]);
    const expire = vi.fn(() => ({ exec }));
    const incr = vi.fn(() => ({ expire }));
    const store = redisRateLimitStore({ status: 'ready', multi: () => ({ incr }) } as never, 500);
    expect(await store.hit('rl:k', 60)).toBe(4);
    expect(incr).toHaveBeenCalledWith('rl:k');
    expect(expire).toHaveBeenCalledWith('rl:k', 60);
  });

  it('rejects when the transaction reports an error', async () => {
    const exec = vi.fn().mockResolvedValue([
      [new Error('boom'), null],
      [null, 0],
    ]);
    const store = redisRateLimitStore(
      { status: 'ready', multi: () => ({ incr: () => ({ expire: () => ({ exec }) }) }) } as never,
      500,
    );
    await expect(store.hit('k', 60)).rejects.toThrow();
  });
});
