// The typed registry of the API's OpenAPI document (REV-178). An operation says what a route answers in plain data
// and Zod schemas; `buildOpenApiDocument()` (build.ts) turns the registry into the document. Nothing here is YAML.
import type { z } from 'zod';

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** One example of a body: `value` is parsed with the media's schema by the CI test, so it cannot drift */
export interface ExampleDef {
  summary?: string;
  description?: string;
  value: unknown;
}

export interface MediaDef {
  schema: z.ZodType;
  /** One example, or `examples` for several (a map of name to example) */
  example?: unknown;
  examples?: Record<string, ExampleDef>;
}

export interface HeaderDef {
  description?: string;
  schema: z.ZodType;
}

export interface ResponseDef {
  description: string;
  headers?: Record<string, HeaderDef | NamedHeader>;
  /** By content type; omitted for an answer without a body (a redirect) */
  content?: Record<string, MediaDef>;
}

export interface ParameterDef {
  name: string;
  in: 'path' | 'query' | 'header';
  required?: boolean;
  description?: string;
  schema: z.ZodType;
}

export interface BodyDef {
  required?: boolean;
  description?: string;
  /** Default `application/json` */
  contentType?: string;
  schema: z.ZodType;
  example?: unknown;
  examples?: Record<string, ExampleDef>;
}

/** The names of the shared headers, parameters and responses of `components` (shared.ts) */
export type NamedHeader = { ref: 'RateLimitLimit' | 'RateLimitRemaining' };
export type NamedParameter = string;
export type NamedResponse = string;

export interface OperationDef {
  method: HttpMethod;
  /** In the document's form: `/leads/{id}` (the `.gif` alias of the track route is one operation) */
  path: string;
  tag: string;
  operationId: string;
  summary: string;
  description?: string;
  /** No token needed (`security: []`); it must be in the public list of `route-auth.spec.ts` */
  public?: boolean;
  parameters?: Array<ParameterDef | NamedParameter>;
  body?: BodyDef;
  /** By status code; a string is the name of a shared response of `components.responses` */
  responses: Record<string, ResponseDef | NamedResponse>;
}
