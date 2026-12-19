import { deriveLeadCountry, type LeadCountrySource } from '@revamp/validation';
import { Lead } from '../models/Lead.model.js';
import { findAuditForLead } from '../models/Audit.model.js';

// REV-298: gives the leads that have no country one, by the same order the platform uses for a new lead: the address the
// audit extracted from the site, then the domain's country-code TLD (the discovery result's country was never stored for
// older leads). Deterministic only, no model. Writes `countryCode` and nothing else, only on a lead that has none, so a
// repeat run changes nothing. Leads whose country cannot be told stay without one ("country not checked").

export interface LeadCountryBackfillReport {
  scanned: number;
  /** Leads that got (apply) or would get (dry run) a country */
  updated: number;
  bySource: Record<LeadCountrySource, number>;
  byCountry: Record<string, number>;
  /** Leads left without a country */
  unknown: number;
}

export async function backfillLeadCountries(options: {
  apply: boolean;
}): Promise<LeadCountryBackfillReport> {
  const report: LeadCountryBackfillReport = {
    scanned: 0,
    updated: 0,
    bySource: { discovery: 0, address: 0, domain: 0 },
    byCountry: {},
    unknown: 0,
  };
  const cursor = Lead.find({ countryCode: { $exists: false } }, { domain: 1, businessId: 1 })
    .lean()
    .cursor();
  for await (const lead of cursor) {
    report.scanned++;
    const audit = await findAuditForLead({ _id: lead._id, businessId: lead.businessId });
    const address = (audit?.extractedContacts as { address?: string } | undefined)?.address;
    const country = deriveLeadCountry({ address, domain: lead.domain });
    if (!country) {
      report.unknown++;
      continue;
    }
    report.updated++;
    report.bySource[country.source]++;
    report.byCountry[country.countryCode] = (report.byCountry[country.countryCode] ?? 0) + 1;
    if (options.apply) {
      // The filter keeps a country a worker set since the scan
      await Lead.updateOne(
        { _id: lead._id, countryCode: { $exists: false } },
        { $set: { countryCode: country.countryCode } },
      ).exec();
    }
  }
  return report;
}
