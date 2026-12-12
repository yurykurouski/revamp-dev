import type {
  IReservationView,
  IReserveLotResponse,
  InvalidBusinessReason,
  Serialized,
} from '@revamp/shared-types';

/**
 * The buy flow of a lot as a small pure state machine (REV-238). `BuyLotDialog` drives it; nothing here touches the
 * network, the clock or Stripe, so every transition is unit-tested.
 *
 * reserving -> paying -> confirming -> checking -> done | refunded, with expired (the countdown reached zero while
 * paying) and failed (the reservation was refused) as the other ends. A declined card goes confirming -> paying again.
 */
export type PurchaseStep =
  'reserving' | 'paying' | 'confirming' | 'checking' | 'done' | 'refunded' | 'expired' | 'failed';

/** How long the dialog polls the reservation after a payment before it says it is still checking */
export const CHECK_TIMEOUT_MS = 3 * 60_000;
/** The reservation is read every this many ms while checking */
export const CHECK_POLL_MS = 2000;

/** Why a payment was refunded, as a key under `market.buy.refunds` */
export type RefundTextKey = InvalidBusinessReason | 'verification_failed' | 'generic';

export interface PurchaseState {
  step: PurchaseStep;
  reservationId?: string;
  /** ISO time the reservation ends */
  expiresAt?: string;
  amountCents?: number;
  currency?: string;
  /** The reason Stripe gave for a payment that did not go through; the reservation stays pending */
  payError?: string;
  /** `failed`: the error of the refused reservation */
  error?: unknown;
  /** `checking`: when the payment was accepted (ms), the start of the 3-minute wait */
  checkingSince?: number;
  /** `checking`: the payment is recorded and the site check is running */
  paid?: boolean;
  /** `checking`: the wait ran out; the check goes on without the dialog */
  timedOut?: boolean;
  leadId?: string;
  mvpQueued?: boolean;
  refundText?: RefundTextKey;
}

export type PurchaseEvent =
  | { type: 'reserved'; reservation: IReserveLotResponse }
  | { type: 'reserveFailed'; error: unknown }
  | { type: 'tick'; now: number }
  | { type: 'payStarted' }
  | { type: 'payFailed'; message: string }
  | { type: 'paid'; now: number }
  | { type: 'reservation'; view: Serialized<IReservationView> };

export const initialPurchase: PurchaseState = { step: 'reserving' };

export const isFinalStep = (step: PurchaseStep): boolean =>
  step === 'done' || step === 'refunded' || step === 'expired' || step === 'failed';

/** The reason text for a refund: the re-check's reason first, then a failed verification, else a generic text */
export function refundTextKey(
  view: Pick<Serialized<IReservationView>, 'invalidReason' | 'refundReason'>,
): RefundTextKey {
  if (view.invalidReason) return view.invalidReason;
  if (view.refundReason === 'verification_failed') return 'verification_failed';
  return 'generic';
}

export type ReservationOutcome =
  | { step: 'done'; leadId: string; mvpQueued: boolean | undefined }
  | { step: 'checking'; paid: boolean }
  | { step: 'refunded'; refundText: RefundTextKey };

/**
 * What an answer of `GET /reservations/:id` means after the payment was accepted. SUCCEEDED is done only with its
 * lead (never made up); EXPIRED and CANCELED after a payment mean the API refunds it (a late payment).
 */
export function reservationOutcome(view: Serialized<IReservationView>): ReservationOutcome {
  switch (view.status) {
    case 'SUCCEEDED':
      return view.leadId
        ? { step: 'done', leadId: view.leadId, mvpQueued: view.mvpQueued }
        : { step: 'checking', paid: true };
    case 'PAID':
      return { step: 'checking', paid: true };
    case 'REFUNDING':
    case 'REFUNDED':
    case 'EXPIRED':
    case 'CANCELED':
      return { step: 'refunded', refundText: refundTextKey(view) };
    case 'PENDING':
    default:
      return { step: 'checking', paid: false };
  }
}

export function purchaseReducer(state: PurchaseState, event: PurchaseEvent): PurchaseState {
  if (isFinalStep(state.step)) return state;
  switch (event.type) {
    case 'reserved':
      if (state.step !== 'reserving') return state;
      return {
        step: 'paying',
        reservationId: event.reservation.reservationId,
        expiresAt: event.reservation.expiresAt,
        amountCents: event.reservation.amountCents,
        currency: event.reservation.currency,
      };
    case 'reserveFailed':
      return state.step === 'reserving' ? { step: 'failed', error: event.error } : state;
    case 'tick':
      if (state.step === 'paying' && state.expiresAt && event.now >= Date.parse(state.expiresAt))
        return { ...state, step: 'expired' };
      if (
        state.step === 'checking' &&
        !state.timedOut &&
        state.checkingSince !== undefined &&
        event.now - state.checkingSince >= CHECK_TIMEOUT_MS
      ) {
        return { ...state, timedOut: true };
      }
      return state;
    case 'payStarted':
      return state.step === 'paying'
        ? { ...state, step: 'confirming', payError: undefined }
        : state;
    case 'payFailed':
      return state.step === 'confirming'
        ? { ...state, step: 'paying', payError: event.message }
        : state;
    case 'paid':
      return state.step === 'confirming' || state.step === 'paying'
        ? { ...state, step: 'checking', payError: undefined, checkingSince: event.now, paid: false }
        : state;
    case 'reservation': {
      if (state.step !== 'checking') return state;
      const outcome = reservationOutcome(event.view);
      return outcome.step === 'checking'
        ? { ...state, paid: outcome.paid }
        : { ...state, ...outcome };
    }
  }
}

/** Whether the Pay button works: the form is shown and the reservation has not ended at `now` */
export function canPay(state: PurchaseState, now: number): boolean {
  return state.step === 'paying' && !!state.expiresAt && now < Date.parse(state.expiresAt);
}

/** Whole seconds left to pay, rounded up so the last second still shows 0:01; zero outside `paying` and `confirming` */
export function secondsLeft(state: PurchaseState, now: number): number {
  if ((state.step !== 'paying' && state.step !== 'confirming') || !state.expiresAt) return 0;
  return Math.max(0, Math.ceil((Date.parse(state.expiresAt) - now) / 1000));
}

/** The reservation is polled only while the dialog waits for the check and has not given up */
export const shouldPoll = (state: PurchaseState): boolean =>
  state.step === 'checking' && !state.timedOut;
