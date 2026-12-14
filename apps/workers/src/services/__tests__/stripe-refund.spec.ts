import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';

// REV-235: the workers refund a paid reservation that could not be granted. Stripe, the database and the ledger are doubles.
const create = vi.hoisted(() => vi.fn());
const list = vi.hoisted(() => vi.fn());
vi.mock('stripe', () => ({
  default: vi.fn().mockImplementation(function () {
    return { refunds: { create, list } };
  }),
}));
const markRefunded = vi.hoisted(() => vi.fn());
const appendLedgerEntry = vi.hoisted(() => vi.fn());
vi.mock('@revamp/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@revamp/db')>()),
  markRefunded,
  appendLedgerEntry,
}));
const findById = vi.hoisted(() => vi.fn());
vi.mock('../../models/LotReservation.model.js', () => ({ LotReservation: { findById } }));

const { refundPaymentIntent } = await import('../stripe-refund.js');

const ID = '64f8a1234567890123456789';
const reservation = {
  _id: new Types.ObjectId(ID),
  tenantId: new Types.ObjectId('5eed00000000000000000001'),
  lotId: new Types.ObjectId('64f8a1234567890123456700'),
  amountCents: 5000,
  currency: 'EUR',
  refundReason: 'invalid_business',
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  findById.mockResolvedValue(reservation);
  appendLedgerEntry.mockResolvedValue({ duplicate: false });
  markRefunded.mockResolvedValue(true);
});

describe('refundPaymentIntent (REV-235)', () => {
  it('refunds in full with the key refund-<reservationId>, writes REFUND_CREATED and finishes a succeeded refund', async () => {
    create.mockResolvedValueOnce({ id: 're_1', status: 'succeeded' });
    expect(await refundPaymentIntent('pi_1', ID, { secretKey: 'sk_test_x' })).toBe('refunded');
    expect(create).toHaveBeenCalledWith(
      { payment_intent: 'pi_1' },
      { idempotencyKey: `refund-${ID}` },
    );
    expect(appendLedgerEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'REFUND_CREATED',
        reservationId: reservation._id,
        tenantId: reservation.tenantId,
        amountCents: 5000,
        currency: 'EUR',
        paymentIntentId: 'pi_1',
        refundId: 're_1',
        reason: 'invalid_business',
      }),
    );
    expect(markRefunded).toHaveBeenCalledWith(reservation._id, 're_1');
  });

  it('leaves a pending refund REFUNDING: the refund.updated webhook finishes it', async () => {
    create.mockResolvedValueOnce({ id: 're_1', status: 'pending' });
    expect(await refundPaymentIntent('pi_1', ID, { secretKey: 'sk_test_x' })).toBe('pending');
    expect(appendLedgerEntry).toHaveBeenCalledTimes(1);
    expect(markRefunded).not.toHaveBeenCalled();
  });

  it('finishes with the existing succeeded refund when Stripe says charge_already_refunded', async () => {
    create.mockRejectedValueOnce(
      Object.assign(new Error('already refunded'), { code: 'charge_already_refunded' }),
    );
    list.mockResolvedValueOnce({
      data: [
        { id: 're_0', status: 'pending' },
        { id: 're_9', status: 'succeeded' },
      ],
    });
    expect(await refundPaymentIntent('pi_1', ID, { secretKey: 'sk_test_x' })).toBe('refunded');
    expect(list).toHaveBeenCalledWith({ payment_intent: 'pi_1', limit: 100 });
    expect(markRefunded).toHaveBeenCalledWith(reservation._id, 're_9');
    expect(appendLedgerEntry).not.toHaveBeenCalled();
  });

  it('records REFUND_CREATED with the pending refund Stripe lists when charge_already_refunded finds none succeeded, so the sweep stops retrying', async () => {
    create.mockRejectedValueOnce(
      Object.assign(new Error('already refunded'), { code: 'charge_already_refunded' }),
    );
    list.mockResolvedValueOnce({ data: [{ id: 're_0', status: 'pending' }] });
    expect(await refundPaymentIntent('pi_1', ID, { secretKey: 'sk_test_x' })).toBe('pending');
    expect(markRefunded).not.toHaveBeenCalled();
    expect(appendLedgerEntry).toHaveBeenCalledTimes(1);
    expect(appendLedgerEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'REFUND_CREATED',
        refundId: 're_0',
        paymentIntentId: 'pi_1',
        reason: 'invalid_business',
      }),
    );
  });

  it('records nothing when charge_already_refunded lists no refund at all', async () => {
    create.mockRejectedValueOnce(
      Object.assign(new Error('already refunded'), { code: 'charge_already_refunded' }),
    );
    list.mockResolvedValueOnce({ data: [] });
    expect(await refundPaymentIntent('pi_1', ID, { secretKey: 'sk_test_x' })).toBe('pending');
    expect(appendLedgerEntry).not.toHaveBeenCalled();
  });

  it('rethrows any other Stripe error, so the job retries and the sweep covers it', async () => {
    create.mockRejectedValueOnce(new Error('stripe down'));
    await expect(refundPaymentIntent('pi_1', ID, { secretKey: 'sk_test_x' })).rejects.toThrow(
      'stripe down',
    );
    expect(appendLedgerEntry).not.toHaveBeenCalled();
  });

  it('calls nothing without a Stripe key and says the reservation needs a refund', async () => {
    expect(await refundPaymentIntent('pi_1', ID, { secretKey: undefined })).toBe('not_configured');
    expect(create).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      `[Purchase] reservation ${ID} needs a refund but the workers have no Stripe key`,
    );
  });

  it('writes the ledger entry once when the call is repeated (a duplicate is not an error)', async () => {
    create.mockResolvedValue({ id: 're_1', status: 'succeeded' });
    appendLedgerEntry
      .mockResolvedValueOnce({ duplicate: false })
      .mockResolvedValueOnce({ duplicate: true });
    await refundPaymentIntent('pi_1', ID, { secretKey: 'sk_test_x' });
    await refundPaymentIntent('pi_1', ID, { secretKey: 'sk_test_x' });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0]![1]).toEqual(create.mock.calls[1]![1]);
  });

  it('throws for a reservation that does not exist', async () => {
    findById.mockResolvedValueOnce(null);
    await expect(refundPaymentIntent('pi_1', ID, { secretKey: 'sk_test_x' })).rejects.toThrow(
      /not found/,
    );
    expect(create).not.toHaveBeenCalled();
  });
});

describe('refundPaymentIntent retries (REV-241)', () => {
  const retry = (attempt: number) =>
    refundPaymentIntent('pi_1', ID, { attempt, secretKey: 'sk_test_x' });
  const stripeError = (statusCode: number | undefined, code?: string) =>
    Object.assign(new Error('stripe says no'), { statusCode, ...(code ? { code } : {}) });

  it('attempt n uses the key refund-<id>-<n> and writes REFUND_RETRY_CREATED with the attempt', async () => {
    create.mockResolvedValueOnce({ id: 're_2', status: 'pending' });
    expect(await retry(2)).toBe('pending');
    expect(create).toHaveBeenCalledWith(
      { payment_intent: 'pi_1' },
      { idempotencyKey: `refund-${ID}-2` },
    );
    expect(appendLedgerEntry).toHaveBeenCalledTimes(1);
    expect(appendLedgerEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'REFUND_RETRY_CREATED',
        attempt: 2,
        refundId: 're_2',
        reservationId: reservation._id,
        paymentIntentId: 'pi_1',
      }),
    );
    expect(markRefunded).not.toHaveBeenCalled();
  });

  it('attempt 0 stays REFUND_CREATED with no attempt field', async () => {
    create.mockResolvedValueOnce({ id: 're_1', status: 'pending' });
    await refundPaymentIntent('pi_1', ID, { secretKey: 'sk_test_x' });
    const written = appendLedgerEntry.mock.calls[0]![0];
    expect(written.type).toBe('REFUND_CREATED');
    expect(written).not.toHaveProperty('attempt');
  });

  it('a succeeded retry finishes the reservation', async () => {
    create.mockResolvedValueOnce({ id: 're_3', status: 'succeeded' });
    expect(await retry(1)).toBe('refunded');
    expect(markRefunded).toHaveBeenCalledWith(reservation._id, 're_3');
  });

  it('a refused request (4xx) is the attempt: REFUND_FAILED with the attempt and Stripe code, no refund id', async () => {
    create.mockRejectedValueOnce(stripeError(400, 'charge_disputed'));
    expect(await retry(3)).toBe('failed');
    expect(appendLedgerEntry).toHaveBeenCalledTimes(1);
    const written = appendLedgerEntry.mock.calls[0]![0];
    expect(written).toMatchObject({
      type: 'REFUND_FAILED',
      attempt: 3,
      reason: 'charge_disputed',
      paymentIntentId: 'pi_1',
    });
    expect(written).not.toHaveProperty('refundId');
    expect(written).not.toHaveProperty('stripeEventId');
  });

  it('a refusal without a code is recorded as stripe_error', async () => {
    create.mockRejectedValueOnce(stripeError(402));
    expect(await retry(1)).toBe('failed');
    expect(appendLedgerEntry.mock.calls[0]![0]).toMatchObject({ reason: 'stripe_error' });
  });

  it.each([
    ['a connection error', stripeError(undefined)],
    ['a rate limit (429)', stripeError(429, 'rate_limit')],
    ['a server error (500)', stripeError(500)],
    ['a bad gateway (502)', stripeError(502)],
    ['a wrong or restricted key (401)', stripeError(401, 'api_key_expired')],
    ['a key without the right permission (403)', stripeError(403, 'forbidden')],
    ['a request in flight with the same key (409)', stripeError(409, 'idempotency_key_in_use')],
  ])(
    '%s writes nothing and is thrown, so the next sweep tries the same attempt',
    async (_n, error) => {
      create.mockRejectedValueOnce(error);
      await expect(retry(1)).rejects.toThrow('stripe says no');
      expect(appendLedgerEntry).not.toHaveBeenCalled();
      expect(markRefunded).not.toHaveBeenCalled();
    },
  );

  it('charge_already_refunded finishes a retry with the succeeded refund, as for the first attempt', async () => {
    create.mockRejectedValueOnce(stripeError(400, 'charge_already_refunded'));
    list.mockResolvedValueOnce({ data: [{ id: 're_9', status: 'succeeded' }] });
    expect(await retry(1)).toBe('refunded');
    expect(markRefunded).toHaveBeenCalledWith(reservation._id, 're_9');
    expect(appendLedgerEntry).not.toHaveBeenCalled();
  });

  it('charge_already_refunded with only a pending refund records it as the attempt', async () => {
    create.mockRejectedValueOnce(stripeError(400, 'charge_already_refunded'));
    list.mockResolvedValueOnce({ data: [{ id: 're_0', status: 'pending' }] });
    expect(await retry(2)).toBe('pending');
    expect(appendLedgerEntry).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'REFUND_RETRY_CREATED', attempt: 2, refundId: 're_0' }),
    );
  });

  it('the first attempt keeps throwing every Stripe error, a 4xx included (sweep b retries it)', async () => {
    create.mockRejectedValueOnce(stripeError(400, 'charge_disputed'));
    await expect(refundPaymentIntent('pi_1', ID, { secretKey: 'sk_test_x' })).rejects.toThrow(
      'stripe says no',
    );
    expect(appendLedgerEntry).not.toHaveBeenCalled();
  });

  it('a retry without a Stripe key calls nothing', async () => {
    expect(await refundPaymentIntent('pi_1', ID, { attempt: 1, secretKey: undefined })).toBe(
      'not_configured',
    );
    expect(create).not.toHaveBeenCalled();
  });
});
