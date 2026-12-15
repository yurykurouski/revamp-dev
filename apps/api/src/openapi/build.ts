import { z } from 'zod';
import { OPENAPI_INFO, OPENAPI_TAGS, BEARER_AUTH } from './info.js';
import { NAMED_HEADERS, NAMED_PARAMETERS, NAMED_RESPONSES } from './shared.js';
import { COMPONENT_SCHEMAS, REQUEST_SCHEMAS } from './components.js';
import { OPERATIONS } from './operations/index.js';
import type {
  BodyDef,
  HeaderDef,
  MediaDef,
  NamedHeader,
  OperationDef,
  ParameterDef,
  ResponseDef,
} from './types.js';

type Json = Record<string, unknown>;

const SCHEMA_REF = '#/components/schemas/';

/**
 * The OpenAPI 3.0.3 document of the API, built from the registry (operations.ts, shared.ts, components.ts). Every
 * schema comes from Zod: one registry gives each named component an id and zod writes the `$ref`s between them, the
 * schemas of bodies, parameters and answers that are not components are written inline.
 */
export function buildOpenApiDocument(operations: readonly OperationDef[] = OPERATIONS): Json {
  const registry = z.registry<{ id: string }>();
  const componentIds = new Map<z.ZodType, string>();
  const addComponent = (id: string, schema: z.ZodType) => {
    registry.add(schema, { id });
    componentIds.set(schema, id);
  };
  for (const [id, schema] of Object.entries(COMPONENT_SCHEMAS)) addComponent(id, schema);

  // The request schemas an operation sends as its body become components too (`Register`, `CreateLead`, …)
  const usedRequestIds = new Set<string>();
  const requestIds = new Map(
    [...Object.entries(REQUEST_SCHEMAS)].map(([id, schema]) => [schema, id] as const),
  );
  const noteBody = (schema: z.ZodType) => {
    const id = requestIds.get(schema);
    if (id && !usedRequestIds.has(id)) {
      usedRequestIds.add(id);
      addComponent(id, schema);
    }
  };
  for (const operation of operations) if (operation.body) noteBody(operation.body.schema);

  // Any other schema is written where it is used; it is added under a private id so one zod call writes everything
  const inlineIds = new Map<z.ZodType, string>();
  const inline = (schema: z.ZodType): z.ZodType => {
    if (componentIds.has(schema) || inlineIds.has(schema)) return schema;
    const id = `inline:${inlineIds.size}`;
    inlineIds.set(schema, id);
    registry.add(schema, { id });
    return schema;
  };

  const collectResponse = (response: ResponseDef | string) => {
    if (typeof response === 'string') return;
    for (const media of Object.values(response.content ?? {})) inline(media.schema);
    for (const header of Object.values(response.headers ?? {}))
      if (!('ref' in header)) inline(header.schema);
  };
  for (const operation of operations) {
    for (const parameter of operation.parameters ?? [])
      if (typeof parameter !== 'string') inline(parameter.schema);
    if (operation.body) inline(operation.body.schema);
    Object.values(operation.responses).forEach(collectResponse);
  }
  for (const parameter of Object.values(NAMED_PARAMETERS)) inline(parameter.schema);
  for (const header of Object.values(NAMED_HEADERS)) inline(header.schema);
  Object.values(NAMED_RESPONSES).forEach(collectResponse);

  const generated = z.toJSONSchema(registry, {
    target: 'openapi-3.0',
    io: 'input',
    unrepresentable: 'any',
    uri: (id) => `${SCHEMA_REF}${id}`,
  }).schemas as Record<string, Json>;

  const clean = (node: Json): Json => {
    const copy = structuredClone(node);
    delete copy['$id'];
    delete copy['$schema'];
    dropOpenObjects(copy);
    return collapseSingleAllOf(copy);
  };
  const schemaOf = (schema: z.ZodType): Json => {
    const id = componentIds.get(schema);
    if (id) return { $ref: `${SCHEMA_REF}${id}` };
    return clean(generated[inlineIds.get(schema)!]!);
  };

  const media = (def: MediaDef | BodyDef): Json => ({
    schema: schemaOf(def.schema),
    ...(def.example !== undefined ? { example: def.example } : {}),
    ...(def.examples ? { examples: def.examples } : {}),
  });
  const header = (def: HeaderDef | NamedHeader): Json =>
    'ref' in def
      ? { $ref: `#/components/headers/${def.ref}` }
      : {
          ...(def.description ? { description: def.description } : {}),
          schema: schemaOf(def.schema),
        };
  const response = (def: ResponseDef): Json => ({
    description: def.description,
    ...(def.headers
      ? {
          headers: Object.fromEntries(
            Object.entries(def.headers).map(([name, h]) => [name, header(h)]),
          ),
        }
      : {}),
    ...(def.content
      ? {
          content: Object.fromEntries(
            Object.entries(def.content).map(([type, m]) => [type, media(m)]),
          ),
        }
      : {}),
  });
  const parameter = (def: ParameterDef): Json => ({
    name: def.name,
    in: def.in,
    ...(def.in === 'path' || def.required ? { required: true } : {}),
    ...(def.description ? { description: def.description } : {}),
    schema: schemaOf(def.schema),
  });

  const paths: Record<string, Record<string, Json>> = {};
  for (const operation of operations) {
    const item = (paths[operation.path] ??= {});
    item[operation.method] = {
      tags: [operation.tag],
      operationId: operation.operationId,
      summary: operation.summary,
      ...(operation.description ? { description: operation.description } : {}),
      ...(operation.public ? { security: [] } : {}),
      ...(operation.parameters?.length
        ? {
            parameters: operation.parameters.map((p) =>
              typeof p === 'string'
                ? { $ref: `#/components/parameters/${named(NAMED_PARAMETERS, p, 'parameter')}` }
                : parameter(p),
            ),
          }
        : {}),
      ...(operation.body
        ? {
            requestBody: {
              ...(operation.body.required ? { required: true } : {}),
              ...(operation.body.description ? { description: operation.body.description } : {}),
              content: {
                [operation.body.contentType ?? 'application/json']: media(operation.body),
              },
            },
          }
        : {}),
      responses: Object.fromEntries(
        Object.entries(operation.responses).map(([status, r]) => [
          status,
          typeof r === 'string'
            ? { $ref: `#/components/responses/${named(NAMED_RESPONSES, r, 'response')}` }
            : response(r),
        ]),
      ),
    };
  }

  const schemas: Record<string, Json> = {};
  for (const [id] of [
    ...Object.entries(COMPONENT_SCHEMAS),
    ...[...usedRequestIds].map((id) => [id] as const),
  ])
    schemas[id] = clean(generated[id]!);

  return addTypeToNullable({
    openapi: '3.0.3',
    info: OPENAPI_INFO,
    // Relative, so the document works against a local API and the production server alike
    servers: [{ url: '/api/v1' }],
    security: [{ bearerAuth: [] }],
    tags: OPENAPI_TAGS,
    paths,
    components: {
      headers: Object.fromEntries(
        Object.entries(NAMED_HEADERS).map(([name, h]) => [name, header(h)]),
      ),
      securitySchemes: { bearerAuth: BEARER_AUTH },
      parameters: Object.fromEntries(
        Object.entries(NAMED_PARAMETERS).map(([name, p]) => [name, parameter(p)]),
      ),
      responses: Object.fromEntries(
        Object.entries(NAMED_RESPONSES).map(([name, r]) => [name, response(r)]),
      ),
      schemas,
    },
  });
}

function named<T>(table: Record<string, T>, name: string, kind: string): string {
  if (!(name in table)) throw new Error(`OpenAPI: unknown shared ${kind} "${name}"`);
  return name;
}

/** A free-form object (`additionalProperties: true`, or `{}` for a record of anything) is written without the keyword */
function dropOpenObjects(node: unknown): void {
  if (Array.isArray(node)) return node.forEach(dropOpenObjects);
  if (node && typeof node === 'object') {
    const object = node as Json;
    // `z.number().int()` adds the safe-integer bounds; they say nothing the type does not
    if (object['maximum'] === Number.MAX_SAFE_INTEGER) delete object['maximum'];
    if (object['minimum'] === Number.MIN_SAFE_INTEGER) delete object['minimum'];
    const extra = object['additionalProperties'];
    if (extra === true || (extra && typeof extra === 'object' && Object.keys(extra).length === 0))
      delete object['additionalProperties'];
    Object.values(object).forEach(dropOpenObjects);
  }
}

/**
 * zod wraps a `$ref` in `allOf: [ref]` where a field is optional; with nothing beside it the wrapper says nothing, so the
 * `$ref` stands alone (a `$ref` with a `description` keeps the wrapper: OpenAPI 3.0 ignores siblings of a `$ref`).
 */
function collapseSingleAllOf<T>(node: T): T {
  if (Array.isArray(node)) return node.map(collapseSingleAllOf) as T;
  if (!node || typeof node !== 'object') return node;
  const object = Object.fromEntries(
    Object.entries(node as Json).map(([key, value]) => [key, collapseSingleAllOf(value)]),
  ) as Json;
  const allOf = object['allOf'];
  if (Array.isArray(allOf) && allOf.length === 1 && Object.keys(object).length === 1)
    return allOf[0] as T;
  return object as T;
}

/**
 * OpenAPI 3.0 allows `nullable` only beside `type`. zod writes a nullable `$ref` as `{ nullable: true, allOf: [ref] }`,
 * so every such node gets the type of what it wraps: the referenced component's type, or `object` for one with properties.
 */
function addTypeToNullable(document: Json): Json {
  const schemas = ((document['components'] as Json | undefined)?.['schemas'] ?? {}) as Record<
    string,
    Json
  >;
  const typeOf = (node: Json, depth = 0): string | undefined => {
    if (typeof node['type'] === 'string') return node['type'];
    if (depth > 8) return undefined;
    const ref = node['$ref'];
    if (typeof ref === 'string') {
      const target = schemas[ref.slice(SCHEMA_REF.length)];
      return target ? typeOf(target, depth + 1) : undefined;
    }
    if (node['properties']) return 'object';
    for (const key of ['allOf', 'anyOf', 'oneOf']) {
      const types = new Set(
        ((node[key] as Json[] | undefined) ?? []).map((part) => typeOf(part, depth + 1)),
      );
      if (types.size === 1 && !types.has(undefined)) return [...types][0];
    }
    return undefined;
  };
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const object = node as Json;
    if (object['nullable'] === true && object['type'] === undefined) {
      const type = typeOf(object);
      if (type) object['type'] = type;
    }
    Object.values(object).forEach(visit);
  };
  visit(document);
  return document;
}
