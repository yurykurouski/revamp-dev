import { z } from 'zod';
import { ObjectIdWireSchema, dateTime, uri, integer, anyObject } from './common.js';

export const DiscoveryCandidateWireSchema = z.object({
  provider: z.enum(['osm', 'google']),
  externalId: z.string(),
  name: z.string(),
  status: z.enum(['new', 'existing_lead', 'duplicate', 'no_website', 'invalid']),
  website: uri().optional(),
  domain: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  countryCode: z
    .string()
    .describe('REV-298: ISO 3166-1 alpha-2 country the provider gave; absent when it gave none')
    .optional(),
  leadId: ObjectIdWireSchema.optional(),
  assessment: anyObject().describe('Pre-assessment of the site (verdict and signs)').optional(),
  unavailable: z
    .object({
      reason: z.enum(['held', 'cooldown', 'opted_out']),
      until: dateTime()
        .describe('When the other right ends (held) or the cooldown ends (cooldown)')
        .optional(),
    })
    .describe(
      'A `new` candidate the studio cannot claim now (REV-225): held by another studio, in cooldown or opted out',
    )
    .optional(),
});

export const DiscoveryJobStatusWireSchema = z.object({
  jobId: z.string(),
  state: z.enum([
    'waiting',
    'waiting-children',
    'delayed',
    'prioritized',
    'active',
    'completed',
    'failed',
    'unknown',
  ]),
  params: anyObject().describe('The search as it was queued'),
  result: z
    .object({
      found: integer(),
      candidates: z.array(DiscoveryCandidateWireSchema),
      counts: z.record(z.string(), integer()).optional(),
      requests: integer().optional(),
      exhausted: z.boolean().optional(),
      skippedChecked: integer().optional(),
    })
    .nullable(),
  error: z.string().nullable(),
  attemptsMade: integer(),
  createdAt: dateTime(),
  finishedAt: dateTime().nullable(),
});

export const DiscoveryImportResultWireSchema = z.object({
  imported: integer(),
  results: z.array(
    z.object({
      externalId: z.string(),
      outcome: z.enum([
        'imported',
        'existing_lead',
        'not_importable',
        'not_found',
        'failed',
        'right_held',
        'cooldown',
        'opted_out',
      ]),
      leadId: ObjectIdWireSchema.optional(),
      until: dateTime().describe('For right_held and cooldown (REV-225)').optional(),
    }),
  ),
});

export const ReverseGeocodeResultWireSchema = z.object({
  location: z.string(),
  city: z.string().optional(),
  country: z.string().optional(),
});
