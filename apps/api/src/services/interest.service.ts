import { MAX_INTERESTS_PER_STUDIO, type IInterest } from '@revamp/shared-types';
import { normalizeCityKey, type CreateInterestInput } from '@revamp/validation';
import type { IInterestDocument } from '../models/Interest.model.js';
import type { TenantScope } from '../data/tenant-scope.js';
import { AppError } from '../middlewares/errorHandler.js';
import { triggerDemandScanInBackground } from './scan.service.js';

// REV-236: a studio's private interests in a niche and a city. They give no right, priority or reserved lot, and
// nothing in listings, reservations or purchases reads them.

const toView = (
  doc: Pick<IInterestDocument, 'id' | 'niche' | 'city' | 'createdAt'>,
): IInterest => ({
  id: String(doc.id),
  niche: doc.niche,
  city: doc.city,
  createdAt: doc.createdAt.toISOString(),
});

const isDuplicateKey = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000;

export async function listInterests(scope: TenantScope): Promise<IInterest[]> {
  const docs = await scope.interests
    .find({}, undefined, { sort: { createdAt: -1, _id: -1 } })
    .exec();
  return docs.map(toView);
}

/**
 * The 51st is refused first; this is a count then an insert, so a cap under a race is soft (two concurrent posts at 49
 * may give 51). A duplicate is decided by the unique index, so two concurrent posts give one created and one 409.
 */
export async function createInterest(
  scope: TenantScope,
  userId: string,
  input: CreateInterestInput,
): Promise<IInterest> {
  if ((await scope.interests.countDocuments({})) >= MAX_INTERESTS_PER_STUDIO) {
    throw new AppError(
      409,
      'INTEREST_LIMIT_REACHED',
      `A studio can keep at most ${MAX_INTERESTS_PER_STUDIO} interests`,
    );
  }
  const cityKey = normalizeCityKey(input.city);
  try {
    const view = toView(
      await scope.interests.create({
        niche: input.niche,
        city: input.city,
        cityKey,
        createdBy: userId,
      }),
    );
    // REV-237: enough studios in one niche and city queue a platform scan. It runs after the answer is decided and
    // never changes it: the studio learns nothing about a scan and gets no head start on the lots it makes
    triggerDemandScanInBackground(input.niche, cityKey, input.city);
    return view;
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const existing = await scope.interests.findOne({ niche: input.niche, cityKey }).exec();
    throw new AppError(
      409,
      'INTEREST_ALREADY_EXISTS',
      'You already have this interest',
      existing ? { interestId: String(existing.id) } : undefined,
    );
  }
}

/** Another studio's interest deletes nothing and answers like a missing one */
export async function deleteInterest(scope: TenantScope, id: string): Promise<void> {
  const result = await scope.interests.deleteOne({ _id: id });
  if (result.deletedCount === 0)
    throw new AppError(404, 'INTEREST_NOT_FOUND', 'Interest not found');
}
