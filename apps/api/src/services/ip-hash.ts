import { createHmac } from 'node:crypto';
import { env } from '../config/env.js';

// REV-296: visitor and requester IPs are only ever stored as HMACs. Both keys are derived from JWT_SECRET (required,
// at least 32 characters, a Docker secret in production), each under its own label, so no setting of its own exists and
// no key has a code default. Rotating JWT_SECRET makes later hashes incomparable with earlier ones.

/** The secret the owner check's requester IP and confirmation addresses are hashed under */
export const ipHashKey = (): string =>
  createHmac('sha256', env.JWT_SECRET).update('owner-ip-hash').digest('hex');

/** The secret the IPs of email and MVP page tracking events are hashed under */
export const trackingIpKey = (): string =>
  createHmac('sha256', env.JWT_SECRET).update('tracking-ip-hash').digest('hex');

/** A 32-character keyed hash of a tracking event's IP; an empty IP gives an empty string */
export const hashTrackingIp = (ip: string): string =>
  ip ? createHmac('sha256', trackingIpKey()).update(ip).digest('hex').slice(0, 32) : '';

/**
 * REV-295: the key the data-subject tool hashes an email address or a domain under, to record "which subject" in
 * `privacyrequests` without storing it. A label of its own, like the two above; rotating JWT_SECRET makes earlier hashes
 * incomparable with later ones, so a restore re-apply (REV-299) works from the stored ids, not from the hash.
 */
export const privacySubjectKey = (): string =>
  createHmac('sha256', env.JWT_SECRET).update('privacy-subject-hash').digest('hex');
