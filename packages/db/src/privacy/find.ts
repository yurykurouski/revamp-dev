import { Types } from 'mongoose';
import type {
  IPrivacySubject,
  PrivacyCollection,
  PrivacyRetainedCollection,
} from '@revamp/shared-types';
import { hashAddress } from '../address-hash.js';
import { Audit } from '../models/Audit.model.js';
import { AnalyticsEvent } from '../models/AnalyticsEvent.model.js';
import { Business } from '../models/Business.model.js';
import { ContactRight } from '../models/ContactRight.model.js';
import { EmailCampaign } from '../models/EmailCampaign.model.js';
import { Invitation } from '../models/Invitation.model.js';
import { Lead } from '../models/Lead.model.js';
import { LedgerEntry } from '../models/LedgerEntry.model.js';
import { Lot } from '../models/Lot.model.js';
import { LotReservation } from '../models/LotReservation.model.js';
import { Membership } from '../models/Membership.model.js';
import { MvpProject } from '../models/MvpProject.model.js';
import { Organization } from '../models/Organization.model.js';
import { OwnerRequest } from '../models/OwnerRequest.model.js';
import { PlatformEmail } from '../models/PlatformEmail.model.js';
import { RightRefund } from '../models/RightRefund.model.js';
import { SuppressedAddress } from '../models/SuppressedAddress.model.js';
import { User } from '../models/User.model.js';
import { exactCaseInsensitive, normaliseSubject } from './subject.js';

/** The ids behind every collection of a subject; `suppressedaddresses` is a count (a hash is never listed) */
export interface SubjectData {
  subject: IPrivacySubject;
  matches: Record<Exclude<PrivacyCollection, 'suppressedaddresses'>, Types.ObjectId[]>;
  suppressed: number;
  retained: Record<PrivacyRetainedCollection, Types.ObjectId[]>;
}

const ids = (docs: { _id: Types.ObjectId }[]): Types.ObjectId[] => docs.map((doc) => doc._id);
const distinct = (list: (Types.ObjectId | undefined | null)[]): Types.ObjectId[] => {
  const seen = new Map<string, Types.ObjectId>();
  for (const id of list) if (id) seen.set(String(id), id);
  return [...seen.values()];
};
const merge = (...lists: Types.ObjectId[][]): Types.ObjectId[] => distinct(lists.flat());

/**
 * REV-295: every record of every collection that holds the subject, found the way the code stores it (an email
 * lowercased, a domain canonical). Reads only; never filtered by studio, because the request is the platform's.
 *
 * An email matches a user, an invitation, a lead's `contactEmail` or `ownerConsentEmail`, a campaign's recipient, an
 * audit's extracted contact, an owner request's confirmation or consent address, an outbox message and a studio's
 * sender. A domain matches the shared business, the leads of that domain or business, their audits, an owner request
 * of the domain and the platform audits of the business. Children (audits, MVPs, campaigns, events) follow their lead.
 */
export async function findSubjectData(input: IPrivacySubject): Promise<SubjectData> {
  const subject = normaliseSubject(input);
  return subject.kind === 'email' ? findByEmail(subject.value) : findByDomain(subject.value);
}

async function childrenOfLeads(leadIds: Types.ObjectId[]) {
  const [mvps, campaigns] = await Promise.all([
    MvpProject.find({ leadId: { $in: leadIds } }, { _id: 1 }).lean(),
    EmailCampaign.find({ leadId: { $in: leadIds } }, { _id: 1 }).lean(),
  ]);
  const mvpIds = ids(mvps);
  const campaignIds = ids(campaigns);
  const events = await AnalyticsEvent.find(
    {
      $or: [
        { leadId: { $in: leadIds } },
        { campaignId: { $in: campaignIds } },
        { mvpProjectId: { $in: mvpIds } },
      ],
    },
    { _id: 1 },
  ).lean();
  return { mvpIds, campaignIds, eventIds: ids(events) };
}

async function retainedFor(input: {
  leadIds: Types.ObjectId[];
  businessIds: Types.ObjectId[];
  userIds: Types.ObjectId[];
  ownerRequestIds: Types.ObjectId[];
}): Promise<Record<PrivacyRetainedCollection, Types.ObjectId[]>> {
  const rights = await ContactRight.find(
    {
      $or: [
        { leadId: { $in: input.leadIds } },
        { businessId: { $in: input.businessIds } },
        { ownerRequestId: { $in: input.ownerRequestIds } },
      ],
    },
    { _id: 1 },
  ).lean();
  const lots = await Lot.find(
    {
      $or: [
        { businessId: { $in: input.businessIds } },
        { ownerRequestId: { $in: input.ownerRequestIds } },
      ],
    },
    { _id: 1 },
  ).lean();
  const reservations = await LotReservation.find(
    {
      $or: [
        { userId: { $in: input.userIds } },
        { leadId: { $in: input.leadIds } },
        { businessId: { $in: input.businessIds } },
        { rightId: { $in: ids(rights) } },
      ],
    },
    { _id: 1 },
  ).lean();
  const [ledger, refunds] = await Promise.all([
    LedgerEntry.find({ reservationId: { $in: ids(reservations) } }, { _id: 1 }).lean(),
    RightRefund.find(
      { $or: [{ rightId: { $in: ids(rights) } }, { reservationId: { $in: ids(reservations) } }] },
      { _id: 1 },
    ).lean(),
  ]);
  return {
    contactrights: ids(rights),
    lots: ids(lots),
    lotreservations: ids(reservations),
    ledgerentries: ids(ledger),
    rightrefunds: ids(refunds),
  };
}

async function findByEmail(email: string): Promise<SubjectData> {
  const anyCase = exactCaseInsensitive(email);
  const [users, invitations, organizations, campaignHits, requests] = await Promise.all([
    User.find({ email }, { _id: 1 }).lean(),
    Invitation.find({ email }, { _id: 1 }).lean(),
    Organization.find({ 'sender.address': email }, { _id: 1 }).lean(),
    EmailCampaign.find(
      { $or: [{ recipientEmail: email }, { 'outbox.to': anyCase }] },
      { leadId: 1 },
    ).lean(),
    OwnerRequest.find(
      { $or: [{ 'confirmation.email': email }, { 'consent.email': email }] },
      { _id: 1, businessId: 1 },
    ).lean(),
  ]);
  const userIds = ids(users);

  const auditHits = await Audit.find(
    { 'extractedContacts.email': anyCase },
    { _id: 1, leadId: 1, businessId: 1 },
  ).lean();
  const leads = await Lead.find(
    {
      $or: [
        { contactEmail: email },
        { ownerConsentEmail: email },
        { _id: { $in: distinct(campaignHits.map((c) => c.leadId)) } },
        { _id: { $in: distinct(auditHits.map((a) => a.leadId)) } },
      ],
    },
    { _id: 1, businessId: 1 },
  ).lean();
  const leadIds = ids(leads);
  const children = await childrenOfLeads(leadIds);
  const audits = await Audit.find(
    { $or: [{ leadId: { $in: leadIds } }, { _id: { $in: ids(auditHits) } }] },
    { _id: 1, businessId: 1 },
  ).lean();
  const ownerRequestIds = ids(requests);
  const platformEmails = await PlatformEmail.find(
    { $or: [{ to: email }, { ownerRequestId: { $in: ownerRequestIds } }] },
    { _id: 1 },
  ).lean();
  const businessIds = distinct([
    ...leads.map((l) => l.businessId),
    ...requests.map((r) => r.businessId),
    ...audits.map((a) => a.businessId),
  ]);
  const [memberships, suppressed] = await Promise.all([
    Membership.find({ userId: { $in: userIds } }, { _id: 1 }).lean(),
    SuppressedAddress.countDocuments({ hash: hashAddress(email) }),
  ]);

  return {
    subject: { kind: 'email', value: email },
    matches: {
      users: userIds,
      memberships: ids(memberships),
      invitations: ids(invitations),
      organizations: ids(organizations),
      businesses: businessIds,
      leads: leadIds,
      audits: ids(audits),
      mvpprojects: children.mvpIds,
      emailcampaigns: children.campaignIds,
      analyticsevents: children.eventIds,
      ownerrequests: ownerRequestIds,
      platformemails: ids(platformEmails),
    },
    suppressed,
    retained: await retainedFor({ leadIds, businessIds, userIds, ownerRequestIds }),
  };
}

async function findByDomain(domain: string): Promise<SubjectData> {
  const businesses = await Business.find({ domain }, { _id: 1 }).lean();
  const businessIds = ids(businesses);
  const [leads, requests] = await Promise.all([
    Lead.find(
      { $or: [{ domain }, { businessId: { $in: businessIds } }] },
      { _id: 1, businessId: 1 },
    ).lean(),
    OwnerRequest.find(
      { $or: [{ domain }, { businessId: { $in: businessIds } }] },
      { _id: 1, businessId: 1 },
    ).lean(),
  ]);
  const leadIds = ids(leads);
  const allBusinessIds = merge(
    businessIds,
    distinct(leads.map((l) => l.businessId)),
    distinct(requests.map((r) => r.businessId)),
  );
  const [children, audits, ownerPlatformEmails] = await Promise.all([
    childrenOfLeads(leadIds),
    Audit.find(
      { $or: [{ leadId: { $in: leadIds } }, { businessId: { $in: allBusinessIds } }] },
      { _id: 1 },
    ).lean(),
    PlatformEmail.find({ ownerRequestId: { $in: ids(requests) } }, { _id: 1 }).lean(),
  ]);
  return {
    subject: { kind: 'domain', value: domain },
    matches: {
      users: [],
      memberships: [],
      invitations: [],
      organizations: [],
      businesses: allBusinessIds,
      leads: leadIds,
      audits: ids(audits),
      mvpprojects: children.mvpIds,
      emailcampaigns: children.campaignIds,
      analyticsevents: children.eventIds,
      ownerrequests: ids(requests),
      platformemails: ids(ownerPlatformEmails),
    },
    suppressed: 0,
    retained: await retainedFor({
      leadIds,
      businessIds: allBusinessIds,
      userIds: [],
      ownerRequestIds: ids(requests),
    }),
  };
}
