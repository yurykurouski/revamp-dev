import { wire } from '@revamp/validation';
import { lines } from '../define.js';
import type { OperationDef } from '../types.js';

export const documentationOperations: OperationDef[] = [
  {
    method: 'get',
    path: '/openapi.json',
    tag: 'Documentation',
    operationId: 'getOpenApiDocument',
    summary: 'Read this OpenAPI document',
    description: lines(
      'The document you are reading, as JSON. It is generated from the route registry and the Zod schemas of',
      '`@revamp/validation` (`apps/api/src/openapi`), so it always describes the running API. Public, built once per',
      'process and cached for five minutes (`Cache-Control: public, max-age=300`).',
    ),
    public: true,
    responses: {
      '200': {
        description: 'The OpenAPI 3.0.3 document',
        content: {
          'application/json': {
            schema: wire.anyObject().describe('An OpenAPI 3.0.3 document'),
          },
        },
      },
      '429': 'PublicRateLimited',
    },
  },
];
