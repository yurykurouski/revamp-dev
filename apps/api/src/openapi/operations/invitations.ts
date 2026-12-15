import {
  AuthSessionEnvelopeWireSchema,
  ErrorResponseWireSchema,
  InvitationPreviewWireSchema,
  JoinInvitationSchema,
  wire,
} from '@revamp/validation';
import type { OperationDef } from '../types.js';

export const invitationOperations: OperationDef[] = [
  {
    method: 'get',
    path: '/invitations/{token}',
    tag: 'Invitations',
    operationId: 'previewInvitation',
    summary: 'What the join page shows',
    description: 'Public; the token in the link is the secret.',
    public: true,
    parameters: ['InvitationToken'],
    responses: {
      '200': {
        description: 'The studio, address, role and expiry',
        content: {
          'application/json': {
            schema: wire.envelope(InvitationPreviewWireSchema),
            example: {
              success: true,
              data: {
                organizationName: 'Pixel Studio',
                email: 'operator@studio.example',
                role: 'operator',
                expiresAt: '2026-11-29T10:00:00.000Z',
              },
            },
          },
        },
      },
      '404': 'InvitationNotFound',
      '410': 'InvitationExpired',
    },
  },
  {
    method: 'post',
    path: '/invitations/{token}/join',
    tag: 'Invitations',
    operationId: 'joinInvitationWithPassword',
    summary: 'Join with the password of an existing account',
    description:
      'Public. For an invitee who already has an account with the invited address (also one removed from a studio, whose sign-in gives no studio).',
    public: true,
    parameters: ['InvitationToken'],
    body: {
      required: true,
      schema: JoinInvitationSchema,
      example: { password: 'correct-horse-9' },
    },
    responses: {
      '200': {
        description: 'Joined; a session of the invited studio',
        content: { 'application/json': { schema: AuthSessionEnvelopeWireSchema } },
      },
      '400': 'ValidationError',
      '401': {
        description: '`INVALID_CREDENTIALS`: wrong password or no account with the invited address',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '404': 'InvitationNotFound',
      '409': {
        description: '`ALREADY_MEMBER`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '410': 'InvitationExpired',
    },
  },
  {
    method: 'post',
    path: '/invitations/{token}/accept',
    tag: 'Invitations',
    operationId: 'acceptInvitation',
    summary: 'Accept an invitation while signed in',
    description: "The signed-in user's email must match the invitation; any role may accept.",
    parameters: ['InvitationToken'],
    responses: {
      '200': {
        description: 'Accepted; a session of the invited studio',
        content: { 'application/json': { schema: AuthSessionEnvelopeWireSchema } },
      },
      '401': 'Unauthenticated',
      '403': 'InvitationEmailMismatch',
      '404': 'InvitationNotFound',
      '409': {
        description: '`ALREADY_MEMBER`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '410': 'InvitationExpired',
    },
  },
];
