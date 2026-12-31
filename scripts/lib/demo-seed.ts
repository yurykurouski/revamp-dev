/**
 * REV-216: seeds the demo dataset into a throw-away MongoDB; shared by `npm run test:e2e` (scripts/e2e.ts) and
 * `npm run test:load` (scripts/load-test.ts). The target must be a local database (`assertLocalSeedTarget`).
 */
import mongoose from 'mongoose';
import { assertLocalSeedTarget, buildDemoDataset, seedDemoDataset } from '@revamp/db';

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
