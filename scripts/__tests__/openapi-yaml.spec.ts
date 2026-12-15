import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from '../../apps/api/src/openapi/index.js';
import { OPENAPI_YAML_HEADER, renderOpenApiYaml } from '../lib/openapi-yaml.js';

describe('the OpenAPI YAML written for the docs repository (REV-178)', () => {
  it('starts with the generated-file header', () => {
    expect(renderOpenApiYaml({ openapi: '3.0.3' }).startsWith(OPENAPI_YAML_HEADER)).toBe(true);
    expect(OPENAPI_YAML_HEADER).toContain('do not edit by hand');
  });

  it('round-trips the document: parsing the YAML gives the document back', () => {
    const document = JSON.parse(JSON.stringify(buildOpenApiDocument()));
    expect(parse(renderOpenApiYaml(document))).toEqual(document);
  });

  it('keeps multi-line prose readable as a block scalar', () => {
    const yaml = renderOpenApiYaml({ description: 'first line\nsecond line' });
    expect(yaml).toMatch(/description: \|-\n {2}first line\n {2}second line/);
  });
});
