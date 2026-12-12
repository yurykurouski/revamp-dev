import { beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.hoisted(() => vi.fn());
vi.mock('stripe', () => ({
  default: class FakeStripe {
    paymentIntents = { create };
    static webhooks = {};
  },
}));

import { stripeGateway } from '../stripe-gateway.js';

describe('stripeGateway.createPaymentIntent (REV-238)', () => {
  beforeEach(() =>
    create.mockReset().mockResolvedValue({ id: 'pi_1', client_secret: 'pi_1_secret' }),
  );

  it('restricts the payment to cards, so the dashboard never gets a redirect-based method', async () => {
    await stripeGateway('sk_test_dummy', undefined).createPaymentIntent(
      { amountCents: 4900, currency: 'USD', reservationId: 'r1', lotId: 'l1', tenantId: 't1' },
      'key-1',
    );
    const [params, options] = create.mock.calls[0] as [
      Record<string, unknown>,
      { idempotencyKey: string },
    ];
    expect(params['allowed_payment_method_types']).toEqual(['card']);
    expect(params).not.toHaveProperty('automatic_payment_methods');
    expect(params).toMatchObject({
      amount: 4900,
      currency: 'usd',
      metadata: { reservationId: 'r1', lotId: 'l1', tenantId: 't1' },
    });
    expect(options.idempotencyKey).toBe('key-1');
  });
});
