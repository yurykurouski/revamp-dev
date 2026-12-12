import mongoose, { Types, type ClientSession } from 'mongoose';
import type { LeadStatus, LotStatus, RightRefundCause } from '@revamp/shared-types';
import { hashAddress } from './address-hash.js';
import { endContactRight } from './contact-rights.js';
import { Business } from './models/Business.model.js';
import { ContactRight } from './models/ContactRight.model.js';
import { EmailCampaign } from './models/EmailCampaign.model.js';
import { Lead } from './models/Lead.model.js';
import { Lot } from './models/Lot.model.js';
import { SuppressedAddress } from './models/SuppressedAddress.model.js';
import { writePendingRightRefund } from './right-refunds.js';

/**
 * REV-227: an opt-out blocks every studio. `recordBusinessOptOut` is the one place allowed to write other studios'
 * leads and campaigns for an opt-out, and it does so in one transaction. It is idempotent: a repeat (also after a first
 * call that was interrupted) completes what is missing and reports zeros for what is already done.
 *
 * `@revamp/db` does not depend on `@revamp/validation`, so the caller passes the statuses that may move into
 * `UNSUBSCRIBED` (`leadStatusesInto('UNSUBSCRIBED')`): the state machine stays the one source.
 */

/** Campaigns that were not sent yet; `SENDING`, `DELIVERED` and `BOUNCED` are history and stay as they are */
const OPEN_CAMPAIGN_STATUSES = ['DRAFT', 'NEEDS_APPROVAL', 'APPROVED', 'SCHEDULED'] as const;

export interface BusinessOptOutInput {
  /** Absent for a legacy lead: only the address is suppressed */
  businessId?: Types.ObjectId | string;
  recipientEmail?: string;
  unsubscribableStatuses: readonly LeadStatus[];
  /**
   * REV-232: lots of the business in these statuses are withdrawn in the same transaction (reason `opted_out`); the
   * caller passes `LOT_LIVE_STATUSES`. A withdrawn RESERVED lot's payment is refunded by the purchase flow (`completeLotPurchase`, REV-234).
   */
  withdrawLotStatuses?: readonly LotStatus[];
  /** REV-258: why, stored on a partial refund; default 'opt_out' */
  cause?: RightRefundCause;
  now?: Date;
}

export interface BusinessOptOutResult {
  newlyOptedOut: boolean;
  rightEnded: boolean;
  leadsUnsubscribed: number;
  campaignsClosed: number;
  addressSuppressed: boolean;
  /** REV-258: the PENDING partial refund this opt-out wrote; the caller queues its job after the commit */
  rightRefund?: { id: string; tenantId: string };
}

/**
 * The opt-out inside the caller's transaction (`session`). It resets nothing: the caller starts from a fresh result when
 * its transaction is retried. When the business is known, the first write is its document (`updatedAt`), so every
 * transaction that touches the business (an opt-out, a withdrawal, a consent, a grant) conflicts with the others and the
 * loser retries and sees the winner's result (REV-257, REV-258). It never calls Stripe: an ended purchased right gets a
 * PENDING `RightRefund` row, and the caller queues the job after the commit.
 */
export async function optOutInSession(
  input: BusinessOptOutInput,
  session: ClientSession,
  now: Date,
): Promise<BusinessOptOutResult> {
  const result: BusinessOptOutResult = {
    newlyOptedOut: false,
    rightEnded: false,
    leadsUnsubscribed: 0,
    campaignsClosed: 0,
    addressSuppressed: false,
  };
  const businessId = input.businessId ? new Types.ObjectId(String(input.businessId)) : undefined;

  if (businessId)
    await Business.updateOne(
      { _id: businessId },
      { $set: { updatedAt: now } },
      { session, timestamps: false },
    );

  if (input.recipientEmail?.trim()) {
    const added = await SuppressedAddress.updateOne(
      { hash: hashAddress(input.recipientEmail) },
      { $setOnInsert: { hash: hashAddress(input.recipientEmail) } },
      { upsert: true, session },
    );
    result.addressSuppressed = added.upsertedCount > 0;
  }

  if (!businessId) return result;

  // The first opt-out's time stays
  const flagged = await Business.updateOne(
    { _id: businessId, optedOutAt: { $exists: false } },
    { $set: { optedOutAt: now } },
    { session },
  );
  result.newlyOptedOut = flagged.modifiedCount > 0;

  const business = await Business.findById(businessId, { contactHold: 1 }, { session }).lean();
  const rightId = business?.contactHold?.rightId;
  if (rightId) {
    const active = await ContactRight.findOne(
      { _id: rightId, endedAt: { $exists: false }, expiresAt: { $gt: now } },
      null,
      { session },
    );
    if (active) {
      await endContactRight(rightId, { at: now, reason: 'opted_out' }, session);
      result.rightEnded = true;
      // `active` was read before the end: its clock is the one granted
      const refund = await writePendingRightRefund({
        right: active,
        endedAt: now,
        cause: input.cause ?? 'opt_out',
        session,
      });
      if (refund)
        result.rightRefund = { id: String(refund._id), tenantId: String(refund.tenantId) };
    }
  }

  if (input.withdrawLotStatuses && input.withdrawLotStatuses.length > 0) {
    await Lot.updateMany(
      { businessId, status: { $in: [...input.withdrawLotStatuses] } },
      {
        $set: { status: 'WITHDRAWN', withdrawnAt: now, withdrawReason: 'opted_out' },
        $unset: { live: '', reservation: '' },
      },
      { session },
    );
  }

  const leadIds = (await Lead.find({ businessId }, { _id: 1 }, { session }).lean()).map(
    (lead) => lead._id,
  );
  const leads = await Lead.updateMany(
    { businessId, status: { $in: [...input.unsubscribableStatuses] } },
    { $set: { status: 'UNSUBSCRIBED' }, $addToSet: { tags: 'unsubscribed' } },
    { session },
  );
  result.leadsUnsubscribed = leads.modifiedCount;

  if (leadIds.length > 0) {
    const campaigns = await EmailCampaign.updateMany(
      { leadId: { $in: leadIds }, status: { $in: [...OPEN_CAMPAIGN_STATUSES] } },
      { $set: { status: 'UNSUBSCRIBED', unsubscribedAt: now } },
      { session },
    );
    result.campaignsClosed = campaigns.modifiedCount;
  }
  return result;
}

export async function recordBusinessOptOut(
  input: BusinessOptOutInput,
): Promise<BusinessOptOutResult> {
  const now = input.now ?? new Date();
  let result!: BusinessOptOutResult;
  // A retried transaction starts from zero again: the core builds a fresh result each time
  await mongoose.connection.transaction(async (session) => {
    result = await optOutInSession(input, session, now);
  });
  return result;
}

/** Whether the address (any case, any business) is on the suppression list; false for a missing or empty address */
export async function isAddressSuppressed(
  email: string | undefined,
  session?: ClientSession,
): Promise<boolean> {
  if (!email?.trim()) return false;
  return Boolean(
    await SuppressedAddress.exists({ hash: hashAddress(email) }).session(session ?? null),
  );
}

export async function isBusinessOptedOut(
  businessId: Types.ObjectId | string | undefined,
): Promise<boolean> {
  if (!businessId) return false;
  return Boolean(await Business.exists({ _id: businessId, optedOutAt: { $exists: true } }));
}
