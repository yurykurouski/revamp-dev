import { HealthWireSchema } from '@revamp/validation';
import { lines } from '../define.js';
import type { OperationDef } from '../types.js';

export const healthOperations: OperationDef[] = [
  {
    method: 'get',
    path: '/health',
    tag: 'Health',
    operationId: 'getHealth',
    summary: 'Check the API, MongoDB and Redis',
    description: lines(
      'Used by the Docker `HEALTHCHECK` (`curl -f`). `200` when MongoDB is `connected` and Redis is `ready`/`connect`,',
      'otherwise `503` with the same body. This route does not use the standard envelope.',
    ),
    public: true,
    responses: {
      '200': {
        description: 'Every dependency is reachable',
        content: {
          'application/json': {
            schema: HealthWireSchema,
            example: {
              status: 'ok',
              timestamp: '2026-11-22T10:15:00.000Z',
              release: '3f9c2ab',
              services: { api: 'healthy', mongodb: 'connected', redis: 'connected' },
            },
          },
        },
      },
      '503': {
        description: 'MongoDB or Redis is not reachable',
        content: {
          'application/json': {
            schema: HealthWireSchema,
            example: {
              status: 'degraded',
              timestamp: '2026-11-22T10:15:00.000Z',
              release: '3f9c2ab',
              services: { api: 'healthy', mongodb: 'disconnected', redis: 'connected' },
            },
          },
        },
      },
    },
  },
];
