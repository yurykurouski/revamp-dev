// One definition for the API and the workers (REV-208)
export { EMAIL_GUESSED_TAG } from '@revamp/shared-types';

/** Discovery failures a retry cannot fix (the discovery worker and the platform scan fail on them at once) */
export const PERMANENT_DISCOVERY_ERRORS: readonly RegExp[] = [
  /not configured/i,
  /Location not found/i,
  /no usable geometry/i,
  /Unknown discovery provider/i,
  /HTTP 4(00|01|03)/,
];
