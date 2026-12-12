import Stripe from 'stripe';
import { env } from '../../config/env.js';
import { AppError } from '../../middlewares/errorHandler.js';

// REV-234: the only place the API talks to Stripe. Card data never touches the platform: the gateway creates, cancels and
// refunds PaymentIntents and the studio's browser pays through Stripe's Payment Element. Never log a key, a client secret
// or a webhook signature.

export interface CreatePaymentIntentInput {
  amountCents: number;
  currency: string;
  reservationId: string;
  lotId: string;
  tenantId: string;
}

export type CancelPaymentIntentResult = 'canceled' | 'already_succeeded' | 'already_canceled';

export interface PaymentGateway {
  createPaymentIntent(
    input: CreatePaymentIntentInput,
    idempotencyKey: string,
  ): Promise<{ id: string; clientSecret: string }>;
  retrieveClientSecret(paymentIntentId: string): Promise<string>;
  cancelPaymentIntent(paymentIntentId: string): Promise<CancelPaymentIntentResult>;
  refund(paymentIntentId: string, idempotencyKey: string): Promise<{ id: string; status: string }>;
  /** The PaymentIntent's refunds, for a retry after Stripe's idempotency window (`charge_already_refunded`) */
  listRefunds(paymentIntentId: string): Promise<{ id: string; status: string }[]>;
  /** Verifies the signature of the raw body and returns the event; throws when it does not verify */
  constructEvent(rawBody: Buffer, signature: string): Stripe.Event;
}

export function stripeGateway(
  secretKey: string,
  webhookSecret: string | undefined,
): PaymentGateway {
  const stripe = new Stripe(secretKey);
  return {
    async createPaymentIntent(input, idempotencyKey) {
      const intent = await stripe.paymentIntents.create(
        {
          amount: input.amountCents,
          currency: input.currency.toLowerCase(),
          // Cards only (REV-238): they do 3-D Secure in Stripe's own modal, so the dashboard's `redirect: 'if_required'` never needs a return URL
          allowed_payment_method_types: ['card'],
          metadata: {
            reservationId: input.reservationId,
            lotId: input.lotId,
            tenantId: input.tenantId,
          },
        },
        { idempotencyKey },
      );
      if (!intent.client_secret)
        throw new Error('Stripe returned a PaymentIntent without a client secret');
      return { id: intent.id, clientSecret: intent.client_secret };
    },
    async retrieveClientSecret(paymentIntentId) {
      const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
      if (!intent.client_secret)
        throw new Error('Stripe returned a PaymentIntent without a client secret');
      return intent.client_secret;
    },
    async cancelPaymentIntent(paymentIntentId) {
      const settled = (status: string): CancelPaymentIntentResult | null =>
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
    },
    async refund(paymentIntentId, idempotencyKey) {
      const refund = await stripe.refunds.create(
        { payment_intent: paymentIntentId },
        { idempotencyKey },
      );
      return { id: refund.id, status: refund.status ?? 'pending' };
    },
    async listRefunds(paymentIntentId) {
      const list = await stripe.refunds.list({ payment_intent: paymentIntentId, limit: 100 });
      return list.data.map((refund) => ({ id: refund.id, status: refund.status ?? 'pending' }));
    },
    constructEvent(rawBody, signature) {
      if (!webhookSecret)
        throw new AppError(503, 'PAYMENTS_NOT_CONFIGURED', 'The payment webhook is not configured');
      return Stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
    },
  };
}

export interface StripeSettings {
  secretKey: string | undefined;
  webhookSecret: string | undefined;
}

let shared: PaymentGateway | null | undefined;

/** The gateway for the API's environment, or `null` without a secret key (no stand-in payment, REV-45) */
export function getPaymentGateway(settings?: StripeSettings): PaymentGateway | null {
  if (settings)
    return settings.secretKey ? stripeGateway(settings.secretKey, settings.webhookSecret) : null;
  if (shared === undefined)
    shared = env.STRIPE_SECRET_KEY
      ? stripeGateway(env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET)
      : null;
  return shared;
}
