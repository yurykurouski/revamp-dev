import { z } from 'zod';
import { API_ERROR_CODES } from '@revamp/shared-types';
import { anyObject, dateTime } from './common.js';

export const ApiErrorCodeWireSchema = z
  .enum(API_ERROR_CODES)
  .describe(
    '`API_ERROR_CODES` in `@revamp/shared-types`; meaning and recovery of each in `guides/errors.md`',
  );

/** `{ success: false, error }`, the one error format of the API (REV-63) */
export const ErrorResponseWireSchema = z.object({
  success: z.literal(false),
  error: z.object({
    code: ApiErrorCodeWireSchema,
    message: z.string().describe('Readable text for the operator; never parse it'),
    details: anyObject()
      .optional()
      .describe(
        'Machine-readable context, e.g. `{ status }`, `{ leadId }`, `{ issues }` or `{ reason, problems }`',
      ),
  }),
});

/** `GET /health`: the only route that does not use the standard envelope */
export const HealthWireSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  timestamp: dateTime(),
  release: z
    .string()
    .describe(
      'The commit the running image was built from (`RELEASE`, REV-276), or `unknown` when it is not set',
    ),
  services: z.object({
    api: z.enum(['healthy']).optional(),
    mongodb: z.enum(['connected', 'connecting', 'disconnected']).optional(),
    redis: z
      .string()
      .optional()
      .describe('`connected`, or the ioredis status (`reconnecting`, `end`, …)'),
  }),
});
