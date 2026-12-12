import { findOwnerRequestByWithdrawToken, withdrawOwnerConsent } from '@revamp/db';
import type { IOwnerWithdrawalView } from '@revamp/shared-types';
import { LOT_LIVE_STATUSES, OWNER_WITHDRAWABLE, leadStatusesInto } from '@revamp/validation';
import { AppError } from '../middlewares/errorHandler.js';
import type { IOwnerRequestDocument } from '../models/OwnerRequest.model.js';
import type { addPartialRefundJob } from '../queues/lot-reservation.queue.js';
import { queuePartialRefund } from './partial-refund-enqueue.js';

// REV-258: the owner takes the consent back with the link in the confirmation email (the withdrawal token); the view
// token cannot withdraw (REV-259). Lookup and withdrawal run the transaction in `@revamp/db` (`withdrawOwnerConsent`:
// CONSENTED to WITHDRAWN together with the opt-out for every studio). The answer never says whether a right ended, a refund was
// written or a lot was withdrawn: it is built from the request alone. Logs name ids only.

export interface OwnerWithdrawalDeps {
  /** Queues the partial refund job; the queue at runtime */
  enqueue?: typeof addPartialRefundJob;
}

const wrongState = (status: string) =>
  new AppError(409, 'OWNER_WITHDRAWAL_NOT_ALLOWED', 'This request has no consent to withdraw', {
    status,
  });

function withdrawalView(request: IOwnerRequestDocument): IOwnerWithdrawalView {
  if (request.status === 'WITHDRAWN' && request.consent) {
    return {
      state: 'WITHDRAWN',
      domain: request.domain,
      consentedAt: request.consent.at.toISOString(),
      ...(request.consent.withdrawnAt
        ? { withdrawnAt: request.consent.withdrawnAt.toISOString() }
        : {}),
    };
  }
  if (request.status === 'CONSENTED' && request.consent)
    return {
      state: 'CONSENTED',
      domain: request.domain,
      consentedAt: request.consent.at.toISOString(),
    };
  return { state: 'NOT_CONSENTED', domain: request.domain };
}

const invalidLink = () =>
  new AppError(400, 'OWNER_WITHDRAWAL_INVALID', 'This withdrawal link is not valid');

/** What the link's page shows: the domain and the state. One answer (400) for an unknown or replaced token */
export async function lookupOwnerWithdrawal(token: string): Promise<IOwnerWithdrawalView> {
  const request = await findOwnerRequestByWithdrawToken(token);
  if (!request) throw invalidLink();
  return withdrawalView(request);
}

/** Runs the withdrawal; a repeat on a WITHDRAWN request is the same answer and writes nothing */
async function withdraw(
  withdrawToken: string,
  deps: OwnerWithdrawalDeps,
): Promise<IOwnerRequestDocument> {
  const result = await withdrawOwnerConsent({
    withdrawToken,
    into: OWNER_WITHDRAWABLE,
    unsubscribableStatuses: leadStatusesInto('UNSUBSCRIBED'),
    withdrawLotStatuses: [...LOT_LIVE_STATUSES],
  });
  if (result.withdrawn) {
    // After the commit: the opt-out stands whatever happens to the queue; the workers' sweep is the backstop
    await queuePartialRefund(result.optOut.rightRefund, { enqueue: deps.enqueue });
    console.log(`[OwnerWithdrawal] request ${String(result.request._id)} withdrawn`);
    return result.request;
  }
  if (!result.request) throw invalidLink();
  if (result.request.status === 'WITHDRAWN') return result.request;
  throw wrongState(result.request.status);
}

/** `POST /public/withdrawals`: the link's token */
export async function withdrawByToken(
  token: string,
  deps: OwnerWithdrawalDeps = {},
): Promise<IOwnerWithdrawalView> {
  return withdrawalView(await withdraw(token, deps));
}
