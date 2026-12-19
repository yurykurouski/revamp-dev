import { Types } from 'mongoose';
import type { LeadStatus } from '@revamp/shared-types';
import { DEMO_SEED_TAG } from '../demo-tag.js';
import { AnalyticsEvent } from '../models/AnalyticsEvent.model.js';
import { ContactRight } from '../models/ContactRight.model.js';
import { EmailCampaign } from '../models/EmailCampaign.model.js';
import { Lead } from '../models/Lead.model.js';
import { OwnerRequest } from '../models/OwnerRequest.model.js';
import { eraseLead, eraseOwnerRequest, LEAD_ERASED_TAG, type EraseDelta } from './erase.js';
import type { StorageDeleter } from './subject.js';

/**
 * REV-294: the retention periods of the Privacy Notice (section 5) that code enforces. Two more are enforced by TTL
 * indexes, not here: analytics events (365 days) and platform emails (90 days), plus privacy requests (3 years); see
 * `retention-periods.ts`. Never deleted by any of it, and never by code: the ledger, reservations, refunds, lots, rights
 * and the suppression list (a guard test fails on a delete of those models).
 */
export interface RetentionSettings {
  /** Days after `expiresAt` that an owner request nobody consented to is deleted */
  unconfirmedRequestDays: number;
  /** Years after the end of a consent that the request holding its proof is deleted */
  consentYears: number;
  /** Months after a lead's last activity that the lead and everything it owns is deleted */
  leadInactiveMonths: number;
}

export const RETENTION_DEFAULTS: RetentionSettings = {
  unconfirmedRequestDays: 30,
  consentYears: 3,
  leadInactiveMonths: 24,
};

/** The smallest value each setting accepts, so a typo cannot erase live data */
export const RETENTION_MINIMUMS: RetentionSettings = {
  unconfirmedRequestDays: 7,
  consentYears: 1,
  leadInactiveMonths: 6,
};

/** The most records of one kind one run erases; the next daily run continues */
export const RETENTION_RUN_LIMIT = 500;
const PAGE = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The unconfirmed request states: nobody consented, so only the request's own expiry counts */
const NO_CONSENT_EXCLUDED_STATUSES = ['CONSENTED', 'WITHDRAWN'] as const;

export function retentionCutoffs(
  now: Date,
  settings: RetentionSettings,
): { unconfirmedRequest: Date; consent: Date; lead: Date } {
  const consent = new Date(now);
  consent.setUTCFullYear(consent.getUTCFullYear() - settings.consentYears);
  const lead = new Date(now);
  lead.setUTCMonth(lead.getUTCMonth() - settings.leadInactiveMonths);
  return {
    unconfirmedRequest: new Date(now.getTime() - settings.unconfirmedRequestDays * DAY_MS),
    consent,
    lead,
  };
}

/** Owner requests no one consented to, whose expiry is over `unconfirmedRequestDays` ago; a scrubbed shell is skipped */
export async function findUnconfirmedExpiredRequests(
  now: Date,
  settings: RetentionSettings,
  limit: number = RETENTION_RUN_LIMIT,
): Promise<Types.ObjectId[]> {
  const rows = await OwnerRequest.find(
    {
      status: { $nin: [...NO_CONSENT_EXCLUDED_STATUSES] },
      consent: { $exists: false },
      erasedAt: { $exists: false },
      expiresAt: { $lt: retentionCutoffs(now, settings).unconfirmedRequest },
    },
    { _id: 1 },
  )
    .sort({ _id: 1 })
    .limit(limit)
    .lean();
  return rows.map((row) => row._id);
}

/**
 * Owner requests whose consent ended over `consentYears` ago. A consent ends when the owner withdrew it
 * (`consent.withdrawnAt`), else when the right it made ends (`endedAt`, or `expiresAt`), else (no right) at `consent.at`.
 * A request that a right or lot in force still names is not deleted by `eraseOwnerRequest`: it is anonymised once.
 */
export async function findExpiredConsentRequests(
  now: Date,
  settings: RetentionSettings,
  limit: number = RETENTION_RUN_LIMIT,
): Promise<Types.ObjectId[]> {
  const cutoff = retentionCutoffs(now, settings).consent;
  const found: Types.ObjectId[] = [];
  let after: Types.ObjectId | undefined;
  while (found.length < limit) {
    // A consent ends no earlier than it was given, so `consent.at` bounds the scan
    const page = await OwnerRequest.find(
      {
        consent: { $exists: true },
        erasedAt: { $exists: false },
        'consent.at': { $lt: cutoff },
        ...(after ? { _id: { $gt: after } } : {}),
      },
      { _id: 1, rightId: 1, 'consent.at': 1, 'consent.withdrawnAt': 1 },
    )
      .sort({ _id: 1 })
      .limit(PAGE)
      .lean();
    if (page.length === 0) break;
    after = page[page.length - 1]?._id;
    const rightIds = page.flatMap((row) => (row.rightId ? [row.rightId] : []));
    const rights = rightIds.length
      ? await ContactRight.find({ _id: { $in: rightIds } }, { endedAt: 1, expiresAt: 1 }).lean()
      : [];
    const rightEnd = new Map(
      rights.map((right) => [String(right._id), right.endedAt ?? right.expiresAt]),
    );
    for (const row of page) {
      const end =
        row.consent?.withdrawnAt ??
        (row.rightId ? rightEnd.get(String(row.rightId)) : undefined) ??
        row.consent?.at;
      if (end && end < cutoff) found.push(row._id);
      if (found.length >= limit) break;
    }
    if (page.length < PAGE) break;
  }
  return found;
}

/**
 * Leads whose last activity is over `leadInactiveMonths` ago, never one tagged `demo-seed` (a seeded database stays) or
 * `privacy-erased` (a shell kept for a right). Last activity is the latest of the lead's own `updatedAt`, its campaign's
 * `updatedAt` and its newest analytics event: tracking hits and review edits do not all touch the lead's `updatedAt`.
 */
export async function findInactiveLeads(
  now: Date,
  settings: RetentionSettings,
  limit: number = RETENTION_RUN_LIMIT,
): Promise<Types.ObjectId[]> {
  const cutoff = retentionCutoffs(now, settings).lead;
  const found: Types.ObjectId[] = [];
  // Every lead with an event newer than the cutoff, read once from the `timestamp` TTL index (events live 365 days)
  let withRecentEvents: Set<string> | undefined;
  const recentEventLeads = async (): Promise<Set<string>> => {
    if (!withRecentEvents) {
      const rows = await AnalyticsEvent.aggregate<{ _id: Types.ObjectId }>([
        { $match: { timestamp: { $gte: cutoff }, leadId: { $exists: true } } },
        { $group: { _id: '$leadId' } },
      ]);
      withRecentEvents = new Set(rows.map((row) => String(row._id)));
    }
    return withRecentEvents;
  };
  let after: Types.ObjectId | undefined;
  while (found.length < limit) {
    const page = await Lead.find(
      {
        updatedAt: { $lt: cutoff },
        tags: { $nin: [DEMO_SEED_TAG, LEAD_ERASED_TAG] },
        ...(after ? { _id: { $gt: after } } : {}),
      },
      { _id: 1 },
    )
      .sort({ _id: 1 })
      .limit(PAGE)
      .lean();
    if (page.length === 0) break;
    after = page[page.length - 1]?._id;
    const ids = page.map((row) => row._id);
    const [campaignLeads, eventLeads] = await Promise.all([
      EmailCampaign.distinct('leadId', { leadId: { $in: ids }, updatedAt: { $gte: cutoff } }),
      recentEventLeads(),
    ]);
    const active = new Set(campaignLeads.map(String));
    for (const id of ids) {
      if (active.has(String(id)) || eventLeads.has(String(id))) continue;
      found.push(id);
      if (found.length >= limit) break;
    }
    if (page.length < PAGE) break;
  }
  return found;
}

export interface RetentionCounts {
  unconfirmedRequests: number;
  consentRequests: number;
  leads: number;
  /** Records whose erase threw; the next run tries them again */
  failed: number;
  /** Stored objects that could not be deleted (a lead's screenshots or pages stay until a person removes them) */
  storageFailed: number;
}

export interface ApplyRetentionOptions {
  deleteStorage: StorageDeleter;
  /** `leadStatusesInto('REJECTED')` (the state table), see `EraseLeadOptions` */
  rejectableStatuses?: readonly LeadStatus[];
  /** Called with a message and ids only, never an address */
  warn?: (message: string) => void;
  limit?: number;
}

/**
 * Applies every code-enforced retention rule once. Idempotent: a second run finds nothing more. One record that fails is
 * reported and the run continues. Reads no address and writes no log with one.
 */
export async function applyRetention(
  now: Date,
  settings: RetentionSettings,
  options: ApplyRetentionOptions,
): Promise<RetentionCounts> {
  const warn = options.warn ?? (() => undefined);
  const limit = options.limit ?? RETENTION_RUN_LIMIT;
  const counts: RetentionCounts = {
    unconfirmedRequests: 0,
    consentRequests: 0,
    leads: 0,
    failed: 0,
    storageFailed: 0,
  };

  const run = async (
    kind: string,
    ids: Types.ObjectId[],
    erase: (id: Types.ObjectId) => Promise<EraseDelta>,
    count: (n: number) => void,
  ): Promise<void> => {
    for (const id of ids) {
      try {
        const delta = await erase(id);
        const failed = delta.storage.length ? await options.deleteStorage(delta.storage) : [];
        counts.storageFailed += failed.length;
        count(1);
      } catch (error) {
        counts.failed++;
        warn(
          `Retention: could not erase ${kind} ${String(id)}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  };

  await run(
    'owner request',
    await findUnconfirmedExpiredRequests(now, settings, limit),
    (id) => eraseOwnerRequest(id, now),
    (n) => (counts.unconfirmedRequests += n),
  );
  await run(
    'owner request',
    await findExpiredConsentRequests(now, settings, limit),
    (id) => eraseOwnerRequest(id, now),
    (n) => (counts.consentRequests += n),
  );
  await run(
    'lead',
    await findInactiveLeads(now, settings, limit),
    (id) => eraseLead(id, { rejectableStatuses: options.rejectableStatuses }),
    (n) => (counts.leads += n),
  );
  return counts;
}
