import { UnrecoverableError, type Job } from 'bullmq';
import {
  DEMO_SEED_TAG,
  createPlatformAudit,
  failScan,
  finishScan,
  startScan,
  type IPlatformScanDocument,
} from '@revamp/db';
import type {
  IDiscoveryCandidate,
  IDiscoveryJobData,
  IPlatformScanJobData,
} from '@revamp/shared-types';
import { sanitizeAuditError, type ScanSettings } from '@revamp/validation';
import { scanSettings } from '../config/env.js';
import { Business } from '../models/Business.model.js';
import { Lead } from '../models/Lead.model.js';
import { Lot } from '../models/Lot.model.js';
import { addPlatformAuditJob } from '../queues/audit.queue.js';
import { PERMANENT_DISCOVERY_ERRORS } from '../services/discovery.constants.js';
import { runDiscovery } from '../services/discovery.service.js';
import { createScanLot } from '../services/scan-lot.js';
import { isFinalAuditAttempt } from './audit-failure.js';

export interface PlatformScanDeps {
  now?: () => Date;
  settings?: ScanSettings;
}

/** A discovered site worth auditing: it has a website and its pre-assessment (REV-98) said `good` or `maybe` */
function worthAuditing(candidate: IDiscoveryCandidate): boolean {
  return (
    candidate.status === 'new' &&
    !!candidate.domain &&
    !!candidate.website &&
    candidate.assessment?.outcome === 'assessed' &&
    (candidate.assessment.verdict === 'good' || candidate.assessment.verdict === 'maybe')
  );
}

/**
 * Why a scan leaves an existing business alone: it asked not to be contacted, a studio holds it or it is cooling down,
 * it has a live lot, or a lead of it is tagged `demo-seed` (a scan, like every automatic job, never touches demo data).
 */
async function skipReason(domain: string, now: Date): Promise<string | undefined> {
  const business = await Business.findOne({ domain }, { optedOutAt: 1, contactHold: 1 }).lean();
  if (!business) return undefined;
  if (business.optedOutAt) return 'opted out';
  const until = business.contactHold?.cooldownUntil;
  if (until && until.getTime() > now.getTime()) return 'held or cooling down';
  if (await Lot.exists({ businessId: business._id, live: true })) return 'has a live lot';
  if (await Lead.exists({ businessId: business._id, tags: DEMO_SEED_TAG })) return 'demo data';
  return undefined;
}

/**
 * The `platform-scan` job (REV-237): discovers the businesses of one niche and city with no studio, keeps the sites whose
 * pre-assessment is `good` or `maybe` (at most `SCAN_MAX_BUSINESSES`, in discovery order), and for each queues one
 * platform audit (`scanId` makes the finished audit a lot at the next release slot). A business that already has a
 * COMPLETED audit is not audited again and gets its lot right away; an opted-out, held, cooling-down, live-lot or
 * demo-seed business is skipped and counted. The scan creates no lead, right or email. A job whose scan is not QUEUED
 * (a repeated job after DONE) does nothing; a failure fails the scan only on the last attempt, a permanent one at once.
 */
export async function processPlatformScan(
  job: Job<IPlatformScanJobData>,
  deps: PlatformScanDeps = {},
) {
  const now = (deps.now ?? (() => new Date()))();
  const settings = deps.settings ?? scanSettings;
  const { scanId } = job.data;

  const scan: IPlatformScanDocument | null = await startScan(scanId, {
    now,
    retry: (job.attemptsStarted ?? 0) > 1,
  });
  if (!scan) {
    console.warn(`[PlatformScan] Scan ${scanId} is missing or not waiting; skipping job ${job.id}`);
    return { success: false, skipped: true, scanId };
  }
  console.log(`[PlatformScan] Scan ${scanId}: ${scan.niche} in "${scan.city}"`);

  try {
    const request: IDiscoveryJobData = {
      provider: settings.provider,
      niche: scan.niche,
      location: scan.city,
      limit: settings.maxBusinesses * 3,
    };
    const discovered = await runDiscovery(request);
    const chosen = discovered.candidates.filter(worthAuditing).slice(0, settings.maxBusinesses);

    let audited = 0;
    let skipped = 0;
    for (const candidate of chosen) {
      const domain = candidate.domain!;
      const reason = await skipReason(domain, now);
      if (reason) {
        console.log(`[PlatformScan] Scan ${scanId}: skipping ${domain} (${reason})`);
        skipped += 1;
        continue;
      }
      const { audit, queued } = await createPlatformAudit({
        domain,
        originalUrl: candidate.website!,
        businessName: candidate.name,
        niche: scan.niche,
        // The listing's own city wins over the spelling a studio typed; an existing business keeps the city it has
        city: candidate.city ?? scan.city,
      });
      if (queued) {
        await addPlatformAuditJob({
          auditId: String(audit._id),
          businessId: String(audit.businessId),
          url: candidate.website!,
          niche: scan.niche,
          scanId,
        });
        audited += 1;
      } else if (audit.status === 'COMPLETED') {
        // The business was audited before: the audit is reused, never computed again
        // No clock passed: the release slot is computed when the lot is made, after any slow discovery
        await createScanLot(String(audit._id), scanId);
      } else {
        // Another audit of the business is still running; its own job decides what happens
        skipped += 1;
      }
    }

    await finishScan(
      scanId,
      { found: discovered.found, eligible: chosen.length, audited, skipped },
      now,
    );
    console.log(
      `[PlatformScan] Scan ${scanId} done: found ${discovered.found}, eligible ${chosen.length}, audits queued ${audited}, skipped ${skipped}`,
    );
    return {
      success: true,
      scanId,
      found: discovered.found,
      eligible: chosen.length,
      audited,
      skipped,
    };
  } catch (error: unknown) {
    const message = sanitizeAuditError(error);
    const permanent = PERMANENT_DISCOVERY_ERRORS.some((pattern) => pattern.test(message));
    console.error(`[PlatformScan] Scan ${scanId} failed:`, message);
    if (isFinalAuditAttempt(job, permanent)) await failScan(scanId, message, now);
    if (permanent) throw new UnrecoverableError(message);
    throw error;
  }
}
