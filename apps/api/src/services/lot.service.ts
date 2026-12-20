import mongoose from 'mongoose';
import type { ILotPriceSignal, IMaskedLot, IReleaseSchedule } from '@revamp/shared-types';
import {
  LOT_ADMIN_OPENABLE,
  currentLotPrice,
  isReleaseSlot,
  lotBandFromNeed,
  nextReleaseTimes,
  lotStatusesInto,
  MaskedLotSchema,
  offerKindFor,
  needLevel,
  type LotListingQuery,
  normalizeDomain,
  priceFromAudit,
  type CreatePlatformAuditInput,
} from '@revamp/validation';
import type { LotOrigin, LotStatus } from '@revamp/shared-types';
import {
  LotError,
  createLot,
  createPlatformAudit,
  listMaskedLots,
  transitionLot,
  type MaskedLotRow,
  type ReuseCompletedAudits,
} from '@revamp/db';
import { env, lotPriceDecayPercent, lotPriceSettings, scanSettings } from '../config/env.js';
import { AppError } from '../middlewares/errorHandler.js';
import { Audit } from '../models/Audit.model.js';
import { Business } from '../models/Business.model.js';
import { Lot } from '../models/Lot.model.js';
import { addPlatformAuditJob } from '../queues/audit.queue.js';
import { redisStatus } from '../queues/connection.js';
import { AUDIT_ENQUEUE_TIMEOUT_MS } from './audit-enqueue.js';
import { withTimeout } from './with-timeout.js';

// REV-232: platform audits and lots. Platform-owned records: no studio scope, admin routes only.

export const PLATFORM_AUDIT_QUEUE_ERROR = 'Could not queue the audit';

/**
 * Audits a business no studio owns yet. The business is found or created by its domain; an existing COMPLETED audit
 * or a platform audit already waiting is returned as it is and queues nothing. A new audit is queued with the same
 * timeout as a lead audit; when the queue fails the audit is marked FAILED and the answer is 503.
 */
export async function requestPlatformAudit(
  dto: CreatePlatformAuditInput,
  timeoutMs: number = AUDIT_ENQUEUE_TIMEOUT_MS,
  options: { reuseCompleted?: ReuseCompletedAudits } = {},
) {
  let domain: string | undefined;
  try {
    domain = normalizeDomain(new URL(dto.url).hostname);
  } catch {
    domain = undefined;
  }
  if (!domain) throw new AppError(400, 'VALIDATION_ERROR', 'The URL is not valid');
  const { business, audit, queued } = await createPlatformAudit(
    {
      domain,
      originalUrl: dto.url,
      businessName: dto.businessName,
      niche: dto.niche,
      city: dto.city,
    },
    options,
  );
  const auditId = String(audit._id);
  const businessId = String(business._id);

  if (queued) {
    try {
      if (redisStatus() !== 'ready') throw new Error(`Redis is ${redisStatus()}`);
      await withTimeout(
        addPlatformAuditJob({
          auditId,
          businessId,
          url: business.originalUrl,
          niche: business.niche,
        }),
        timeoutMs,
        'Audit queue',
      );
    } catch (queueError) {
      console.error(
        `[AuditQueue] Could not queue the platform audit of business ${businessId}:`,
        queueError,
      );
      try {
        await Audit.updateOne(
          { _id: auditId, status: 'QUEUED' },
          { $set: { status: 'FAILED', errorMessage: PLATFORM_AUDIT_QUEUE_ERROR } },
        ).exec();
      } catch (updateError) {
        console.error(
          `[AuditQueue] Could not mark platform audit ${auditId} as failed:`,
          updateError,
        );
      }
      throw new AppError(
        503,
        'AUDIT_QUEUE_UNAVAILABLE',
        'The audit could not be queued; try again',
        { auditId },
      );
    }
  }
  return { auditId, businessId, status: audit.status, queued };
}

/** A platform audit by id; an unknown id and an audit that a studio's lead ran answer the same 404 */
export async function getPlatformAudit(id: string) {
  const audit = mongoose.isValidObjectId(id)
    ? await Audit.findOne({ _id: id, leadId: { $exists: false } })
        .lean()
        .exec()
    : null;
  if (!audit) throw new AppError(404, 'PLATFORM_AUDIT_NOT_FOUND', 'Platform audit not found');
  return {
    auditId: String(audit._id),
    businessId: audit.businessId ? String(audit.businessId) : undefined,
    status: audit.status,
    scores: audit.scores,
    measurementErrors: audit.measurementErrors ?? [],
    completedAt: audit.completedAt,
    ...(audit.errorMessage ? { errorMessage: audit.errorMessage } : {}),
  };
}

/**
 * A DRAFT lot for a business from its newest COMPLETED audit (a lead's or the platform's: the audit is shared). The
 * price and band come from `priceFromAudit` and `lotBandFromNeed`, never from a model; an audit that measured no
 * price signal is not priceable (409).
 */
export async function createLotForBusiness(businessId: string) {
  const audit = await Audit.findOne({ businessId, status: 'COMPLETED' })
    .sort({ createdAt: -1 })
    .lean()
    .exec();
  if (!audit)
    throw new AppError(409, 'NO_COMPLETED_PLATFORM_AUDIT', 'The business has no completed audit');
  const price = priceFromAudit(audit, lotPriceSettings);
  const band = lotBandFromNeed(price.need);
  if (price.need === null || !band)
    throw new AppError(409, 'LOT_NOT_PRICEABLE', 'The audit measured no price signal');
  try {
    return await createLot({
      businessId,
      auditId: audit._id,
      price: {
        amountCents: price.amountCents,
        currency: price.currency,
        need: price.need,
        band,
        signals: price.signals as ILotPriceSignal[],
      },
    });
  } catch (error) {
    if (error instanceof LotError) throw new AppError(409, error.code, error.message);
    throw error;
  }
}

async function notFoundOrNotAllowed(id: string): Promise<AppError> {
  const exists = mongoose.isValidObjectId(id) && (await Lot.exists({ _id: id }));
  return exists
    ? new AppError(
        409,
        'LOT_TRANSITION_NOT_ALLOWED',
        'The lot is not in a status that allows this change',
      )
    : new AppError(404, 'LOT_NOT_FOUND', 'Lot not found');
}

/** How many upcoming slots `GET /lots/releases` publishes */
export const PUBLISHED_RELEASE_COUNT = 6;

/** REV-237: the fixed UTC release hours and the next slots, the same for every studio */
export function releaseSchedule(now: Date = new Date()): IReleaseSchedule {
  const hoursUtc = [...scanSettings.releaseHoursUtc];
  return {
    hoursUtc,
    next: nextReleaseTimes({
      now,
      hoursUtc,
      count: PUBLISHED_RELEASE_COUNT,
      minLeadMinutes: 0,
    }).map((slot) => slot.toISOString()),
  };
}

/**
 * DRAFT to OPEN. `releaseAt` is a release slot (a listed UTC hour on the minute) that is not in the past
 * (`400 RELEASE_TIME_NOT_ALLOWED`); omitted, it is the next slot.
 */
export async function openLot(id: string, releaseAt?: string) {
  const now = new Date();
  let release: Date;
  if (releaseAt) {
    release = new Date(releaseAt);
    if (
      !isReleaseSlot(release, scanSettings.releaseHoursUtc) ||
      release.getTime() < now.getTime()
    ) {
      throw new AppError(
        400,
        'RELEASE_TIME_NOT_ALLOWED',
        'The release time must be a published release slot that is not in the past',
        {
          hoursUtc: scanSettings.releaseHoursUtc,
        },
      );
    }
  } else {
    release = nextReleaseTimes({
      now,
      hoursUtc: scanSettings.releaseHoursUtc,
      count: 1,
      minLeadMinutes: 0,
    })[0]!;
  }
  if (!mongoose.isValidObjectId(id)) throw await notFoundOrNotAllowed(id);
  // A business that opted out or was claimed since the lot was made is not offered (REV-232 review)
  const draft = await Lot.findOne(
    { _id: id, status: { $in: [...LOT_ADMIN_OPENABLE] } },
    { businessId: 1 },
  )
    .lean()
    .exec();
  if (draft) {
    const business = await Business.findById(draft.businessId, { optedOutAt: 1, contactHold: 1 })
      .lean()
      .exec();
    const held = business?.contactHold && business.contactHold.cooldownUntil.getTime() > Date.now();
    if (!business || business.optedOutAt || held) {
      throw new AppError(
        409,
        'LOT_NOT_ELIGIBLE',
        'The business is opted out, held by a studio or in cooldown',
      );
    }
  }
  const lot = await transitionLot(id, 'OPEN', {
    allowedFrom: LOT_ADMIN_OPENABLE,
    set: { releaseAt: release },
  });
  if (!lot) throw await notFoundOrNotAllowed(id);
  return lot;
}

/** Any live lot to WITHDRAWN (reason `admin`) */
export async function withdrawLot(id: string) {
  if (!mongoose.isValidObjectId(id)) throw await notFoundOrNotAllowed(id);
  const lot = await transitionLot(id, 'WITHDRAWN', {
    allowedFrom: lotStatusesInto('WITHDRAWN'),
    set: { withdrawReason: 'admin' },
  });
  if (!lot) throw await notFoundOrNotAllowed(id);
  return lot;
}

export async function listLots(query: { status?: LotStatus; page: number; limit: number }) {
  const filter = query.status ? { status: query.status } : {};
  const [data, total] = await Promise.all([
    Lot.find(filter)
      .sort({ createdAt: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean()
      .exec(),
    Lot.countDocuments(filter).exec(),
  ]);
  // REV-242: an OPEN, released lot also shows the price it has now; `priceCents` stays the audit price
  const now = new Date();
  const rows = data.map((lot) =>
    lot.status === 'OPEN' && lot.releaseAt && lot.releaseAt.getTime() <= now.getTime()
      ? { ...lot, currentPriceCents: currentPriceOfLot(lot, now) }
      : lot,
  );
  return {
    data: rows,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

// REV-233: masked listings for studios

export type MaskedLotFetcher = typeof listMaskedLots;

export interface MaskedLotPage {
  items: IMaskedLot[];
  total: number;
  page: number;
  limit: number;
}

/** The release time shown to a studio is exact to the minute only (REV-233); the stored value and the filter keep the millisecond */
const truncateToMinute = (value: Date | string): string => {
  const ms = new Date(value).getTime();
  return new Date(ms - (((ms % 60_000) + 60_000) % 60_000)).toISOString();
};

/**
 * REV-242: the price of a lot at `now`: the stored audit price lowered at every release slot after `releaseAt`. The only
 * place the API computes a lot's price (listing, reservation, admin list); `Lot.priceCents` stays the audit price.
 */
export function currentPriceOfLot(
  lot: { priceCents: number; releaseAt?: Date | string | null; origin?: LotOrigin },
  now: Date,
  decayPercent: number = lotPriceDecayPercent,
): number {
  // REV-257: an inbound lot has a fixed price: the owner asked, so there is nothing to discount
  if (lot.origin === 'INBOUND') return lot.priceCents;
  if (!lot.releaseAt) return lot.priceCents;
  return currentLotPrice({
    storedCents: lot.priceCents,
    releaseAt: new Date(lot.releaseAt),
    now,
    hoursUtc: scanSettings.releaseHoursUtc,
    decayPercent,
    stepCents: lotPriceSettings.stepCents,
    floorCents: lotPriceSettings.floorCents,
  });
}

/**
 * Spreads the row so that any field the projection adds reaches the strict schema, which refuses it; `origin` (it only
 * decides the price) and `complexityClass` (it only decides the offer kind, REV-124) are the fields dropped
 */
const toMaskedCandidate = ({ origin, complexityClass, ...row }: MaskedLotRow, now: Date) => ({
  ...row,
  offer: offerKindFor(complexityClass),
  priceCents: currentPriceOfLot({ ...row, origin }, now),
  releaseAt: truncateToMinute(row.releaseAt),
  signals: row.signals.map((s) => ({ signal: s.signal, level: needLevel(s.need) })),
});

/**
 * Open, released lots for a studio. Every item is parsed with the strict `MaskedLotSchema` before it is returned, so a
 * field added to the projection by mistake fails the request (500) instead of reaching a studio.
 */
export async function listMaskedLotsForStudio(
  query: LotListingQuery,
  deps: { fetchLots?: MaskedLotFetcher; now?: () => Date; minGroup?: number } = {},
): Promise<MaskedLotPage> {
  const fetchLots = deps.fetchLots ?? listMaskedLots;
  const now = (deps.now ?? (() => new Date()))();
  const { items, total } = await fetchLots({
    niche: query.niche,
    city: query.city,
    band: query.band,
    page: query.page,
    limit: query.limit,
    minGroup: deps.minGroup ?? env.LOT_LISTING_MIN_GROUP,
    now,
  });
  const parsed = items.map((row) => MaskedLotSchema.safeParse(toMaskedCandidate(row, now)));
  if (parsed.some((p) => !p.success)) {
    throw new AppError(500, 'INTERNAL', 'The listing could not be produced');
  }
  return {
    items: parsed.map((p) => p.data as IMaskedLot),
    total,
    page: query.page,
    limit: query.limit,
  };
}
