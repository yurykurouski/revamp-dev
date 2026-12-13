/**
 * REV-276: runs the ordered, recorded migrations of `@revamp/db` (`MIGRATIONS`). CD runs it with the new release's image
 * before it switches (`deploy/deploy.sh`: `node apps/api/dist/scripts/migrate.js --apply --release <tag>`). Runs as
 * revamp_app (MONGODB_URI). Idempotent: a recorded migration is never run again.
 *
 *   npm run migrate --workspace=@revamp/api             # dry run
 *   npm run migrate --workspace=@revamp/api -- --apply [--release <tag>]
 */
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { redactMongoUri, runMigrations } from '@revamp/db';
import { env } from '../config/env.js';

export function parseMigrateArgs(argv: string[]): { apply: boolean; release: string } {
  const apply = argv.includes('--apply');
  let release = 'unknown';
  const at = argv.indexOf('--release');
  if (at >= 0) {
    const value = argv[at + 1];
    if (!value || value.startsWith('--')) throw new Error('--release needs a value');
    release = value;
  }
  return { apply, release };
}

export async function runMigrateCli(argv: string[]): Promise<void> {
  try {
    const { apply, release } = parseMigrateArgs(argv);
    await mongoose.connect(env.MONGODB_URI);
    console.log(`[Migrate] ${redactMongoUri(env.MONGODB_URI)}`);
    const result = await runMigrations({ apply, release });
    for (const { id, note } of result.applied) console.log(`[Migrate] ${id}: ${note}`);
    console.log(
      apply
        ? `[Migrate] applied ${result.applied.length}`
        : `[Migrate] pending ${result.pending.length}`,
    );
  } catch (error) {
    console.error('[Migrate] Failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

// Runs only when started as a script, not when a test imports it
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runMigrateCli(process.argv.slice(2));
}
