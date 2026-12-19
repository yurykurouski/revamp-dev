import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ContactRight } from '../../models/ContactRight.model.js';
import { ownerConsentOf } from '../contact-rights.js';
import { scopeFor } from '../tenant-scope.js';

// REV-298: the owner's consent behind the studio's active right, on a throw-away in-memory MongoDB
let mongo: MongoMemoryServer;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('rights'));
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await ContactRight.deleteMany({});
});

const DAY = 86_400_000;
const studio = new Types.ObjectId();
const otherStudio = new Types.ObjectId();
const business = new Types.ObjectId();
const requestId = new Types.ObjectId();
const now = new Date();

const right = (extra: Record<string, unknown> = {}) =>
  ContactRight.create({
    tenantId: studio,
    businessId: business,
    leadId: new Types.ObjectId(),
    source: 'MIGRATION',
    grantedAt: new Date(now.getTime() - DAY),
    expiresAt: new Date(now.getTime() + 10 * DAY),
    cooldownUntil: new Date(now.getTime() + 20 * DAY),
    ...extra,
  });

describe('ownerConsentOf (REV-298)', () => {
  const scope = scopeFor(studio);

  it('finds the consent a right was made under', async () => {
    await right({ source: 'INBOUND', ownerRequestId: requestId });
    expect(await ownerConsentOf(scope, business, now)).toEqual({
      ownerRequestId: String(requestId),
    });
  });

  it('finds it on the holder right the consent was linked to', async () => {
    await right({ ownerRequestId: requestId });
    expect(await ownerConsentOf(scope, business, now)).not.toBeNull();
  });

  it('is null for a right the studio added or bought itself', async () => {
    await right({ source: 'ADD_LEAD' });
    await right({ source: 'PURCHASE', grantedAt: new Date(now.getTime() - 2 * DAY) });
    expect(await ownerConsentOf(scope, business, now)).toBeNull();
  });

  it('is null once the right with the consent expired or ended', async () => {
    await right({ ownerRequestId: requestId, expiresAt: new Date(now.getTime() - 1000) });
    expect(await ownerConsentOf(scope, business, now)).toBeNull();
    await ContactRight.deleteMany({});
    await right({
      ownerRequestId: requestId,
      endedAt: new Date(now.getTime() - 1000),
      endReason: 'opted_out',
    });
    expect(await ownerConsentOf(scope, business, now)).toBeNull();
  });

  it("never reads another studio's consent", async () => {
    await right({ tenantId: otherStudio, source: 'INBOUND', ownerRequestId: requestId });
    expect(await ownerConsentOf(scope, business, now)).toBeNull();
  });

  it('is null for a lead without a business', async () => {
    await right({ ownerRequestId: requestId });
    expect(await ownerConsentOf(scope, undefined, now)).toBeNull();
  });
});
