/**
 * REV-216: seeds the demo dataset into a throw-away MongoDB; shared by `npm run test:e2e` (scripts/e2e.ts) and
 * `npm run test:load` (scripts/load-test.ts). The target must be a local database (`assertLocalSeedTarget`).
 */
import mongoose from 'mongoose';
import { assertLocalSeedTarget, buildDemoDataset, MvpProject, seedDemoDataset } from '@revamp/db';
import { secondVersionOf, type MemoryStorage } from './demo-rehearsal.js';

/** REV-315: the seeded prototype that gets a second version, so the rehearsal has one to restore */
const VERSIONED_SLUG = 'demo-fitness';

export async function seedDemoData(
  uri: string,
  storageEndpoint: string,
): Promise<{
  leads: number;
  users: number;
  /** REV-315: the seeded prototype pages, for a run that has an object storage */
  pages: { slug: string; versionHtml: string; indexHtml: string }[];
}> {
  assertLocalSeedTarget(uri, 'development');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  try {
    // No MinIO runs: with a dummy address the seeded prototype frames stay empty (the rehearsal serves its own)
    const ds = buildDemoDataset(new Date(), {
      s3Endpoint: storageEndpoint,
      demosBucket: 'revamp-demos',
    });
    await seedDemoDataset(ds, { reset: true });
    return { leads: ds.leads.length, users: ds.users.length, pages: ds.pages };
  } finally {
    await mongoose.disconnect();
  }
}

/**
 * REV-315: puts the seeded prototypes into the rehearsal's storage, published page and first version, and gives the
 * Demo Fitness Club project a second, current version.
 */
export async function publishDemoPages(
  uri: string,
  storage: MemoryStorage,
  pages: { slug: string; versionHtml: string; indexHtml: string }[],
): Promise<void> {
  assertLocalSeedTarget(uri, 'development');
  const put = (key: string, body: string) =>
    storage.put('revamp-demos', key, body, 'text/html; charset=utf-8');
  for (const page of pages) {
    put(`v/${page.slug}/index.html`, page.indexHtml);
    put(`v/${page.slug}/versions/1.html`, page.versionHtml);
  }
  const versioned = pages.find((page) => page.slug === VERSIONED_SLUG);
  if (!versioned) throw new Error(`The demo dataset has no page "${VERSIONED_SLUG}".`);
  const storagePath = `v/${VERSIONED_SLUG}/versions/2.html`;
  put(`v/${VERSIONED_SLUG}/index.html`, secondVersionOf(versioned.indexHtml));
  put(storagePath, secondVersionOf(versioned.versionHtml));

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  try {
    const result = await MvpProject.updateOne(
      { previewSlug: VERSIONED_SLUG },
      {
        $set: { page: secondVersionOf(versioned.versionHtml) },
        $push: {
          versions: {
            n: 2,
            kind: 'change',
            instruction: 'Name appointments first',
            model: 'demo-seed',
            storagePath,
            createdAt: new Date(),
          },
        },
      },
      { runValidators: true },
    );
    if (result.modifiedCount !== 1) throw new Error('The second page version was not stored.');
  } finally {
    await mongoose.disconnect();
  }
}
