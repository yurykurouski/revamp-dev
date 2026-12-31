import { z } from 'zod';
import {
  DiscoveryImportResultWireSchema,
  DiscoveryJobStatusWireSchema,
  ErrorResponseWireSchema,
  ImportDiscoverySchema,
  ReverseGeocodeQuerySchema,
  ReverseGeocodeResultWireSchema,
  StartDiscoverySchema,
  wire,
} from '@revamp/validation';
import { queryParameters } from '../define.js';
import type { OperationDef } from '../types.js';

export const discoveryOperations: OperationDef[] = [
  {
    method: 'post',
    path: '/discovery',
    tag: 'Discovery',
    operationId: 'startDiscovery',
    summary: 'Search a maps provider for local businesses',
    description:
      'Queues a search in `discovery-queue`; poll `GET /discovery/{jobId}`. Nothing is imported until the operator picks candidates.',
    body: {
      required: true,
      schema: StartDiscoverySchema,
      example: { provider: 'osm', niche: 'dental', location: 'Vilnius, Lithuania', limit: 20 },
    },
    responses: {
      '202': {
        description: 'Search queued',
        content: {
          'application/json': {
            schema: wire.envelope(
              z.object({
                jobId: z.string(),
                params: wire.anyObject().describe('The search as it was queued'),
              }),
              { message: true },
            ),
            example: {
              success: true,
              message: 'Discovery job queued successfully',
              data: {
                jobId: '128',
                params: {
                  provider: 'osm',
                  niche: 'dental',
                  location: 'Vilnius, Lithuania',
                  limit: 20,
                },
              },
            },
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '503': 'QueueUnavailable',
    },
  },
  {
    method: 'get',
    path: '/discovery/reverse-geocode',
    tag: 'Discovery',
    operationId: 'reverseGeocode',
    summary: 'Turn browser coordinates into a city name',
    parameters: queryParameters(ReverseGeocodeQuerySchema, {
      lang: 'Language of the place name (BCP 47, lower case)',
    }),
    responses: {
      '200': {
        description: 'A place name for the location field',
        content: {
          'application/json': {
            schema: wire.envelope(ReverseGeocodeResultWireSchema),
            example: {
              success: true,
              data: { location: 'Vilnius, Lithuania', city: 'Vilnius', country: 'Lithuania' },
            },
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '404': {
        description: '`PLACE_NOT_FOUND`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '502': {
        description: '`GEOCODING_UNAVAILABLE`: Nominatim failed',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'get',
    path: '/discovery/{jobId}',
    tag: 'Discovery',
    operationId: 'getDiscoveryJob',
    summary: 'State and candidates of a search',
    description: "`new` candidates are checked again against the studio's current leads.",
    parameters: ['DiscoveryJobId'],
    responses: {
      '200': {
        description: 'The job',
        content: { 'application/json': { schema: wire.envelope(DiscoveryJobStatusWireSchema) } },
      },
      '401': 'Unauthenticated',
      '404': 'DiscoveryJobNotFound',
      '503': 'QueueUnavailable',
    },
  },
  {
    method: 'post',
    path: '/discovery/{jobId}/import',
    tag: 'Discovery',
    operationId: 'importDiscoveryCandidates',
    summary: 'Import the selected candidates as leads',
    description:
      "Candidate data is taken only from the job's result, never from the request; each import queues an audit.",
    parameters: ['DiscoveryJobId'],
    body: {
      required: true,
      schema: ImportDiscoverySchema,
      example: { externalIds: ['osm:node/2918273645', 'osm:way/48120371'], operatorLocale: 'en' },
    },
    responses: {
      '200': {
        description: 'One outcome per selected candidate',
        content: {
          'application/json': {
            schema: wire.envelope(DiscoveryImportResultWireSchema, { message: true }),
            example: {
              success: true,
              message: 'Imported 1 of 2 selected businesses',
              data: {
                imported: 1,
                results: [
                  {
                    externalId: 'osm:node/2918273645',
                    outcome: 'imported',
                    leadId: '6740b0019d4e5a0012ab3700',
                  },
                  {
                    externalId: 'osm:way/48120371',
                    outcome: 'existing_lead',
                    leadId: '6740a1f09d4e5a0012ab35aa',
                  },
                ],
              },
            },
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': 'DiscoveryJobNotFound',
      '409': {
        description: '`DISCOVERY_JOB_NOT_COMPLETED`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '503': 'QueueUnavailable',
    },
  },
];
