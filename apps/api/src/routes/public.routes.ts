import { Router, type NextFunction, type Request, type Response } from 'express';
import { CreateOwnerCheckSchema, OwnerViewTokenParamsSchema, type CreateOwnerCheck } from '@revamp/validation';
import { env } from '../config/env.js';
import { createKeyedRateLimiter, redisRateLimitStore, type RateLimitStore } from '../middlewares/rateLimit.js';
import { validateBody, validateParams } from '../middlewares/validate.js';
import { redisConnection } from '../queues/connection.js';
import { verifyTurnstile } from '../services/captcha.js';
import { rateLimitIpKey } from '../services/ip-address.js';
import { createOwnerCheck, domainOfUrl, getOwnerCheck, type HostLookup } from '../services/owner-check.service.js';

export interface PublicRoutesDeps {
  /** The limiters' store; Redis at runtime */
  store?: RateLimitStore;
  verifyCaptcha?: typeof verifyTurnstile;
  ipLimit?: number;
  ipWindowSeconds?: number;
  domainLimit?: number;
  domainWindowSeconds?: number;
  viewLimit?: number;
  /** DNS lookup of the site's name; the system resolver at runtime */
  lookup?: HostLookup;
  now?: () => number;
}

const UNAVAILABLE = { code: 'CHECKS_UNAVAILABLE', message: 'Checks are temporarily unavailable' } as const;

/**
 * REV-254: the public owner check, mounted without `requireAuth` at `/public`. Nothing here answers whether a studio
 * holds a right for the business, or which one. POST order: the body is validated first (a 400 uses no budget), then the
 * per-IP limit (before any Turnstile call), the captcha, and the per-domain limit.
 */
export function createPublicRoutes(deps: PublicRoutesDeps = {}): Router {
  const router = Router();
  const store = deps.store ?? redisRateLimitStore(redisConnection, 500);
  const verifyCaptcha = deps.verifyCaptcha ?? verifyTurnstile;

  const ipLimiter = createKeyedRateLimiter({
    name: 'public-check-ip',
    limit: deps.ipLimit ?? env.PUBLIC_CHECK_RATE_LIMIT,
    windowSeconds: deps.ipWindowSeconds ?? env.PUBLIC_CHECK_RATE_WINDOW_SECONDS,
    store,
    key: (req) => rateLimitIpKey(req.ip),
    unavailable: UNAVAILABLE,
    now: deps.now,
  });
  const viewLimiter = createKeyedRateLimiter({
    name: 'public-view-ip',
    limit: deps.viewLimit ?? env.PUBLIC_VIEW_RATE_LIMIT,
    windowSeconds: deps.ipWindowSeconds ?? env.PUBLIC_CHECK_RATE_WINDOW_SECONDS,
    store,
    key: (req) => rateLimitIpKey(req.ip),
    unavailable: UNAVAILABLE,
    now: deps.now,
  });
  const domainLimiter = createKeyedRateLimiter({
    name: 'public-check-domain',
    limit: deps.domainLimit ?? env.PUBLIC_CHECK_DOMAIN_RATE_LIMIT,
    windowSeconds: deps.domainWindowSeconds ?? env.PUBLIC_CHECK_DOMAIN_RATE_WINDOW_SECONDS,
    store,
    // An invalid domain is not counted; the service rejects it with a 400
    key: (req) => domainOfUrl((req.body as CreateOwnerCheck).url),
    unavailable: UNAVAILABLE,
    now: deps.now,
  });

  router.post(
    '/checks',
    validateBody(CreateOwnerCheckSchema),
    ipLimiter,
    (req: Request, _res: Response, next: NextFunction): void => {
      verifyCaptcha((req.body as CreateOwnerCheck).captchaToken, req.ip).then(() => next(), next);
    },
    domainLimiter,
    (req: Request, res: Response, next: NextFunction): void => {
      createOwnerCheck(req.body as CreateOwnerCheck, req.ip ?? 'unknown', { lookup: deps.lookup }).then(
        (data) => void res.status(201).json({ success: true, data }),
        next,
      );
    },
  );

  router.get('/checks/:viewToken', validateParams(OwnerViewTokenParamsSchema), viewLimiter, (req: Request, res: Response, next: NextFunction): void => {
    getOwnerCheck(String(req.params['viewToken'])).then(
      (data) => void res.status(200).json({ success: true, data }),
      next,
    );
  });

  return router;
}
