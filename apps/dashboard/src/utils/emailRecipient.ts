import type { ILeadItem } from '../api/client.js';

export interface EmailRecipient {
  name: string;
  address: string;
}

/**
 * Who the approval would email (REV-301): the lead's stored contact address, named by the owner
 * or else the business. `null` when the lead has no address; never the phone number and never an
 * address built from the domain.
 */
export const recipientOf = (
  lead: Pick<ILeadItem, 'businessName' | 'ownerName' | 'contactEmail'>,
): EmailRecipient | null => {
  const address = lead.contactEmail?.trim();
  if (!address) return null;
  return { name: lead.ownerName?.trim() || lead.businessName, address };
};
