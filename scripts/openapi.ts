/**
 * REV-178: writes the OpenAPI reference of the API, generated from the registry in apps/api/src/openapi.
 *
 *   npm run docs:openapi                 # ../Revamp-docs/api-docs/reference/openapi.yaml
 *   npm run docs:openapi -- <directory>  # <directory>/openapi.yaml
 *
 * The docs live in their own repository, so CI does not write there: the CI tests (apps/api/src/openapi/__tests__,
 * routes/__tests__/route-auth.spec.ts) check the document itself. Run this after a change to a route, a request or
 * response schema or an operation, then lint, bundle and build the reference there (Redocly).
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildOpenApiDocument } from '../apps/api/src/openapi/index.js';
import { renderOpenApiYaml } from './lib/openapi-yaml.js';

const DEFAULT_DIR = '../Revamp-docs/api-docs/reference';

const dir = path.resolve(process.argv[2] ?? DEFAULT_DIR);
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'openapi.yaml');
const document = buildOpenApiDocument() as { paths: Record<string, Record<string, unknown>> };
fs.writeFileSync(file, renderOpenApiYaml(document));
const operations = Object.values(document.paths).reduce(
  (count, item) => count + Object.keys(item).length,
  0,
);
console.log(
  `${operations} operations on ${Object.keys(document.paths).length} paths written to ${file}`,
);
