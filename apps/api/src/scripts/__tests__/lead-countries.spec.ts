import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Audit } from '../../models/Audit.model.js';
import { Lead } from '../../models/Lead.model.js';
import { backfillLeadCountries } from '../lead-countries.js';

// REV-298: runs only on a throw-away in-memory MongoDB, never on a real database
let mongo: MongoMemoryServer;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('countries'));
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await Lead.deleteMany({});
  await Audit.deleteMany({});
});

const lead = (domain: string, extra: Record<string, unknown> = {}) =>
  Lead.create({
    businessName: `Business of ${domain}`,
    originalUrl: `https://${domain}/`,
    domain,
    status: 'AUDITED',
    ...extra,
  });

const audit = (leadId: Types.ObjectId, address: string) =>
  Audit.create({
    leadId,
    originalUrl: 'https://x.test/',
    status: 'COMPLETED',
    extractedContacts: { address, socialLinks: [] },
  });

const countryOf = async (domain: string) => (await Lead.findOne({ domain }).lean())?.countryCode;

describe('backfillLeadCountries (REV-298)', () => {
  it('a dry run counts and writes nothing', async () => {
    await lead('klinika.pl');
    const report = await backfillLeadCountries({ apply: false });
    expect(report).toMatchObject({ scanned: 1, updated: 1, unknown: 0 });
    expect(await countryOf('klinika.pl')).toBeUndefined();
  });

  it('applies the audit address first, then the domain TLD, and leaves a lead nothing names', async () => {
    const withAddress = await lead('clinic.com');
    await audit(withAddress._id, 'Gedimino pr. 9, LT-01103 Vilnius');
    // The address beats the TLD
    const both = await lead('firma.pl');
    await audit(both._id, 'Gedimino pr. 9, LT-01103 Vilnius');
    await lead('shop.pl');
    await lead('brand.io');

    const report = await backfillLeadCountries({ apply: true });

    expect(report).toEqual({
      scanned: 4,
      updated: 3,
      bySource: { discovery: 0, address: 2, domain: 1 },
      byCountry: { LT: 2, PL: 1 },
      unknown: 1,
    });
    expect(await countryOf('clinic.com')).toBe('LT');
    expect(await countryOf('firma.pl')).toBe('LT');
    expect(await countryOf('shop.pl')).toBe('PL');
    expect(await countryOf('brand.io')).toBeUndefined();
  });

  it('writes only countryCode and never replaces a country a lead has', async () => {
    await lead('has.pl', { countryCode: 'DE', city: 'Bonn' });
    await lead('new.pl', { city: 'Gdansk', contactEmail: 'a@new.pl' });
    const before = await Lead.findOne({ domain: 'new.pl' }).lean();

    const report = await backfillLeadCountries({ apply: true });

    expect(report.scanned).toBe(1);
    expect(await countryOf('has.pl')).toBe('DE');
    const after = await Lead.findOne({ domain: 'new.pl' }).lean();
    expect(after).toMatchObject({ countryCode: 'PL', city: 'Gdansk', contactEmail: 'a@new.pl' });
    expect({ ...after, countryCode: undefined, updatedAt: undefined }).toEqual({
      ...before,
      countryCode: undefined,
      updatedAt: undefined,
    });
  });

  it('is safe to repeat', async () => {
    await lead('again.pl');
    await backfillLeadCountries({ apply: true });
    const second = await backfillLeadCountries({ apply: true });
    expect(second).toMatchObject({ scanned: 0, updated: 0, unknown: 0 });
    expect(await countryOf('again.pl')).toBe('PL');
  });
});
