import { LotError, createLot, incrementScanCounts, transitionLot } from '@revamp/db';
import type { ILotPriceSignal } from '@revamp/shared-types';
import { lotBandFromNeed, nextReleaseTimes, priceFromAudit } from '@revamp/validation';
import { lotPriceSettings, scanSettings } from '../config/env.js';
import { Audit } from '../models/Audit.model.js';

export type ScanLotOutcome = 'opened' | 'skipped';

/**
 * REV-237: the lot a scan makes from a COMPLETED platform audit. The price and band come from `priceFromAudit` and
 * `lotBandFromNeed` (deterministic, never a model); an audit with no price signal makes no lot. The lot is created as a
 * DRAFT (`createLot` refuses an opted out, held or cooling down business and a second live lot) and opened with
 * `releaseAt` at the first release slot at least `LOT_RELEASE_MIN_LEAD_MINUTES` after `now`, so no studio has a
 * head start on the lots a scan makes. The scan's counters are increased by one write (`lots` or `skipped`).
 */
export async function createScanLot(
  auditId: string,
  scanId: string,
  now: Date = new Date(),
): Promise<ScanLotOutcome> {
  const skip = async (reason: string): Promise<ScanLotOutcome> => {
    console.warn(`[ScanLot] No lot from audit ${auditId} (scan ${scanId}): ${reason}`);
    await incrementScanCounts(scanId, { skipped: 1 });
    return 'skipped';
  };

  const audit = await Audit.findById(auditId).lean();
  if (!audit || audit.status !== 'COMPLETED' || !audit.businessId)
    return skip('the audit is missing, not completed or has no business');

  const price = priceFromAudit(audit, lotPriceSettings);
  const band = lotBandFromNeed(price.need);
  if (price.need === null || !band) return skip('the audit measured no price signal');

  let lotId;
  try {
    const lot = await createLot({
      businessId: audit.businessId,
      auditId: audit._id,
      price: {
        amountCents: price.amountCents,
        currency: price.currency,
        need: price.need,
        band,
        signals: price.signals as ILotPriceSignal[],
      },
      now,
    });
    lotId = lot._id;
  } catch (error) {
    if (error instanceof LotError) return skip(error.message);
    throw error;
  }

  const [releaseAt] = nextReleaseTimes({
    now,
    hoursUtc: scanSettings.releaseHoursUtc,
    count: 1,
    minLeadMinutes: scanSettings.releaseMinLeadMinutes,
  });
  const opened = await transitionLot(lotId, 'OPEN', { allowedFrom: ['DRAFT'], set: { releaseAt } });
  if (!opened) return skip('the lot left DRAFT before it could be opened');

  console.log(
    `[ScanLot] Lot ${String(lotId)} of audit ${auditId} opens at ${releaseAt!.toISOString()} (scan ${scanId})`,
  );
  await incrementScanCounts(scanId, { lots: 1 });
  return 'opened';
}
