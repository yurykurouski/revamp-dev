import mongoose, { Types, type ClientSession } from 'mongoose';
import type {
  LeadStatus,
  LotStatus,
  OperatorLocale,
  OwnerConsentPlacement,
  OwnerConsentTextVersion,
  OwnerRequestStatus,
} from '@revamp/shared-types';
import { hashAddress } from './address-hash.js';
import { Business } from './models/Business.model.js';
import { ContactRight } from './models/ContactRight.model.js';
import { Lead } from './models/Lead.model.js';
import { Lot } from './models/Lot.model.js';
import { OwnerRequest, type IOwnerRequestDocument } from './models/OwnerRequest.model.js';
import { SuppressedAddress } from './models/SuppressedAddress.model.js';
import { createLot, type LotPriceInput } from './lots.js';

/**
 * REV-257: what an owner's consent does. `placeOwnerConsent` is the one decision function (the plan's ruling 5); it runs
 * inside a caller's transaction from two places: `recordOwnerConsent` (the consent itself) and `applyPendingOwnerConsent`
 * (the hook of every purchase transaction that takes a lot out of RESERVED, `lot-purchase.ts`). Every status write is an
 * atomic filter on the one status it moves from; `@revamp/db` does not depend on `@revamp/validation`, so the tables'
 * status sets and the release slot arrive in `InboundPlacementSettings`, built by each app.
 */

export interface InboundPlacementSettings {
  /** First release slot for an inbound lot made at `now`, not before `notBefore` (the end of the business's cooldown) */
  releaseAt(now: Date, notBefore?: Date): Date;
  /** `INBOUND_GRANT_REOPENABLE`: the lead statuses the inbound grant may move to AUDITED */
  reopenLeadFrom: readonly LeadStatus[];
  /** `LOT_CLAIMABLE_BY_STUDIO` (DRAFT, OPEN): the platform-lot statuses an inbound consent replaces */
  supersedable: readonly LotStatus[];
}

interface PlaceOptions {
  session: ClientSession;
  now: Date;
  settings: InboundPlacementSettings;
}

const PENDING: OwnerConsentPlacement = 'PENDING_RESERVATION';

/**
 * Decides and writes what a CONSENTED request whose placement is still `PENDING_RESERVATION` does, in the order of the plan:
 * 1. not CONSENTED (withdrawn) or already placed: nothing, `null`;
 * 2. opted out (the business, or the confirmed address on the suppression list): BLOCKED_OPTED_OUT, no lot;
 * 3. a studio holds an active right: LINKED_TO_RIGHT (the right and that studio's lead get the consent), no lot;
 * 4. a live INBOUND lot exists: JOINED_INBOUND_LOT;
 * 5. a live platform lot is RESERVED: PENDING_RESERVATION (the hook places it when the reservation ends);
 * 6. a live platform DRAFT/OPEN lot is withdrawn (`superseded_by_inbound`), then 7;
 * 7. an INBOUND lot is created OPEN at the next slot, after the cooldown when there is one: LOT_CREATED.
 * Never throws for a known state. The business document is always written, so concurrent registry writers serialize.
 */
export async function placeOwnerConsent(
  requestId: Types.ObjectId | string,
  opts: PlaceOptions,
): Promise<OwnerConsentPlacement | null> {
  const { session, now, settings } = opts;
  const request = await OwnerRequest.findOne(
    { _id: requestId, status: 'CONSENTED', 'consent.placement': PENDING },
    null,
    { session },
  );
  const consent = request?.consent;
  if (!request || !consent) return null;

  // Reads the business and writes it (the same write every registry writer makes), so a concurrent grant, lot or opt-out conflicts
  const business = await Business.findOneAndUpdate(
    { _id: request.businessId },
    { $set: { updatedAt: now } },
    { new: true, session, timestamps: false },
  );
  if (!business) return null;

  let placement: OwnerConsentPlacement;
  const set: Record<string, unknown> = {};

  const suppressed = await SuppressedAddress.exists({ hash: hashAddress(consent.email) }).session(
    session,
  );
  const hold = business.contactHold;
  if (business.optedOutAt || suppressed) {
    placement = 'BLOCKED_OPTED_OUT';
  } else if (hold && hold.expiresAt.getTime() > now.getTime()) {
    placement = 'LINKED_TO_RIGHT';
    set['rightId'] = hold.rightId;
    // The first consent a studio holds a right under stays on its right and lead; a later request of the business only links
    const linked = await ContactRight.findOneAndUpdate(
      { _id: hold.rightId, ownerRequestId: { $exists: false } },
      { $set: { ownerRequestId: request._id } },
      { session },
    );
    if (linked) {
      await Lead.updateOne(
        { _id: linked.leadId },
        {
          $set: {
            ownerRequestId: request._id,
            ownerConsentedAt: consent.at,
            ownerConsentEmail: consent.email,
          },
        },
        { session },
      );
    }
  } else {
    const live = await Lot.findOne({ businessId: request.businessId, live: true }, null, {
      session,
    });
    if (live?.origin === 'INBOUND') {
      placement = 'JOINED_INBOUND_LOT';
      set['lotId'] = live._id;
    } else if (live?.status === 'RESERVED') {
      placement = PENDING;
    } else {
      if (live) {
        // One atomic filter on the lot's id and a status it may be replaced from; a concurrent change conflicts and retries
        const withdrawn = await Lot.updateOne(
          {
            _id: live._id,
            status: { $in: [...settings.supersedable] },
            origin: { $ne: 'INBOUND' },
          },
          {
            $set: {
              status: 'WITHDRAWN',
              withdrawnAt: now,
              withdrawReason: 'superseded_by_inbound',
            },
            $unset: { live: '', reservation: '' },
          },
          { session },
        );
        if (withdrawn.modifiedCount !== 1)
          throw new Error(
            `The live lot of business ${String(request.businessId)} changed during the placement`,
          );
      }
      const cooldownUntil =
        hold && hold.cooldownUntil.getTime() > now.getTime() ? hold.cooldownUntil : undefined;
      const lot = await createLot({
        businessId: request.businessId,
        auditId: request.auditId,
        price: consent.lotPrice as LotPriceInput,
        now,
        session,
        inbound: { ownerRequestId: request._id, releaseAt: settings.releaseAt(now, cooldownUntil) },
      });
      placement = 'LOT_CREATED';
      set['lotId'] = lot._id;
    }
  }

  if (placement !== PENDING) {
    set['consent.placement'] = placement;
    set['consent.placedAt'] = now;
    const written = await OwnerRequest.updateOne(
      { _id: request._id, status: 'CONSENTED', 'consent.placement': PENDING },
      { $set: set },
      { session },
    );
    // A request that was placed or withdrawn meanwhile conflicts earlier; if it did not, abort rather than leave a lot behind
    if (written.modifiedCount !== 1)
      throw new Error(`The consent of request ${String(request._id)} changed during the placement`);
  }
  return placement;
}

export interface RecordOwnerConsentInput {
  requestId: Types.ObjectId | string;
  /** `OWNER_CONSENTABLE` (`ownerRequestStatusesInto('CONSENTED')`) */
  into: readonly OwnerRequestStatus[];
  textVersion: OwnerConsentTextVersion;
  /** REV-176: the language the text was shown in; left out for the English-only v1 and v2 */
  language?: OperatorLocale;
  /** The exact text shown to the owner, rendered with the confirmed address */
  text: string;
  /** HMAC of the requester's IP; never the address */
  ipHash: string;
  /** Computed by the API from the request's own audit when the owner consents; both the lot made now and one made later use it */
  lotPrice: LotPriceInput;
  settings: InboundPlacementSettings;
  now?: Date;
}

export type RecordOwnerConsentResult =
  | { recorded: true; request: IOwnerRequestDocument }
  | { recorded: false; request: IOwnerRequestDocument | null };

/**
 * The consent transaction behind `POST /public/checks/:viewToken/consent`. One transaction: the request moves
 * CONFIRMED to CONSENTED with a compare-and-set that has one winner (a repeat or a loser writes nothing and reports
 * `recorded: false`); the business's opt-out is lifted and the confirmed address (that one only) leaves the suppression
 * list; then `placeOwnerConsent` decides the lot. No lot exists without this consent: `createLot` checks it in-session.
 */
export async function recordOwnerConsent(
  input: RecordOwnerConsentInput,
): Promise<RecordOwnerConsentResult> {
  const now = input.now ?? new Date();
  let recorded = false;

  await mongoose.connection.transaction(async (session) => {
    recorded = false;
    const current = await OwnerRequest.findOne({ _id: input.requestId }, null, { session });
    // The address is read from the stored confirmation in the session, never from the caller
    const email = current?.confirmation?.email;
    if (!current || !email) return;

    const won = await OwnerRequest.findOneAndUpdate(
      {
        _id: current._id,
        status: { $in: [...input.into] },
        expiresAt: { $gt: now },
        'confirmation.confirmedAt': { $exists: true },
        consent: { $exists: false },
      },
      {
        $set: {
          status: 'CONSENTED',
          consent: {
            at: now,
            textVersion: input.textVersion,
            ...(input.language ? { language: input.language } : {}),
            text: input.text,
            email,
            source: 'public_check',
            ipHash: input.ipHash,
            lotPrice: input.lotPrice,
            // Temporary: `placeOwnerConsent` overwrites it in this transaction
            placement: PENDING,
          },
        },
      },
      // The model validators run: an unknown text version, source or placement, or an IP hash that is not an HMAC, writes nothing
      { new: true, session, runValidators: true },
    );
    if (!won) return;
    recorded = true;

    // The consent is the newer, explicit act: it lifts the business's opt-out; the first opt-out's time is kept on the consent
    const before = await Business.findOneAndUpdate(
      { _id: won.businessId },
      { $set: { updatedAt: now }, $unset: { optedOutAt: '' } },
      { new: false, session, timestamps: false },
    );
    if (before?.optedOutAt) {
      await OwnerRequest.updateOne(
        { _id: won._id },
        { $set: { 'consent.liftedOptOutAt': before.optedOutAt } },
        { session },
      );
    }
    await SuppressedAddress.deleteOne({ hash: hashAddress(email) }, { session });

    await placeOwnerConsent(won._id, { session, now, settings: input.settings });
  });

  return {
    recorded,
    request: await OwnerRequest.findById(input.requestId),
  } as RecordOwnerConsentResult;
}

/**
 * The RESERVED-exit hook (plan ruling 6): places every consent of the business that waits as PENDING_RESERVATION, inside
 * the caller's purchase transaction. Called wherever a lot leaves RESERVED. A no-op without a pending consent. Returns
 * how many consents it placed.
 */
export async function applyPendingOwnerConsent(
  businessId: Types.ObjectId | string,
  opts: PlaceOptions,
): Promise<number> {
  // Write skew: a consent transaction that saw the lot RESERVED and this transaction that moved it out write different
  // documents, so neither conflicts and the consent would wait for a reservation that already ended. Every hook call writes
  // the business, which every consent placement writes too, so exactly one of the two retries and sees the other's result.
  await Business.updateOne(
    { _id: businessId },
    { $set: { updatedAt: opts.now } },
    { session: opts.session, timestamps: false },
  );
  const pending = await OwnerRequest.find(
    { businessId, status: 'CONSENTED', 'consent.placement': PENDING },
    { _id: 1 },
    { session: opts.session },
  ).sort({ 'consent.at': 1, _id: 1 });
  let placed = 0;
  for (const request of pending) {
    const placement = await placeOwnerConsent(request._id, opts);
    if (placement && placement !== PENDING) placed++;
  }
  return placed;
}
