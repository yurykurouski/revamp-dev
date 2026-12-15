import { stringify } from 'yaml';

/** First lines of the written file: the reference is output, not input (REV-178) */
export const OPENAPI_YAML_HEADER = [
  '# Generated from the code of Revamp-dev by `npm run docs:openapi` (apps/api/src/openapi and the Zod schemas of',
  '# @revamp/validation); do not edit by hand. The same document is served at GET /api/v1/openapi.json.',
  '',
].join('\n');

/** The document as YAML with the generated-file header; long prose becomes block scalars */
export function renderOpenApiYaml(document: unknown): string {
  return `${OPENAPI_YAML_HEADER}${stringify(document, { lineWidth: 120 })}`;
}
