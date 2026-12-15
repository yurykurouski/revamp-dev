import { z } from 'zod';
import { ObjectIdWireSchema, dateTime, email } from './common.js';
import { RoleWireSchema } from './auth.js';

export const InvitationWireSchema = z.object({
  id: ObjectIdWireSchema,
  email: email(),
  role: RoleWireSchema,
  expiresAt: dateTime(),
  createdAt: dateTime(),
});

export const CreatedInvitationWireSchema = z.object({
  invitation: InvitationWireSchema,
  token: z.string().describe('Shown once; build the link `/invite/<token>`'),
});

export const InvitationPreviewWireSchema = z.object({
  organizationName: z.string(),
  email: email(),
  role: RoleWireSchema,
  expiresAt: dateTime(),
});

export const OrganizationMembersWireSchema = z.object({
  members: z.array(
    z.object({
      userId: ObjectIdWireSchema,
      email: email(),
      name: z.string().optional(),
      role: RoleWireSchema,
      joinedAt: dateTime(),
    }),
  ),
  invitations: z.array(InvitationWireSchema),
});
