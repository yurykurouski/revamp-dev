import { z } from 'zod';
import {
  AuditWireSchema,
  ErrorResponseWireSchema,
  ObjectIdWireSchema,
  TriggerAuditSchema,
  wire,
} from '@revamp/validation';
import { lines } from '../define.js';
import type { OperationDef } from '../types.js';

export const auditOperations: OperationDef[] = [
  {
    method: 'post',
    path: '/audits/trigger',
    tag: 'Audits',
    operationId: 'triggerAudit',
    summary: 'Run (or retry) the audit of a lead',
    description: lines(
      'Allowed for a lead in `QUEUED` or `AUDIT_FAILED`; the lead goes back to `QUEUED`, its `auditError` is cleared',
      'and a new `Audit` document is created. A lead further along answers `409 LEAD_NOT_AUDITABLE` with',
      '`details.status`: an audit never moves a lead backwards.',
    ),
    body: {
      required: true,
      schema: TriggerAuditSchema,
      example: { leadId: '6740a1f09d4e5a0012ab35aa' },
    },
    responses: {
      '202': {
        description: 'Audit job queued',
        content: {
          'application/json': {
            schema: wire.envelope(
              z.object({
                leadId: ObjectIdWireSchema,
                auditId: ObjectIdWireSchema,
                jobId: z.string().optional(),
                status: z.enum(['QUEUED']),
              }),
              { message: true },
            ),
            example: {
              success: true,
              message: 'Audit job queued',
              data: {
                leadId: '6740a1f09d4e5a0012ab35aa',
                auditId: '6740a3449d4e5a0012ab35c0',
                jobId: '42',
                status: 'QUEUED',
              },
            },
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': 'LeadNotFound',
      '409': {
        description:
          '`LEAD_NOT_AUDITABLE`: the lead is not in `QUEUED`/`AUDIT_FAILED`, or changed while the audit was being queued',
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            example: {
              success: false,
              error: {
                code: 'LEAD_NOT_AUDITABLE',
                message: 'An audit cannot be started while the lead is NEEDS_APPROVAL',
                details: { status: 'NEEDS_APPROVAL' },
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
    path: '/audits/{id}',
    tag: 'Audits',
    operationId: 'getAudit',
    summary: "An audit by its id, or the latest audit of a lead by the lead's id",
    description: lines(
      'Audits are shared between studios (one per business), so an audit is returned only when a lead of the',
      "caller's studio reads it. Given a lead id, the lead's latest audit is returned.",
    ),
    parameters: ['ObjectIdPath'],
    responses: {
      '200': {
        description: 'The audit',
        content: { 'application/json': { schema: wire.envelope(AuditWireSchema) } },
      },
      '401': 'Unauthenticated',
      '404': {
        description: '`AUDIT_NOT_FOUND` (also for an invalid id)',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
];
