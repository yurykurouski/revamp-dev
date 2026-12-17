// Building blocks of the response schemas (REV-178). They describe the JSON the API sends, not the database:
// ids and dates are strings. They are never used to validate a response at runtime; the OpenAPI document is
// generated from them (apps/api/src/openapi) and a type-level link ties each one to its `@revamp/shared-types`
// interface (shared-types-link.ts).
import { z } from 'zod';

/** A string with an OpenAPI `format` (`email`, `uri`, …); the format is documentation, not validation */
export const formatted = (format: string) => z.string().meta({ format });

export const email = () => formatted('email');
export const uri = () => formatted('uri');

/** An ISO 8601 date-time string, the wire form of a `Date` */
export const dateTime = () =>
  z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), 'must be an ISO 8601 date-time')
    .meta({ format: 'date-time' });

/** A whole number; written as `type: integer` without the safe-integer bounds `z.number().int()` adds */
export const integer = () => z.number().meta({ type: 'integer' });

/** 24-character hexadecimal MongoDB ObjectId */
export const ObjectIdWireSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/)
  .meta({ example: '6740a1f09d4e5a0012ab35aa' });

/**
 * `id`: the same value as `_id`. The Mongoose models of leads, audits and MVP projects add it when a document is sent as
 * JSON (`toJSON`); a result read with `lean()` has none, so it is optional.
 */
export const idAlias = () =>
  ObjectIdWireSchema.describe(
    'The same value as `_id`; present when the API serializes a document, not a lean read',
  ).optional();

/**
 * `__v`: Mongoose's document version key. A route that sends a document of a model without a `toJSON` transform sends it
 * too. It is an implementation detail: do not rely on it.
 */
export const versionKey = () =>
  integer()
    .describe('Mongoose version key (an implementation detail; do not rely on it)')
    .optional();

/** An object whose keys are not listed (the nested shapes this reference only summarises) */
export const anyObject = () => z.record(z.string(), z.unknown());

/** Prose written as lines: a plain string for one line, or several joined with newlines (`''` is a blank line) */
export const lines = (...parts: string[]): string => parts.join('\n');
