import { NextFunction, Request, Response, Router } from 'express';
import { LoginSchema, RegisterSchema } from '@revamp/validation';
import { env } from '../config/env.js';
import { logger } from '../logger.js';
import { AppError } from '../middlewares/errorHandler.js';
import {
  createKeyedRateLimiter,
  redisRateLimitStore,
  type RateLimitStore,
} from '../middlewares/rateLimit.js';
import { isPlatformAdmin, requireAuth } from '../middlewares/requireAuth.js';
import { validateBody } from '../middlewares/validate.js';
import { redisConnection } from '../queues/connection.js';
import { getAuthContext, loginUser, registerUser } from '../services/auth.service.js';
import { rateLimitIpKey } from '../services/ip-address.js';

export interface AuthRoutesDeps {
  /** The limiters' store; Redis at runtime */
  store?: RateLimitStore;
  registrationMode?: 'open' | 'invite';
  loginLimit?: number;
  loginWindowSeconds?: number;
  registerLimit?: number;
  registerWindowSeconds?: number;
  now?: () => number;
}

/**
 * REV-206: register and login are public; everything else in the API needs a token (routes/index.ts).
 * REV-211: sign-up can be closed (`REGISTRATION_MODE=invite`: only a body with an invitation token passes), and both
 * are limited per IP. The sign-up limit fails closed (a store outage answers 503 AUTH_UNAVAILABLE). The sign-in limit
 * fails open: Redis also holds the queues, and an outage must not lock every operator out of the dashboard; nginx's
 * per-IP request limit still stands, and a failed store is logged.
 */
export function createAuthRoutes(deps: AuthRoutesDeps = {}): Router {
  const router = Router();
  const store = deps.store ?? redisRateLimitStore(redisConnection, 500);
  const mode = deps.registrationMode ?? env.REGISTRATION_MODE;

  const registerLimiter = createKeyedRateLimiter({
    name: 'auth-register-ip',
    limit: deps.registerLimit ?? env.AUTH_REGISTER_RATE_LIMIT,
    windowSeconds: deps.registerWindowSeconds ?? env.AUTH_REGISTER_RATE_WINDOW_SECONDS,
    store,
    key: (req) => rateLimitIpKey(req.ip),
    unavailable: { code: 'AUTH_UNAVAILABLE', message: 'Sign-up is temporarily unavailable' },
    now: deps.now,
  });
  const loginLimiter = createKeyedRateLimiter({
    name: 'auth-login-ip',
    limit: deps.loginLimit ?? env.AUTH_LOGIN_RATE_LIMIT,
    windowSeconds: deps.loginWindowSeconds ?? env.AUTH_LOGIN_RATE_WINDOW_SECONDS,
    store,
    key: (req) => rateLimitIpKey(req.ip),
    unavailable: { code: 'AUTH_UNAVAILABLE', message: 'Sign-in is temporarily unavailable' },
    failOpen: true,
    onStoreError: (name, error) =>
      logger.warn('rate limit store unavailable, request let through', {
        limiter: name,
        error: String(error),
      }),
    now: deps.now,
  });

  // Order: the body is validated first (a 400 uses no budget), then the closed check, then the per-IP limit
  const registrationOpen = (req: Request, _res: Response, next: NextFunction): void => {
    if (mode === 'invite' && !(req.body as { invitationToken?: string }).invitationToken) {
      next(new AppError(403, 'REGISTRATION_CLOSED', 'Sign-up is by invitation only'));
      return;
    }
    next();
  };

  router.post(
    '/register',
    validateBody(RegisterSchema),
    registrationOpen,
    registerLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        res.status(201).json({ success: true, data: await registerUser(req.body) });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/login',
    validateBody(LoginSchema),
    loginLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        res.status(200).json({ success: true, data: await loginUser(req.body) });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get('/me', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const context = await getAuthContext(req.auth!);
      // REV-232: whether the caller is a platform admin; the dashboard shows nothing for it yet
      res.status(200).json({
        success: true,
        data: { ...context, platformAdmin: isPlatformAdmin(context.user.email) },
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
