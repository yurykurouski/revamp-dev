import Stripe from 'stripe';
import { env } from '../config/env.js';

// REV-234: the workers only cancel a PaymentIntent (the expiry of an unpaid reservation). Creating and refunding payments
// is the API's job. Never log the key.

export type StripeCancelResult =
  'canceled' | 'already_succeeded' | 'already_canceled' | 'not_configured';

/**
 * Cancels the PaymentIntent unless it is already paid (`already_succeeded`: the webhook refunds it) or canceled.
 * Without a key nothing is called (`not_configured`): the reservation still expires and the lot reopens.
 */
export async function cancelStripePaymentIntent(
  paymentIntentId: string,
  secretKey: string | undefined = env.STRIPE_SECRET_KEY,
): Promise<StripeCancelResult> {
  if (!secretKey) return 'not_configured';
  const stripe = new Stripe(secretKey);
  const settled = (status: string): StripeCancelResult | null =>
    status === 'succeeded'
      ? 'already_succeeded'
      : status === 'canceled'
        ? 'already_canceled'
        : null;
  const before = settled((await stripe.paymentIntents.retrieve(paymentIntentId)).status);
  if (before) return before;
  try {
    await stripe.paymentIntents.cancel(paymentIntentId);
    return 'canceled';
  } catch (error) {
    // It may have been paid or canceled between the read and the cancel
    const after = settled((await stripe.paymentIntents.retrieve(paymentIntentId)).status);
    if (after) return after;
    throw error;
  }
}
