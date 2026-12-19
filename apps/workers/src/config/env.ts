import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';
import { RETENTION_DEFAULTS, RETENTION_MINIMUMS, loadFileSecrets } from '@revamp/db';
import { DEFAULT_CONTACT_COOLDOWN_DAYS, DEFAULT_CONTACT_RIGHT_DAYS } from '@revamp/shared-types';
import {
  inboundPlacementSettings,
  lotPriceSettingsFromEnv,
  scanSettingsFromEnv,
} from '@revamp/validation';

dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
// REV-220: JWT_SECRET_FILE, MONGODB_URI_FILE, S3_SECRET_KEY_FILE ... (Docker secrets) fill the variable they name
loadFileSecrets();

/** An on/off variable: "false", "0", "no", "off" and empty are off (z.coerce.boolean would read "false" as true) */
const envFlag = (defaultValue: boolean) =>
  z.preprocess(
    (v) =>
      typeof v === 'string' ? !['false', '0', 'no', 'off', ''].includes(v.trim().toLowerCase()) : v,
    z.boolean().default(defaultValue),
  );

export const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  MONGODB_URI: z.string().default('mongodb://localhost:27017/revamp'),
  REDIS_HOST: z.string().default('localhost'),
  REDIS_PORT: z.coerce.number().default(6379),
  REDIS_PASSWORD: z.string().optional(),
  // REV-220: port of `GET /metrics` (Prometheus); 0 switches the endpoint off
  METRICS_PORT: z.coerce.number().int().min(0).max(65535).default(9101),
  // REV-270: how long a stop (SIGTERM) waits for the active jobs before force-closing the workers; their jobs then go back to
  // the queue. The container's stop_grace_period must be about 10 s longer (docker-compose: 60s)
  WORKERS_SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(600_000).default(50_000),
  REDIS_URL: z.string().optional(),
  REDIS_TLS: z.coerce.boolean().default(false),
  S3_ENDPOINT: z.string().default('http://localhost:9000'),
  S3_ACCESS_KEY: z.string().default('minioadmin'),
  S3_SECRET_KEY: z.string().default('minioadmin'),
  S3_BUCKET_ASSETS: z.string().default('revamp-assets'),
  S3_BUCKET_DEMOS: z.string().default('revamp-demos'),
  S3_FORCE_PATH_STYLE: z.coerce.boolean().default(true),
  // REV-211: the address browsers (and the workers' own page checks) reach the buckets at, when it differs from S3_ENDPOINT
  // (inside a container the endpoint is `http://minio:9000`). It prefixes the stored object URLs: `<S3_PUBLIC_URL>/<bucket>/<key>`.
  // Unset or blank = S3_ENDPOINT
  S3_PUBLIC_URL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().url().optional(),
  ),
  // REV-211: jobs one worker runs at once; a small server sets them to 1 (the defaults are the long-standing values)
  AUDIT_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
  AI_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(5),
  DEPLOY_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(5),
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  // MVP copywriting provider; when unset it is picked from whichever API key is present
  MVP_LLM_PROVIDER: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.enum(['anthropic', 'openai', 'gemini', 'claude-cli']).optional(),
  ),
  // Vision design critique provider (REV-51); when unset: Anthropic key, OpenAI key, then the local CLI
  VISION_LLM_PROVIDER: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.enum(['anthropic', 'openai', 'claude-cli']).optional(),
  ),
  // Local Claude Code CLI provider (REV-30); uses the account the CLI is logged into
  CLAUDE_CLI_PATH: z.string().default('claude'),
  CLAUDE_CLI_MODEL: z.string().default('sonnet'),
  CLAUDE_CLI_TIMEOUT_MS: z.coerce.number().int().positive().default(120000),
  // MVP completeness check (REV-37): let the configured LLM judge the fields, verified in code.
  // "false" / "0" keeps the code-only comparison.
  MVP_COMPLETENESS_LLM: envFlag(true),
  MVP_COMPLETENESS_LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(90000),
  // Visual self-review of the MVP page (REV-143): one revision call from the accepted page's captures. Off by default
  MVP_PAGE_SELF_REVIEW: envFlag(false),
  // REV-235: the right a bought lot grants after the site re-check (days); the same variables as the API's
  CONTACT_RIGHT_DAYS: z.coerce.number().int().positive().default(DEFAULT_CONTACT_RIGHT_DAYS),
  CONTACT_COOLDOWN_DAYS: z.coerce.number().int().positive().default(DEFAULT_CONTACT_COOLDOWN_DAYS),
  // REV-256: prototypes the platform designs per UTC day for confirmed owners, across all of them; at the limit a request waits
  // until 00:00 UTC (no stand-in page). OWNER_REQUEST_REPEAT_DAYS is the API's window: a later check of the same business
  // within it reuses the ready prototype (a storage copy, no model call)
  OWNER_PREVIEW_DAILY_LIMIT: z.coerce.number().int().min(1).max(1000).default(20),
  OWNER_REQUEST_REPEAT_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  // REV-234: cancels the PaymentIntent of an expired reservation; REV-235: also refunds a paid reservation whose business is invalid. Without it a reservation still expires, and a refund waits (REFUNDING)
  STRIPE_SECRET_KEY: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined),
  // Outreach delivery is simulated (REV-221): the message is recorded in the campaign's outbox, nothing is sent.
  // PUBLIC_API_URL builds the unsubscribe and open-pixel links inside it
  PUBLIC_API_URL: z.string().default('http://localhost:4000/api/v1'),
  // REV-176: the dashboard's origin; the outreach footer links its public privacy notice (`<PUBLIC_APP_URL>/privacy`)
  PUBLIC_APP_URL: z.string().url().default('http://localhost:5173'),
  // Local business discovery (REV-26)
  GOOGLE_PLACES_API_KEY: z.string().optional(),
  OVERPASS_URL: z.string().url().default('https://overpass-api.de/api/interpreter'),
  NOMINATIM_URL: z.string().url().default('https://nominatim.openstreetmap.org/search'),
  // Nominatim and Overpass usage policies require an identifying User-Agent
  DISCOVERY_USER_AGENT: z.string().default('RevampBot/0.1 (+https://revampdemo.com)'),
  // Cap on provider requests per search while paging for enough new businesses (REV-35)
  DISCOVERY_MAX_REQUESTS: z.coerce.number().int().min(1).max(20).default(5),
  // Pre-assessment of each new candidate's home page: one plain fetch per site (REV-98)
  DISCOVERY_ASSESS_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(8000),
  DISCOVERY_ASSESS_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(6),
  // REV-294: the retention periods the daily sweep applies (Privacy Notice section 5). The minimums keep a typo from erasing
  // live data. The 365-day analytics events, the 90-day platform emails and the 3-year privacy requests are TTL indexes
  // (`@revamp/db` `retention-periods.ts`), not settings: an index cannot read the environment.
  RETENTION_UNCONFIRMED_REQUEST_DAYS: z.coerce
    .number()
    .int()
    .min(RETENTION_MINIMUMS.unconfirmedRequestDays)
    .max(365)
    .default(RETENTION_DEFAULTS.unconfirmedRequestDays),
  RETENTION_CONSENT_YEARS: z.coerce
    .number()
    .int()
    .min(RETENTION_MINIMUMS.consentYears)
    .max(10)
    .default(RETENTION_DEFAULTS.consentYears),
  RETENTION_LEAD_INACTIVE_MONTHS: z.coerce
    .number()
    .int()
    .min(RETENTION_MINIMUMS.leadInactiveMonths)
    .max(120)
    .default(RETENTION_DEFAULTS.leadInactiveMonths),
});

export const env = EnvSchema.parse(process.env);

// REV-237: platform scans and release slots (SCAN_* and LOT_RELEASE_*, the same variables as the API's) and the lot
// price settings (LOT_*, REV-231) a scan lot is priced with; a bad value stops the process at start
export const scanSettings = scanSettingsFromEnv(process.env);
export const lotPriceSettings = lotPriceSettingsFromEnv(process.env);
// REV-257: what `@revamp/db` needs to place an owner's consent when a reservation ends (the same settings as the API's)
export const inboundPlacement = inboundPlacementSettings({
  hoursUtc: scanSettings.releaseHoursUtc,
  minLeadMinutes: scanSettings.releaseMinLeadMinutes,
});

/** REV-294: the periods of the daily retention sweep, from the settings above */
export const retentionSettings = {
  unconfirmedRequestDays: env.RETENTION_UNCONFIRMED_REQUEST_DAYS,
  consentYears: env.RETENTION_CONSENT_YEARS,
  leadInactiveMonths: env.RETENTION_LEAD_INACTIVE_MONTHS,
};
