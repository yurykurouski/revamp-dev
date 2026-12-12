import type { IInterestDemand, NicheType } from '@revamp/shared-types';
import { Interest } from '../models/Interest.model.js';

// REV-236: the one read of interests across studios. It returns counts of distinct studios per niche and city and
// nothing else: no studio, user or interest id leaves this function. Inside `src/data/`, so the tenant guard allows it.

export interface InterestDemandFilter {
  niche?: NicheType;
  /** Only rows with at least this many studios */
  minStudios: number;
}

export async function listInterestDemand({
  niche,
  minStudios,
}: InterestDemandFilter): Promise<IInterestDemand[]> {
  const rows = await Interest.aggregate<{ niche: NicheType; city: string; studios: number }>([
    ...(niche ? [{ $match: { niche } }] : []),
    // Oldest first, so `$first` gives the oldest spelling of the city
    { $sort: { createdAt: 1, _id: 1 } },
    {
      $group: {
        _id: { niche: '$niche', cityKey: '$cityKey' },
        studios: { $addToSet: '$tenantId' },
        city: { $first: '$city' },
      },
    },
    { $project: { _id: 0, niche: '$_id.niche', city: 1, studios: { $size: '$studios' } } },
    { $match: { studios: { $gte: minStudios } } },
    { $sort: { studios: -1, niche: 1, city: 1 } },
  ]).exec();
  return rows.map((row) => ({ niche: row.niche, city: row.city, studios: row.studios }));
}

/**
 * REV-237: how many distinct studios want one niche and city (`cityKey` is `normalizeCityKey` of the city), the only
 * thing a scan trigger reads. A number, never a studio.
 */
export async function demandFor(niche: NicheType, cityKey: string): Promise<number> {
  const studios = await Interest.distinct('tenantId', { niche, cityKey }).exec();
  return studios.length;
}
