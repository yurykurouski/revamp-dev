/**
 * REV-299: keeps erasures and opt-outs across a restore. Run by deploy/restore.sh inside the API container
 * (`node apps/api/dist/scripts/privacy-reapply.js`), as revamp_app (MONGODB_URI, readWrite on revamp).
 *
 *   privacy-reapply --export --since <ISO time>     reads the LIVE database, writes the file to stdout (JSON)
 *   privacy-reapply --apply [<file>]                reads the file (stdin when none is named) and applies it
 *
 * The file holds ids, hashes and times, never an address or a name. `--apply` is idempotent. It exits 1 when a stored
 * object could not be deleted or the file is invalid; nothing is applied from an invalid file.
 *   npm run privacy:reapply --workspace=@revamp/api -- --apply <file>
 */
import fs from 'node:fs';
import mongoose from 'mongoose';
import {
  ReapplyFileError,
  applyReapplyFile,
  exportReapplyFile,
  parseReapplyFile,
  redactMongoUri,
} from '@revamp/db';
import { leadStatusesInto } from '@revamp/validation';
import { env } from '../config/env.js';
import { createStorageDeleter } from '../services/storage.service.js';

const argValue = (name: string): string | undefined => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};

async function main() {
  const exporting = process.argv.includes('--export');
  const applying = process.argv.includes('--apply');
  if (exporting === applying)
    throw new ReapplyFileError('Pass exactly one of --export --since <time> or --apply [<file>]');

  // Logs go to stderr: stdout of --export is the file
  console.error(`[Privacy] ${redactMongoUri(env.MONGODB_URI)}`);

  if (exporting) {
    const since = new Date(argValue('--since') ?? '');
    await mongoose.connect(env.MONGODB_URI);
    const file = await exportReapplyFile(since);
    process.stdout.write(`${JSON.stringify(file)}\n`);
    console.error(
      `[Privacy] exported ${file.erasures.length} erasure(s), ${file.suppressedHashes.length} suppression(s), ${file.optOuts.length} opt-out(s) since ${file.since}`,
    );
    return;
  }

  const path = process.argv
    .slice(process.argv.indexOf('--apply') + 1)
    .find((a) => !a.startsWith('--'));
  const file = parseReapplyFile(JSON.parse(fs.readFileSync(path ?? 0, 'utf-8')));
  await mongoose.connect(env.MONGODB_URI);
  const report = await applyReapplyFile(file, {
    deleteStorage: createStorageDeleter(),
    rejectableStatuses: leadStatusesInto('REJECTED'),
  });
  console.error(
    `[Privacy] re-applied ${file.erasures.length} erasure(s): ${JSON.stringify(report.changed)}; ` +
      `${report.suppressionsAdded} suppression(s) added; ${report.optOutsFlagged} opt-out(s) flagged`,
  );
  if (report.storageFailed.length > 0) {
    console.error(
      `[Privacy] ${report.storageFailed.length} stored object(s) could not be deleted; run the script again`,
    );
    process.exitCode = 1;
  }
}

main()
  .catch((error: unknown) => {
    console.error('[Privacy] Failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
