/**
 * Runs as revamp_app (MONGODB_URI): readWrite on revamp is enough (REV-198).
 * REV-298: sets `Lead.countryCode` on leads that have none (the audit's extracted address, then the domain's country-code
 * TLD) so the country rules for marketing email (Poland, Lithuania) apply to them. Dry run by default, writes only
 * `countryCode`, safe to repeat. Never run it against a database you have not chosen on purpose.
 *
 *   npm run backfill:lead-countries --workspace=@revamp/api                # dry run
 *   npm run backfill:lead-countries --workspace=@revamp/api -- --apply
 */
import mongoose from 'mongoose';
import { redactMongoUri } from '@revamp/db';
import { env } from '../config/env.js';
import { backfillLeadCountries } from './lead-countries.js';

async function main() {
  const apply = process.argv.includes('--apply');
  await mongoose.connect(env.MONGODB_URI);
  console.log(
    `[Backfill] ${redactMongoUri(env.MONGODB_URI)} — ${apply ? 'APPLY' : 'dry run (pass --apply to write)'}`,
  );
  const report = await backfillLeadCountries({ apply });
  const { address: fromSite, domain: fromTld } = report.bySource;
  console.log(
    `[Backfill] Scanned ${report.scanned} lead(s) without a country: ${apply ? 'set' : 'would set'} ${report.updated} ` +
      `(${fromSite} from the site, ${fromTld} from the domain), ${report.unknown} stay unknown`,
  );
  console.log(`[Backfill] By country: ${JSON.stringify(report.byCountry)}`);
}

main()
  .catch((error: unknown) => {
    console.error('[Backfill] Failed:', error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
