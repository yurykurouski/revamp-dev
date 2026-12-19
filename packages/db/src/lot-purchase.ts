import mongoose, { Types, type ClientSession } from 'mongoose';
import {
  EMAIL_GUESSED_TAG,
  PURCHASED_RIGHT_SOURCES,
  type InvalidBusinessReason,
  type LotOrigin,
  type RefundReason,
  type ReservationStatus,
} from '@revamp/shared-types';
import { appendLedgerEntry } from './ledger.js';
import {
  ContactRightRefusedError,
  grantContactRight,
  type ContactRightDurations,
} from './contact-rights.js';
import type { DeriveFromAudit } from './add-lead-to-business.js';
import { Audit } from './models/Audit.model.js';
import { Business } from './models/Business.model.js';
import type { IContactRightDocument } from './models/ContactRight.model.js';
import { ContactRight } from './models/ContactRight.model.js';
import { Lead, type ILeadDocument } from './models/Lead.model.js';
import { Lot, type ILotDocument } from './models/Lot.model.js';
import { LotReservation, type ILotReservationDocument } from './models/LotReservation.model.js';
import { Organization } from './models/Organization.model.js';
import { OwnerRequest } from './models/OwnerRequest.model.js';
import { applyPendingOwnerConsent, type InboundPlacementSettings } from './owner-consent.js';

// REV-234: buying a lot. Every move is a compare-and-set on the reservation and the lot, so a retried webhook, a
// repeated job and two simultaneous buyers cannot grant a right twice or sell a lot twice. `@revamp/db` reads no
// environment and does not depend on `@revamp/validation`: the caller passes the limits and the lead derivation.
//
// REV-257: a lot also leaves RESERVED when its reservation ends without a sale, and an owner's consent can be waiting for
// that (`PENDING_RESERVATION`). Every transaction below that ends a reservation therefore calls `applyPendingOwnerConsent`
// (a no-op without a pending consent) as its last write, with the caller's required `InboundPlacementSettings`, so a
// consent never waits for a reservation that is already over. The hook runs inside the same transaction: if it throws,
// the transaction aborts and the existing retries (expiry sweep, BullMQ, the studio's retry) run it again.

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
  /**
   * REV-242: the price to charge, called inside the transaction with the reservation's `now`; the default is the lot's
   * stored price. A result that is not a non-negative integer or is above the stored price throws a plain Error.
   */
  priceOf?: (
    lot: { priceCents: number; releaseAt?: Date; origin?: LotOrigin },
    now: Date,
  ) => number;
}

/**
 * Reserves an OPEN, released lot for a studio in one transaction. Missing, not yet released, reserved, sold, withdrawn and
 * held-business lots all answer `LOT_NOT_AVAILABLE`; the studio's limit is `RIGHTS_LIMIT_REACHED`. Of two simultaneous
 * reservations of one lot exactly one wins: the lot's compare-and-set (`status: 'OPEN'`) and the unique PENDING index.
 */
export async function reserveLot(
  input: ReserveLotInput,
): Promise<{ reservation: ILotReservationDocument; lot: ILotDocument }> {
  const now = input.now ?? new Date();
  const tenantId = tid(input.tenantId);
  try {
    let result: { reservation: ILotReservationDocument; lot: ILotDocument } | undefined;
    await mongoose.connection.transaction(async (session) => {
      result = undefined;
      // A write on the studio serializes its own reservations: the limit check below cannot be passed by two at once
      await Organization.updateOne(
        { _id: tenantId },
        { $set: { updatedAt: now } },
        { session, timestamps: false },
      );
      const [rights, pending] = await Promise.all([
        ContactRight.countDocuments(
          {
            tenantId,
            source: { $in: [...PURCHASED_RIGHT_SOURCES] },
            expiresAt: { $gt: now },
            endedAt: { $exists: false },
          },
          { session },
        ),
        LotReservation.countDocuments({ tenantId, status: 'PENDING' }, { session }),
      ]);
      if (rights + pending >= input.maxPurchasedRights)
        throw new LotPurchaseError(
          'RIGHTS_LIMIT_REACHED',
          'The studio has reached its limit of purchased rights',
        );

      const candidate = await Lot.findOne(
        { _id: input.lotId, status: 'OPEN', releaseAt: { $lte: now } },
        null,
        { session },
      );
      if (!candidate) throw new LotPurchaseError('LOT_NOT_AVAILABLE', 'The lot cannot be reserved');
      // Same rule as `createLot`; a WRITE on the business, so a concurrent Add lead (which claims it) conflicts with this
      const eligible = await Business.findOneAndUpdate(
        {
          _id: candidate.businessId,
          optedOutAt: { $exists: false },
          $or: [
            { contactHold: { $exists: false } },
            { contactHold: null },
            { 'contactHold.cooldownUntil': { $lte: now } },
          ],
        },
        { $set: { updatedAt: now } },
        { session, new: true, timestamps: false },
      );
      if (!eligible)
        throw new LotPurchaseError('LOT_NOT_AVAILABLE', 'The business cannot be bought');

      const reservationId = new Types.ObjectId();
      const expiresAt = new Date(now.getTime() + input.minutes * 60_000);
      const lot = await Lot.findOneAndUpdate(
        { _id: candidate._id, status: 'OPEN', releaseAt: { $lte: now } },
        { $set: { status: 'RESERVED', reservation: { id: reservationId, tenantId, expiresAt } } },
        { session, new: true },
      );
      if (!lot) throw new LotPurchaseError('LOT_NOT_AVAILABLE', 'The lot cannot be reserved');
      const amountCents = input.priceOf
        ? input.priceOf(
            { priceCents: lot.priceCents, releaseAt: lot.releaseAt, origin: lot.origin },
            now,
          )
        : lot.priceCents;
      if (!Number.isInteger(amountCents) || amountCents < 0 || amountCents > lot.priceCents) {
        throw new Error(
          `reserveLot: the price ${amountCents} is not an integer between 0 and the lot's stored price`,
        );
      }
      const [reservation] = await LotReservation.create(
        [
          {
            _id: reservationId,
            tenantId,
            lotId: lot._id,
            businessId: lot.businessId,
            auditId: lot.auditId,
            userId: tid(input.userId),
            amountCents,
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
    if ((error as { code?: unknown } | null)?.code === 11000)
      throw new LotPurchaseError('LOT_NOT_AVAILABLE', 'The lot cannot be reserved');
    throw error;
  }
}

/** Sets the PaymentIntent id once; false when the reservation already has one or is not found */
export async function attachPaymentIntent(
  reservationId: Types.ObjectId | string,
  paymentIntentId: string,
): Promise<boolean> {
  const res = await LotReservation.updateOne(
    { _id: reservationId, paymentIntentId: { $exists: false } },
    { $set: { paymentIntentId } },
  );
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
  inbound: InboundPlacementSettings,
  now: Date,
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
      // REV-257: whether or not this reservation still held the lot (an opt-out may have withdrawn it), a consent waiting
      // for the end of the reservation is placed now, in this transaction
      await applyPendingOwnerConsent(reservation.businessId, { session, now, settings: inbound });
      result = {
        ended: true,
        paymentIntentId: reservation.paymentIntentId,
        status: to,
        expiresAt: reservation.expiresAt,
      };
      return;
    }
    const current = await LotReservation.findOne(
      {
        _id: filter['_id'] as Types.ObjectId,
        ...(filter['tenantId'] ? { tenantId: filter['tenantId'] as Types.ObjectId } : {}),
      },
      null,
      { session },
    );
    if (current)
      result = {
        ended: false,
        paymentIntentId: current.paymentIntentId,
        status: current.status,
        expiresAt: current.expiresAt,
      };
  });
  return result;
}

/** Expires an unpaid reservation that is due (`expiresAt <= now`) and reopens its lot; a no-op for anything else */
export function expireLotReservation(
  reservationId: Types.ObjectId | string,
  opts: { now?: Date; inbound: InboundPlacementSettings },
): Promise<EndReservationResult> {
  const now = opts.now ?? new Date();
  return endReservation(
    { _id: tid(reservationId), expiresAt: { $lte: now } },
    'EXPIRED',
    opts.inbound,
    now,
  );
}

/** The studio cancels its own PENDING reservation at any time before it expires; the lot reopens */
export function cancelLotReservation(
  reservationId: Types.ObjectId | string,
  tenantId: Types.ObjectId | string,
  opts: { inbound: InboundPlacementSettings; now?: Date },
): Promise<EndReservationResult> {
  return endReservation(
    { _id: tid(reservationId), tenantId: tid(tenantId) },
    'CANCELED',
    opts.inbound,
    opts.now ?? new Date(),
  );
}

export interface MarkReservationPaidInput {
  paymentIntentId: string;
  /** Stripe's event id, kept on the ledger entry */
  eventId?: string;
  amountCents: number;
  currency: string;
  now?: Date;
  /** REV-257: placement of an owner's consent that waits for a reservation to end */
  inbound: InboundPlacementSettings;
}

export type MarkReservationPaidResult =
  /** This call moved the reservation PENDING to PAID: the caller queues the site check */
  | { outcome: 'paid'; reservation: ILotReservationDocument }
  /** PAID, SUCCEEDED, REFUNDING or REFUNDED already: nothing to do (a replayed event) */
  | { outcome: 'already' }
  /** The money was taken but the purchase cannot go on: the caller refunds, then calls `markRefunded` */
  | { outcome: 'refund'; reservation: ILotReservationDocument; reason: RefundReason };

async function ledgerSucceeded(
  reservation: ILotReservationDocument,
  input: MarkReservationPaidInput,
  session: ClientSession,
): Promise<void> {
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
  if (written.duplicate)
    throw new Error('unreachable: a duplicate ledger entry inside a transaction throws');
}

/**
 * The verified payment (REV-235): moves the reservation PENDING to PAID and writes `PAYMENT_SUCCEEDED`; a PAID reservation
 * holds its lot (RESERVED) until the site check ends, and nothing expires it; the right is granted later, by
 * `completeLotPurchase`, once the site check passed. One transaction guarded by compare-and-set on the reservation: a replayed
 * or concurrent call writes nothing (`already`), whatever Stripe event id it carries.
 * A payment with nothing to buy (reservation expired or canceled, lot withdrawn, amount mismatch, business opted out) leaves
 * the reservation REFUNDING and returns `refund`.
 */
export async function markReservationPaid(
  input: MarkReservationPaidInput,
): Promise<MarkReservationPaidResult> {
  const now = input.now ?? new Date();
  let result: MarkReservationPaidResult | undefined;
  await mongoose.connection.transaction(async (session) => {
    result = undefined;
    const found = await LotReservation.findOne({ paymentIntentId: input.paymentIntentId }, null, {
      session,
    });
    if (!found) throw new Error(`No reservation has the payment ${input.paymentIntentId}`);
    if (
      found.status === 'PAID' ||
      found.status === 'SUCCEEDED' ||
      found.status === 'REFUNDING' ||
      found.status === 'REFUNDED'
    ) {
      result = { outcome: 'already' };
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
    const mismatch =
      found.amountCents !== input.amountCents ||
      found.currency.toLowerCase() !== input.currency.toLowerCase();
    const lot = mismatch
      ? null
      : await Lot.findOneAndUpdate(
          { _id: found.lotId, status: 'RESERVED', 'reservation.id': found._id },
          // A write on the lot (no field changes), so a concurrent withdrawal conflicts with this transaction
          { $set: { updatedAt: now } },
          { session, new: true, timestamps: false },
        );
    if (!lot) {
      const optedOut = await Business.exists({
        _id: found.businessId,
        optedOutAt: { $exists: true },
      }).session(session);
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
      // REV-257: the lot is off this reservation (reopened on a mismatch, or withdrawn by an opt-out): resolve a waiting consent
      await applyPendingOwnerConsent(found.businessId, { session, now, settings: input.inbound });
      await ledgerSucceeded(found, input, session);
      result = { outcome: 'refund', reservation: moved, reason };
      return;
    }

    const paid = await LotReservation.findOneAndUpdate(
      { _id: found._id, status: 'PENDING' },
      { $set: { status: 'PAID', paidAt: now } },
      { session, new: true },
    );
    if (!paid) throw new Error('reservation changed during the purchase');
    await ledgerSucceeded(found, input, session);
    result = { outcome: 'paid', reservation: paid };
  });
  return result!;
}

export interface CompleteLotPurchaseInput {
  reservationId: Types.ObjectId | string;
  durations: ContactRightDurations;
  /** `leadFieldsFromAudit` of `@revamp/validation` */
  deriveFromAudit: DeriveFromAudit;
  now?: Date;
  /** REV-257: the inbound grant's lead reopening, the hook's placement */
  inbound: InboundPlacementSettings;
}

export type CompleteLotPurchaseResult =
  | {
      outcome: 'granted';
      reservation: ILotReservationDocument;
      lead: ILeadDocument;
      right: IContactRightDocument;
    }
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

/**
 * The grant after the site check passed (REV-235): grants the right and creates the lead exactly once. One transaction,
 * guarded by compare-and-set on the reservation (PAID to SUCCEEDED) and the lot (RESERVED with this reservation to SOLD): a
 * repeated or concurrent call finds the reservation done and writes nothing (`already_done`). A PENDING reservation is not
 * paid yet and throws. With no grant possible (lot withdrawn meanwhile, business opted out, right refused) the reservation
 * becomes REFUNDING and the result is `refund`; a REFUNDING reservation answers `refund` again, so a refund that failed is
 * retried (Stripe's idempotency key makes that safe).
 */
export async function completeLotPurchase(
  input: CompleteLotPurchaseInput,
): Promise<CompleteLotPurchaseResult> {
  const now = input.now ?? new Date();
  let result: CompleteLotPurchaseResult | undefined;
  try {
    await mongoose.connection.transaction(async (session) => {
      result = undefined;
      const found = await LotReservation.findById(input.reservationId, null, { session });
      if (!found) throw new Error(`Reservation ${String(input.reservationId)} not found`);
      if (found.status === 'SUCCEEDED' || found.status === 'REFUNDED') {
        result = { outcome: 'already_done' };
        return;
      }
      if (found.status === 'REFUNDING') {
        result = {
          outcome: 'refund',
          reservation: found,
          reason: found.refundReason ?? 'lot_unavailable',
        };
        return;
      }
      if (found.status !== 'PAID')
        throw new Error(`Reservation ${String(found._id)} is ${found.status}, not PAID`);

      const lot = await Lot.findOneAndUpdate(
        { _id: found.lotId, status: 'RESERVED', 'reservation.id': found._id },
        { $set: { status: 'SOLD' }, $unset: { live: '', reservation: '' } },
        { session, new: true },
      );
      if (!lot) {
        const optedOut = await Business.exists({
          _id: found.businessId,
          optedOutAt: { $exists: true },
        }).session(session);
        const reason: RefundReason = optedOut ? 'opted_out' : 'lot_unavailable';
        const moved = await toRefunding(found, ['PAID'], reason, session);
        if (!moved) throw new Error('reservation changed during the purchase');
        // REV-257: the lot was withdrawn under this reservation (an opt-out): a waiting consent is resolved
        await applyPendingOwnerConsent(found.businessId, { session, now, settings: input.inbound });
        result = { outcome: 'refund', reservation: moved, reason };
        return;
      }

      const business = await Business.findById(found.businessId, null, { session });
      if (!business) throw new Error(`Business ${String(found.businessId)} not found`);
      // REV-257: an inbound lot is sold only while the owner's consent stands; the buyer's lead and right carry the confirmed address
      const isInbound = lot.origin === 'INBOUND';
      const consentRequest = isInbound
        ? await OwnerRequest.findOne({ _id: lot.ownerRequestId, status: 'CONSENTED' }, null, {
            session,
          })
        : null;
      const consent = consentRequest?.consent;
      if (isInbound && (!consentRequest || !consent)) throw new GrantRefused('opted_out');
      const consentFields =
        consentRequest && consent
          ? {
              contactEmail: consent.email,
              ownerRequestId: consentRequest._id,
              ownerConsentedAt: consent.at,
              ownerConsentEmail: consent.email,
            }
          : undefined;
      let lead: ILeadDocument | null = await Lead.findOne(
        { tenantId: found.tenantId, businessId: found.businessId },
        null,
        { session },
      );
      if (!lead) {
        const audit = await Audit.findById(found.auditId, null, { session });
        if (!audit) throw new Error(`Audit ${String(found.auditId)} not found`);
        const { set, clearsEmailGuess } = input.deriveFromAudit(audit, {
          tags: ['purchased'],
          domain: business.domain,
        });
        const tags = ['purchased'].filter(
          (tag) => !(clearsEmailGuess && tag === EMAIL_GUESSED_TAG),
        );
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
              ...(consentFields ?? {}),
              tags,
              source: 'manual',
              status: 'AUDITED',
            },
          ],
          { session },
        );
        lead = created!;
      } else if (consentFields) {
        // The studio already has a lead for the business: it gets the confirmed address and the consent. An UNSUBSCRIBED lead
        // (an old opt-out the owner has since lifted) returns to AUDITED through the one new edge, with the statuses the caller allows
        lead = (await Lead.findOneAndUpdate(
          { _id: lead._id, tenantId: found.tenantId },
          { $set: consentFields, $pull: { tags: EMAIL_GUESSED_TAG } },
          { session, new: true },
        ))!;
        const reopened = await Lead.findOneAndUpdate(
          { _id: lead._id, status: { $in: [...input.inbound.reopenLeadFrom] } },
          {
            $set: { status: 'AUDITED' },
            $pull: { tags: 'unsubscribed' },
            $unset: { outreachError: '' },
          },
          { session, new: true },
        );
        if (reopened) lead = reopened;
      }
      const granted = await grantContactRight({
        tenantId: found.tenantId,
        businessId: found.businessId,
        leadId: lead!._id,
        contactEmail: lead!.contactEmail,
        source: isInbound ? 'INBOUND' : 'PURCHASE',
        durations: input.durations,
        now,
        session,
      });
      if (!granted.granted) throw new GrantRefused(granted.reason);
      if (consentRequest) {
        await ContactRight.updateOne(
          { _id: granted.right._id },
          { $set: { ownerRequestId: consentRequest._id } },
          { session },
        );
        // Every request that made or joined this lot learns the right it ended in
        await OwnerRequest.updateMany(
          { lotId: lot._id, status: 'CONSENTED' },
          { $set: { rightId: granted.right._id } },
          { session },
        );
        granted.right.ownerRequestId = consentRequest._id;
      }

      const done = await LotReservation.findOneAndUpdate(
        { _id: found._id, status: 'PAID' },
        { $set: { status: 'SUCCEEDED', leadId: lead!._id, rightId: granted.right._id } },
        { session, new: true },
      );
      if (!done) throw new Error('reservation changed during the purchase');
      // REV-257: a consent that waited on this reservation is linked to the buyer's new right
      await applyPendingOwnerConsent(found.businessId, { session, now, settings: input.inbound });
      result = { outcome: 'granted', reservation: done, lead: lead!, right: granted.right };
    });
  } catch (error) {
    if (!(error instanceof GrantRefused) && !(error instanceof ContactRightRefusedError))
      throw error;
    // Lot SOLD, the lead and the hold rolled back. Second transaction: refund the buyer, take the lot off sale
    const reason: RefundReason = error.reason === 'opted_out' ? 'opted_out' : 'right_refused';
    await mongoose.connection.transaction(async (session) => {
      result = undefined;
      const found = await LotReservation.findById(input.reservationId, null, { session });
      if (!found) throw new Error(`Reservation ${String(input.reservationId)} not found`);
      const moved = await toRefunding(found, ['PAID'], reason, session);
      if (!moved) {
        result =
          found.status === 'REFUNDING'
            ? { outcome: 'refund', reservation: found, reason: found.refundReason ?? reason }
            : { outcome: 'already_done' };
        return;
      }
      await Lot.updateOne(
        { _id: found.lotId, status: 'RESERVED', 'reservation.id': found._id },
        {
          $set: {
            status: 'WITHDRAWN',
            withdrawnAt: now,
            withdrawReason: reason === 'opted_out' ? 'opted_out' : 'claimed_by_studio',
          },
          $unset: { live: '', reservation: '' },
        },
        { session },
      );
      await applyPendingOwnerConsent(found.businessId, { session, now, settings: input.inbound });
      result = { outcome: 'refund', reservation: moved, reason };
    });
  }
  return result!;
}

export interface MarkReservationInvalidInput {
  reservationId: Types.ObjectId | string;
  /** Why the re-check judged the business invalid; absent when the check could not finish (`verification_failed`) */
  reason?: InvalidBusinessReason;
  now?: Date;
  /** REV-257: placement of an owner's consent that waits for this reservation to end */
  inbound: InboundPlacementSettings;
}

/**
 * The site check's verdict (REV-235): a PAID reservation becomes REFUNDING (`invalid_business`, or `verification_failed`
 * when `reason` is absent), its lot is WITHDRAWN (`invalid_business`; back to OPEN for `verification_failed`) and, with a reason, one `BUSINESS_INVALID` ledger entry is
 * written. One transaction guarded by the reservation's compare-and-set: `moved: false` when it was not PAID (a repeated
 * call, or the grant won). The caller refunds when `moved` is true or the reservation is REFUNDING.
 */
export async function markReservationInvalid(
  input: MarkReservationInvalidInput,
): Promise<{ moved: boolean; reservation?: ILotReservationDocument }> {
  const now = input.now ?? new Date();
  let out: { moved: boolean; reservation?: ILotReservationDocument } = { moved: false };
  await mongoose.connection.transaction(async (session) => {
    out = { moved: false };
    const refundReason: RefundReason = input.reason ? 'invalid_business' : 'verification_failed';
    const reservation = await LotReservation.findOneAndUpdate(
      { _id: input.reservationId, status: 'PAID' },
      {
        $set: {
          status: 'REFUNDING',
          refundReason,
          ...(input.reason ? { invalidReason: input.reason } : {}),
        },
      },
      { session, new: true },
    );
    if (!reservation) {
      const current = await LotReservation.findById(input.reservationId, null, { session });
      if (current) out = { moved: false, reservation: current };
      return;
    }
    // An invalid business takes its lot off sale for good; our own outage (`verification_failed`) puts it back on sale
    await Lot.updateOne(
      { _id: reservation.lotId, status: 'RESERVED', 'reservation.id': reservation._id },
      input.reason
        ? {
            $set: { status: 'WITHDRAWN', withdrawnAt: now, withdrawReason: 'invalid_business' },
            $unset: { live: '', reservation: '' },
          }
        : { $set: { status: 'OPEN' }, $unset: { reservation: '' } },
      { session },
    );
    await applyPendingOwnerConsent(reservation.businessId, {
      session,
      now,
      settings: input.inbound,
    });
    if (input.reason) {
      await appendLedgerEntry(
        {
          tenantId: reservation.tenantId,
          reservationId: reservation._id,
          lotId: reservation.lotId,
          type: 'BUSINESS_INVALID',
          amountCents: reservation.amountCents,
          currency: reservation.currency,
          ...(reservation.paymentIntentId ? { paymentIntentId: reservation.paymentIntentId } : {}),
          reason: input.reason,
        },
        session,
      );
    }
    out = { moved: true, reservation };
  });
  return out;
}

/** REFUNDING to REFUNDED once Stripe confirmed the refund, with its ledger entry; false when it was not REFUNDING */
export async function markRefunded(
  reservationId: Types.ObjectId | string,
  refundId: string,
): Promise<boolean> {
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
