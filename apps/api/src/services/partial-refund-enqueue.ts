import type { BusinessOptOutResult } from '@revamp/db';
import { addPartialRefundJob } from '../queues/lot-reservation.queue.js';
import { AUDIT_ENQUEUE_TIMEOUT_MS } from './audit-enqueue.js';
import { withTimeout } from './with-timeout.js';

// REV-258: after an opt-out transaction committed with a PENDING `RightRefund`, queue the worker job that calls Stripe.
// There is no enqueue-or-revert here: the opt-out must stand whatever happens to the queue. The workers' one-minute sweep
// queues every row left PENDING, so a failed enqueue is logged (ids only) and never thrown.

export async function queuePartialRefund(
  refund: BusinessOptOutResult['rightRefund'],
  deps: { enqueue?: typeof addPartialRefundJob } = {},
): Promise<void> {
  if (!refund) return;
  const enqueue = deps.enqueue ?? addPartialRefundJob;
  try {
    await withTimeout(
      Promise.resolve(enqueue({ tenantId: refund.tenantId, rightRefundId: refund.id })),
      AUDIT_ENQUEUE_TIMEOUT_MS,
      'Lot reservation queue',
    );
  } catch (error) {
    console.error(
      `[Payments] Could not queue the partial refund ${refund.id}; the sweep will:`,
      error instanceof Error ? error.message : error,
    );
  }
}
