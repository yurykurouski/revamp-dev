import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';
import { loadFileSecrets } from '@revamp/db';
import {
  inboundLotPriceFromEnv,
  inboundPlacementSettings,
  lotPriceDecayPercentFromEnv,
  lotPriceSettingsFromEnv,
  purchaseSettingsFromEnv,
  scanSettingsFromEnv,
} from '@revamp/validation';
import { DEFAULT_CONTACT_COOLDOWN_DAYS, DEFAULT_CONTACT_RIGHT_DAYS } from '@revamp/shared-types';

// Load .env from root or local directory
dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
// REV-220: JWT_SECRET_FILE, MONGODB_URI_FILE, S3_SECRET_KEY_FILE ... (Docker secrets) fill the variable they name
loadFileSecrets();

/** `PLATFORM_ADMIN_EMAILS`: comma separated, trimmed and lowercased like `User.email`; empty means nobody is an admin */
export const parsePlatformAdminEmails = (raw: string): ReadonlySet<string> =>
  new Set(
    raw
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0),
  );

/** An optional secret: an empty or blank value counts as unset */
const optionalSecret = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined);

export const EnvSchema = z.object({
  PORT: z.coerce.number().default(4000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // Signs the sign-in tokens (REV-206); `npm run setup` generates one into .env
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  API_PREFIX: z.string().default('/api/v1'),
  MONGODB_URI: z.string().default('mongodb://localhost:27017/revamp'),
  REDIS_HOST: z.string().default('localhost'),
  REDIS_PORT: z.coerce.number().default(6379),
  REDIS_PASSWORD: z.string().optional(),
  REDIS_URL: z.string().optional(),
  REDIS_TLS: z.coerce.boolean().default(false),
  // REV-224: how long a studio holds the exclusive right to contact a business, and the cooldown after it (days)
  CONTACT_RIGHT_DAYS: z.coerce.number().int().positive().default(DEFAULT_CONTACT_RIGHT_DAYS),
  CONTACT_COOLDOWN_DAYS: z.coerce.number().int().positive().default(DEFAULT_CONTACT_COOLDOWN_DAYS),
  // REV-233: masked lot listings: k (the smallest group of lots a studio may see), and the per-studio request budget
  LOT_LISTING_MIN_GROUP: z.coerce.number().int().positive().default(3),
  LOT_LISTING_RATE_LIMIT: z.coerce.number().int().positive().default(30),
  LOT_LISTING_RATE_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),
  // REV-232: emails of the platform admins (platform audits, lots); empty = nobody
  PLATFORM_ADMIN_EMAILS: z.string().default(''),
  // REV-234: Stripe (test mode); unset = the buy endpoint answers 503 PAYMENTS_NOT_CONFIGURED, there is no stand-in payment.
  // The webhook secret verifies the signature of Stripe's events; without it the webhook answers 503
  STRIPE_SECRET_KEY: optionalSecret,
  STRIPE_PUBLISHABLE_KEY: optionalSecret,
  STRIPE_WEBHOOK_SECRET: optionalSecret,
  // REV-254: the public owner check. Cloudflare Turnstile's secret (unset = POST /public/checks answers 503
  // CAPTCHA_NOT_CONFIGURED, the captcha is never skipped); requests per IP and per domain per window; how long an
  // owner's request lives (days); proxies in front of the API whose X-Forwarded-For is trusted (0 = none)
  TURNSTILE_SECRET_KEY: optionalSecret,
  // REV-259: the browser's key, served by GET /public/captcha (unset = 503 CAPTCHA_NOT_CONFIGURED there too)
  // REV-293: .env.example ships the key empty; an empty or blank value means not set
  TURNSTILE_SITE_KEY: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().min(1).max(200).optional(),
  ),
  PUBLIC_CHECK_RATE_LIMIT: z.coerce.number().int().min(1).max(1000).default(5),
  PUBLIC_CHECK_RATE_WINDOW_SECONDS: z.coerce.number().int().min(60).max(86400).default(3600),
  PUBLIC_VIEW_RATE_LIMIT: z.coerce.number().int().min(1).max(10000).default(120),
  PUBLIC_CHECK_DOMAIN_RATE_LIMIT: z.coerce.number().int().min(1).max(100).default(3),
  PUBLIC_CHECK_DOMAIN_RATE_WINDOW_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(604800)
    .default(86400),
  OWNER_REQUEST_REPEAT_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  // REV-255: the owner's address confirmation. The dashboard origin the emailed link points to, the platform's sender
  // (the message is only recorded in the simulated outbox), confirmations per request and per address per window, and
  // how long a confirmation link lives (hours)
  PUBLIC_APP_URL: z.string().url().default('http://localhost:5173'),
  PLATFORM_EMAIL_FROM: z.string().min(3).max(320).default('Revamp <no-reply@revampdemo.com>'),
  OWNER_CONFIRM_RATE_LIMIT: z.coerce.number().int().min(1).max(20).default(3),
  OWNER_CONFIRM_RATE_WINDOW_SECONDS: z.coerce.number().int().min(3600).max(604800).default(86400),
  OWNER_CONFIRMATION_HOURS: z.coerce.number().int().min(1).max(72).default(24),
  // REV-211: who may sign up. `open` (default) lets anyone create a studio; `invite` accepts only an invitation token (the
  // first studio is made with `npm run create-owner`). Requests per IP per window for sign-in and sign-up
  REGISTRATION_MODE: z.enum(['open', 'invite']).default('open'),
  AUTH_LOGIN_RATE_LIMIT: z.coerce.number().int().min(1).max(1000).default(20),
  AUTH_LOGIN_RATE_WINDOW_SECONDS: z.coerce.number().int().min(10).max(86400).default(300),
  AUTH_REGISTER_RATE_LIMIT: z.coerce.number().int().min(1).max(1000).default(5),
  AUTH_REGISTER_RATE_WINDOW_SECONDS: z.coerce.number().int().min(10).max(86400).default(3600),
  // REV-195: request limits. API_RATE_*: requests per client IP over the whole API (health and the Stripe webhook are
  // exempt); TRACK_IP_*: per IP on the open pixel, click and MVP events; TRACK_TOKEN_*: per campaign token on every
  // /track route including unsubscribe. All fail open when Redis is down
  API_RATE_LIMIT: z.coerce.number().int().min(1).max(100000).default(600),
  API_RATE_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  TRACK_IP_RATE_LIMIT: z.coerce.number().int().min(1).max(100000).default(300),
  TRACK_RATE_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  TRACK_TOKEN_RATE_LIMIT: z.coerce.number().int().min(1).max(10000).default(30),
  TRACK_TOKEN_RATE_WINDOW_SECONDS: z.coerce.number().int().min(10).max(86400).default(600),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  S3_ENDPOINT: z.string().default('http://localhost:9000'),
  // REV-211: the address browsers reach the buckets at (production: the files host name); unset = S3_ENDPOINT
  S3_PUBLIC_URL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().url().optional(),
  ),
  S3_ACCESS_KEY: z.string().default('minioadmin'),
  S3_SECRET_KEY: z.string().default('minioadmin'),
  S3_BUCKET_ASSETS: z.string().default('revamp-assets'),
  S3_BUCKET_DEMOS: z.string().default('revamp-demos'),
  S3_FORCE_PATH_STYLE: z.coerce.boolean().default(true),
  PREVIEW_DOMAIN: z.string().default('preview.revampdemo.com'),
  PUBLIC_API_URL: z.string().default('http://localhost:4000/api/v1'),
  // Reverse geocoding for discovery location auto-detect (REV-28)
  NOMINATIM_REVERSE_URL: z.string().url().default('https://nominatim.openstreetmap.org/reverse'),
  DISCOVERY_USER_AGENT: z.string().default('RevampBot/0.1 (+https://revampdemo.com)'),
});

export const env = EnvSchema.parse(process.env);
// REV-231: lot price floor, cap, currency and signal weights; a bad value stops startup
export const lotPriceSettings = lotPriceSettingsFromEnv(process.env);
// REV-242: percent an unsold OPEN lot loses at each release slot (0 turns it off); a bad value stops startup
export const lotPriceDecayPercent = lotPriceDecayPercentFromEnv(process.env);
// REV-232: the platform admins; a studio owner who is not listed gets 403 on `/admin/*`
export const platformAdminEmails: ReadonlySet<string> = parsePlatformAdminEmails(
  env.PLATFORM_ADMIN_EMAILS,
);
// REV-234: how long an unpaid reservation holds a lot (minutes) and how many purchased rights a studio may hold at once
export const purchaseSettings = purchaseSettingsFromEnv(process.env);
// REV-237: the demand threshold that queues a scan, the repeat window, the cap per scan and the fixed UTC release hours
// of lots (SCAN_* and LOT_RELEASE_*, the same variables as the workers'); a bad value stops startup
export const scanSettings = scanSettingsFromEnv(process.env);
// REV-257: the fixed price of an inbound lot (cents, never decayed); a bad value stops startup
export const inboundLotPriceCents = inboundLotPriceFromEnv(process.env, lotPriceSettings.stepCents);
// REV-257: what `@revamp/db` needs to place an owner's consent: the next release slot, the lead statuses the inbound grant
// reopens, the platform-lot statuses a consent replaces
export const inboundPlacement = inboundPlacementSettings({
  hoursUtc: scanSettings.releaseHoursUtc,
  minLeadMinutes: scanSettings.releaseMinLeadMinutes,
});
