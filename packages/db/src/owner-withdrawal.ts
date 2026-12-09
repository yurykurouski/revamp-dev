import mongoose from 'mongoose';
import type { LeadStatus, LotStatus, OwnerRequestStatus } from '@revamp/shared-types';
import { Business } from './models/Business.model.js';
import { OwnerRequest, type IOwnerRequestDocument } from './models/OwnerRequest.model.js';
import { optOutInSession, type BusinessOptOutResult } from './opt-out.js';
import { hashOwnerToken } from './owner-requests.js';

// REV-258: the owner takes the consent back. One transaction: the request moves CONSENTED to WITHDRAWN and the existing
// opt-out runs for every studio. `@revamp/db` does not depend on `@revamp/validation`, so the caller passes the status
// sets of the tables (`OWNER_WITHDRAWABLE`, `leadStatusesInto('UNSUBSCRIBED')`, `LOT_LIVE_STATUSES`).

/** The withdrawal link carries `withdrawToken`; the request page carries its view token */
export type OwnerRequestLookup = { withdrawToken: string } | { viewToken: string };

const filterOf = (find: OwnerRequestLookup) =>
  'withdrawToken' in find ? { 'confirmation.withdrawTokenHash': hashOwnerToken(find.withdrawToken) } : { viewTokenHash: hashOwnerToken(find.viewToken) };

/** The request behind a withdrawal token, whatever its status or age: consent never expires, so neither does withdrawal */
export async function findOwnerRequestByWithdrawToken(token: string): Promise<IOwnerRequestDocument | null> {
  return OwnerRequest.findOne(filterOf({ withdrawToken: token })).exec();
}

export interface WithdrawOwnerConsentInput {
  find: OwnerRequestLookup;
  /** `OWNER_WITHDRAWABLE` */
  into: readonly OwnerRequestStatus[];
  /** `leadStatusesInto('UNSUBSCRIBED')` */
  unsubscribableStatuses: readonly LeadStatus[];
  /** `LOT_LIVE_STATUSES` */
  withdrawLotStatuses: readonly LotStatus[];
  now?: Date;
}

export type WithdrawOwnerConsentResult =
  | { withdrawn: true; request: IOwnerRequestDocument; optOut: BusinessOptOutResult }
  | { withdrawn: false; request: IOwnerRequestDocument | null };

/**
 * Withdraws the consent in one transaction. A request that is not in a status of `into` (not yet consented, already
 * withdrawn, expired) writes nothing and is returned as it is. Otherwise the business document is written first (the
 * write-skew rule of REV-257: a withdrawal, an unsubscribe click, a consent and a grant always conflict, and the loser
 * retries and sees the winner's result), the request moves CONSENTED to WITHDRAWN with `consent.withdrawnAt`, and
 * `optOutInSession` runs with the confirmed address. Stripe is never called here: a purchased right that ended gets a
 * PENDING `RightRefund` and the caller queues its job after the commit (`result.optOut.rightRefund`).
 */
export async function withdrawOwnerConsent(input: WithdrawOwnerConsentInput): Promise<WithdrawOwnerConsentResult> {
  const now = input.now ?? new Date();
  let result: WithdrawOwnerConsentResult = { withdrawn: false, request: null };

  await mongoose.connection.transaction(async (session) => {
    // A retried transaction starts from zero again
    result = { withdrawn: false, request: null };
    const current = await OwnerRequest.findOne(filterOf(input.find), null, { session });
    if (!current) return;
    result = { withdrawn: false, request: current };
    const email = current.consent?.email;
    if (!email || !input.into.includes(current.status)) return;

    await Business.updateOne({ _id: current.businessId }, { $set: { updatedAt: now } }, { session, timestamps: false });
    const withdrawn = await OwnerRequest.findOneAndUpdate(
      { _id: current._id, status: { $in: [...input.into] }, consent: { $exists: true } },
      { $set: { status: 'WITHDRAWN', 'consent.withdrawnAt': now } },
      { new: true, session },
    );
    if (!withdrawn) return;
    const optOut = await optOutInSession(
      {
        businessId: withdrawn.businessId,
        recipientEmail: email,
        unsubscribableStatuses: input.unsubscribableStatuses,
        withdrawLotStatuses: input.withdrawLotStatuses,
        cause: 'owner_withdrawal',
      },
      session,
      now,
    );
    result = { withdrawn: true, request: withdrawn, optOut };
  });

  // A loser that saw the winner's result earlier answers with the stored request
  if (!result.withdrawn && result.request) {
    const fresh = await OwnerRequest.findById(result.request._id).exec();
    if (fresh) result = { withdrawn: false, request: fresh };
  }
  return result;
}
