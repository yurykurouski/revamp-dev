import { z } from 'zod';

/** REV-257: the fixed price of an inbound lot (cents); above the platform cap because the owner is verified */
export const DEFAULT_INBOUND_LOT_PRICE_CENTS = 14900;
const MAX_INBOUND_LOT_PRICE_CENTS = 1_000_000;

/**
 * Reads `INBOUND_LOT_PRICE_CENTS` (an empty string counts as unset): a whole number of cents between one price step and
 * 1 000 000. It is not required to be a multiple of the step: the default 14900 is not one of the default step 500
 * (nor is the platform cap 9900), and an inbound price is never rounded or decayed. Throws a ZodError on a bad value.
 */
export function inboundLotPriceFromEnv(env: Record<string, string | undefined>, stepCents: number): number {
  const raw = env.INBOUND_LOT_PRICE_CENTS?.trim();
  const value = raw === undefined || raw === '' ? DEFAULT_INBOUND_LOT_PRICE_CENTS : Number(raw);
  return z
    .number()
    .int()
    .min(stepCents)
    .max(MAX_INBOUND_LOT_PRICE_CENTS)
    .parse(value);
}
