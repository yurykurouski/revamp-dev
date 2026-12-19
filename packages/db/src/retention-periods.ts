/**
 * REV-294: the two retention periods enforced by a MongoDB TTL index. An index cannot read an environment variable, so
 * these are constants: changing one needs a registry migration that rebuilds the index (`collMod` of
 * `expireAfterSeconds`), never a settings change. The periods applied by the daily sweep are settings
 * (`RetentionSettings`, `privacy/retention.ts`).
 */
const DAY_SECONDS = 24 * 60 * 60;

/** Analytics events are deleted 365 days after their `timestamp` (Privacy Notice section 5) */
export const ANALYTICS_EVENT_TTL_DAYS = 365;
export const ANALYTICS_EVENT_TTL_SECONDS = ANALYTICS_EVENT_TTL_DAYS * DAY_SECONDS;

/** Platform emails (owner confirmation messages: an address and a token link) are deleted 90 days after `createdAt` */
export const PLATFORM_EMAIL_TTL_DAYS = 90;
export const PLATFORM_EMAIL_TTL_SECONDS = PLATFORM_EMAIL_TTL_DAYS * DAY_SECONDS;

/** Privacy requests (the record of a lookup, export or erase) are deleted 3 years after `createdAt` */
export const PRIVACY_REQUEST_TTL_YEARS = 3;
export const PRIVACY_REQUEST_TTL_SECONDS = PRIVACY_REQUEST_TTL_YEARS * 365 * DAY_SECONDS;
