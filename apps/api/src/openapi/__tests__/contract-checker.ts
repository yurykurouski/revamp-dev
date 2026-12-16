import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';

// REV-215: checks a real response of the API against the OpenAPI document that is published (`buildOpenApiDocument()`).
// A response passes when its status is documented, its content type is documented and a JSON body fits the schema of
// that status. The check is stricter than the document says: every object that names its properties is closed, so a
// field the code sends and the document does not name fails (a gap the compile-time link of REV-178 cannot see). An
// object without `properties` (a record, or `anyObject()`) stays open on purpose.

type Node = { [key: string]: unknown };

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const SCHEMA_LISTS = ['allOf', 'anyOf', 'oneOf'] as const;

/**
 * The schema as the checker uses it: objects that list `properties` get `additionalProperties: false` unless the document
 * says otherwise, and `nullable` becomes a union with `null` (OpenAPI 3.0's `nullable` on a `$ref` wrapper would still
 * require the referenced object).
 */
export function strictSchema(schema: unknown): unknown {
  if (!isNode(schema)) return schema;
  const out: Node = { ...schema };
  if (isNode(out['properties'])) {
    out['properties'] = Object.fromEntries(
      Object.entries(out['properties']).map(([name, value]) => [name, strictSchema(value)]),
    );
    if (out['additionalProperties'] === undefined) out['additionalProperties'] = false;
  }
  if (isNode(out['additionalProperties'])) {
    out['additionalProperties'] = strictSchema(out['additionalProperties']);
  }
  if (out['items'] !== undefined) out['items'] = strictSchema(out['items']);
  if (out['not'] !== undefined) out['not'] = strictSchema(out['not']);
  for (const key of SCHEMA_LISTS) {
    const list = out[key];
    if (Array.isArray(list)) out[key] = list.map(strictSchema);
  }
  const nullable = out['nullable'];
  delete out['nullable'];
  return nullable === true ? { anyOf: [{ type: 'null' }, out] } : out;
}

/** A copy of the document in which every schema went through `strictSchema` */
export function strictDocument(document: Node): Node {
  const copy = structuredClone(document);
  const rewriteMedia = (content: unknown): void => {
    if (!isNode(content)) return;
    for (const media of Object.values(content))
      if (isNode(media) && media['schema'] !== undefined)
        media['schema'] = strictSchema(media['schema']);
  };
  const rewriteResponse = (response: unknown): void => {
    if (!isNode(response)) return;
    rewriteMedia(response['content']);
    if (isNode(response['headers']))
      for (const header of Object.values(response['headers']))
        if (isNode(header) && header['schema'] !== undefined)
          header['schema'] = strictSchema(header['schema']);
  };
  const components = isNode(copy['components']) ? copy['components'] : {};
  if (isNode(components['schemas']))
    for (const [name, schema] of Object.entries(components['schemas']))
      components['schemas'][name] = strictSchema(schema);
  if (isNode(components['responses']))
    Object.values(components['responses']).forEach(rewriteResponse);
  if (isNode(copy['paths']))
    for (const item of Object.values(copy['paths'])) {
      if (!isNode(item)) continue;
      for (const operation of Object.values(item)) {
        if (!isNode(operation)) continue;
        if (isNode(operation['requestBody'])) rewriteMedia(operation['requestBody']['content']);
        if (isNode(operation['responses']))
          Object.values(operation['responses']).forEach(rewriteResponse);
      }
    }
  return copy;
}

export interface CheckedResponse {
  status: number;
  /** Lower-case header names */
  headers: Record<string, string | undefined>;
  /** The parsed JSON body; `undefined` or `{}` when the answer has none */
  body: unknown;
  text: string;
}

export interface OperationRef {
  method: string;
  /** The path as the document writes it: `/leads/{id}` */
  path: string;
}

const pointerToken = (value: string): string => value.replace(/~/g, '~0').replace(/\//g, '~1');

function valueAt(root: unknown, instancePath: string): unknown {
  let at = root;
  for (const raw of instancePath.split('/').slice(1)) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(at)) at = at[Number(key)];
    else if (isNode(at)) at = at[key];
    else return undefined;
  }
  return at;
}

function shorten(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}

export class ContractError extends Error {}

export function createContractChecker(document: Node) {
  const doc = strictDocument(document);
  const ajv = new Ajv({ allErrors: true, strict: false, validateSchema: false });
  addFormats(ajv);
  ajv.addSchema({
    $id: 'https://contract.test/openapi',
    components: doc['components'],
    paths: doc['paths'],
  });
  const validators = new Map<string, ValidateFunction>();
  const validatorAt = (pointer: string): ValidateFunction => {
    let validate = validators.get(pointer);
    if (!validate) {
      validate = ajv.compile({ $ref: `https://contract.test/openapi#${pointer}` });
      validators.set(pointer, validate);
    }
    return validate;
  };

  const paths = isNode(doc['paths']) ? doc['paths'] : {};
  const components = isNode(doc['components']) ? doc['components'] : {};

  /** The operation of the document that a concrete request path belongs to: static segments beat `{param}` ones */
  function findOperation(method: string, requestPath: string): OperationRef | undefined {
    const wanted = method.toLowerCase();
    const candidates = Object.entries(paths)
      .filter(([, item]) => isNode(item) && wanted in item)
      .map(([path]) => ({
        path,
        params: (path.match(/\{[^}]*\}/g) ?? []).length,
        pattern: new RegExp(
          `^${path
            .split(/(\{[^}]*\})/)
            .map((part) =>
              part.startsWith('{') ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
            )
            .join('')}$`,
        ),
      }))
      .filter(({ pattern }) => pattern.test(requestPath))
      .sort((a, b) => a.params - b.params);
    const [best] = candidates;
    return best ? { method: wanted, path: best.path } : undefined;
  }

  function responseOf(operation: OperationRef, status: number) {
    const item = paths[operation.path];
    const declared = isNode(item) ? item[operation.method] : undefined;
    const responses =
      isNode(declared) && isNode(declared['responses']) ? declared['responses'] : {};
    const key = String(status) in responses ? String(status) : undefined;
    const raw = key ? responses[key] : undefined;
    if (!key || !isNode(raw)) return undefined;
    const ref = raw['$ref'];
    if (typeof ref === 'string') {
      const name = ref.split('/').pop() as string;
      const shared = isNode(components['responses']) ? components['responses'][name] : undefined;
      return isNode(shared)
        ? { response: shared, base: `/components/responses/${pointerToken(name)}` }
        : undefined;
    }
    return {
      response: raw,
      base: `/paths/${pointerToken(operation.path)}/${operation.method}/responses/${key}`,
    };
  }

  const label = (operation: OperationRef, status: number) =>
    `${operation.method.toUpperCase()} ${operation.path} -> ${status}`;

  /** Throws a `ContractError` naming the operation, the status and every mismatch */
  function check(operation: OperationRef, res: CheckedResponse): void {
    const found = responseOf(operation, res.status);
    if (!found)
      throw new ContractError(
        `${label(operation, res.status)}: status ${res.status} is not documented. Body: ${shorten(res.body)}`,
      );
    const content = isNode(found.response['content']) ? found.response['content'] : undefined;
    if (!content) {
      // A redirect's own text ("Found. Redirecting to ...") is not an answer body
      if (res.status >= 400 || (res.status < 300 && res.text !== ''))
        throw new ContractError(
          `${label(operation, res.status)}: the document describes no body, the answer has one: ${shorten(res.body)}`,
        );
      return;
    }
    const type = (res.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (!(type in content))
      throw new ContractError(
        `${label(operation, res.status)}: content type "${type}" is not documented (${Object.keys(content).join(', ')})`,
      );
    if (type !== 'application/json') return;
    const validate = validatorAt(`${found.base}/content/${pointerToken(type)}/schema`);
    if (validate(res.body)) return;
    const errors = (validate.errors ?? []) as ErrorObject[];
    const lines = errors.slice(0, 12).map((error) => {
      const extra =
        error.keyword === 'additionalProperties'
          ? ` "${String((error.params as { additionalProperty?: string }).additionalProperty)}"`
          : '';
      return `  ${error.instancePath || '/'}: ${error.message}${extra} (value: ${shorten(valueAt(res.body, error.instancePath))})`;
    });
    throw new ContractError(
      `${label(operation, res.status)}: the body does not match the document\n${lines.join('\n')}${
        errors.length > 12 ? `\n  ... and ${errors.length - 12} more` : ''
      }`,
    );
  }

  return { findOperation, check };
}
