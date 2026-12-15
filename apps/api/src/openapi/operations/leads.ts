import { z } from 'zod';
import {
  AuditWireSchema,
  CreateLeadSchema,
  ErrorResponseWireSchema,
  GetLeadsQuerySchema,
  LeadListItemWireSchema,
  LeadStatsWireSchema,
  LeadWireSchema,
  ObjectIdWireSchema,
  PaginationWireSchema,
  wire,
} from '@revamp/validation';
import { lines, queryParameters } from '../define.js';
import type { OperationDef } from '../types.js';

export const leadOperations: OperationDef[] = [
  {
    method: 'get',
    path: '/leads',
    tag: 'Leads',
    operationId: 'listLeads',
    summary: 'List leads with filters and pagination',
    description: lines(
      'Offset pagination: `page` (from 1) and `limit` (1–100, default 20). `search` matches a case-insensitive substring',
      'of the business name, domain, contact email or city (special characters are escaped). Each lead carries a short MVP',
      'completeness summary (`completeness`) when it has an MVP. The dashboard loads every page with `limit=100`.',
    ),
    parameters: queryParameters(GetLeadsQuerySchema, {
      status: 'One lead status',
    }),
    responses: {
      '200': {
        description: 'One page of leads, one-page brochure sites first, then newest first',
        content: {
          'application/json': {
            schema: wire.pagedEnvelope(z.array(LeadListItemWireSchema), PaginationWireSchema),
            example: {
              success: true,
              data: [
                {
                  _id: '6740a1f09d4e5a0012ab35aa',
                  businessName: 'Smile Dental Clinic',
                  originalUrl: 'https://smile-dental.example',
                  domain: 'smile-dental.example',
                  niche: 'dental',
                  status: 'NEEDS_APPROVAL',
                  totalScore: 41,
                  tags: [],
                  completeness: {
                    status: 'verified',
                    score: 92,
                    hasCriticalIssues: false,
                    criticalIssues: [],
                  },
                  createdAt: '2026-11-22T10:20:00.000Z',
                  updatedAt: '2026-11-22T10:31:12.000Z',
                },
              ],
              pagination: { total: 37, page: 1, limit: 20, totalPages: 2 },
            },
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
    },
  },
  {
    method: 'post',
    path: '/leads',
    tag: 'Leads',
    operationId: 'createLead',
    summary: 'Add a lead and queue its audit',
    description: lines(
      'Finds or creates the shared business of the site. If the business already has a completed audit, the lead is',
      'created `AUDITED` with that audit and MVP generation is queued (`message` says so). Otherwise the lead and',
      'its first audit (`QUEUED`) are written in one transaction and the audit job is queued.',
      '',
      'If the queue does not accept the job within 5 s, the lead is moved to `AUDIT_FAILED` and the answer is',
      '`503 AUDIT_QUEUE_UNAVAILABLE` with `details.leadId`; retry with `POST /audits/trigger`.',
      'Without `contactEmail` the audit takes the email from the site; none is invented.',
      '',
      "Adding a lead claims the studio's exclusive right to contact the business (REV-225) in the same transaction:",
      '`CONTACT_RIGHT_DAYS` (14 days), then a cooldown of `CONTACT_COOLDOWN_DAYS` (30 days) for every studio. A',
      'business another studio holds, in cooldown or opted out is refused with a 409 and nothing is created. A refusal',
      'never names the other studio.',
    ),
    body: {
      required: true,
      schema: CreateLeadSchema,
      example: {
        businessName: 'Smile Dental Clinic',
        originalUrl: 'https://smile-dental.example',
        niche: 'dental',
        city: 'Vilnius',
        operatorLocale: 'en',
      },
    },
    responses: {
      '201': {
        description: 'Lead created',
        content: {
          'application/json': {
            schema: wire.envelope(
              z.object({
                id: ObjectIdWireSchema,
                lead: LeadWireSchema,
                auditId: ObjectIdWireSchema,
                jobId: z
                  .string()
                  .describe(
                    'BullMQ job id of the audit (or of the generation when an audit was reused)',
                  )
                  .optional(),
                contactRight: z
                  .object({
                    expiresAt: wire.dateTime(),
                  })
                  .describe('The contact right claimed with the lead (REV-225)')
                  .optional(),
              }),
              { message: true },
            ),
            example: {
              success: true,
              message: 'Lead created and audit queued successfully',
              data: {
                id: '6740a1f09d4e5a0012ab35aa',
                lead: {
                  _id: '6740a1f09d4e5a0012ab35aa',
                  tenantId: '673f1b2c9d4e5a0012ab34ce',
                  businessId: '6740a1f09d4e5a0012ab35a9',
                  businessName: 'Smile Dental Clinic',
                  originalUrl: 'https://smile-dental.example',
                  domain: 'smile-dental.example',
                  niche: 'dental',
                  city: 'Vilnius',
                  source: 'manual',
                  operatorLocale: 'en',
                  status: 'QUEUED',
                  tags: [],
                  createdAt: '2026-11-22T10:20:00.000Z',
                  updatedAt: '2026-11-22T10:20:00.000Z',
                },
                auditId: '6740a1f09d4e5a0012ab35ab',
                jobId: '41',
                contactRight: { expiresAt: '2026-12-06T10:20:00.000Z' },
              },
            },
          },
        },
      },
      '400': {
        description:
          '`VALIDATION_ERROR` (body), or `INVALID_URL` when `originalUrl` cannot be parsed',
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            example: {
              success: false,
              error: {
                code: 'VALIDATION_ERROR',
                message: 'originalUrl: Invalid url',
                details: {
                  issues: [
                    {
                      validation: 'url',
                      code: 'invalid_string',
                      message: 'Invalid url',
                      path: ['originalUrl'],
                    },
                  ],
                },
              },
            },
          },
        },
      },
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '409': {
        description: lines(
          '`LEAD_ALREADY_EXISTS`: the studio already has a lead for this site; `details.leadId` is that lead.',
          '`CONTACT_RIGHT_HELD`: another studio holds the right to contact the business; `details.expiresAt` is when it ends.',
          '`BUSINESS_IN_COOLDOWN`: a right ended recently; `details.availableAt` is when the business can be claimed again.',
          '`BUSINESS_OPTED_OUT`: the business, or the contact address, asked not to be contacted.',
        ),
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            examples: {
              leadAlreadyExists: {
                value: {
                  success: false,
                  error: {
                    code: 'LEAD_ALREADY_EXISTS',
                    message: 'Your studio already has a lead for this site',
                    details: { leadId: '6740a1f09d4e5a0012ab35aa' },
                  },
                },
              },
              contactRightHeld: {
                value: {
                  success: false,
                  error: {
                    code: 'CONTACT_RIGHT_HELD',
                    message:
                      'Another studio holds the right to contact this business until 2026-12-06T10:20:00.000Z.',
                    details: { expiresAt: '2026-12-06T10:20:00.000Z' },
                  },
                },
              },
            },
          },
        },
      },
      '503': 'AuditQueueUnavailable',
    },
  },
  {
    method: 'get',
    path: '/leads/stats',
    tag: 'Leads',
    operationId: 'getLeadStats',
    summary: 'Counts by status across the whole pipeline',
    description: "Ignores the list filters; the source of the dashboard's KPI cards.",
    responses: {
      '200': {
        description: 'Total and per-status counts',
        content: {
          'application/json': {
            schema: wire.envelope(LeadStatsWireSchema),
            example: {
              success: true,
              data: {
                total: 37,
                byStatus: {
                  QUEUED: 2,
                  AUDITED: 5,
                  NEEDS_APPROVAL: 9,
                  SENT: 12,
                  OPENED: 6,
                  REJECTED: 3,
                },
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
    path: '/leads/{id}',
    tag: 'Leads',
    operationId: 'getLead',
    summary: 'One lead and its latest audit',
    description:
      "The audit is the lead's own newest audit, else the completed audit of its business; `null` when there is none.",
    parameters: ['ObjectIdPath'],
    responses: {
      '200': {
        description: 'The lead and its audit',
        content: {
          'application/json': {
            schema: wire.envelope(
              z.object({
                lead: LeadWireSchema,
                audit: AuditWireSchema.nullable(),
              }),
            ),
          },
        },
      },
      '400': 'InvalidId',
      '401': 'Unauthenticated',
      '404': 'LeadNotFound',
    },
  },
];
