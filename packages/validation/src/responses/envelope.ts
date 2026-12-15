import { z } from 'zod';
import { integer } from './common.js';

/**
 * The success envelope `{ success: true, data }` (REV-63). `message`, `pagination` and `total` appear on the
 * routes that send them; building the envelope here keeps every operation's wrapper identical.
 */
export function envelope<T extends z.ZodType>(data: T, extras: { message?: boolean } = {}) {
  return z.object({
    success: z.literal(true),
    ...(extras.message ? { message: z.string().optional() } : {}),
    data,
  });
}

/** An envelope with the page counters of an offset-paginated list (`pagination` is the `Pagination` component) */
export function pagedEnvelope<T extends z.ZodType, P extends z.ZodType>(
  data: z.ZodArray<T>,
  pagination: P,
) {
  return z.object({ success: z.literal(true), data, pagination });
}

/** An envelope of a list that reports only its length */
export function totalEnvelope<T extends z.ZodType>(data: z.ZodArray<T>) {
  return z.object({ success: z.literal(true), data, total: integer() });
}
