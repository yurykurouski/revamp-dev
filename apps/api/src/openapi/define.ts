import { z } from 'zod';
import { wire } from '@revamp/validation';
import type { ParameterDef } from './types.js';

/** Prose written as lines: a plain string for one line, or several joined with newlines (`''` is a blank line) */
export const lines = wire.lines;

type Shape = Record<string, z.ZodType>;

/**
 * The query parameters of a Zod query schema, one per property. `required` and each schema come from the Zod schema (the
 * same conversion the request body schemas get), so the document cannot disagree with the validation; only the prose is
 * written here.
 */
export function queryParameters(
  schema: z.ZodObject<Shape>,
  descriptions: Record<string, string> = {},
): ParameterDef[] {
  const json = z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io: 'input',
    unrepresentable: 'any',
  }) as { required?: string[] };
  const required = new Set(json.required ?? []);
  return Object.entries(schema.shape).map(([name, field]) => {
    const description = descriptions[name];
    return {
      name,
      in: 'query' as const,
      ...(required.has(name) ? { required: true } : {}),
      ...(description ? { description } : {}),
      schema: field,
    };
  });
}

/** A path parameter described by its own prose and a schema */
export const pathParameter = (
  name: string,
  schema: z.ZodType,
  description?: string,
): ParameterDef => ({
  name,
  in: 'path',
  required: true,
  ...(description ? { description } : {}),
  schema,
});
