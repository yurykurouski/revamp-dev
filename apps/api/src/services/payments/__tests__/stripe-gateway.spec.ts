import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import { getPaymentGateway, stripeGateway } from '../stripe-gateway.js';

const WHSEC = 'whsec_gateway_spec';
const payload = JSON.stringify({
  id: 'evt_1',
  object: 'event',
  type: 'payment_intent.succeeded',
  data: { object: { id: 'pi_1' } },
});

describe('stripeGateway (REV-234)', () => {
  it('verifies the signature of the raw body', () => {
    const gateway = stripeGateway('sk_test_dummy', WHSEC);
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: WHSEC });
    expect(gateway.constructEvent(Buffer.from(payload), header).id).toBe('evt_1');
  });

  it('throws for a bad signature, another secret and an altered body', () => {
    const gateway = stripeGateway('sk_test_dummy', WHSEC);
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: WHSEC });
    expect(() => gateway.constructEvent(Buffer.from(payload), 't=1,v1=00')).toThrow();
    expect(() =>
      gateway.constructEvent(
        Buffer.from(payload),
        Stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_x' }),
      ),
    ).toThrow();
    expect(() => gateway.constructEvent(Buffer.from(payload + ' '), header)).toThrow();
  });

  it('answers 503 PAYMENTS_NOT_CONFIGURED when there is no webhook secret', () => {
    const gateway = stripeGateway('sk_test_dummy', undefined);
    expect(() => gateway.constructEvent(Buffer.from(payload), 't=1,v1=00')).toThrowError(
      expect.objectContaining({ statusCode: 503, code: 'PAYMENTS_NOT_CONFIGURED' }),
    );
  });
});

describe('getPaymentGateway', () => {
  it('is null without a secret key (no stand-in payment)', () => {
    expect(getPaymentGateway({ secretKey: undefined, webhookSecret: WHSEC })).toBeNull();
    expect(getPaymentGateway({ secretKey: '', webhookSecret: WHSEC })).toBeNull();
  });
  it('is a gateway with a key', () => {
    expect(getPaymentGateway({ secretKey: 'sk_test_dummy', webhookSecret: WHSEC })).not.toBeNull();
  });
  it('does not reach the network when it is made', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    stripeGateway('sk_test_dummy', WHSEC);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
