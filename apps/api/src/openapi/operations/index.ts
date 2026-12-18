import type { OperationDef } from '../types.js';
import { healthOperations } from './health.js';
import { documentationOperations } from './documentation.js';
import { authOperations } from './auth.js';
import { organizationOperations } from './organization.js';
import { invitationOperations } from './invitations.js';
import { leadOperations } from './leads.js';
import { auditOperations } from './audits.js';
import { mvpOperations } from './mvp.js';
import { outreachOperations } from './outreach.js';
import { analyticsOperations } from './analytics.js';
import { discoveryOperations } from './discovery.js';
import { trackingOperations } from './tracking.js';
import { purchaseOperations } from './purchases.js';
import { interestOperations } from './interests.js';
import { lotOperations } from './lots.js';
import { adminOperations } from './admin.js';
import { ownerCheckOperations } from './owner-check.js';

/** Every operation of the API, in the order of the tags of the document (one entry per Express route) */
export const OPERATIONS: readonly OperationDef[] = [
  ...healthOperations,
  ...documentationOperations,
  ...authOperations,
  ...organizationOperations,
  ...invitationOperations,
  ...leadOperations,
  ...auditOperations,
  ...mvpOperations,
  ...outreachOperations,
  ...analyticsOperations,
  ...discoveryOperations,
  ...trackingOperations,
  ...ownerCheckOperations,
  ...lotOperations,
  ...purchaseOperations,
  ...interestOperations,
  ...adminOperations,
];
