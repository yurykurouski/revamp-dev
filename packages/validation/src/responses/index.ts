import { ApiErrorCodeWireSchema, ErrorResponseWireSchema, HealthWireSchema } from './system.js';
import {
  AuthContextWireSchema,
  AuthSessionEnvelopeWireSchema,
  AuthSessionWireSchema,
  RoleWireSchema,
} from './auth.js';
import { LeadStatsWireSchema, LeadStatusWireSchema } from './leads.js';
import { ObjectIdWireSchema } from './common.js';

export { ObjectIdWireSchema } from './common.js';
export * as wire from './wire.js';
export * from './system.js';
export * from './auth.js';
export * from './leads.js';

/**
 * Every response schema that is a named component of the OpenAPI document (`#/components/schemas/<key>`).
 * The key is the component name; the value is the Zod schema the component is generated from.
 */
export const WIRE_SCHEMAS = {
  ObjectId: ObjectIdWireSchema,
  ApiErrorCode: ApiErrorCodeWireSchema,
  ErrorResponse: ErrorResponseWireSchema,
  Health: HealthWireSchema,
  Role: RoleWireSchema,
  AuthContext: AuthContextWireSchema,
  AuthSession: AuthSessionWireSchema,
  AuthSessionEnvelope: AuthSessionEnvelopeWireSchema,
  LeadStatus: LeadStatusWireSchema,
  LeadStats: LeadStatsWireSchema,
} as const;
