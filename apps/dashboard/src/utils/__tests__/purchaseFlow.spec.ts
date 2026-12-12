import { describe, it, expect } from 'vitest';
import type { IReservationView, IReserveLotResponse, Serialized } from '@revamp/shared-types';
import { ApiError } from '../../api/client.js';
import {
  CHECK_TIMEOUT_MS,
  canPay,
  initialPurchase,
  isFinalStep,
  purchaseReducer,
  refundTextKey,
  reservationOutcome,
  secondsLeft,
  shouldPoll,
  type PurchaseState,
} from '../purchaseFlow.js';

const T0 = Date.parse('2026-12-01T09:00:00.000Z');
const reserved: IReserveLotResponse = {
  reservationId: 'r1',
  clientSecret: 'pi_secret',
  publishableKey: 'pk_test_x',
  expiresAt: new Date(T0 + 15 * 60_000).toISOString(),
  amountCents: 4900,
  currency: 'USD',
};
const view = (extra: Partial<Serialized<IReservationView>>): Serialized<IReservationView> => ({
  id: 'r1',
  lotId: 'l1',
  status: 'PENDING',
  expiresAt: reserved.expiresAt,
  amountCents: 4900,
  currency: 'USD',
  ...extra,
});

const paying = (): PurchaseState =>
  purchaseReducer(initialPurchase, { type: 'reserved', reservation: reserved });

describe('purchaseReducer (REV-238)', () => {
  it('starts reserving and moves to paying with the payment details', () => {
    expect(initialPurchase.step).toBe('reserving');
    const state = paying();
    expect(state).toMatchObject({
      step: 'paying',
      reservationId: 'r1',
      amountCents: 4900,
      currency: 'USD',
      expiresAt: reserved.expiresAt,
    });
    expect(state.payError).toBeUndefined();
  });

  it('fails with the error when the reservation is refused', () => {
    const error = new ApiError('gone', 409, 'LOT_NOT_AVAILABLE');
    const state = purchaseReducer(initialPurchase, { type: 'reserveFailed', error });
    expect(state.step).toBe('failed');
    expect(state.error).toBe(error);
  });

  it('expires exactly when the clock reaches expiresAt, not before', () => {
    const state = paying();
    const expiresMs = Date.parse(reserved.expiresAt);
    expect(purchaseReducer(state, { type: 'tick', now: expiresMs - 1 }).step).toBe('paying');
    expect(purchaseReducer(state, { type: 'tick', now: expiresMs }).step).toBe('expired');
    expect(purchaseReducer(state, { type: 'tick', now: expiresMs + 60_000 }).step).toBe('expired');
  });

  it('does not expire a payment that is already being confirmed or checked', () => {
    const late = Date.parse(reserved.expiresAt) + 1000;
    const confirming = purchaseReducer(paying(), { type: 'payStarted' });
    expect(purchaseReducer(confirming, { type: 'tick', now: late }).step).toBe('confirming');
    const checking = purchaseReducer(confirming, { type: 'paid', now: T0 });
    expect(purchaseReducer(checking, { type: 'tick', now: late }).step).toBe('checking');
  });

  it('keeps a declined card in paying with the message, and Pay works again', () => {
    const confirming = purchaseReducer(paying(), { type: 'payStarted' });
    expect(confirming.step).toBe('confirming');
    const declined = purchaseReducer(confirming, {
      type: 'payFailed',
      message: 'Your card was declined.',
    });
    expect(declined.step).toBe('paying');
    expect(declined.payError).toBe('Your card was declined.');
    expect(canPay(declined, T0)).toBe(true);
    // The next attempt clears the message
    expect(purchaseReducer(declined, { type: 'payStarted' }).payError).toBeUndefined();
  });

  it('a payment that finishes after the reservation ended is still checked, not dropped', () => {
    const confirming = purchaseReducer(paying(), { type: 'payStarted' });
    const checking = purchaseReducer(confirming, { type: 'paid', now: T0 + 5000 });
    expect(checking).toMatchObject({ step: 'checking', checkingSince: T0 + 5000 });
  });

  it('applies the reservation answers while checking', () => {
    const checking = purchaseReducer(purchaseReducer(paying(), { type: 'payStarted' }), {
      type: 'paid',
      now: T0,
    });
    expect(
      purchaseReducer(checking, { type: 'reservation', view: view({ status: 'PAID' }) }),
    ).toMatchObject({ step: 'checking', paid: true });
    expect(
      purchaseReducer(checking, {
        type: 'reservation',
        view: view({ status: 'SUCCEEDED', leadId: 'lead1', mvpQueued: true }),
      }),
    ).toMatchObject({ step: 'done', leadId: 'lead1', mvpQueued: true });
    expect(
      purchaseReducer(checking, {
        type: 'reservation',
        view: view({ status: 'REFUNDED', invalidReason: 'closed' }),
      }),
    ).toMatchObject({ step: 'refunded', refundText: 'closed' });
  });

  it('times out into a still-checking note without ending the check', () => {
    const checking = purchaseReducer(purchaseReducer(paying(), { type: 'payStarted' }), {
      type: 'paid',
      now: T0,
    });
    const timed = purchaseReducer(checking, { type: 'tick', now: T0 + CHECK_TIMEOUT_MS });
    expect(timed.step).toBe('checking');
    expect(timed.timedOut).toBe(true);
    expect(
      purchaseReducer(checking, { type: 'tick', now: T0 + CHECK_TIMEOUT_MS - 1 }).timedOut,
    ).toBeFalsy();
    expect(shouldPoll(timed)).toBe(false);
  });

  it('ignores every event after a final step', () => {
    const done = purchaseReducer(purchaseReducer(paying(), { type: 'paid', now: T0 }), {
      type: 'reservation',
      view: view({ status: 'SUCCEEDED', leadId: 'lead1' }),
    });
    expect(isFinalStep(done.step)).toBe(true);
    expect(purchaseReducer(done, { type: 'reservation', view: view({ status: 'REFUNDED' }) })).toBe(
      done,
    );
    expect(purchaseReducer(done, { type: 'tick', now: T0 + CHECK_TIMEOUT_MS * 2 })).toBe(done);
    const expired = purchaseReducer(paying(), {
      type: 'tick',
      now: Date.parse(reserved.expiresAt),
    });
    expect(purchaseReducer(expired, { type: 'payStarted' })).toBe(expired);
  });
});

describe('canPay and secondsLeft (REV-238)', () => {
  it('disables Pay after expiry even while the form is still shown', () => {
    const state = paying();
    const expiresMs = Date.parse(reserved.expiresAt);
    expect(canPay(state, expiresMs - 1)).toBe(true);
    expect(canPay(state, expiresMs)).toBe(false);
    expect(canPay(purchaseReducer(state, { type: 'payStarted' }), T0)).toBe(false);
    expect(canPay(initialPurchase, T0)).toBe(false);
  });

  it('counts whole seconds up, never below zero', () => {
    const state = paying();
    const expiresMs = Date.parse(reserved.expiresAt);
    expect(secondsLeft(state, T0)).toBe(900);
    expect(secondsLeft(state, expiresMs - 500)).toBe(1);
    expect(secondsLeft(state, expiresMs)).toBe(0);
    expect(secondsLeft(state, expiresMs + 5000)).toBe(0);
    expect(secondsLeft(initialPurchase, T0)).toBe(0);
  });
});

describe('reservationOutcome (REV-238)', () => {
  it('SUCCEEDED is done with the lead and whether the prototype was queued', () => {
    expect(
      reservationOutcome(view({ status: 'SUCCEEDED', leadId: 'lead1', mvpQueued: false })),
    ).toEqual({ step: 'done', leadId: 'lead1', mvpQueued: false });
  });

  it('SUCCEEDED without a lead is not done: the lead is never made up', () => {
    expect(reservationOutcome(view({ status: 'SUCCEEDED' }))).toEqual({
      step: 'checking',
      paid: true,
    });
  });

  it('PENDING and PAID keep checking, PAID with its own text', () => {
    expect(reservationOutcome(view({ status: 'PENDING' }))).toEqual({
      step: 'checking',
      paid: false,
    });
    expect(reservationOutcome(view({ status: 'PAID' }))).toEqual({ step: 'checking', paid: true });
  });

  it('REFUNDING, REFUNDED, EXPIRED and CANCELED after a payment are refunded', () => {
    for (const status of ['REFUNDING', 'REFUNDED', 'EXPIRED', 'CANCELED'] as const) {
      expect(reservationOutcome(view({ status })).step, status).toBe('refunded');
    }
  });
});

describe('refundTextKey (REV-238)', () => {
  it('prefers the re-check reason, then the failed verification, then a generic text', () => {
    expect(refundTextKey(view({ status: 'REFUNDED', invalidReason: 'unreachable' }))).toBe(
      'unreachable',
    );
    expect(refundTextKey(view({ status: 'REFUNDED', invalidReason: 'closed' }))).toBe('closed');
    expect(refundTextKey(view({ status: 'REFUNDED', invalidReason: 'redesigned' }))).toBe(
      'redesigned',
    );
    expect(refundTextKey(view({ status: 'REFUNDED', invalidReason: 'blocked' }))).toBe('blocked');
    expect(
      refundTextKey(
        view({ status: 'REFUNDED', refundReason: 'invalid_business', invalidReason: 'closed' }),
      ),
    ).toBe('closed');
    expect(refundTextKey(view({ status: 'REFUNDED', refundReason: 'verification_failed' }))).toBe(
      'verification_failed',
    );
    expect(refundTextKey(view({ status: 'REFUNDED', refundReason: 'lot_unavailable' }))).toBe(
      'generic',
    );
    expect(refundTextKey(view({ status: 'EXPIRED' }))).toBe('generic');
  });
});

describe('shouldPoll (REV-238)', () => {
  it('polls only while checking and not timed out', () => {
    expect(shouldPoll(initialPurchase)).toBe(false);
    expect(shouldPoll(paying())).toBe(false);
    const checking = purchaseReducer(purchaseReducer(paying(), { type: 'payStarted' }), {
      type: 'paid',
      now: T0,
    });
    expect(shouldPoll(checking)).toBe(true);
    expect(
      shouldPoll(
        purchaseReducer(checking, {
          type: 'reservation',
          view: view({ status: 'SUCCEEDED', leadId: 'l' }),
        }),
      ),
    ).toBe(false);
  });
});
