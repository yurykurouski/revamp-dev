import {
  ChangeMemberRoleSchema,
  CreateInvitationSchema,
  CreatedInvitationWireSchema,
  ErrorResponseWireSchema,
  ObjectIdWireSchema,
  OrganizationMembersWireSchema,
  SenderViewWireSchema,
  StudioSenderSchema,
  wire,
} from '@revamp/validation';
import { lines } from '../define.js';
import type { OperationDef } from '../types.js';

export const organizationOperations: OperationDef[] = [
  {
    method: 'get',
    path: '/organization/members',
    tag: 'Organization',
    operationId: 'listMembers',
    summary: 'Members and pending invitations of the studio',
    responses: {
      '200': {
        description: 'Members and invitations that are still valid (without their tokens)',
        content: { 'application/json': { schema: wire.envelope(OrganizationMembersWireSchema) } },
      },
      '401': 'Unauthenticated',
      '403': 'Forbidden',
    },
  },
  {
    method: 'post',
    path: '/organization/invitations',
    tag: 'Organization',
    operationId: 'createInvitation',
    summary: 'Invite a person to the studio',
    description:
      'A pending invitation to the same address is revoked. The token is returned **once**; only its SHA-256 is stored.',
    body: {
      required: true,
      schema: CreateInvitationSchema,
      example: { email: 'operator@studio.example', role: 'operator' },
    },
    responses: {
      '201': {
        description: 'Invitation created; build the join link `/invite/<token>` from the token',
        content: { 'application/json': { schema: wire.envelope(CreatedInvitationWireSchema) } },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '409': {
        description: '`ALREADY_MEMBER`: the address already belongs to a member',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'delete',
    path: '/organization/invitations/{id}',
    tag: 'Organization',
    operationId: 'revokeInvitation',
    summary: 'Revoke a pending invitation',
    parameters: ['ObjectIdPath'],
    responses: {
      '200': 'Ok',
      '400': 'InvalidId',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': 'InvitationNotFound',
    },
  },
  {
    method: 'put',
    path: '/organization/sender',
    tag: 'Organization',
    operationId: 'setStudioSender',
    summary: "Set the studio's outreach sender (owners)",
    description: lines(
      'Name and address every outreach email of the studio goes out under (REV-221). It can be changed, not removed.',
      'Approving outreach and test sends need it. Delivery is simulated: nothing leaves the platform.',
    ),
    body: {
      required: true,
      schema: StudioSenderSchema,
      example: { name: 'Smile Studio', address: 'hello@smile-studio.example' },
    },
    responses: {
      '200': {
        description: 'The sender as saved',
        content: {
          'application/json': {
            schema: wire.envelope(SenderViewWireSchema),
            example: {
              success: true,
              data: {
                configured: true,
                name: 'Smile Studio',
                address: 'hello@smile-studio.example',
              },
            },
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
    },
  },
  {
    method: 'patch',
    path: '/organization/members/{userId}',
    tag: 'Organization',
    operationId: 'changeMemberRole',
    summary: "Change a member's role",
    parameters: [
      {
        name: 'userId',
        in: 'path',
        required: true,
        description: "The member's user id (24-character hexadecimal ObjectId)",
        schema: ObjectIdWireSchema,
      },
    ],
    body: { required: true, schema: ChangeMemberRoleSchema, example: { role: 'viewer' } },
    responses: {
      '200': 'Ok',
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': 'MemberNotFound',
      '409': 'LastOwner',
    },
  },
  {
    method: 'delete',
    path: '/organization/members/{userId}',
    tag: 'Organization',
    operationId: 'removeMember',
    summary: 'Remove a member from the studio (the account stays)',
    parameters: [
      {
        name: 'userId',
        in: 'path',
        required: true,
        description: "The member's user id (24-character hexadecimal ObjectId)",
        schema: ObjectIdWireSchema,
      },
    ],
    responses: {
      '200': 'Ok',
      '400': 'InvalidId',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': 'MemberNotFound',
      '409': 'LastOwner',
    },
  },
];
