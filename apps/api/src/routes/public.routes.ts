import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import {
  ConfirmOwnerAddressSchema,
  CreateOwnerCheckSchema,
  CreateOwnerConfirmationSchema,
  OwnerCheckQuerySchema,
  OwnerConsentSchema,
  OwnerViewTokenParamsSchema,
  OwnerWithdrawalTokenSchema,
  type CreateOwnerCheck,
  type OwnerCheckQuery,
  type OwnerConsent,
  type OwnerWithdrawalToken,
} from '@revamp/validation';
import { hashOwnerToken } from '@revamp/db';
import { env } from '../config/env.js';
import { AppError } from '../middlewares/errorHandler.js';
import {
  createKeyedRateLimiter,
  redisRateLimitStore,
  type RateLimitStore,
} from '../middlewares/rateLimit.js';
import { validateBody, validateParams, validateQuery } from '../middlewares/validate.js';
import { redisConnection } from '../queues/connection.js';
import { verifyTurnstile } from '../services/captcha.js';
import { rateLimitIpKey } from '../services/ip-address.js';
import {
  addressRateKey,
  confirmOwnerAddressByToken,
  requestOwnerConfirmation,
} from '../services/owner-confirmation.service.js';
import { consentToOwnerCheck, type OwnerConsentDeps } from '../services/owner-consent.service.js';
import { retryOwnerPreviewByToken } from '../services/owner-preview.service.js';
import type { addOwnerPreviewJob } from '../queues/owner-preview.queue.js';
import type { addPartialRefundJob } from '../queues/lot-reservation.queue.js';
import { lookupOwnerWithdrawal, withdrawByToken } from '../services/owner-withdrawal.service.js';
import {
  createOwnerCheck,
  rateLimitDomainOfUrl,
  getOwnerCheck,
  type HostLookup,
} from '../services/owner-check.service.js';

export interface PublicRoutesDeps {
  /** The limiters' store; Redis at runtime */
  store?: RateLimitStore;
  verifyCaptcha?: typeof verifyTurnstile;
  /** The captcha's keys for GET /public/captcha (REV-259); the environment's at runtime */
  captchaSiteKey?: string;
  captchaSecret?: string;
  ipLimit?: number;
  ipWindowSeconds?: number;
  domainLimit?: number;
  domainWindowSeconds?: number;
  viewLimit?: number;
  confirmLimit?: number;
  confirmWindowSeconds?: number;
  /** DNS lookup of the site's name; the system resolver at runtime */
  lookup?: HostLookup;
  /** Queues the owner's prototype; the queue at runtime (REV-256) */
  enqueuePreview?: typeof addOwnerPreviewJob;
  /** The consent service's test hooks (REV-257) */
  consentDeps?: OwnerConsentDeps;
  /** Queues the partial refund job after a withdrawal; the queue at runtime (REV-258) */
  enqueuePartialRefund?: typeof addPartialRefundJob;
  now?: () => number;
}

/** Runs an Express middleware as a promise: it resolves on `next()` and rejects on `next(error)` */
const runMiddleware = (middleware: RequestHandler, req: Request, res: Response): Promise<void> =>
  new Promise((resolve, reject) =>
    middleware(req, res, (error?: unknown) => (error ? reject(error) : resolve())),
  );

const UNAVAILABLE = {
  code: 'CHECKS_UNAVAILABLE',
  message: 'Checks are temporarily unavailable',
} as const;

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
  // REV-258: the withdrawal link must keep working for an owner whose address already used its public-check budget
  const withdrawLimiter = createKeyedRateLimiter({
    name: 'owner-withdrawal-ip',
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
    // REV-261: counts the registrable domain (eTLD+1), so subdomains share one budget. An invalid domain is not
    // counted; the service rejects it with a 400
    key: (req) => rateLimitDomainOfUrl((req.body as CreateOwnerCheck).url),
    unavailable: UNAVAILABLE,
    now: deps.now,
  });

  // REV-255: per request (keyed by the hash of its view token, which is one-to-one with the request, so the raw token
  // never reaches Redis) and per address (an HMAC, never the address)
  const confirmLimiter = (name: string, key: (req: Request) => string): RequestHandler =>
    createKeyedRateLimiter({
      name,
      limit: deps.confirmLimit ?? env.OWNER_CONFIRM_RATE_LIMIT,
      windowSeconds: deps.confirmWindowSeconds ?? env.OWNER_CONFIRM_RATE_WINDOW_SECONDS,
      store,
      key,
      unavailable: UNAVAILABLE,
      now: deps.now,
    });
  const requestConfirmLimiter = confirmLimiter(
    'owner-confirm-req',
    (req) => `req:${hashOwnerToken(String(req.params['viewToken']))}`,
  );
  const addressConfirmLimiter = confirmLimiter('owner-confirm-addr', (req) =>
    addressRateKey((req.body as { email: string }).email),
  );

  router.post(
    '/checks',
    validateBody(CreateOwnerCheckSchema),
    ipLimiter,
    (req: Request, _res: Response, next: NextFunction): void => {
      verifyCaptcha((req.body as CreateOwnerCheck).captchaToken, req.ip).then(() => next(), next);
    },
    domainLimiter,
    (req: Request, res: Response, next: NextFunction): void => {
      createOwnerCheck(req.body as CreateOwnerCheck, req.ip ?? 'unknown', {
        lookup: deps.lookup,
      }).then((data) => void res.status(201).json({ success: true, data }), next);
    },
  );

  // REV-259: the widget's site key, at run time (the images are built in CI). Without the site key or the secret the check
  // cannot work, so the page shows "not available"; the captcha is never skipped
  router.get('/captcha', viewLimiter, (_req: Request, res: Response, next: NextFunction): void => {
    const siteKey = 'captchaSiteKey' in deps ? deps.captchaSiteKey : env.TURNSTILE_SITE_KEY;
    const secret = 'captchaSecret' in deps ? deps.captchaSecret : env.TURNSTILE_SECRET_KEY;
    if (!siteKey || !secret)
      return next(new AppError(503, 'CAPTCHA_NOT_CONFIGURED', 'Checks are not available'));
    res.status(200).json({ success: true, data: { siteKey } });
  });

  router.get(
    '/checks/:viewToken',
    validateParams(OwnerViewTokenParamsSchema),
    validateQuery(OwnerCheckQuerySchema),
    viewLimiter,
    (req: Request, res: Response, next: NextFunction): void => {
      getOwnerCheck(String(req.params['viewToken']), (req.query as OwnerCheckQuery).lang).then(
        (data) => void res.status(200).json({ success: true, data }),
        next,
      );
    },
  );

  router.post(
    '/checks/:viewToken/confirmations',
    validateParams(OwnerViewTokenParamsSchema),
    validateBody(CreateOwnerConfirmationSchema),
    ipLimiter,
    (req: Request, res: Response, next: NextFunction): void => {
      // The per-request and per-address limits count only attempts that passed the state and address rules, so refused
      // ones cannot burn a victim's budget
      const limits = async (): Promise<void> => {
        await runMiddleware(requestConfirmLimiter, req, res);
        await runMiddleware(addressConfirmLimiter, req, res);
      };
      requestOwnerConfirmation(
        String(req.params['viewToken']),
        req.body as { email: string },
        limits,
      ).then((data) => void res.status(201).json({ success: true, data }), next);
    },
  );

  // REV-256: the owner's retry of a failed prototype; no body, the view token is the credential
  router.post(
    '/checks/:viewToken/preview/retry',
    validateParams(OwnerViewTokenParamsSchema),
    ipLimiter,
    (req: Request, res: Response, next: NextFunction): void => {
      retryOwnerPreviewByToken(String(req.params['viewToken']), {
        enqueue: deps.enqueuePreview,
      }).then((data) => void res.status(202).json({ success: true, data }), next);
    },
  );

  // REV-257: the owner's explicit consent; the view token is the credential, so the per-IP limit of the check and no captcha.
  // The answer is the owner's view whatever the consent did
  router.post(
    '/checks/:viewToken/consent',
    validateParams(OwnerViewTokenParamsSchema),
    validateBody(OwnerConsentSchema),
    ipLimiter,
    (req: Request, res: Response, next: NextFunction): void => {
      consentToOwnerCheck(
        String(req.params['viewToken']),
        req.body as OwnerConsent,
        req.ip ?? 'unknown',
        deps.consentDeps,
      ).then((data) => void res.status(200).json({ success: true, data }), next);
    },
  );

  // REV-258: the owner takes the consent back. Only the token of the emailed link is the credential (never the view token). The answers never say whether a right ended, a refund was written or a lot was withdrawn
  router.post(
    '/withdrawals/lookup',
    validateBody(OwnerWithdrawalTokenSchema),
    withdrawLimiter,
    (req: Request, res: Response, next: NextFunction): void => {
      lookupOwnerWithdrawal((req.body as OwnerWithdrawalToken).token).then(
        (data) => void res.status(200).json({ success: true, data }),
        next,
      );
    },
  );

  router.post(
    '/withdrawals',
    validateBody(OwnerWithdrawalTokenSchema),
    withdrawLimiter,
    (req: Request, res: Response, next: NextFunction): void => {
      withdrawByToken((req.body as OwnerWithdrawalToken).token, {
        enqueue: deps.enqueuePartialRefund,
      }).then((data) => void res.status(200).json({ success: true, data }), next);
    },
  );

  router.post(
    '/confirm',
    validateBody(ConfirmOwnerAddressSchema),
    viewLimiter,
    (req: Request, res: Response, next: NextFunction): void => {
      confirmOwnerAddressByToken((req.body as { token: string }).token, {
        enqueue: deps.enqueuePreview,
      }).then((data) => void res.status(200).json({ success: true, data }), next);
    },
  );

  return router;
}
