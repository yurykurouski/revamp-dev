import mongoose, { Types, type ClientSession } from 'mongoose';
import { EMAIL_GUESSED_TAG, type RefundReason, type ReservationStatus } from '@revamp/shared-types';
import { appendLedgerEntry } from './ledger.js';
import { ContactRightRefusedError, grantContactRight, type ContactRightDurations } from './contact-rights.js';
import type { DeriveFromAudit } from './add-lead-to-business.js';
import { Audit } from './models/Audit.model.js';
import { Business } from './models/Business.model.js';
import type { IContactRightDocument } from './models/ContactRight.model.js';
import { ContactRight } from './models/ContactRight.model.js';
import { Lead, type ILeadDocument } from './models/Lead.model.js';
import { Lot, type ILotDocument } from './models/Lot.model.js';
import { LotReservation, type ILotReservationDocument } from './models/LotReservation.model.js';
import { Organization } from './models/Organization.model.js';

// REV-234: buying a lot. Every move is a compare-and-set on the reservation and the lot, so a retried webhook, a
// repeated job and two simultaneous buyers cannot grant a right twice or sell a lot twice. `@revamp/db` reads no
// environment and does not depend on `@revamp/validation`: the caller passes the limits and the lead derivation.

export type LotPurchaseErrorCode = 'LOT_NOT_AVAILABLE' | 'RIGHTS_LIMIT_REACHED';

export class LotPurchaseError extends Error {
  constructor(
    readonly code: LotPurchaseErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'LotPurchaseError';
  }
}

const tid = (value: Types.ObjectId | string): Types.ObjectId => new Types.ObjectId(String(value));

export interface ReserveLotInput {
  lotId: Types.ObjectId | string;
  tenantId: Types.ObjectId | string;
  userId: Types.ObjectId | string;
  now?: Date;
  /** How long the reservation holds the lot */
  minutes: number;
  /** The most purchased rights (active) plus pending reservations the studio may have at once */
  maxPurchasedRights: number;
}

/**
 * Reserves an OPEN, released lot for a studio in one transaction. Missing, not yet released, reserved, sold, withdrawn and
 * held-business lots all answer `LOT_NOT_AVAILABLE`; the studio's limit is `RIGHTS_LIMIT_REACHED`. Of two simultaneous
 * reservations of one lot exactly one wins: the lot's compare-and-set (`status: 'OPEN'`) and the unique PENDING index.
 */
export async function reserveLot(input: ReserveLotInput): Promise<{ reservation: ILotReservationDocument; lot: ILotDocument }> {
  const now = input.now ?? new Date();
  const tenantId = tid(input.tenantId);
  try {
    let result: { reservation: ILotReservationDocument; lot: ILotDocument } | undefined;
    await mongoose.connection.transaction(async (session) => {
      result = undefined;
      // A write on the studio serializes its own reservations: the limit check below cannot be passed by two at once
      await Organization.updateOne({ _id: tenantId }, { $set: { updatedAt: now } }, { session, timestamps: false });
      const [rights, pending] = await Promise.all([
        ContactRight.countDocuments({ tenantId, source: 'PURCHASE', expiresAt: { $gt: now }, endedAt: { $exists: false } }, { session }),
        LotReservation.countDocuments({ tenantId, status: 'PENDING' }, { session }),
      ]);
      if (rights + pending >= input.maxPurchasedRights) throw new LotPurchaseError('RIGHTS_LIMIT_REACHED', 'The studio has reached its limit of purchased rights');

      const candidate = await Lot.findOne({ _id: input.lotId, status: 'OPEN', releaseAt: { $lte: now } }, null, { session });
      if (!candidate) throw new LotPurchaseError('LOT_NOT_AVAILABLE', 'The lot cannot be reserved');
      // Same rule as `createLot`; a WRITE on the business, so a concurrent Add lead (which claims it) conflicts with this
      const eligible = await Business.findOneAndUpdate(
        {
          _id: candidate.businessId,
          optedOutAt: { $exists: false },
          $or: [{ contactHold: { $exists: false } }, { contactHold: null }, { 'contactHold.cooldownUntil': { $lte: now } }],
        },
        { $set: { updatedAt: now } },
        { session, new: true, timestamps: false },
      );
      if (!eligible) throw new LotPurchaseError('LOT_NOT_AVAILABLE', 'The business cannot be bought');

      const reservationId = new Types.ObjectId();
      const expiresAt = new Date(now.getTime() + input.minutes * 60_000);
      const lot = await Lot.findOneAndUpdate(
        { _id: candidate._id, status: 'OPEN', releaseAt: { $lte: now } },
        { $set: { status: 'RESERVED', reservation: { id: reservationId, tenantId, expiresAt } } },
        { session, new: true },
      );
      if (!lot) throw new LotPurchaseError('LOT_NOT_AVAILABLE', 'The lot cannot be reserved');
      const [reservation] = await LotReservation.create(
        [
          {
            _id: reservationId,
            tenantId,
            lotId: lot._id,
            businessId: lot.businessId,
            auditId: lot.auditId,
            userId: tid(input.userId),
            amountCents: lot.priceCents,
            currency: lot.currency,
            status: 'PENDING',
            expiresAt,
          },
        ],
        { session },
      );
      result = { reservation: reservation!, lot };
    });
    return result!;
  } catch (error) {
    // The unique PENDING index: another reservation of the lot got there first
    if ((error as { code?: unknown } | null)?.code === 11000) throw new LotPurchaseError('LOT_NOT_AVAILABLE', 'The lot cannot be reserved');
    throw error;
  }
}

/** Sets the PaymentIntent id once; false when the reservation already has one or is not found */
export async function attachPaymentIntent(reservationId: Types.ObjectId | string, paymentIntentId: string): Promise<boolean> {
  const res = await LotReservation.updateOne({ _id: reservationId, paymentIntentId: { $exists: false } }, { $set: { paymentIntentId } });
  return res.modifiedCount > 0;
}

export interface EndReservationResult {
  /** This call moved the reservation PENDING to the end status and reopened the lot */
  ended: boolean;
  paymentIntentId?: string;
  /** The reservation's status after the call (absent when it does not exist) */
  status?: ReservationStatus;
  expiresAt?: Date;
}

async function endReservation(
  filter: Record<string, unknown>,
  to: 'EXPIRED' | 'CANCELED',
): Promise<EndReservationResult> {
  let result: EndReservationResult = { ended: false };
  await mongoose.connection.transaction(async (session) => {
    result = { ended: false };
    const reservation = await LotReservation.findOneAndUpdate(
      { ...filter, status: 'PENDING' },
      { $set: { status: to } },
      { session, new: true },
    );
    if (reservation) {
      // Compare-and-set on the reservation id: a lot already re-reserved by another studio is not touched
      await Lot.updateOne(
        { _id: reservation.lotId, status: 'RESERVED', 'reservation.id': reservation._id },
        { $set: { status: 'OPEN' }, $unset: { reservation: '' } },
        { session },
      );
      result = { ended: true, paymentIntentId: reservation.paymentIntentId, status: to, expiresAt: reservation.expiresAt };
      return;
    }
    const current = await LotReservation.findOne({ _id: filter['_id'], ...(filter['tenantId'] ? { tenantId: filter['tenantId'] } : {}) }, null, { session });
    if (current) result = { ended: false, paymentIntentId: current.paymentIntentId, status: current.status, expiresAt: current.expiresAt };
  });
  return result;
}

/** Expires an unpaid reservation that is due (`expiresAt <= now`) and reopens its lot; a no-op for anything else */
export function expireLotReservation(reservationId: Types.ObjectId | string, now: Date = new Date()): Promise<EndReservationResult> {
  return endReservation({ _id: tid(reservationId), expiresAt: { $lte: now } }, 'EXPIRED');
}

/** The studio cancels its own PENDING reservation at any time before it expires; the lot reopens */
export function cancelLotReservation(reservationId: Types.ObjectId | string, tenantId: Types.ObjectId | string): Promise<EndReservationResult> {
  return endReservation({ _id: tid(reservationId), tenantId: tid(tenantId) }, 'CANCELED');
}

export interface CompleteLotPurchaseInput {
  paymentIntentId: string;
  /** Stripe's event id, kept on the ledger entry */
  eventId?: string;
  amountCents: number;
  currency: string;
  durations: ContactRightDurations;
  /** `leadFieldsFromAudit` of `@revamp/validation` */
  deriveFromAudit: DeriveFromAudit;
  now?: Date;
}

export type CompleteLotPurchaseResult =
  | { outcome: 'granted'; reservation: ILotReservationDocument; lead: ILeadDocument; right: IContactRightDocument }
  | { outcome: 'already_done' }
  /** The money was taken but no right can be granted: the caller refunds, then calls `markRefunded` */
  | { outcome: 'refund'; reservation: ILotReservationDocument; reason: RefundReason };

/** The grant was refused inside the transaction: everything it wrote rolls back */
class GrantRefused extends Error {
  constructor(readonly reason: 'opted_out' | 'held' | 'cooldown') {
    super(`grant refused: ${reason}`);
  }
}

async function toRefunding(
  reservation: ILotReservationDocument,
  from: ReservationStatus[],
  reason: RefundReason,
  session: ClientSession,
): Promise<ILotReservationDocument | null> {
  return LotReservation.findOneAndUpdate(
    { _id: reservation._id, status: { $in: from } },
    { $set: { status: 'REFUNDING', refundReason: reason } },
    { session, new: true },
  );
}

async function ledgerSucceeded(reservation: ILotReservationDocument, input: CompleteLotPurchaseInput, session: ClientSession): Promise<void> {
  const written = await appendLedgerEntry(
    {
      tenantId: reservation.tenantId,
      reservationId: reservation._id,
      lotId: reservation.lotId,
      type: 'PAYMENT_SUCCEEDED',
      amountCents: input.amountCents,
      currency: input.currency,
      paymentIntentId: input.paymentIntentId,
      ...(input.eventId ? { stripeEventId: input.eventId } : {}),
    },
    session,
  );
  if (written.duplicate) throw new Error('unreachable: a duplicate ledger entry inside a transaction throws');
}

/**
 * The verified payment: grants the right and creates the lead exactly once. One transaction, guarded by compare-and-set on
 * the reservation (PENDING to SUCCEEDED) and the lot (RESERVED with this reservation to SOLD): a repeated or concurrent
 * call finds the reservation done and writes nothing (`already_done`), whatever Stripe event id it carries.
 * A payment with no grant possible (reservation expired or canceled, lot withdrawn, amount mismatch, business opted out,
 * right refused) leaves the reservation REFUNDING and returns `refund`; a REFUNDING reservation answers `refund` again, so
 * a refund that failed is retried by the next delivery (Stripe's idempotency key makes that safe).
 */
export async function completeLotPurchase(input: CompleteLotPurchaseInput): Promise<CompleteLotPurchaseResult> {
  const now = input.now ?? new Date();
  let result: CompleteLotPurchaseResult | undefined;
  try {
    await mongoose.connection.transaction(async (session) => {
      result = undefined;
      const found = await LotReservation.findOne({ paymentIntentId: input.paymentIntentId }, null, { session });
      if (!found) throw new Error(`No reservation has the payment ${input.paymentIntentId}`);
      if (found.status === 'SUCCEEDED' || found.status === 'REFUNDED') {
        result = { outcome: 'already_done' };
        return;
      }
      if (found.status === 'REFUNDING') {
        result = { outcome: 'refund', reservation: found, reason: found.refundReason ?? 'lot_unavailable' };
        return;
      }

      // Money was taken in every case below: the charge is one ledger entry whatever happens next
      if (found.status === 'EXPIRED' || found.status === 'CANCELED') {
        const reason: RefundReason = found.status === 'EXPIRED' ? 'expired' : 'canceled';
        const moved = await toRefunding(found, [found.status], reason, session);
        if (!moved) throw new Error('reservation changed during the purchase'); // a concurrent writer: the retry re-reads
        await ledgerSucceeded(found, input, session);
        result = { outcome: 'refund', reservation: moved, reason };
        return;
      }

      // PENDING
      const mismatch = found.amountCents !== input.amountCents || found.currency.toLowerCase() !== input.currency.toLowerCase();
      const lot = mismatch
        ? null
        : await Lot.findOneAndUpdate(
            { _id: found.lotId, status: 'RESERVED', 'reservation.id': found._id },
            { $set: { status: 'SOLD' }, $unset: { live: '', reservation: '' } },
            { session, new: true },
          );
      if (!lot) {
        const optedOut = await Business.exists({ _id: found.businessId, optedOutAt: { $exists: true } }).session(session);
        const reason: RefundReason = optedOut ? 'opted_out' : 'lot_unavailable';
        const moved = await toRefunding(found, ['PENDING'], reason, session);
        if (!moved) throw new Error('reservation changed during the purchase');
        if (mismatch) {
          // The lot is still RESERVED by this reservation: it reopens
          await Lot.updateOne(
            { _id: found.lotId, status: 'RESERVED', 'reservation.id': found._id },
            { $set: { status: 'OPEN' }, $unset: { reservation: '' } },
            { session },
          );
        }
        await ledgerSucceeded(found, input, session);
        result = { outcome: 'refund', reservation: moved, reason };
        return;
      }

      const business = await Business.findById(found.businessId, null, { session });
      if (!business) throw new Error(`Business ${String(found.businessId)} not found`);
      let lead: ILeadDocument | null = await Lead.findOne({ tenantId: found.tenantId, businessId: found.businessId }, null, { session });
      if (!lead) {
        const audit = await Audit.findById(found.auditId, null, { session });
        if (!audit) throw new Error(`Audit ${String(found.auditId)} not found`);
        const { set, clearsEmailGuess } = input.deriveFromAudit(audit, { tags: ['purchased'] });
        const tags = ['purchased'].filter((tag) => !(clearsEmailGuess && tag === EMAIL_GUESSED_TAG));
        const [created] = await Lead.create(
          [
            {
              tenantId: found.tenantId,
              businessId: business._id,
              businessName: business.businessName,
              originalUrl: business.originalUrl,
              domain: business.domain,
              niche: business.niche,
              ...(business.city ? { city: business.city } : {}),
              ...set,
              tags,
              source: 'manual',
              status: 'AUDITED',
            },
          ],
          { session },
        );
        lead = created!;
      }
      const granted = await grantContactRight({
        tenantId: found.tenantId,
        businessId: found.businessId,
        leadId: lead!._id,
        contactEmail: lead!.contactEmail,
        source: 'PURCHASE',
        durations: input.durations,
        now,
        session,
      });
      if (!granted.granted) throw new GrantRefused(granted.reason);

      const done = await LotReservation.findOneAndUpdate(
        { _id: found._id, status: 'PENDING' },
        { $set: { status: 'SUCCEEDED', leadId: lead!._id, rightId: granted.right._id } },
        { session, new: true },
      );
      if (!done) throw new Error('reservation changed during the purchase');
      await ledgerSucceeded(found, input, session);
      result = { outcome: 'granted', reservation: done, lead: lead!, right: granted.right };
    });
  } catch (error) {
    if (!(error instanceof GrantRefused) && !(error instanceof ContactRightRefusedError)) throw error;
    // Lot SOLD, the lead and the hold rolled back. Second transaction: refund the buyer, take the lot off sale
    const reason: RefundReason = error.reason === 'opted_out' ? 'opted_out' : 'right_refused';
    await mongoose.connection.transaction(async (session) => {
      result = undefined;
      const found = await LotReservation.findOne({ paymentIntentId: input.paymentIntentId }, null, { session });
      if (!found) throw new Error(`No reservation has the payment ${input.paymentIntentId}`);
      const moved = await toRefunding(found, ['PENDING'], reason, session);
      if (!moved) {
        result = found.status === 'REFUNDING' ? { outcome: 'refund', reservation: found, reason: found.refundReason ?? reason } : { outcome: 'already_done' };
        return;
      }
      await Lot.updateOne(
        { _id: found.lotId, status: 'RESERVED', 'reservation.id': found._id },
        {
          $set: { status: 'WITHDRAWN', withdrawnAt: now, withdrawReason: reason === 'opted_out' ? 'opted_out' : 'claimed_by_studio' },
          $unset: { live: '', reservation: '' },
        },
        { session },
      );
      await ledgerSucceeded(found, input, session);
      result = { outcome: 'refund', reservation: moved, reason };
    });
  }
  return result!;
}

/** REFUNDING to REFUNDED once Stripe confirmed the refund, with its ledger entry; false when it was not REFUNDING */
export async function markRefunded(reservationId: Types.ObjectId | string, refundId: string): Promise<boolean> {
  let done = false;
  await mongoose.connection.transaction(async (session) => {
    done = false;
    const reservation = await LotReservation.findOneAndUpdate(
      { _id: reservationId, status: 'REFUNDING' },
      { $set: { status: 'REFUNDED' } },
      { session, new: true },
    );
    if (!reservation) return;
    await appendLedgerEntry(
      {
        tenantId: reservation.tenantId,
        reservationId: reservation._id,
        lotId: reservation.lotId,
        type: 'REFUND_SUCCEEDED',
        amountCents: reservation.amountCents,
        currency: reservation.currency,
        ...(reservation.paymentIntentId ? { paymentIntentId: reservation.paymentIntentId } : {}),
        refundId,
        ...(reservation.refundReason ? { reason: reservation.refundReason } : {}),
      },
      session,
    );
    done = true;
  });
  return done;
}
