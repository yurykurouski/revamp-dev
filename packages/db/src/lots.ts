import mongoose, { Types, type ClientSession } from 'mongoose';
import type {
  ILotPriceSignal,
  LotBandCode,
  LotOrigin,
  LotStatus,
  LotWithdrawReason,
  NicheType,
  SiteComplexityClass,
} from '@revamp/shared-types';
import { Audit, type IAuditDocument } from './models/Audit.model.js';
import { Business, type IBusinessDocument } from './models/Business.model.js';
import { Lot, type ILotDocument } from './models/Lot.model.js';
import { OwnerRequest } from './models/OwnerRequest.model.js';
import { upsertBusinessByDomain } from './add-lead-to-business.js';
import { retryOnDuplicateKey } from './retry-duplicate-key.js';

// REV-232: the platform audit of a business no studio owns yet, and the lots made from it.

/** A platform audit still QUEUED or PROCESSING after this long lost its job (or its worker): it is failed and re-queued */
export const PLATFORM_AUDIT_STALE_MS = 30 * 60 * 1000;
export const PLATFORM_AUDIT_STALE_MESSAGE =
  'The platform audit did not finish in time; a new one was queued';

export interface CreatePlatformAuditInput {
  /** Canonical domain (`normalizeDomain`) */
  domain: string;
  originalUrl: string;
  businessName: string;
  niche: NicheType;
  city: string;
  /** The clock for the stale check; defaults to now */
  now?: Date;
}

export type ReuseCompletedAudits = 'any' | 'owner-checks';

export interface CreatePlatformAuditResult {
  business: IBusinessDocument;
  audit: IAuditDocument;
  /** A new QUEUED audit was written: the caller must queue the job. False when an audit already exists. */
  queued: boolean;
}

/**
 * Finds or creates the business and its platform audit in one transaction: a COMPLETED audit of the business
 * (`reuseCompleted: 'any'`, the default: the audit is shared; with `'owner-checks'` (REV-254, the public owner check)
 * only one that an earlier OwnerRequest of the business used, so a studio's lead audit or an admin or scan audit is
 * never shown to an anonymous caller) or a QUEUED/PROCESSING platform audit is returned as it is; otherwise a QUEUED audit
 * without `leadId` is created. One still running after `PLATFORM_AUDIT_STALE_MS` is failed and replaced. A city is written only for a business that has none.
 */
export async function createPlatformAudit(
  input: CreatePlatformAuditInput,
  options: { reuseCompleted?: ReuseCompletedAudits } = {},
): Promise<CreatePlatformAuditResult> {
  const domain = input.domain.toLowerCase();
  return retryOnDuplicateKey(async () => {
    let result: CreatePlatformAuditResult | undefined;
    await mongoose.connection.transaction(async (session) => {
      const business = await upsertBusinessByDomain(
        {
          domain,
          originalUrl: input.originalUrl,
          businessName: input.businessName,
          niche: input.niche,
          city: input.city,
        },
        session,
      );
      if (!business.city) {
        await Business.updateOne(
          { _id: business._id, city: { $exists: false } },
          { $set: { city: input.city } },
          { session },
        );
        business.city = input.city;
      }

      const completedFilter: Record<string, unknown> = {
        businessId: business._id,
        status: 'COMPLETED',
      };
      if (options.reuseCompleted === 'owner-checks') {
        const used = await OwnerRequest.distinct(
          'auditId',
          { businessId: business._id },
          { session },
        );
        completedFilter['_id'] = { $in: used };
      }
      const completed = await Audit.findOne(completedFilter, null, { session }).sort({
        createdAt: -1,
      });
      if (completed) {
        result = { business, audit: completed, queued: false };
        return;
      }
      const running = await Audit.findOne(
        {
          businessId: business._id,
          leadId: { $exists: false },
          status: { $in: ['QUEUED', 'PROCESSING'] },
        },
        null,
        { session },
      ).sort({ createdAt: -1 });
      if (running) {
        const staleBefore = (input.now ?? new Date()).getTime() - PLATFORM_AUDIT_STALE_MS;
        if (running.updatedAt.getTime() >= staleBefore) {
          result = { business, audit: running, queued: false };
          return;
        }
        // Its job is gone or its worker died: fail it and fall through to a new audit
        await Audit.updateOne(
          { _id: running._id, status: { $in: ['QUEUED', 'PROCESSING'] } },
          { $set: { status: 'FAILED', errorMessage: PLATFORM_AUDIT_STALE_MESSAGE } },
          { session },
        );
      }
      const [audit] = await Audit.create([{ businessId: business._id, status: 'QUEUED' }], {
        session,
      });
      result = { business, audit: audit!, queued: true };
    });
    return result!;
  });
}

export type LotErrorCode = 'LOT_NOT_ELIGIBLE' | 'LOT_ALREADY_LIVE' | 'NO_COMPLETED_PLATFORM_AUDIT';

export class LotError extends Error {
  constructor(
    readonly code: LotErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'LotError';
  }
}

/** The price of a lot as `priceFromAudit` and `lotBandFromNeed` (`@revamp/validation`) computed it; passed in by the API */
export interface LotPriceInput {
  amountCents: number;
  currency: string;
  need: number;
  band: LotBandCode;
  signals: ILotPriceSignal[];
}

export interface CreateLotInput {
  businessId: Types.ObjectId | string;
  auditId: Types.ObjectId | string;
  price: LotPriceInput;
  now?: Date;
  /** REV-257: run inside the caller's transaction (an aborted transaction leaves no lot); without it createLot opens its own */
  session?: ClientSession;
  /**
   * REV-257: an inbound lot made from an owner's consent. It is created OPEN at `releaseAt` (not DRAFT), `origin: 'INBOUND'`.
   * The business may be in cooldown, but only with `releaseAt >= cooldownUntil`; an active hold, an opt-out or a missing
   * consent (the request must be CONSENTED in the same session) is refused.
   */
  inbound?: { ownerRequestId: Types.ObjectId | string; releaseAt: Date };
}

/**
 * Creates a DRAFT lot for a business. Refused with `LotError`: the business is missing, opted out, held or in
 * cooldown (`contactHold.cooldownUntil` in the future), or has no city (`LOT_NOT_ELIGIBLE`); it already has a live
 * lot (`LOT_ALREADY_LIVE`, decided by the unique index, so concurrent calls have one winner). Niche and city are
 * copied from the business.
 */
export async function createLot(input: CreateLotInput): Promise<ILotDocument> {
  const now = input.now ?? new Date();
  const inbound = input.inbound;
  // The eligibility check is a WRITE on the business, so a concurrent `grantContactRight` (Add lead, which also writes the
  // business) conflicts with it and one of the two retries and sees the other: a lot is never created on a business a
  // studio just claimed. An inbound lot may follow a cooldown (checked below against its release time), never a hold.
  const holdFree = inbound
    ? {
        $or: [
          { contactHold: { $exists: false } },
          { contactHold: null },
          { 'contactHold.expiresAt': { $lte: now } },
        ],
      }
    : {
        $or: [
          { contactHold: { $exists: false } },
          { contactHold: null },
          { 'contactHold.cooldownUntil': { $lte: now } },
        ],
      };

  const run = async (session: ClientSession): Promise<ILotDocument> => {
    if (inbound) {
      const consented = await OwnerRequest.exists({
        _id: inbound.ownerRequestId,
        status: 'CONSENTED',
      }).session(session);
      if (!consented) throw new LotError('LOT_NOT_ELIGIBLE', 'The owner has not consented');
    }
    const eligible = await Business.findOneAndUpdate(
      {
        _id: input.businessId,
        optedOutAt: { $exists: false },
        city: { $exists: true, $ne: '' },
        ...holdFree,
      },
      { $set: { updatedAt: now } },
      { session, new: true, timestamps: false },
    );
    if (!eligible) {
      const business = await Business.findById(input.businessId, null, { session }).lean();
      if (!business) throw new LotError('LOT_NOT_ELIGIBLE', 'The business does not exist');
      if (business.optedOutAt)
        throw new LotError('LOT_NOT_ELIGIBLE', 'The business asked not to be contacted');
      if (!business.city) throw new LotError('LOT_NOT_ELIGIBLE', 'The business has no city');
      throw new LotError('LOT_NOT_ELIGIBLE', 'The business is held by a studio or in cooldown');
    }
    if (inbound) {
      const cooldownUntil = eligible.contactHold?.cooldownUntil;
      if (cooldownUntil && inbound.releaseAt.getTime() < cooldownUntil.getTime()) {
        throw new LotError(
          'LOT_NOT_ELIGIBLE',
          'The inbound lot would open before the cooldown ends',
        );
      }
    }
    const [lot] = await Lot.create(
      [
        {
          businessId: eligible._id,
          auditId: input.auditId,
          niche: eligible.niche,
          city: eligible.city,
          priceCents: input.price.amountCents,
          currency: input.price.currency,
          band: input.price.band,
          need: input.price.need,
          priceSignals: input.price.signals,
          status: inbound ? 'OPEN' : 'DRAFT',
          ...(inbound
            ? {
                origin: 'INBOUND',
                ownerRequestId: inbound.ownerRequestId,
                releaseAt: inbound.releaseAt,
              }
            : {}),
          live: true,
        },
      ],
      { session },
    );
    return lot!;
  };

  try {
    return input.session ? await run(input.session) : await mongoose.connection.transaction(run);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 11000)
      throw new LotError('LOT_ALREADY_LIVE', 'The business already has a live lot');
    throw error;
  }
}

export interface TransitionLotOptions {
  /** The statuses the lot may move from: `lotStatusesInto(to)` (`@revamp/validation`), or fewer for one route */
  allowedFrom: readonly LotStatus[];
  set?: { releaseAt?: Date; withdrawReason?: LotWithdrawReason };
  now?: Date;
}

/**
 * Moves a lot to `to` with one atomic filter on the allowed source statuses; `null` when the lot is missing or in
 * another status (nothing is written). SOLD and WITHDRAWN free the business's live-lot slot.
 */
export async function transitionLot(
  lotId: Types.ObjectId | string,
  to: LotStatus,
  options: TransitionLotOptions,
): Promise<ILotDocument | null> {
  const now = options.now ?? new Date();
  const $set: Record<string, unknown> = { status: to };
  if (options.set?.releaseAt) $set['releaseAt'] = options.set.releaseAt;
  const $unset: Record<string, ''> = {};
  if (to === 'SOLD' || to === 'WITHDRAWN') $unset['live'] = '';
  // REV-234: only a RESERVED lot carries a reservation
  if (to !== 'RESERVED') $unset['reservation'] = '';
  if (to === 'WITHDRAWN') {
    $set['withdrawnAt'] = now;
    if (options.set?.withdrawReason) $set['withdrawReason'] = options.set.withdrawReason;
  }
  return Lot.findOneAndUpdate(
    { _id: lotId, status: { $in: [...options.allowedFrom] } },
    { $set, ...(Object.keys($unset).length > 0 ? { $unset } : {}) },
    { new: true },
  );
}

// REV-233: masked listings

export interface ListMaskedLotsInput {
  niche?: NicheType;
  /** Matched case-insensitively and whole (an escaped anchored regex) */
  city?: string;
  band?: LotBandCode;
  page: number;
  limit: number;
  /** k: a (niche, city, band) group with fewer listed platform lots is withheld; an inbound lot is listed whatever its group (REV-257) */
  minGroup: number;
  now: Date;
}

/** One listed lot, allow-listed fields only; the API maps `need` to a level and parses the item with `MaskedLotSchema` */
export interface MaskedLotRow {
  id: string;
  niche: NicheType;
  city: string;
  band: LotBandCode;
  priceCents: number;
  currency: string;
  releaseAt: Date;
  signals: { signal: string; need: number }[];
  /** REV-257: the lot's origin, for the API's price rule only; the API drops it before the studio sees the item */
  origin: LotOrigin;
  /** REV-257: an inbound lot: the owner asked to be contacted. Identifies no business */
  verifiedOwnerRequest: boolean;
  /** REV-124: the class of the lot's audit, for the API's offer kind only; the API drops it before the studio sees the item */
  complexityClass?: SiteComplexityClass;
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Lots a studio may see: OPEN and released (`releaseAt <= now`), in a (niche, city, band) group of at least `minGroup`
 * such lots; the city is compared case-insensitively, so two spellings of one city form one group (REV-237). Every filter is a group key, so filtering before counting keeps or drops whole groups. Newest release first.
 */
export async function listMaskedLots(
  input: ListMaskedLotsInput,
): Promise<{ items: MaskedLotRow[]; total: number }> {
  const match: Record<string, unknown> = { status: 'OPEN', releaseAt: { $lte: input.now } };
  if (input.niche) match['niche'] = input.niche;
  if (input.band) match['band'] = input.band;
  if (input.city) match['city'] = { $regex: `^${escapeRegExp(input.city)}$`, $options: 'i' };

  const [result] = await Lot.aggregate<{
    items: Record<string, unknown>[];
    total: { n: number }[];
  }>([
    { $match: match },
    {
      $setWindowFields: {
        partitionBy: { niche: '$niche', city: { $toLower: '$city' }, band: '$band' },
        // REV-257: only platform lots count toward k (a lot made before REV-257 has no `origin` and is a platform lot)
        output: {
          groupSize: {
            $sum: { $cond: [{ $eq: [{ $ifNull: ['$origin', 'PLATFORM'] }, 'INBOUND'] }, 0, 1] },
          },
        },
      },
    },
    // An inbound lot is listed whatever its group size: the owner asked to be contacted and agreed to be listed
    { $match: { $or: [{ origin: 'INBOUND' }, { groupSize: { $gte: input.minGroup } }] } },
    { $sort: { releaseAt: -1, _id: 1 } },
    {
      $facet: {
        items: [
          { $skip: (input.page - 1) * input.limit },
          { $limit: input.limit },
          // REV-124: only the class of the lot's audit, looked up for the page of items alone
          {
            $lookup: {
              from: Audit.collection.name,
              localField: 'auditId',
              foreignField: '_id',
              pipeline: [{ $project: { _id: 0, 'siteComplexity.class': 1 } }],
              as: 'audit',
            },
          },
          {
            $project: {
              _id: 0,
              complexityClass: { $arrayElemAt: ['$audit.siteComplexity.class', 0] },
              id: { $toString: '$_id' },
              niche: 1,
              city: 1,
              band: 1,
              priceCents: 1,
              currency: 1,
              releaseAt: 1,
              origin: { $ifNull: ['$origin', 'PLATFORM'] },
              verifiedOwnerRequest: { $eq: ['$origin', 'INBOUND'] },
              signals: {
                $map: {
                  input: '$priceSignals',
                  as: 's',
                  in: { signal: '$$s.signal', need: '$$s.need' },
                },
              },
            },
          },
        ],
        total: [{ $count: 'n' }],
      },
    },
  ]);
  return {
    items: (result?.items ?? []) as unknown as MaskedLotRow[],
    total: result?.total[0]?.n ?? 0,
  };
}
