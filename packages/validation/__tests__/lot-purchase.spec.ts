import { describe, expect, it } from 'vitest';
import {
  INVALID_BUSINESS_REASONS,
  LEDGER_ENTRY_TYPES,
  LOT_WITHDRAW_REASONS,
  REFUND_REASONS,
  RESERVATION_STATUSES,
} from '@revamp/shared-types';
import {
  LotIdParamsSchema,
  RESERVATION_TRANSITIONS,
  ReservationIdParamsSchema,
  StripePaymentIntentEventSchema,
  StripeRefundEventSchema,
  canReservationTransition,
  purchaseSettingsFromEnv,
  reservationStatusesInto,
} from '../src/index';

describe('reservation status table', () => {
  it('has an entry for every status', () => {
    expect(Object.keys(RESERVATION_TRANSITIONS).sort()).toEqual([...RESERVATION_STATUSES].sort());
  });
  it('makes SUCCEEDED and REFUNDED final', () => {
    expect(RESERVATION_TRANSITIONS.SUCCEEDED).toEqual([]);
    expect(RESERVATION_TRANSITIONS.REFUNDED).toEqual([]);
  });
  it('checks single moves', () => {
    expect(canReservationTransition('PENDING', 'PAID')).toBe(true);
    expect(canReservationTransition('PENDING', 'SUCCEEDED')).toBe(false);
    expect(canReservationTransition('PAID', 'SUCCEEDED')).toBe(true);
    expect(canReservationTransition('PAID', 'REFUNDING')).toBe(true);
    expect(canReservationTransition('PAID', 'EXPIRED')).toBe(false);
    expect(canReservationTransition('PAID', 'CANCELED')).toBe(false);
    expect(canReservationTransition('EXPIRED', 'REFUNDING')).toBe(true);
    expect(canReservationTransition('SUCCEEDED', 'PENDING')).toBe(false);
    expect(canReservationTransition('PENDING', 'REFUNDED')).toBe(false);
    expect(canReservationTransition('nope', 'PENDING')).toBe(false);
    expect(canReservationTransition(undefined, 'PENDING')).toBe(false);
  });
  it('lists the sources of a target', () => {
    expect(reservationStatusesInto('REFUNDING')).toEqual([
      'PENDING',
      'PAID',
      'EXPIRED',
      'CANCELED',
    ]);
    expect(reservationStatusesInto('PAID')).toEqual(['PENDING']);
    expect(reservationStatusesInto('SUCCEEDED')).toEqual(['PAID']);
    expect(reservationStatusesInto('PENDING')).toEqual([]);
    expect(reservationStatusesInto('REFUNDED')).toEqual(['REFUNDING']);
  });
});

describe('ledger entry types', () => {
  it('lists the twelve events', () => {
    expect(LEDGER_ENTRY_TYPES).toHaveLength(12);
    expect(LEDGER_ENTRY_TYPES).toContain('REFUND_RETRY_CREATED');
    expect(LEDGER_ENTRY_TYPES).toContain('BUSINESS_INVALID');
  });
});

describe('invalid-business enums (REV-235)', () => {
  it('lists the reasons', () => {
    expect(INVALID_BUSINESS_REASONS).toEqual(['unreachable', 'closed', 'redesigned', 'blocked']);
    expect(REFUND_REASONS).toContain('invalid_business');
    expect(REFUND_REASONS).toContain('verification_failed');
    expect(LOT_WITHDRAW_REASONS).toContain('invalid_business');
    expect(RESERVATION_STATUSES).toContain('PAID');
  });
});

describe('ReservationIdParamsSchema', () => {
  it('accepts an ObjectId only', () => {
    expect(ReservationIdParamsSchema.safeParse({ id: 'a'.repeat(24) }).success).toBe(true);
    expect(ReservationIdParamsSchema.safeParse({ id: 'abc' }).success).toBe(false);
  });
});

describe('LotIdParamsSchema', () => {
  it('accepts an ObjectId only', () => {
    expect(LotIdParamsSchema.safeParse({ id: 'b'.repeat(24) }).success).toBe(true);
    expect(LotIdParamsSchema.safeParse({ id: 'nope' }).success).toBe(false);
  });
});

describe('StripePaymentIntentEventSchema', () => {
  const ok = {
    id: 'pi_1',
    amount: 1200,
    currency: 'eur',
    metadata: { reservationId: 'a'.repeat(24) },
  };
  it('accepts a payment intent with its reservation id', () => {
    expect(StripePaymentIntentEventSchema.parse(ok).id).toBe('pi_1');
  });
  it.each([
    [{ metadata: {} }],
    [{ metadata: undefined }],
    [{ id: '' }],
    [{ amount: -1 }],
    [{ amount: 1.5 }],
  ])('rejects %j', (patch) => {
    expect(StripePaymentIntentEventSchema.safeParse({ ...ok, ...patch }).success).toBe(false);
  });
});

describe('StripeRefundEventSchema', () => {
  const ok = {
    id: 're_1',
    status: 'succeeded',
    payment_intent: 'pi_1',
    amount: 2000,
    currency: 'eur',
  };
  it('accepts a refund and an optional failure reason', () => {
    expect(StripeRefundEventSchema.parse(ok).payment_intent).toBe('pi_1');
    expect(
      StripeRefundEventSchema.parse({
        ...ok,
        status: 'failed',
        failure_reason: 'expired_or_canceled_card',
      }).failure_reason,
    ).toBe('expired_or_canceled_card');
  });
  it('keeps metadata.rightRefundId when present and accepts a missing or null metadata (REV-258)', () => {
    expect(
      StripeRefundEventSchema.parse({ ...ok, metadata: { rightRefundId: 'rr1', rightId: 'r1' } })
        .metadata?.['rightRefundId'],
    ).toBe('rr1');
    expect(StripeRefundEventSchema.parse(ok).metadata).toBeUndefined();
    expect(StripeRefundEventSchema.parse({ ...ok, metadata: null }).metadata).toBeNull();
  });
  it.each([[{ payment_intent: null }], [{ id: '' }], [{ status: undefined }], [{ amount: -1 }]])(
    'rejects %j',
    (patch) => {
      expect(StripeRefundEventSchema.safeParse({ ...ok, ...patch }).success).toBe(false);
    },
  );
});

describe('purchaseSettingsFromEnv', () => {
  it('defaults to 10 minutes and 10 rights', () => {
    expect(purchaseSettingsFromEnv({})).toEqual({ reservationMinutes: 10, maxPurchasedRights: 10 });
    expect(purchaseSettingsFromEnv({ LOT_RESERVATION_MINUTES: ' ' })).toEqual({
      reservationMinutes: 10,
      maxPurchasedRights: 10,
    });
  });
  it('reads both values within their bounds', () => {
    expect(
      purchaseSettingsFromEnv({
        LOT_RESERVATION_MINUTES: '2',
        MAX_PURCHASED_RIGHTS_PER_STUDIO: '1000',
      }),
    ).toEqual({
      reservationMinutes: 2,
      maxPurchasedRights: 1000,
    });
    expect(purchaseSettingsFromEnv({ LOT_RESERVATION_MINUTES: '60' }).reservationMinutes).toBe(60);
  });
  it.each([['1'], ['61'], ['2.5'], ['abc']])('rejects %s minutes', (value) => {
    expect(() => purchaseSettingsFromEnv({ LOT_RESERVATION_MINUTES: value })).toThrow();
  });
  it.each([['0'], ['1001']])('rejects %s rights', (value) => {
    expect(() => purchaseSettingsFromEnv({ MAX_PURCHASED_RIGHTS_PER_STUDIO: value })).toThrow();
  });
});
