// REV-304: the entry point of the one-shot `secrets-init` service of docker-compose.yml. It fills the `stack_secrets`
// volume (/secrets) from the seed directory (/seed), generating every value the seed does not hold. It logs file names
// only, never a value. The STACK_SECRETS_* overrides are for the tests, which run it on the host without root.
import { fillStackSecrets } from './lib/stack-secrets.mjs';

try {
  const { status, generated } = fillStackSecrets({
    volume: process.env.STACK_SECRETS_VOLUME || '/secrets',
    seedDir: process.env.STACK_SECRETS_SEED_DIR || '/seed',
    ...(process.env.STACK_SECRETS_SKIP_CHOWN === '1' ? { chown: () => {} } : {}),
  });
  console.log(
    status === 'kept'
      ? 'secrets-init: kept the existing secrets'
      : `secrets-init: wrote the stack secrets (generated: ${generated.join(', ') || 'none'})`,
  );
} catch (error) {
  console.error(`secrets-init: ${error.message}`);
  process.exit(1);
}
