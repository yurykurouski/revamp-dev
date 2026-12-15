// REV-178: the compile-time link between each response schema and its `@revamp/shared-types` interface. `tsc` fails
// here when an interface and its schema drift apart, so the OpenAPI document cannot describe a shape the API no
// longer sends. `Serialized<T>` turns every `Date` into its ISO string, the wire form.
import type { z } from 'zod';
import type {
  IApiError,
  IApiErrorResponse,
  IAuthContext,
  IAuthSession,
  ILeadStats,
  Serialized,
} from '@revamp/shared-types';
import type {
  AuthContextWireSchema,
  AuthSessionWireSchema,
  ErrorResponseWireSchema,
  LeadStatsWireSchema,
} from './index.js';

/** `true` only when each type is assignable to the other (optional `x?` and `x: T | undefined` count as equal) */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** Compiles only for `true`: a drifted pair shows up as "false is not assignable to true" at its line */
const linked = <T extends true>(): T => true as T;

// Exception: `IApiError.details` is `unknown` (any `AppError` may carry anything); every route that sends details sends
// an object, which is what the document promises, so the schema narrows it to a record
type ErrorWire = Omit<IApiErrorResponse, 'error'> & {
  error: Omit<IApiError, 'details'> & { details?: Record<string, unknown> };
};
linked<Same<ErrorWire, z.infer<typeof ErrorResponseWireSchema>>>();
linked<Same<Serialized<IAuthContext>, z.infer<typeof AuthContextWireSchema>>>();
linked<Same<Serialized<IAuthSession>, z.infer<typeof AuthSessionWireSchema>>>();
linked<Same<Serialized<ILeadStats>, z.infer<typeof LeadStatsWireSchema>>>();
