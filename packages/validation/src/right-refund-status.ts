import { RIGHT_REFUND_STATUSES, type RightRefundStatus } from '@revamp/shared-types';

// The partial refund of a purchased right (REV-258). Its status table, like OWNER_REQUEST_TRANSITIONS: every write of
// `RightRefund.status` is an atomic `status: { $in: rightRefundStatusesInto(to) }` filter.

/**
 * - PENDING: written in the opt-out transaction; the worker has not called Stripe yet.
 * - CREATED: Stripe made the refund. FAILED is final; SUCCEEDED may only move to FAILED (a retry of a failed one is REV-241).
 * - PENDING to FAILED: Stripe refused before any refund existed, or the payment is unknown.
 */
export const RIGHT_REFUND_TRANSITIONS: Readonly<
  Record<RightRefundStatus, readonly RightRefundStatus[]>
> = {
  PENDING: ['CREATED', 'FAILED'],
  CREATED: ['SUCCEEDED', 'FAILED'],
  SUCCEEDED: ['FAILED'], // a refund can succeed and later fail (a bank returns it): never silently dropped
  FAILED: [],
};

export const isRightRefundStatus = (status: unknown): status is RightRefundStatus =>
  (RIGHT_REFUND_STATUSES as readonly unknown[]).includes(status);

/** True when a refund in `from` may move to `to` */
export function canRightRefundTransition(
  from: string | null | undefined,
  to: RightRefundStatus,
): boolean {
  return isRightRefundStatus(from) && RIGHT_REFUND_TRANSITIONS[from].includes(to);
}

/** The statuses a refund may move to `to` from, for an atomic `status: { $in: ... }` update filter */
export function rightRefundStatusesInto(to: RightRefundStatus): RightRefundStatus[] {
  return RIGHT_REFUND_STATUSES.filter((status) => canRightRefundTransition(status, to));
}
