import { RegisterSchema } from '@revamp/validation';
import { AppError } from '../middlewares/errorHandler.js';
import { registerUser } from './auth.service.js';

export interface CreateOwnerArgs {
  email: string;
  organizationName: string;
  name?: string;
}

const FLAGS = {
  '--email': 'email',
  '--organization': 'organizationName',
  '--name': 'name',
} as const;

/** Reads `--email`, `--organization` and optional `--name` from argv; the password is never an argument (stdin only) */
export function parseCreateOwnerArgs(argv: readonly string[]): CreateOwnerArgs {
  const found: Partial<Record<'email' | 'organizationName' | 'name', string>> = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i] as string;
    if (flag === '--password' || flag.startsWith('--password=')) {
      throw new Error('The password is read from stdin, never from an argument');
    }
    const key = (FLAGS as Record<string, 'email' | 'organizationName' | 'name'>)[flag];
    if (!key) throw new Error(`Unknown argument ${flag}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    found[key] = value;
    i++;
  }
  if (!found.email) throw new Error('--email is required');
  if (!found.organizationName) throw new Error('--organization is required');
  return {
    email: found.email,
    organizationName: found.organizationName,
    ...(found.name ? { name: found.name } : {}),
  };
}

/** The password as typed into stdin: one trailing line break removed, nothing else trimmed (spaces are part of a passphrase) */
export const passwordFromStdin = (raw: string): string => raw.replace(/\r?\n$/, '');

export interface CreatedOwner {
  userId: string;
  organizationId: string;
  email: string;
  organizationName: string;
}

/**
 * REV-211: the first studio and its owner on a server where sign-up is closed (`REGISTRATION_MODE=invite`). It takes the
 * same path as registration (same validation, hashing and one transaction), so an existing email is refused with
 * 409 EMAIL_TAKEN and nothing is changed. The session token is dropped and the password is never returned.
 */
export async function createOwner(args: CreateOwnerArgs, password: string): Promise<CreatedOwner> {
  const parsed = RegisterSchema.safeParse({ ...args, password });
  if (!parsed.success) {
    // Only the field names, never the values: the password must not reach any output
    const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || 'body'))];
    throw new AppError(400, 'VALIDATION_ERROR', `Invalid ${fields.join(', ')}`);
  }
  const session = await registerUser(parsed.data);
  return {
    userId: session.user.id,
    organizationId: session.organization.id,
    email: session.user.email,
    organizationName: session.organization.name,
  };
}
