/**
 * REV-211: creates the first studio and its owner while sign-up is closed (`REGISTRATION_MODE=invite`). Runs as
 * revamp_app (MONGODB_URI). The password is read from stdin, never from an argument (it would show in the process
 * list), and is never printed or logged.
 *
 *   printf '%s' "$PASSWORD" | npm run create-owner --workspace=@revamp/api -- --email you@example.com --organization "Studio" [--name "Ann"]
 *
 * An existing email is refused and nothing changes.
 */
import mongoose from 'mongoose';
import { maskEmail, redactMongoUri } from '@revamp/db';
import { env } from '../config/env.js';
import { AppError } from '../middlewares/errorHandler.js';
import { createOwner, parseCreateOwnerArgs, passwordFromStdin } from '../services/create-owner.js';

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY)
    throw new Error(
      'Pipe the password in on stdin, for example: printf \'%s\' "$PASSWORD" | npm run create-owner ...',
    );
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf-8');
}

async function main() {
  const args = parseCreateOwnerArgs(process.argv.slice(2));
  const password = passwordFromStdin(await readStdin());
  await mongoose.connect(env.MONGODB_URI);
  console.log(`[CreateOwner] ${redactMongoUri(env.MONGODB_URI)}`);
  const created = await createOwner(args, password);
  console.log(
    `[CreateOwner] created ${maskEmail(created.email)} as owner of "${created.organizationName}" (${created.organizationId})`,
  );
}

main()
  .catch((error: unknown) => {
    console.error(
      '[CreateOwner] Failed:',
      error instanceof AppError || error instanceof Error ? error.message : 'unknown error',
    );
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
