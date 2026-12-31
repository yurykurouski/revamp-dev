import { z } from 'zod';
import {
  ApprovalResultWireSchema,
  ApproveOutreachSchema,
  ErrorResponseWireSchema,
  LeadWireSchema,
  ObjectIdWireSchema,
  OutboxViewWireSchema,
  OutreachDraftSavedWireSchema,
  RejectOutreachSchema,
  SaveOutreachDraftSchema,
  SenderViewWireSchema,
  TestEmailOutreachSchema,
  TestEmailResultWireSchema,
  wire,
} from '@revamp/validation';
import { lines } from '../define.js';
import type { OperationDef } from '../types.js';

export const outreachOperations: OperationDef[] = [
  {
    method: 'get',
    path: '/outreach/pending',
    tag: 'Outreach',
    operationId: 'listPendingOutreach',
    summary: "Leads waiting for the operator's approval",
    description: 'Up to 50 leads in `NEEDS_APPROVAL`, most recently updated first.',
    responses: {
      '200': {
        description: 'Leads awaiting review',
        content: { 'application/json': { schema: wire.totalEnvelope(z.array(LeadWireSchema)) } },
      },
      '401': 'Unauthenticated',
    },
  },
  {
    method: 'get',
    path: '/outreach/sender',
    tag: 'Outreach',
    operationId: 'getStudioSender',
    summary: "The caller's studio sender (every role)",
    description:
      'The sender set by the studio owner (REV-221), or `configured false` when there is none yet.',
    responses: {
      '200': {
        description: 'The studio sender',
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
      '401': 'Unauthenticated',
    },
  },
  {
    method: 'get',
    path: '/outreach/{id}/outbox',
    tag: 'Outreach',
    operationId: 'getOutbox',
    summary: 'The simulated email recorded for a lead',
    description: lines(
      'Delivery is simulated (REV-221): the email worker records the final message (From the studio sender at send',
      'time, unsubscribe headers and footer, open pixel) instead of delivering it. Reading it writes nothing; it is not',
      'an open or a click.',
    ),
    parameters: ['ObjectIdPath'],
    responses: {
      '200': {
        description: 'The recorded message',
        content: {
          'application/json': {
            schema: wire.envelope(OutboxViewWireSchema),
          },
        },
      },
      '400': 'InvalidId',
      '401': 'Unauthenticated',
      '404': {
        description:
          "`LEAD_NOT_FOUND` (also another studio's lead) or `OUTBOX_NOT_FOUND` (no email recorded for the lead)",
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'put',
    path: '/outreach/{id}/draft',
    tag: 'Outreach',
    operationId: 'putOutreachDraft',
    summary: "Save the operator's outreach draft on the lead",
    description: lines(
      'Stores the draft as the editor holds it: `subject`, `preheader` and `body` as template text with its',
      '`{{variables}}`, not rendered (REV-196). Empty strings are allowed because a draft may be unfinished; approval',
      'keeps its own rules. Allowed only while the lead awaits approval (`NEEDS_APPROVAL`); the write is filtered on',
      'that status. It changes nothing else: not the lead status, not the campaign, no queue, and nothing is sent.',
      'The lead carries the draft as `outreachDraft`.',
    ),
    parameters: ['ObjectIdPath'],
    body: {
      required: true,
      schema: SaveOutreachDraftSchema,
      example: {
        subject: 'A new home page for Smile Dental Clinic',
        preheader: 'We rebuilt your page from your own content',
        body: 'Hello,\n\nWe built a prototype of your updated website:\n{{demoUrl}}\n\nBest regards',
      },
    },
    responses: {
      '200': {
        description: 'Saved',
        content: {
          'application/json': { schema: wire.envelope(OutreachDraftSavedWireSchema) },
        },
      },
      '400': {
        description: '`INVALID_ID` or `VALIDATION_ERROR`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': 'LeadNotFound',
      '409': {
        description: '`LEAD_NOT_AWAITING_APPROVAL`: the lead is not in `NEEDS_APPROVAL`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'post',
    path: '/outreach/{id}/approve',
    tag: 'Outreach',
    operationId: 'approveOutreach',
    summary: 'Approve the email (the Human-in-the-Loop gate)',
    description: lines(
      'The **only** way an email to a business is ever sent. Allowed only from `NEEDS_APPROVAL`. The lead moves to',
      '`SCHEDULED` and its `EmailCampaign` is written in one MongoDB transaction filtered on the status, so two',
      'approvals at once cannot both queue an email. The send is queued with a random delay of 15–45 s.',
      '',
      '`subject` and `body` are required (there is no default copy). `body` is plain text: it is stored as is and as',
      'escaped HTML with paragraphs and a hidden preheader. A country rule applies before anything is written (REV-298,',
      "`email-marketing-rules.ts`): Poland needs the owner's consent, Lithuania needs it or `recipientIsLegalPerson: true`",
      '(the operator confirms the business is a company, not a sole trader), every other country is allowed. The',
      'campaign stores the basis as `legalBasis`. If the send cannot be queued within 5 s, the lead and',
      'campaign go back to `NEEDS_APPROVAL` and the answer is `503 EMAIL_QUEUE_UNAVAILABLE`.',
    ),
    parameters: ['ObjectIdPath'],
    body: {
      required: true,
      schema: ApproveOutreachSchema,
      example: {
        subject: 'A new home page for Smile Dental Clinic',
        preheader: 'We rebuilt your page from your own content',
        recipientIsLegalPerson: true,
        body: 'Hello Anna,\n\nwe looked at smile-dental.example and made a faster, mobile-friendly version of your home page.\n\nBest regards,\nPixel Studio',
      },
    },
    responses: {
      '200': {
        description: 'Approved and queued',
        content: {
          'application/json': {
            schema: wire.envelope(ApprovalResultWireSchema, { message: true }),
            example: {
              success: true,
              message: 'Email approved by operator and queued for sending',
              data: {
                campaignId: '6740a8229d4e5a0012ab3610',
                leadId: '6740a1f09d4e5a0012ab35aa',
                jobId: '9',
                status: 'SCHEDULED',
                delayMs: 27311,
                approvedAt: '2026-11-22T10:40:00.000Z',
                subject: 'A new home page for Smile Dental Clinic',
                preheader: 'We rebuilt your page from your own content',
              },
            },
          },
        },
      },
      '400': {
        description: '`INVALID_ID` or `VALIDATION_ERROR` (missing subject or body)',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': 'LeadNotFound',
      '409': {
        description:
          "`LEAD_NOT_AWAITING_APPROVAL` (not in `NEEDS_APPROVAL`), `NO_CONTACT_EMAIL` (the lead has no email) `SENDER_NOT_CONFIGURED` (the studio has no sender), `BUSINESS_OPTED_OUT` (the business, or the lead's contact address under any business, asked not to be contacted; REV-227), `CONTACT_RIGHT_REQUIRED` (the studio holds no active right to contact the business; `details.expiredAt` when it had one; REV-226), `MARKETING_CONSENT_REQUIRED` (the lead is in Poland, which needs the owner's prior consent for a marketing email, and the studio's right was not made by the owner's consent; `details.country`; REV-298) or `LEGAL_PERSON_CONFIRMATION_REQUIRED` (the lead is in Lithuania without the owner's consent and the body lacks `recipientIsLegalPerson: true`; REV-298). Nothing is written or queued",
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            example: {
              success: false,
              error: {
                code: 'LEAD_NOT_AWAITING_APPROVAL',
                message: 'Only a lead awaiting approval can be approved; this lead is SCHEDULED.',
              },
            },
          },
        },
      },
      '503': {
        description:
          '`EMAIL_QUEUE_UNAVAILABLE`: nothing will be sent; the lead is back in review; `details.leadId`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'post',
    path: '/outreach/{id}/reject',
    tag: 'Outreach',
    operationId: 'rejectOutreach',
    summary: 'Reject the outreach (lead → REJECTED)',
    description:
      'Only before approval; the status filter makes the check and the update one atomic write.',
    parameters: ['ObjectIdPath'],
    body: {
      required: true,
      schema: RejectOutreachSchema,
      example: { reason: 'The site was rebuilt last month' },
    },
    responses: {
      '200': {
        description: 'Rejected',
        content: {
          'application/json': {
            schema: wire.envelope(
              z.object({
                campaignId: z.string().describe('The lead id (kept for compatibility)').optional(),
                leadId: ObjectIdWireSchema.optional(),
                status: z.enum(['REJECTED']).optional(),
                reason: z.string().optional(),
              }),
              { message: true },
            ),
          },
        },
      },
      '400': {
        description: '`INVALID_ID` or `VALIDATION_ERROR`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': 'LeadNotFound',
      '409': {
        description: '`LEAD_NOT_REJECTABLE`: outreach already approved, or the lead is closed',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'post',
    path: '/outreach/{id}/test',
    tag: 'Outreach',
    operationId: 'sendTestEmail',
    summary: "Simulate sending the current draft to the operator's own address",
    description: lines(
      'Goes to the operator, not to the business, so it skips the approval gate; it carries no tracking pixel and never',
      'changes the lead or its campaign. Delivery is simulated (REV-221): the message is rendered From the studio sender',
      'and nothing is delivered or stored. Waits up to 30 s for the email worker.',
    ),
    parameters: ['ObjectIdPath'],
    body: {
      required: true,
      schema: TestEmailOutreachSchema,
      example: {
        testEmail: 'owner@studio.example',
        subject: 'A new home page for Smile Dental Clinic',
        body: 'Hello Anna,\n\n…',
      },
    },
    responses: {
      '200': {
        description: 'Simulated, not delivered',
        content: {
          'application/json': {
            schema: wire.envelope(TestEmailResultWireSchema, { message: true }),
          },
        },
      },
      '400': {
        description: '`INVALID_ID` or `VALIDATION_ERROR`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': 'LeadNotFound',
      '409': {
        description:
          '`SENDER_NOT_CONFIGURED`: the studio has no sender yet; the owner sets it with `PUT /organization/sender`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '502': {
        description: '`EMAIL_SEND_FAILED`: the workers could not render the simulated message',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '503': 'QueueUnavailable',
      '504': {
        description:
          '`EMAIL_TEST_TIMEOUT`: the workers did not answer within 30 s (the waiting job is removed)',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
];
