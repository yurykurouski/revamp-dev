import { beforeEach, describe, expect, it, vi } from 'vitest';

const retrieve = vi.hoisted(() => vi.fn());
const cancel = vi.hoisted(() => vi.fn());
vi.mock('stripe', () => ({
  default: vi.fn().mockImplementation(function () {
    return { paymentIntents: { retrieve, cancel } };
  }),
}));

const { cancelStripePaymentIntent } = await import('../stripe-cancel.js');

beforeEach(() => vi.clearAllMocks());

describe('cancelStripePaymentIntent (REV-234)', () => {
  it('is not_configured without a key and calls nothing', async () => {
    expect(await cancelStripePaymentIntent('pi_1', undefined)).toBe('not_configured');
    expect(await cancelStripePaymentIntent('pi_1', '')).toBe('not_configured');
    expect(retrieve).not.toHaveBeenCalled();
  });
  it('cancels a payment that is still open', async () => {
    retrieve.mockResolvedValueOnce({ status: 'requires_payment_method' });
    cancel.mockResolvedValueOnce({});
    expect(await cancelStripePaymentIntent('pi_1', 'sk_test_x')).toBe('canceled');
    expect(cancel).toHaveBeenCalledWith('pi_1');
  });
  it.each([
    ['succeeded', 'already_succeeded'],
    ['canceled', 'already_canceled'],
  ])('does not cancel a %s payment', async (status, result) => {
    retrieve.mockResolvedValueOnce({ status });
    expect(await cancelStripePaymentIntent('pi_1', 'sk_test_x')).toBe(result);
    expect(cancel).not.toHaveBeenCalled();
  });
  it('reads the state again when the cancel fails (paid in the meantime) and rethrows when it is still open', async () => {
    retrieve
      .mockResolvedValueOnce({ status: 'requires_payment_method' })
      .mockResolvedValueOnce({ status: 'succeeded' });
    cancel.mockRejectedValueOnce(new Error('cannot cancel'));
    expect(await cancelStripePaymentIntent('pi_1', 'sk_test_x')).toBe('already_succeeded');
    retrieve
      .mockResolvedValueOnce({ status: 'requires_payment_method' })
      .mockResolvedValueOnce({ status: 'requires_payment_method' });
    cancel.mockRejectedValueOnce(new Error('cannot cancel'));
    await expect(cancelStripePaymentIntent('pi_1', 'sk_test_x')).rejects.toThrow('cannot cancel');
  });
});
