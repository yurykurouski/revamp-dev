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
    expect(await refundPaymentIntent('pi_1', ID, 'sk_test_x')).toBe('refunded');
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
    expect(await refundPaymentIntent('pi_1', ID, 'sk_test_x')).toBe('pending');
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
    expect(await refundPaymentIntent('pi_1', ID, 'sk_test_x')).toBe('refunded');
    expect(list).toHaveBeenCalledWith({ payment_intent: 'pi_1', limit: 100 });
    expect(markRefunded).toHaveBeenCalledWith(reservation._id, 're_9');
    expect(appendLedgerEntry).not.toHaveBeenCalled();
  });

  it('records REFUND_CREATED with the pending refund Stripe lists when charge_already_refunded finds none succeeded, so the sweep stops retrying', async () => {
    create.mockRejectedValueOnce(
      Object.assign(new Error('already refunded'), { code: 'charge_already_refunded' }),
    );
    list.mockResolvedValueOnce({ data: [{ id: 're_0', status: 'pending' }] });
    expect(await refundPaymentIntent('pi_1', ID, 'sk_test_x')).toBe('pending');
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
    expect(await refundPaymentIntent('pi_1', ID, 'sk_test_x')).toBe('pending');
    expect(appendLedgerEntry).not.toHaveBeenCalled();
  });

  it('rethrows any other Stripe error, so the job retries and the sweep covers it', async () => {
    create.mockRejectedValueOnce(new Error('stripe down'));
    await expect(refundPaymentIntent('pi_1', ID, 'sk_test_x')).rejects.toThrow('stripe down');
    expect(appendLedgerEntry).not.toHaveBeenCalled();
  });

  it('calls nothing without a Stripe key and says the reservation needs a refund', async () => {
    expect(await refundPaymentIntent('pi_1', ID, undefined)).toBe('not_configured');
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
    await refundPaymentIntent('pi_1', ID, 'sk_test_x');
    await refundPaymentIntent('pi_1', ID, 'sk_test_x');
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0]![1]).toEqual(create.mock.calls[1]![1]);
  });

  it('throws for a reservation that does not exist', async () => {
    findById.mockResolvedValueOnce(null);
    await expect(refundPaymentIntent('pi_1', ID, 'sk_test_x')).rejects.toThrow(/not found/);
    expect(create).not.toHaveBeenCalled();
  });
});
