import mongoose, { Types, type ClientSession } from 'mongoose';
import type {
  LeadStatus,
  PrivacyCollection,
  PrivacyRetainedCollection,
} from '@revamp/shared-types';
import { hashAddress } from '../address-hash.js';
import { Audit } from '../models/Audit.model.js';
import { AnalyticsEvent } from '../models/AnalyticsEvent.model.js';
import { ContactRight } from '../models/ContactRight.model.js';
import { EmailCampaign } from '../models/EmailCampaign.model.js';
import { Invitation } from '../models/Invitation.model.js';
import { Lead } from '../models/Lead.model.js';
import { Lot } from '../models/Lot.model.js';
import { LotReservation } from '../models/LotReservation.model.js';
import { Membership } from '../models/Membership.model.js';
import { MvpProject } from '../models/MvpProject.model.js';
import { Organization } from '../models/Organization.model.js';
import { OwnerRequest } from '../models/OwnerRequest.model.js';
import { PlatformEmail } from '../models/PlatformEmail.model.js';
import { SuppressedAddress } from '../models/SuppressedAddress.model.js';
import { User } from '../models/User.model.js';
import type { StorageTarget } from './subject.js';

/**
 * REV-295: the erase and anonymise operations of the data-subject tool, one per kind of record. Each runs in its own
 * transaction, is idempotent (a second call finds nothing to change) and returns what it did; the caller deletes the
 * returned storage objects after the commit (`StorageDeleter`), so a storage failure never rolls the database back.
 *
 * What an erasure never touches: `ledgerentries`, `lotreservations`, `rightrefunds` and `lots` (accounting, five years,
 * ids and amounts only: none holds an address), `contactrights` (the proof a studio holds), `suppressedaddresses` (the
 * opt-out must keep working) and the `Business` document (the registry and the opt-out need its domain and name).
 */

type Collection = PrivacyCollection | PrivacyRetainedCollection;

/** What one operation changed: ids per collection, and the stored objects to remove */
export interface EraseDelta {
  deleted: Partial<Record<Collection, Types.ObjectId[]>>;
  anonymised: Partial<Record<Collection, Types.ObjectId[]>>;
  storage: StorageTarget[];
}

export const emptyDelta = (): EraseDelta => ({ deleted: {}, anonymised: {}, storage: [] });

export function addToDelta(
  delta: EraseDelta,
  mode: 'deleted' | 'anonymised',
  collection: Collection,
  ids: (Types.ObjectId | string)[],
): void {
  if (ids.length === 0) return;
  const list = (delta[mode][collection] ??= []);
  for (const id of ids) list.push(new Types.ObjectId(String(id)));
}

export function mergeDelta(into: EraseDelta, from: EraseDelta): void {
  for (const mode of ['deleted', 'anonymised'] as const)
    for (const [collection, ids] of Object.entries(from[mode]))
      addToDelta(into, mode, collection as Collection, ids ?? []);
  into.storage.push(...from.storage);
}

/** Marks a lead whose personal data was removed but whose row stays (a right or reservation points at it) */
export const LEAD_ERASED_TAG = 'privacy-erased';

const LIVE_RESERVATION_STATUSES = ['PENDING', 'PAID', 'REFUNDING'] as const;

const transaction = async <T>(work: (session: ClientSession) => Promise<T>): Promise<T> => {
  let result!: T;
  await mongoose.connection.transaction(async (session) => {
    result = await work(session);
  });
  return result;
};

async function referencedAuditIds(
  auditIds: Types.ObjectId[],
  session: ClientSession,
): Promise<Set<string>> {
  if (auditIds.length === 0) return new Set();
  const [lots, reservations, requests] = await Promise.all([
    Lot.find({ auditId: { $in: auditIds } }, { auditId: 1 }, { session }).lean(),
    LotReservation.find({ auditId: { $in: auditIds } }, { auditId: 1 }, { session }).lean(),
    OwnerRequest.find({ auditId: { $in: auditIds } }, { auditId: 1 }, { session }).lean(),
  ]);
  return new Set([...lots, ...reservations, ...requests].map((doc) => String(doc.auditId)));
}

/** The fields of an audit that hold the site's contacts and screenshots; the scores and measurements stay */
const AUDIT_PERSONAL_UNSET = {
  extractedContacts: '',
  screenshotUrls: '',
  desktopScreenshotUrl: '',
  mobileScreenshotUrl: '',
} as const;

export interface EraseLeadOptions {
  /**
   * Statuses a lead may move to `REJECTED` from (`leadStatusesInto('REJECTED')`, the state table): a lead that stays
   * because a right or reservation points at it is closed, so no pipeline step picks it up again.
   */
  rejectableStatuses?: readonly LeadStatus[];
}

/**
 * Deletes a lead and everything it owns: audits, MVP project, campaign with its outbox and analytics events. Exceptions,
 * decided conservatively (nothing a live right or lot depends on is lost):
 *  - an audit that a lot, a reservation or an owner request names stays, stripped of contacts and screenshot links;
 *  - a lead that a contact right or a reservation names stays as a shell: business name replaced, contact fields,
 *    owner name, draft and links removed, status closed, tagged `privacy-erased`.
 * The returned storage targets are the lead's screenshots, its MVP pages (every version) and its comparison banner.
 */
export async function eraseLead(
  leadId: Types.ObjectId | string,
  options: EraseLeadOptions = {},
): Promise<EraseDelta> {
  const id = new Types.ObjectId(String(leadId));
  const delta = emptyDelta();
  await transaction(async (session) => {
    const lead = await Lead.findById(id, null, { session }).lean();
    if (!lead || lead.tags?.includes(LEAD_ERASED_TAG)) return;

    const [campaigns, mvps, audits] = await Promise.all([
      EmailCampaign.find({ leadId: id }, { _id: 1 }, { session }).lean(),
      MvpProject.find({ leadId: id }, { _id: 1, previewSlug: 1 }, { session }).lean(),
      Audit.find({ leadId: id }, { _id: 1 }, { session }).lean(),
    ]);
    const campaignIds = campaigns.map((c) => c._id);
    const mvpIds = mvps.map((m) => m._id);
    const kept = await referencedAuditIds(
      audits.map((a) => a._id),
      session,
    );
    const deletableAudits = audits.filter((a) => !kept.has(String(a._id))).map((a) => a._id);
    const keptAudits = audits.filter((a) => kept.has(String(a._id))).map((a) => a._id);

    const events = await AnalyticsEvent.find(
      {
        $or: [
          { leadId: id },
          { campaignId: { $in: campaignIds } },
          { mvpProjectId: { $in: mvpIds } },
        ],
      },
      { _id: 1 },
      { session },
    ).lean();
    await AnalyticsEvent.deleteMany({ _id: { $in: events.map((e) => e._id) } }, { session });
    await EmailCampaign.deleteMany({ _id: { $in: campaignIds } }, { session });
    await MvpProject.deleteMany({ _id: { $in: mvpIds } }, { session });
    await Audit.deleteMany({ _id: { $in: deletableAudits } }, { session });
    if (keptAudits.length > 0)
      await Audit.updateMany(
        { _id: { $in: keptAudits } },
        { $unset: AUDIT_PERSONAL_UNSET },
        { session },
      );

    const pointedAt =
      Boolean(await ContactRight.exists({ leadId: id }).session(session)) ||
      Boolean(await LotReservation.exists({ leadId: id }).session(session));
    if (pointedAt) {
      await Lead.updateOne(
        { _id: id },
        {
          $set: {
            businessName: 'Erased lead',
            originalUrl: `https://${lead.domain}`,
          },
          $addToSet: { tags: LEAD_ERASED_TAG },
          $unset: {
            contactEmail: '',
            contactPhone: '',
            phoneE164: '',
            ownerName: '',
            ownerConsentEmail: '',
            externalId: '',
            outreachDraft: '',
            outreachError: '',
            previewUrl: '',
            comparisonBannerUrl: '',
          },
        },
        { session },
      );
      if (options.rejectableStatuses && options.rejectableStatuses.length > 0)
        await Lead.updateOne(
          { _id: id, status: { $in: [...options.rejectableStatuses] } },
          { $set: { status: 'REJECTED' } },
          { session },
        );
      addToDelta(delta, 'anonymised', 'leads', [id]);
    } else {
      await Lead.deleteOne({ _id: id }, { session });
      addToDelta(delta, 'deleted', 'leads', [id]);
    }
    addToDelta(
      delta,
      'deleted',
      'analyticsevents',
      events.map((e) => e._id),
    );
    addToDelta(delta, 'deleted', 'emailcampaigns', campaignIds);
    addToDelta(delta, 'deleted', 'mvpprojects', mvpIds);
    addToDelta(delta, 'deleted', 'audits', deletableAudits);
    addToDelta(delta, 'anonymised', 'audits', keptAudits);

    delta.storage.push({ bucket: 'assets', prefix: `screenshots/${String(id)}/` });
    for (const mvp of mvps) {
      delta.storage.push({ bucket: 'demos', prefix: `v/${mvp.previewSlug}/` });
      delta.storage.push({ bucket: 'assets', key: `banners/${mvp.previewSlug}.webp` });
    }
  });
  return delta;
}

/**
 * Removes the platform's own audits of a business (those with no lead) when no lot, reservation or owner request names
 * them; an audit that is named stays with its contacts removed. The `Business` document, its domain, its name and
 * `optedOutAt` stay: the registry and the opt-out need them.
 */
export async function anonymiseBusiness(businessId: Types.ObjectId | string): Promise<EraseDelta> {
  const id = new Types.ObjectId(String(businessId));
  const delta = emptyDelta();
  await transaction(async (session) => {
    const audits = await Audit.find(
      { businessId: id, leadId: { $exists: false } },
      { _id: 1, extractedContacts: 1, screenshotUrls: 1 },
      { session },
    ).lean();
    if (audits.length === 0) return;
    const kept = await referencedAuditIds(
      audits.map((a) => a._id),
      session,
    );
    const deletable = audits.filter((a) => !kept.has(String(a._id))).map((a) => a._id);
    await Audit.deleteMany({ _id: { $in: deletable } }, { session });
    const withContacts = audits
      .filter((a) => kept.has(String(a._id)) && a.extractedContacts !== undefined)
      .map((a) => a._id);
    if (withContacts.length > 0) {
      await Audit.updateMany(
        { _id: { $in: withContacts } },
        { $unset: { extractedContacts: '' } },
        { session },
      );
      addToDelta(delta, 'anonymised', 'audits', withContacts);
    }
    addToDelta(delta, 'deleted', 'audits', deletable);
    // The platform's screenshots of the business live under one folder; it goes only when no audit still links to it
    if (deletable.length === audits.length)
      delta.storage.push({ bucket: 'assets', prefix: `screenshots/business-${String(id)}/` });
  });
  return delta;
}

/** Whether a right or lot that is still in force depends on the consent of this request */
async function consentIsLive(
  requestId: Types.ObjectId,
  now: Date,
  session: ClientSession,
): Promise<boolean> {
  const [right, lot] = await Promise.all([
    ContactRight.exists({
      ownerRequestId: requestId,
      endedAt: { $exists: false },
      expiresAt: { $gt: now },
    }).session(session),
    Lot.exists({ ownerRequestId: requestId, live: true }).session(session),
  ]);
  return Boolean(right || lot);
}

/**
 * Deletes an owner request and the platform emails written for it, with its prototype page. When its consent is the
 * proof of a right or lot in force, the request stays instead: both addresses become `erased:<SHA-256 of the address>`,
 * the prototype is removed, `erasedAt` is set, and the address goes on the suppression list (it is a hash, and the
 * withdrawal link still reaches the opt-out). Consent text, time, version, language, price and the IP hashes stay.
 */
export async function eraseOwnerRequest(
  requestId: Types.ObjectId | string,
  now: Date = new Date(),
): Promise<EraseDelta> {
  const id = new Types.ObjectId(String(requestId));
  const delta = emptyDelta();
  await transaction(async (session) => {
    const request = await OwnerRequest.findById(id, null, { session }).lean();
    if (!request || request.erasedAt) return;
    const emails = await PlatformEmail.find({ ownerRequestId: id }, { _id: 1 }, { session }).lean();
    await PlatformEmail.deleteMany({ ownerRequestId: id }, { session });
    addToDelta(
      delta,
      'deleted',
      'platformemails',
      emails.map((e) => e._id),
    );
    if (request.preview?.storagePath)
      delta.storage.push({ bucket: 'demos', key: request.preview.storagePath });

    const live = request.consent && (await consentIsLive(id, now, session));
    if (!live) {
      await OwnerRequest.deleteOne({ _id: id }, { session });
      addToDelta(delta, 'deleted', 'ownerrequests', [id]);
      return;
    }
    const address = request.consent?.email ?? request.confirmation?.email;
    const set: Record<string, unknown> = { erasedAt: now };
    if (request.confirmation?.email)
      set['confirmation.email'] = `erased:${hashAddress(request.confirmation.email)}`;
    if (request.consent?.email)
      set['consent.email'] = `erased:${hashAddress(request.consent.email)}`;
    const update: Record<string, unknown> = { $set: set };
    if (request.preview) {
      set['preview.deletedAt'] = now;
      // REV-302: a standards offer carries the audit's phone, email and address in its snippets
      update['$unset'] = {
        'preview.storagePath': '',
        'preview.url': '',
        'preview.kind': '',
        'preview.reasons': '',
        'preview.standards': '',
      };
    }
    await OwnerRequest.updateOne({ _id: id }, update, { session, timestamps: false });
    // READY to DELETED (in the table); atomic on the one status it moves from
    await OwnerRequest.updateOne(
      { _id: id, 'preview.status': 'READY' },
      { $set: { 'preview.status': 'DELETED' } },
      { session, timestamps: false },
    );
    if (address)
      await SuppressedAddress.updateOne(
        { hash: hashAddress(address) },
        { $setOnInsert: { hash: hashAddress(address) } },
        { upsert: true, session },
      );
    addToDelta(delta, 'anonymised', 'ownerrequests', [id]);
  });
  return delta;
}

export type UserBlockReason = 'sole_owner_with_members' | 'live_reservations' | 'self';

/**
 * Why an account cannot be anonymised now, empty when it can: it is the account of the person who asks (the admin would
 * lock themself out), it has a payment in flight, or it is the only owner of a studio that has other members or payments
 * in flight (the studio would be left without anyone who can run it).
 */
export async function userBlockReasons(
  userId: Types.ObjectId | string,
  actorUserId?: Types.ObjectId | string,
  session?: ClientSession,
): Promise<UserBlockReason[]> {
  const id = new Types.ObjectId(String(userId));
  const reasons = new Set<UserBlockReason>();
  if (actorUserId && String(actorUserId) === String(id)) reasons.add('self');
  if (
    await LotReservation.exists({
      userId: id,
      status: { $in: [...LIVE_RESERVATION_STATUSES] },
    }).session(session ?? null)
  )
    reasons.add('live_reservations');
  const owned = await Membership.find({ userId: id, role: 'owner' }, null, { session }).lean();
  for (const own of owned) {
    const otherOwners = await Membership.countDocuments(
      { organizationId: own.organizationId, role: 'owner', userId: { $ne: id } },
      { session },
    );
    if (otherOwners > 0) continue;
    const others = await Membership.countDocuments(
      { organizationId: own.organizationId, userId: { $ne: id } },
      { session },
    );
    if (others > 0) reasons.add('sole_owner_with_members');
    if (
      await LotReservation.exists({
        tenantId: own.organizationId,
        status: { $in: [...LIVE_RESERVATION_STATUSES] },
      }).session(session ?? null)
    )
      reasons.add('live_reservations');
  }
  return [...reasons];
}

/**
 * Closes a studio account: memberships and invitations to its address are deleted, the email becomes
 * `erased-<id>@invalid.local`, the name and the password hash are dropped. Sign-in then fails, and `requireAuth` (which
 * reads the membership on every request) refuses an old token. A studio left without members loses its sender address.
 * Records the user created (invitations they sent, interests, reservations, ledger rows) keep the id only. Throws
 * nothing for a missing or already erased user; the caller checks `userBlockReasons` first.
 */
export async function anonymiseUser(userId: Types.ObjectId | string): Promise<EraseDelta> {
  const id = new Types.ObjectId(String(userId));
  const delta = emptyDelta();
  await transaction(async (session) => {
    const user = await User.findById(id, { email: 1 }, { session }).lean();
    if (!user || user.email === erasedUserEmail(id)) return;
    const memberships = await Membership.find(
      { userId: id },
      { _id: 1, organizationId: 1 },
      { session },
    ).lean();
    await Membership.deleteMany({ userId: id }, { session });
    addToDelta(
      delta,
      'deleted',
      'memberships',
      memberships.map((m) => m._id),
    );

    const invitations = await Invitation.find(
      { email: user.email },
      { _id: 1 },
      { session },
    ).lean();
    await Invitation.deleteMany({ _id: { $in: invitations.map((i) => i._id) } }, { session });
    addToDelta(
      delta,
      'deleted',
      'invitations',
      invitations.map((i) => i._id),
    );

    for (const membership of memberships) {
      if (
        (await Membership.countDocuments(
          { organizationId: membership.organizationId },
          { session },
        )) > 0
      )
        continue;
      const cleared = await Organization.updateOne(
        { _id: membership.organizationId, sender: { $exists: true } },
        { $unset: { sender: '' } },
        { session },
      );
      if (cleared.modifiedCount > 0)
        addToDelta(delta, 'anonymised', 'organizations', [membership.organizationId]);
    }
    await User.updateOne(
      { _id: id },
      { $set: { email: erasedUserEmail(id), passwordHash: 'erased' }, $unset: { name: '' } },
      { session },
    );
    addToDelta(delta, 'anonymised', 'users', [id]);
  });
  return delta;
}

export const erasedUserEmail = (userId: Types.ObjectId | string): string =>
  `erased-${String(userId)}@invalid.local`;

/** Removes the sender (name and address) of a studio whose sender is the address being erased */
export async function eraseOrganizationSender(
  organizationId: Types.ObjectId | string,
): Promise<EraseDelta> {
  const delta = emptyDelta();
  const result = await Organization.updateOne(
    { _id: organizationId, sender: { $exists: true } },
    { $unset: { sender: '' } },
  );
  if (result.modifiedCount > 0) addToDelta(delta, 'anonymised', 'organizations', [organizationId]);
  return delta;
}

/** Deletes pending or past invitations; the token hash goes with them */
export async function eraseInvitations(
  invitationIds: (Types.ObjectId | string)[],
): Promise<EraseDelta> {
  const delta = emptyDelta();
  if (invitationIds.length === 0) return delta;
  const found = await Invitation.find({ _id: { $in: invitationIds } }, { _id: 1 }).lean();
  await Invitation.deleteMany({ _id: { $in: found.map((i) => i._id) } });
  addToDelta(
    delta,
    'deleted',
    'invitations',
    found.map((i) => i._id),
  );
  return delta;
}

/** Deletes outbox messages the request deletions did not already remove (an address that matched on its own) */
export async function erasePlatformEmails(
  emailIds: (Types.ObjectId | string)[],
): Promise<EraseDelta> {
  const delta = emptyDelta();
  if (emailIds.length === 0) return delta;
  const found = await PlatformEmail.find({ _id: { $in: emailIds } }, { _id: 1 }).lean();
  await PlatformEmail.deleteMany({ _id: { $in: found.map((e) => e._id) } });
  addToDelta(
    delta,
    'deleted',
    'platformemails',
    found.map((e) => e._id),
  );
  return delta;
}
