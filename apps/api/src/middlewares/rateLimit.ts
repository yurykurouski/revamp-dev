import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Redis } from 'ioredis';
import type { ApiErrorCode } from '@revamp/shared-types';
import { AppError } from './errorHandler.js';

// REV-233: a fixed-window request limit per studio. The store is Redis at runtime; tests inject their own.

export interface RateLimitStore {
  /** Counts one request in the window and returns how many were counted so far, this one included */
  hit(key: string, windowSeconds: number): Promise<number>;
}

export interface TenantRateLimiterOptions {
  name: string;
  limit: number;
  windowSeconds: number;
  store: RateLimitStore;
  now?: () => number;
  /** How long to wait for the store before refusing the request (default 500 ms) */
  timeoutMs?: number;
}

const withDeadline = <T>(promise: Promise<T>, timeoutMs: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rate limit store timed out')), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

export interface KeyedRateLimiterOptions {
  name: string;
  limit: number;
  windowSeconds: number;
  store: RateLimitStore;
  /** What the budget is counted per (a studio, an IP, a domain); undefined lets the request pass without counting it */
  key: (req: Request) => string | undefined;
  /** What the request is refused with when the store errors or does not answer in time */
  unavailable: { code: ApiErrorCode; message: string };
  /**
   * REV-211: let the request through when the store errors or does not answer (default: refuse it). Only for a limit
   * whose absence must not lock people out; the failure is reported to `onStoreError`.
   */
  failOpen?: boolean;
  /** REV-195: requests the limit does not apply to (they are not counted); evaluated before `key` */
  skip?: (req: Request) => boolean;
  onStoreError?: (name: string, error: unknown) => void;
  now?: () => number;
  /** How long to wait for the store before refusing the request (default 500 ms) */
  timeoutMs?: number;
}

/**
 * Express middleware: `limit` requests per key per `windowSeconds` (a fixed window). Over the limit it answers
 * `429 RATE_LIMITED` with `Retry-After`. It fails closed: when the store errors or does not answer in time the request
 * is refused with the 503 `unavailable` names, because the limit is the anti-abuse control, unless `failOpen` is set.
 */
export function createKeyedRateLimiter(options: KeyedRateLimiterOptions): RequestHandler {
  const { name, limit, windowSeconds, store, unavailable } = options;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 500;

  return (req: Request, res: Response, next: NextFunction): void => {
    const subject = options.skip?.(req) ? undefined : options.key(req);
    if (subject === undefined) {
      next();
      return;
    }
    const nowSec = Math.floor(now() / 1000);
    const windowIndex = Math.floor(nowSec / windowSeconds);
    const key = `rl:${name}:${subject}:${windowIndex}`;
    withDeadline(store.hit(key, windowSeconds), timeoutMs).then(
      (count) => {
        res.setHeader('RateLimit-Limit', limit);
        res.setHeader('RateLimit-Remaining', Math.max(0, limit - count));
        if (count > limit) {
          const retryAfterSeconds = Math.max(1, (windowIndex + 1) * windowSeconds - nowSec);
          res.setHeader('Retry-After', retryAfterSeconds);
          next(
            new AppError(429, 'RATE_LIMITED', 'Too many requests, try again later', {
              retryAfterSeconds,
            }),
          );
          return;
        }
        next();
      },
      (error: unknown) => {
        if (options.failOpen) {
          options.onStoreError?.(name, error);
          next();
          return;
        }
        next(new AppError(503, unavailable.code, unavailable.message));
      },
    );
  };
}

/**
 * REV-195: an `onStoreError` that reports a failing store at most once per `intervalMs` (default a minute) per limiter,
 * so a Redis outage logs a line a minute instead of one per request.
 */
export function throttledStoreErrorLog(
  warn: (name: string, error: unknown) => void,
  now: () => number = Date.now,
  intervalMs = 60_000,
): (name: string, error: unknown) => void {
  const lastLogged = new Map<string, number>();
  return (name, error) => {
    const at = now();
    const last = lastLogged.get(name);
    if (last !== undefined && at - last < intervalMs) return;
    lastLogged.set(name, at);
    warn(name, error);
  };
}

/** `limit` requests per studio (`req.auth.organizationId`) per `windowSeconds` (REV-233); a request without a session is 401 */
export function createTenantRateLimiter(options: TenantRateLimiterOptions): RequestHandler {
  const limiter = createKeyedRateLimiter({
    ...options,
    key: (req) => req.auth?.organizationId,
    unavailable: { code: 'LISTINGS_UNAVAILABLE', message: 'Listings are temporarily unavailable' },
  });
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth?.organizationId) {
      next(new AppError(401, 'UNAUTHENTICATED', 'Sign in to use the API'));
      return;
    }
    limiter(req, res, next);
  };
}

/** The runtime store: one MULTI (INCR, EXPIRE; the key holds the window index, so a repeated EXPIRE is harmless and Redis 6 works) per request; refuses at once while Redis is not ready */
export function redisRateLimitStore(
  connection: Pick<Redis, 'status' | 'multi'>,
  timeoutMs: number,
): RateLimitStore {
  return {
    async hit(key, windowSeconds) {
      if (connection.status !== 'ready') throw new Error('Redis is not ready');
      const results = await withDeadline(
        connection.multi().incr(key).expire(key, windowSeconds).exec(),
        timeoutMs,
      );
      const [incr] = results ?? [];
      if (!incr || incr[0]) throw incr?.[0] ?? new Error('Redis returned no count');
      return Number(incr[1]);
    },
  };
}
