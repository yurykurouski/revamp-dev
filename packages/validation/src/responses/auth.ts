import { z } from 'zod';
import { ORGANIZATION_ROLES } from '@revamp/shared-types';
import { ObjectIdWireSchema, email } from './common.js';
import { envelope } from './envelope.js';

export const RoleWireSchema = z.enum(ORGANIZATION_ROLES);

/** `IAuthContext`: who calls, in which studio, with which role */
export const AuthContextWireSchema = z.object({
  user: z.object({ id: ObjectIdWireSchema, email: email(), name: z.string().optional() }),
  organization: z.object({ id: ObjectIdWireSchema, name: z.string() }),
  role: RoleWireSchema,
  platformAdmin: z
    .boolean()
    .optional()
    .describe(
      "Only in `GET /auth/me`. True when the user's email is in `PLATFORM_ADMIN_EMAILS` (REV-232); only then do `/admin/*` routes answer",
    ),
});

/** `IAuthSession`: the context plus the bearer token */
export const AuthSessionWireSchema = AuthContextWireSchema.extend({
  token: z.string().describe('The bearer token (JWT, 7 days)'),
});

export const AuthSessionEnvelopeWireSchema = envelope(AuthSessionWireSchema);
