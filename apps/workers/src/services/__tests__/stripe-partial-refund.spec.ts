import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';

// REV-258: the Stripe call of a partial refund. Stripe and the database are doubles; the transactions are tested against a
// real MongoDB in packages/db.
const markRightRefundCreated = vi.hoisted(() => vi.fn());
const markRightRefundSucceeded = vi.hoisted(() => vi.fn());
const markRightRefundFailed = vi.hoisted(() => vi.fn());
vi.mock('@revamp/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@revamp/db')>()),
  markRightRefundCreated,
  markRightRefundSucceeded,
  markRightRefundFailed,
}));
const findById = vi.hoisted(() => vi.fn());
vi.mock('../../models/RightRefund.model.js', () => ({ RightRefund: { findById } }));
vi.mock('bullmq', () => ({ UnrecoverableError: class UnrecoverableError extends Error {} }));

const { processPartialRefundJob, reconcileCreatedPartialRefund } =
  await import('../stripe-partial-refund.js');

const ROW = '64f8a1234567890123456789';
const TENANT = '5eed00000000000000000001';
const RIGHT = '64f8a1234567890123456700';
const row = (over: Record<string, unknown> = {}) => ({
  _id: new Types.ObjectId(ROW),
  tenantId: new Types.ObjectId(TENANT),
  rightId: new Types.ObjectId(RIGHT),
  status: 'PENDING',
  paymentIntentId: 'pi_1',
  amountCents: 9933,
  ...over,
});
const data = { tenantId: TENANT, rightRefundId: ROW };
const stripeDouble = () => ({
  refunds: { create: vi.fn(), list: vi.fn().mockResolvedValue({ data: [] }) },
});
const invalid = (code = 'charge_disputed', message = 'The charge is disputed') =>
  Object.assign(new Error(message), { type: 'StripeInvalidRequestError', code });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  findById.mockResolvedValue(row());
  markRightRefundCreated.mockResolvedValue(row({ status: 'CREATED' }));
  markRightRefundSucceeded.mockResolvedValue(row({ status: 'SUCCEEDED' }));
  markRightRefundFailed.mockResolvedValue(row({ status: 'FAILED' }));
});

describe('processPartialRefundJob (REV-258)', () => {
  it('creates a refund of amountCents on the PaymentIntent with the key partial-refund-<rightId> and metadata, then marks CREATED', async () => {
    const stripe = stripeDouble();
    stripe.refunds.create.mockResolvedValueOnce({ id: 're_1', status: 'pending' });
    expect(
      await processPartialRefundJob(data, { secretKey: 'sk_test_x', stripe: stripe as never }),
    ).toEqual({ outcome: 'created' });
    expect(stripe.refunds.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_1', amount: 9933, metadata: { rightRefundId: ROW, rightId: RIGHT } },
      { idempotencyKey: `partial-refund-${RIGHT}` },
    );
    expect(markRightRefundCreated).toHaveBeenCalledWith(
      expect.objectContaining({ id: row()._id, refundId: 're_1', into: ['PENDING'] }),
    );
    expect(markRightRefundSucceeded).not.toHaveBeenCalled();
  });

  it('a refund that Stripe reports succeeded at once also marks SUCCEEDED', async () => {
    const stripe = stripeDouble();
    stripe.refunds.create.mockResolvedValueOnce({ id: 're_1', status: 'succeeded' });
    expect(
      await processPartialRefundJob(data, { secretKey: 'sk_test_x', stripe: stripe as never }),
    ).toEqual({ outcome: 'succeeded' });
    expect(markRightRefundCreated).toHaveBeenCalledTimes(1);
    expect(markRightRefundSucceeded).toHaveBeenCalledWith(
      expect.objectContaining({ refundId: 're_1', into: ['CREATED'] }),
    );
  });

  it('a refund that Stripe reports failed at once marks FAILED', async () => {
    const stripe = stripeDouble();
    stripe.refunds.create.mockResolvedValueOnce({
      id: 're_1',
      status: 'failed',
      failure_reason: 'lost_or_stolen_card',
    });
    expect(
      await processPartialRefundJob(data, { secretKey: 'sk_test_x', stripe: stripe as never }),
    ).toEqual({ outcome: 'failed' });
    expect(markRightRefundFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        refundId: 're_1',
        failure: { code: 'stripe_failed', message: 'lost_or_stolen_card' },
        into: ['PENDING', 'CREATED', 'SUCCEEDED'],
      }),
    );
  });

  it('pending stays CREATED; the webhook finishes it', async () => {
    const stripe = stripeDouble();
    stripe.refunds.create.mockResolvedValueOnce({ id: 're_1', status: 'pending' });
    await processPartialRefundJob(data, { secretKey: 'sk_test_x', stripe: stripe as never });
    expect(markRightRefundSucceeded).not.toHaveBeenCalled();
    expect(markRightRefundFailed).not.toHaveBeenCalled();
  });

  it('a retried job after CREATED calls Stripe zero times (noop)', async () => {
    findById.mockResolvedValueOnce(row({ status: 'CREATED', refundId: 're_1' }));
    const stripe = stripeDouble();
    expect(
      await processPartialRefundJob(data, { secretKey: 'sk_test_x', stripe: stripe as never }),
    ).toEqual({ outcome: 'noop' });
    expect(stripe.refunds.create).not.toHaveBeenCalled();
    expect(stripe.refunds.list).not.toHaveBeenCalled();
  });

  it('a retried job while still PENDING adopts the refund Stripe already has for this rightRefundId instead of creating another', async () => {
    const stripe = stripeDouble();
    stripe.refunds.list.mockResolvedValueOnce({
      data: [
        { id: 're_other', status: 'succeeded', metadata: { rightRefundId: 'someone-else' } },
        { id: 're_mine', status: 'pending', metadata: { rightRefundId: ROW } },
      ],
    });
    expect(
      await processPartialRefundJob(data, { secretKey: 'sk_test_x', stripe: stripe as never }),
    ).toEqual({ outcome: 'created' });
    expect(stripe.refunds.list).toHaveBeenCalledWith({ payment_intent: 'pi_1', limit: 100 });
    expect(stripe.refunds.create).not.toHaveBeenCalled();
    expect(markRightRefundCreated).toHaveBeenCalledWith(
      expect.objectContaining({ refundId: 're_mine' }),
    );
  });

  it('without a Stripe key nothing is called, the row stays PENDING and an error is logged (not_configured)', async () => {
    const stripe = stripeDouble();
    expect(
      await processPartialRefundJob(data, { secretKey: undefined, stripe: stripe as never }),
    ).toEqual({ outcome: 'not_configured' });
    expect(stripe.refunds.create).not.toHaveBeenCalled();
    expect(markRightRefundCreated).not.toHaveBeenCalled();
    expect(markRightRefundFailed).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(ROW));
  });

  it('no paymentIntentId: FAILED with code no_payment', async () => {
    findById.mockResolvedValueOnce(row({ paymentIntentId: undefined }));
    const stripe = stripeDouble();
    expect(
      await processPartialRefundJob(data, { secretKey: 'sk_test_x', stripe: stripe as never }),
    ).toEqual({ outcome: 'failed' });
    expect(markRightRefundFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        id: row()._id,
        failure: expect.objectContaining({ code: 'no_payment' }),
        into: ['PENDING', 'CREATED', 'SUCCEEDED'],
      }),
    );
    expect(stripe.refunds.create).not.toHaveBeenCalled();
  });

  it('StripeInvalidRequestError: FAILED with the Stripe code and a clipped message; the job does not throw', async () => {
    const stripe = stripeDouble();
    stripe.refunds.create.mockRejectedValueOnce(invalid('charge_disputed', 'x'.repeat(500)));
    expect(
      await processPartialRefundJob(data, { secretKey: 'sk_test_x', stripe: stripe as never }),
    ).toEqual({ outcome: 'failed' });
    const failure = markRightRefundFailed.mock.calls[0]![0].failure;
    expect(failure.code).toBe('charge_disputed');
    expect(failure.message).toHaveLength(300);
    expect(markRightRefundCreated).not.toHaveBeenCalled();
  });

  it('a StripeInvalidRequestError without a code is stripe_refused', async () => {
    const stripe = stripeDouble();
    stripe.refunds.create.mockRejectedValueOnce(
      Object.assign(new Error('no'), { type: 'StripeInvalidRequestError' }),
    );
    await processPartialRefundJob(data, { secretKey: 'sk_test_x', stripe: stripe as never });
    expect(markRightRefundFailed).toHaveBeenCalledWith(
      expect.objectContaining({ failure: { code: 'stripe_refused', message: 'no' } }),
    );
  });

  it('a connection error throws so BullMQ retries; the row stays PENDING', async () => {
    const stripe = stripeDouble();
    stripe.refunds.create.mockRejectedValueOnce(
      Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' }),
    );
    await expect(
      processPartialRefundJob(data, { secretKey: 'sk_test_x', stripe: stripe as never }),
    ).rejects.toThrow('socket hang up');
    expect(markRightRefundFailed).not.toHaveBeenCalled();
    expect(markRightRefundCreated).not.toHaveBeenCalled();
  });

  it("a job whose tenant is not the row's is refused with UnrecoverableError before anything is written", async () => {
    const stripe = stripeDouble();
    await expect(
      processPartialRefundJob(
        { ...data, tenantId: '5eed00000000000000000002' },
        { secretKey: 'sk_test_x', stripe: stripe as never },
      ),
    ).rejects.toThrow(/another studio/);
    expect(stripe.refunds.list).not.toHaveBeenCalled();
    expect(markRightRefundCreated).not.toHaveBeenCalled();
    await expect(
      processPartialRefundJob({ tenantId: 'nope', rightRefundId: ROW }, { secretKey: 'sk_test_x' }),
    ).rejects.toThrow(/tenantId/);
  });

  it('a missing row is missing, not an error', async () => {
    findById.mockResolvedValueOnce(null);
    expect(
      await processPartialRefundJob(data, {
        secretKey: 'sk_test_x',
        stripe: stripeDouble() as never,
      }),
    ).toEqual({ outcome: 'missing' });
  });

  it('never logs the key or the idempotency key', async () => {
    const stripe = stripeDouble();
    stripe.refunds.create.mockRejectedValueOnce(invalid());
    await processPartialRefundJob(data, {
      secretKey: 'sk_test_secret_value',
      stripe: stripe as never,
    });
    await processPartialRefundJob(data, { secretKey: undefined });
    const logged = [...vi.mocked(console.error).mock.calls, ...vi.mocked(console.log).mock.calls]
      .map((c) => c.join(' '))
      .join('\n');
    expect(logged).not.toContain('sk_test_secret_value');
    expect(logged).not.toContain('partial-refund-');
  });
});

describe('reconcileCreatedPartialRefund (REV-258, item 4)', () => {
  const created = row({ status: 'CREATED', refundId: 're_1' });
  const stripeWith = (refund: unknown) => ({
    refunds: { retrieve: vi.fn().mockResolvedValue(refund) },
  });

  it('re-fetches the refund by id and marks SUCCEEDED through the same path as the webhook', async () => {
    const stripe = stripeWith({ id: 're_1', status: 'succeeded' });
    expect(
      await reconcileCreatedPartialRefund(created as never, {
        secretKey: 'sk_test_x',
        stripe: stripe as never,
      }),
    ).toBe('succeeded');
    expect(stripe.refunds.retrieve).toHaveBeenCalledWith('re_1');
    expect(markRightRefundSucceeded).toHaveBeenCalledWith(
      expect.objectContaining({ refundId: 're_1', into: ['CREATED'] }),
    );
  });

  it.each(['failed', 'canceled'])('marks FAILED for a %s refund', async (status) => {
    const stripe = stripeWith({ id: 're_1', status, failure_reason: 'bounced' });
    expect(
      await reconcileCreatedPartialRefund(created as never, {
        secretKey: 'sk_test_x',
        stripe: stripe as never,
      }),
    ).toBe('failed');
    expect(markRightRefundFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        refundId: 're_1',
        failure: { code: `stripe_${status}`, message: 'bounced' },
      }),
    );
  });

  it('leaves a still pending refund alone, and does nothing without a key', async () => {
    const stripe = stripeWith({ id: 're_1', status: 'pending' });
    expect(
      await reconcileCreatedPartialRefund(created as never, {
        secretKey: 'sk_test_x',
        stripe: stripe as never,
      }),
    ).toBe('pending');
    expect(
      await reconcileCreatedPartialRefund(created as never, {
        secretKey: undefined,
        stripe: stripe as never,
      }),
    ).toBe('not_configured');
    expect(markRightRefundSucceeded).not.toHaveBeenCalled();
    expect(markRightRefundFailed).not.toHaveBeenCalled();
    expect(stripe.refunds.retrieve).toHaveBeenCalledTimes(1);
  });
});
