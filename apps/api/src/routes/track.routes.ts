import { Router, Request, Response, NextFunction } from 'express';
import { MvpTrackEventSchema } from '@revamp/validation';
import { env } from '../config/env.js';
import { logger } from '../logger.js';
import {
  createKeyedRateLimiter,
  redisRateLimitStore,
  throttledStoreErrorLog,
  type RateLimitStore,
} from '../middlewares/rateLimit.js';
import { validateBody } from '../middlewares/validate.js';
import { redisConnection } from '../queues/connection.js';
import { rateLimitIpKey } from '../services/ip-address.js';
import { trackingService } from '../services/tracking.service.js';
import { getTrackerScript } from '../services/tracker-script.js';

// 1x1 transparent GIF buffer (43 bytes)
const TRANSPARENT_GIF_BUFFER = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);

const unsubscribePage = (title: string, body: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<link rel="icon" href="data:,">
<title>${title}</title>
<style>
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; }
  main { max-width: 480px; margin: 12vh auto; padding: 32px 24px; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; }
  h1 { margin: 0 0 12px; font-size: 1.35rem; }
  p { margin: 0 0 20px; line-height: 1.5; color: #334155; }
  button { font: inherit; padding: 10px 20px; border: 0; border-radius: 8px; background: #0f172a; color: #fff; cursor: pointer; }
</style>
</head>
<body><main><h1>${title}</h1>${body}</main></body>
</html>`;

const UNSUBSCRIBED_PAGE = unsubscribePage(
  'You are unsubscribed',
  '<p>We will not email you again.</p>',
);

const UNKNOWN_LINK_PAGE = unsubscribePage(
  'Link not recognised',
  '<p>This unsubscribe link is not valid. If you keep receiving our emails, reply to one of them and ask us to stop.</p>',
);

// The confirm button posts back to this same URL
const CONFIRM_PAGE = unsubscribePage(
  'Unsubscribe from our emails?',
  '<p>Confirm and we will not email you again.</p><form method="post"><button type="submit">Unsubscribe</button></form>',
);

const sendPage = (res: Response, status: number, html: string): void => {
  res
    .status(status)
    .set({ 'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8' })
    .send(html);
};

export interface TrackRoutesDeps {
  /** The limiters' store; Redis at runtime */
  store?: RateLimitStore;
  ipLimit?: number;
  ipWindowSeconds?: number;
  tokenLimit?: number;
  tokenWindowSeconds?: number;
  now?: () => number;
}

// A token is part of a Redis key: cap its length so a long URL cannot make a long key
const MAX_TOKEN_KEY_LENGTH = 128;
const pathToken = (req: Request): string | undefined =>
  (req.params['token'] || '').replace(/\.gif$/i, '').slice(0, MAX_TOKEN_KEY_LENGTH) || undefined;
const bodyToken = (req: Request): string | undefined => {
  const body = req.body as { token?: string; trackingToken?: string };
  return (body.token ?? body.trackingToken)?.slice(0, MAX_TOKEN_KEY_LENGTH);
};

/**
 * REV-195: the public tracking routes write to MongoDB on every hit, so they carry their own limits on top of the
 * API-wide one. `track-ip` (open, click, MVP events) is deliberately loose: mail providers' image proxies fetch the open
 * pixel for many recipients from shared IPs. `track-token` (every route, unsubscribe included) is the tight one: one
 * recipient or leaked link cannot write unbounded events for a campaign. Unsubscribe has no per-IP limit: an opt-out must
 * work for a real person behind a shared address. Both fail open (Redis also holds the queues; nginx still limits per IP).
 */
export function createTrackRoutes(deps: TrackRoutesDeps = {}): Router {
  const router = Router();
  const store = deps.store ?? redisRateLimitStore(redisConnection, 500);
  const onStoreError = throttledStoreErrorLog(
    (name, error) =>
      logger.warn('rate limit store unavailable, request let through', {
        limiter: name,
        error: String(error),
      }),
    deps.now,
  );
  const unavailable = {
    code: 'RATE_LIMIT_UNAVAILABLE',
    message: 'Tracking limits are temporarily unavailable',
  } as const;
  const ipLimiter = createKeyedRateLimiter({
    name: 'track-ip',
    limit: deps.ipLimit ?? env.TRACK_IP_RATE_LIMIT,
    windowSeconds: deps.ipWindowSeconds ?? env.TRACK_RATE_WINDOW_SECONDS,
    store,
    key: (req) => rateLimitIpKey(req.ip),
    unavailable,
    failOpen: true,
    onStoreError,
    now: deps.now,
  });
  const tokenLimiter = (token: (req: Request) => string | undefined) =>
    createKeyedRateLimiter({
      name: 'track-token',
      limit: deps.tokenLimit ?? env.TRACK_TOKEN_RATE_LIMIT,
      windowSeconds: deps.tokenWindowSeconds ?? env.TRACK_TOKEN_RATE_WINDOW_SECONDS,
      store,
      key: token,
      unavailable,
      failOpen: true,
      onStoreError,
      now: deps.now,
    });

  /**
   * GET /track/open/:token.gif (or /track/open/:token)
   * Renders 1x1 transparent GIF, records open in MongoDB and transitions Lead to OPENED
   */
  router.get(
    ['/open/:token.gif', '/open/:token'],
    ipLimiter,
    tokenLimiter(pathToken),
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const rawToken = req.params['token'] || '';
        const token = rawToken.replace(/\.gif$/i, '');

        // Asynchronously process telemetry without blocking client response
        await trackingService.recordEmailOpen(token, {
          ip: req.ip,
          userAgent: req.headers['user-agent'] as string | undefined,
          referer: req.headers['referer'] as string | undefined,
        });

        res.writeHead(200, {
          'Content-Type': 'image/gif',
          'Content-Length': TRANSPARENT_GIF_BUFFER.length,
          'Cache-Control':
            'no-store, no-cache, must-revalidate, private, post-check=0, pre-check=0',
          Pragma: 'no-cache',
          Expires: '0',
        });
        res.end(TRANSPARENT_GIF_BUFFER);
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * GET /track/click/:token
   * Records click in MongoDB, transitions Lead to CLICKED, and issues 302 redirect to MVP
   */
  router.get(
    '/click/:token',
    ipLimiter,
    tokenLimiter(pathToken),
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const token = req.params['token'] || '';

        const result = await trackingService.recordClick(token, {
          ip: req.ip,
          userAgent: req.headers['user-agent'] as string | undefined,
          referer: req.headers['referer'] as string | undefined,
        });

        res.redirect(302, result.redirectUrl);
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * POST /track/mvp-event
   * Ingests Beacon API / fetch events (dwell_time, cta_click, booking_intent, scroll_depth)
   * Transitions Lead to ENGAGED when dwellTimeSeconds >= 30 or on CTA/booking interaction
   */
  router.post(
    '/mvp-event',
    ipLimiter,
    validateBody(MvpTrackEventSchema),
    tokenLimiter(bodyToken),
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const result = await trackingService.recordMvpEvent(req.body, {
          ip: req.ip,
          userAgent: req.headers['user-agent'] as string | undefined,
          referer: req.headers['referer'] as string | undefined,
        });

        res.status(200).json({
          success: true,
          engaged: result.engaged,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * GET /track/unsubscribe/:token
   * Shows a confirmation page and changes nothing: mail security scanners prefetch every link in
   * an email, so a GET must not opt the recipient out (RFC 8058 §3.2, REV-73)
   */
  router.get(
    '/unsubscribe/:token',
    tokenLimiter(pathToken),
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const { found, unsubscribed } = await trackingService.findUnsubscribeCampaign(
          req.params['token'] || '',
        );
        if (!found) sendPage(res, 404, UNKNOWN_LINK_PAGE);
        else sendPage(res, 200, unsubscribed ? UNSUBSCRIBED_PAGE : CONFIRM_PAGE);
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * POST /track/unsubscribe/:token
   * RFC 8058 one-click unsubscribe (mail clients post `List-Unsubscribe=One-Click`) and the
   * confirmation form. Idempotent; unknown tokens answer 404 and change nothing (REV-73)
   */
  router.post(
    '/unsubscribe/:token',
    tokenLimiter(pathToken),
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const result = await trackingService.recordUnsubscribe(req.params['token'] || '', {
          ip: req.ip,
          userAgent: req.headers['user-agent'] as string | undefined,
          referer: req.headers['referer'] as string | undefined,
        });
        sendPage(
          res,
          result.found ? 200 : 404,
          result.found ? UNSUBSCRIBED_PAGE : UNKNOWN_LINK_PAGE,
        );
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * GET /track/revamp-tracker.js
   * Serves lightweight client-side tracking script
   */
  router.get('/revamp-tracker.js', (_req: Request, res: Response): void => {
    const scriptContent = getTrackerScript();
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      // MVP pages load this from the storage host; helmet's default same-origin CORP would block it (REV-52)
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    res.end(scriptContent);
  });

  return router;
}
