import { Validator } from '@seriousme/openapi-schema-validator';
import { describe, expect, it } from 'vitest';
import { API_ERROR_CODES } from '@revamp/shared-types';
import { WIRE_SCHEMAS } from '@revamp/validation';
import { buildOpenApiDocument, OPENAPI_VERSION, OPERATIONS } from '../index.js';
import { NAMED_PARAMETERS, NAMED_RESPONSES } from '../shared.js';
import type { MediaDef } from '../types.js';

// REV-178: the document is generated from the registry, so these checks run on every PR and stop it from drifting
type Json = Record<string, any>;
const doc = buildOpenApiDocument() as Json;

const walk = (node: unknown, visit: (key: string, value: unknown) => void): void => {
  if (Array.isArray(node)) return node.forEach((item) => walk(item, visit));
  if (node && typeof node === 'object')
    for (const [key, value] of Object.entries(node)) {
      visit(key, value);
      walk(value, visit);
    }
};

const mediaOf = (): Array<{ where: string; media: MediaDef }> => [
  ...OPERATIONS.flatMap((op) =>
    Object.entries(op.responses).flatMap(([status, response]) =>
      typeof response === 'string'
        ? []
        : Object.entries(response.content ?? {}).map(([type, media]) => ({
            where: `${op.method.toUpperCase()} ${op.path} ${status} ${type}`,
            media,
          })),
    ),
  ),
  ...Object.entries(NAMED_RESPONSES).flatMap(([name, response]) =>
    Object.entries(response.content ?? {}).map(([type, media]) => ({
      where: `response ${name} ${type}`,
      media,
    })),
  ),
];

describe('the generated OpenAPI document (REV-178)', () => {
  it('is a valid OpenAPI 3.0 document', async () => {
    const result = await new Validator().validate(doc as never);
    expect(result.errors ?? []).toEqual([]);
    expect(result.valid).toBe(true);
    expect(doc['openapi']).toMatch(/^3\.0\./);
  });

  it('carries the registry version and a relative server', () => {
    expect(doc['info'].version).toBe(OPENAPI_VERSION);
    expect(OPENAPI_VERSION).toBe('2.15.0');
    expect(doc['servers']).toEqual([{ url: '/api/v1' }]);
  });

  it('resolves every $ref and keeps no private schema id in it', () => {
    const missing: string[] = [];
    walk(doc, (key, value) => {
      if (key !== '$ref' || typeof value !== 'string') return;
      const pointer = value.replace(/^#\//, '').split('/');
      let node: any = doc;
      for (const part of pointer) node = node?.[part];
      if (node === undefined || value.includes('inline:')) missing.push(value);
    });
    expect(missing).toEqual([]);
  });

  it('has every response schema of the reference as a component, with its description', () => {
    const schemas = doc['components'].schemas as Record<string, Json>;
    expect(Object.keys(schemas)).toEqual(expect.arrayContaining(Object.keys(WIRE_SCHEMAS)));
    for (const name of ['Lead', 'Audit', 'MvpProject', 'Lot', 'MaskedLot'])
      expect(schemas[name]?.['description'], name).toMatch(/`I[A-Za-z]+`|MaskedLotSchema/);
    expect(schemas['Lead']?.['properties'].tenantId).toEqual({
      $ref: '#/components/schemas/ObjectId',
    });
  });

  it('writes no wrapper around a bare $ref', () => {
    // a $ref with a description keeps its allOf (OpenAPI 3.0 ignores siblings of a $ref); a bare one does not
    const wrapped: string[] = [];
    const visit = (node: unknown, where: string): void => {
      if (Array.isArray(node)) return node.forEach((item, i) => visit(item, `${where}[${i}]`));
      if (!node || typeof node !== 'object') return;
      const object = node as Json;
      if (
        Array.isArray(object['allOf']) &&
        object['allOf'].length === 1 &&
        Object.keys(object).length === 1
      )
        wrapped.push(where);
      for (const [key, value] of Object.entries(object)) visit(value, `${where}.${key}`);
    };
    visit(doc, '#');
    expect(wrapped).toEqual([]);
  });

  it('gives every operation a unique id, a listed tag and at least one answer', () => {
    const ids = OPERATIONS.map((op) => op.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    const tags = new Set((doc['tags'] as Array<{ name: string }>).map((tag) => tag.name));
    for (const op of OPERATIONS) {
      expect(tags.has(op.tag), `${op.operationId} tag ${op.tag}`).toBe(true);
      expect(Object.keys(op.responses).length, op.operationId).toBeGreaterThan(0);
      expect(op.summary.length, op.operationId).toBeGreaterThan(0);
    }
  });

  it('documents the 401 of every operation that needs a token', () => {
    const failures: string[] = [];
    for (const op of OPERATIONS) {
      const has401 = '401' in op.responses;
      if (!op.public && !has401) failures.push(`${op.operationId}: no 401`);
    }
    expect(failures).toEqual([]);
  });

  it('declares every {path parameter} of every operation', () => {
    const failures: string[] = [];
    for (const [path, item] of Object.entries<Json>(doc['paths'])) {
      const declared = (operation: Json): Set<string> =>
        new Set(
          (operation['parameters'] ?? []).map((p: Json) =>
            p['$ref'] ? doc['components'].parameters[p['$ref'].split('/').pop()].name : p['name'],
          ),
        );
      for (const operation of Object.values<Json>(item)) {
        const names = declared(operation);
        for (const [, name] of path.matchAll(/\{([^}]+)\}/g))
          if (!names.has(name!)) failures.push(`${path}: ${name}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('lists exactly the error codes of API_ERROR_CODES', () => {
    expect(doc['components'].schemas.ApiErrorCode.enum).toEqual([...API_ERROR_CODES]);
  });

  it('documents only error codes the API has', () => {
    const codes = new Set<string>(API_ERROR_CODES);
    const unknown: string[] = [];
    for (const { where, media } of mediaOf()) {
      const examples = [media.example, ...Object.values(media.examples ?? {}).map((e) => e.value)];
      for (const example of examples) {
        const code = (example as Json | undefined)?.['error']?.['code'];
        if (code !== undefined && !codes.has(code)) unknown.push(`${where}: ${code}`);
      }
    }
    // The codes the prose of an error answer names: a `CODE_NAME` that starts the text, a line or a clause and is
    // followed by a colon, a comma, `or` or the end (a setting name such as `AUTH_LOGIN_RATE_LIMIT (5)` is not a code)
    const answers: Json[] = [
      ...Object.values<Json>(doc['paths']).flatMap((item) =>
        Object.values<Json>(item).flatMap((operation) =>
          Object.values<Json>(operation['responses']),
        ),
      ),
      ...Object.values<Json>(doc['components'].responses),
    ].filter(
      (answer) =>
        answer['content']?.['application/json']?.schema?.['$ref'] ===
        '#/components/schemas/ErrorResponse',
    );
    for (const answer of answers)
      for (const [, code] of String(answer['description']).matchAll(
        /(?:^|\n|, | or )`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)`(?=:|,| or |$)/gm,
      ))
        if (!codes.has(code!)) unknown.push(`description: ${code}`);
    expect(unknown).toEqual([]);
  });

  it('writes every example so that its own schema accepts it', () => {
    const failures: string[] = [];
    for (const op of OPERATIONS) {
      if (!op.body) continue;
      const examples = [
        op.body.example,
        ...Object.values(op.body.examples ?? {}).map((e) => e.value),
      ];
      for (const example of examples.filter((e) => e !== undefined)) {
        const result = op.body.schema.safeParse(example);
        if (!result.success)
          failures.push(`${op.operationId} body: ${result.error.issues[0]?.message}`);
      }
    }
    for (const { where, media } of mediaOf()) {
      const examples = [media.example, ...Object.values(media.examples ?? {}).map((e) => e.value)];
      for (const example of examples.filter((e) => e !== undefined)) {
        const result = media.schema.safeParse(example);
        if (!result.success)
          failures.push(
            `${where}: ${result.error.issues[0]?.path.join('.')} ${result.error.issues[0]?.message}`,
          );
      }
    }
    expect(failures).toEqual([]);
  });

  it('refers only to shared parameters and responses that exist', () => {
    for (const op of OPERATIONS) {
      for (const parameter of op.parameters ?? [])
        if (typeof parameter === 'string')
          expect(NAMED_PARAMETERS[parameter], `${op.operationId} ${parameter}`).toBeDefined();
      for (const response of Object.values(op.responses))
        if (typeof response === 'string')
          expect(NAMED_RESPONSES[response], `${op.operationId} ${response}`).toBeDefined();
    }
  });

  it('fails loudly on a reference to a shared answer that does not exist', () => {
    expect(() =>
      buildOpenApiDocument([
        {
          method: 'get',
          path: '/x',
          tag: 'Health',
          operationId: 'x',
          summary: 'x',
          responses: { '200': 'NoSuchResponse' },
        },
      ]),
    ).toThrow(/unknown shared response "NoSuchResponse"/);
  });
});

describe('nullable schemas (REV-178)', () => {
  it('never use `nullable` without a `type` (OpenAPI 3.0 allows it only beside `type`)', () => {
    const bad: string[] = [];
    const visit = (node: unknown, path: string): void => {
      if (Array.isArray(node)) return node.forEach((item, i) => visit(item, `${path}/${i}`));
      if (!node || typeof node !== 'object') return;
      const object = node as Json;
      if (object['nullable'] === true && object['type'] === undefined) bad.push(path);
      for (const [key, value] of Object.entries(object)) visit(value, `${path}/${key}`);
    };
    visit(doc, '');
    expect(bad).toEqual([]);
  });
});
