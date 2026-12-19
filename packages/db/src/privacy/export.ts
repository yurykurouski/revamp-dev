import type { Model, Types } from 'mongoose';
import type { IPrivacyExport } from '@revamp/shared-types';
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
import { User } from '../models/User.model.js';
import type { SubjectData } from './find.js';

/**
 * REV-295: the personal fields of every record that holds the subject, as plain JSON for an access or portability
 * answer. Each collection has an allow-list of fields, so a credential or secret can never leak by a new field
 * being added to a model: password hashes, invitation and confirmation token hashes, the raw withdrawal and
 * confirmation links in the outbox text, and Stripe client secrets are not on any list. The suppression list is named
 * by the notes only (it holds hashes of addresses, no field a person could read).
 */

export const EXPORT_LIMIT = 10_000;

/** Fields to read per collection (Mongo projection; a dotted path reads that sub-field) */
const FIELDS: Record<string, string> = {
  users: 'email name createdAt',
  memberships: 'organizationId role createdAt',
  invitations: 'organizationId email role createdAt expiresAt acceptedAt revokedAt',
  organizations: 'name sender',
  businesses: 'domain originalUrl businessName niche city optedOutAt createdAt',
  leads:
    'tenantId businessId businessName originalUrl domain niche city contactEmail contactPhone ownerName ownerConsentEmail status source createdAt',
  audits: 'leadId businessId status scores extractedContacts createdAt completedAt',
  mvpprojects: 'tenantId leadId previewSlug fullPreviewUrl generatedAt createdAt',
  emailcampaigns:
    'tenantId leadId recipientEmail senderEmail senderName subject bodyPlainText status approvedAt sentAt outbox.from outbox.to outbox.subject createdAt',
  analyticsevents: 'tenantId leadId campaignId eventType ipHash userAgent timestamp',
  ownerrequests:
    'businessId domain niche city status requesterIpHash confirmation.email confirmation.sentAt confirmation.confirmedAt consent.at consent.textVersion consent.language consent.text consent.email consent.source consent.ipHash consent.placement consent.withdrawnAt erasedAt createdAt',
  platformemails: 'kind to subject ownerRequestId createdAt',
  contactrights:
    'tenantId businessId leadId source grantedAt expiresAt endedAt endReason ownerRequestId',
  lots: 'businessId niche city priceCents currency band status origin ownerRequestId createdAt',
  lotreservations:
    'tenantId lotId businessId userId amountCents currency status paidAt refundReason createdAt',
  ledgerentries: 'tenantId reservationId lotId type amountCents currency reason createdAt',
  rightrefunds:
    'tenantId rightId reservationId businessId amountCents currency cause status createdAt',
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- one lookup over unrelated models
const MODELS: Record<string, Model<any>> = {
  users: User,
  memberships: Membership,
  invitations: Invitation,
  organizations: Organization,
  businesses: Business,
  leads: Lead,
  audits: Audit,
  mvpprojects: MvpProject,
  emailcampaigns: EmailCampaign,
  analyticsevents: AnalyticsEvent,
  ownerrequests: OwnerRequest,
  platformemails: PlatformEmail,
  contactrights: ContactRight,
  lots: Lot,
  lotreservations: LotReservation,
  ledgerentries: LedgerEntry,
  rightrefunds: RightRefund,
};

const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

async function rowsOf(
  collection: string,
  ids: Types.ObjectId[],
): Promise<Record<string, unknown>[]> {
  if (ids.length === 0) return [];
  const docs = await MODELS[collection]!.find(
    { _id: { $in: ids.slice(0, EXPORT_LIMIT) } },
    FIELDS[collection],
  )
    .lean()
    .exec();
  return docs.map((doc) => {
    const rest = plain(doc) as Record<string, unknown>;
    const id = String(rest._id);
    delete rest._id;
    delete rest.__v;
    return { id, ...rest };
  });
}

export async function exportSubjectData(
  data: SubjectData,
): Promise<Omit<IPrivacyExport, 'requestId'>> {
  const collections: Record<string, Record<string, unknown>[]> = {};
  for (const [name, ids] of Object.entries(data.matches)) {
    const rows = await rowsOf(name, ids);
    if (rows.length > 0) collections[name] = rows;
  }
  const retained: Record<string, Record<string, unknown>[]> = {};
  for (const [name, ids] of Object.entries(data.retained)) {
    const rows = await rowsOf(name, ids);
    if (rows.length > 0) retained[name] = rows;
  }
  const notes = [
    'Credentials are not exported: password hashes, invitation and confirmation tokens, the raw links in platform emails, payment secrets.',
    `Each collection lists at most ${EXPORT_LIMIT} records.`,
    'ipHash and requesterIpHash are keyed hashes of an IP address; they identify no one without the server key.',
    'Payment, ledger and refund records are kept as accounting records; they hold ids and amounts only.',
  ];
  if (data.suppressed > 0)
    notes.push(
      'The address is on the opt-out list as a one-way hash; the list holds no readable data and is never erased.',
    );
  return {
    subject: data.subject,
    generatedAt: new Date().toISOString(),
    collections,
    retained,
    notes,
  };
}
