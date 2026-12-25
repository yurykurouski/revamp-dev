// Logic of `npm run stack:test` (REV-268): the throw-away test stack of docker-compose.test.yml. Plain Node with no
// dependencies, like the other scripts that run before or beside `npm install`; scripts/stack-test.mjs wires it to the
// real docker and the real file system, scripts/__tests__/stack-test.spec.ts tests it with a fake runner.
import crypto from 'node:crypto';
import net from 'node:net';
import { randomToken } from './random-token.mjs';

/** The container stack and its test override, in the order compose merges them */
export const TEST_COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.test.yml'];

/** `revamp-test-<6 hex>`: a project of its own, so the run never meets `revamp-stack`, `revamp-mongo` or another run */
export function testProjectName(random = () => crypto.randomBytes(3).toString('hex')) {
  return `revamp-test-${random()}`;
}

/** Resolves a TCP port on 127.0.0.1 that was free a moment ago (the probe is closed again) */
export async function freePort() {
  return (await freePorts(1))[0];
}

/** Several distinct free ports: all probes stay open until every port is known, so two requests never get the same one */
export async function freePorts(count) {
  const servers = [];
  try {
    for (let i = 0; i < count; i += 1) {
      const server = net.createServer();
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      servers.push(server);
    }
    return servers.map((server) => server.address().port);
  } finally {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  }
}

const randomValue = (bytes = 18) => randomToken(bytes);

/**
 * The secrets of one run, fresh random values, as `writeStackSecretFiles` reads them. They go into seed files, never into
 * the env file or a container's environment. There is never a model or email-provider key among them: the test stack does
 * not read the root .env either (`env_file` is reset in docker-compose.test.yml), so nothing real can reach it.
 */
export function buildTestSecrets(random = randomValue) {
  return {
    JWT_SECRET: random(48),
    MONGO_ROOT_PASSWORD: random(),
    MONGO_APP_PASSWORD: random(),
    MONGO_READ_PASSWORD: random(),
    MONGO_ADMIN_PASSWORD: random(),
    STACK_S3_ACCESS_KEY: random(9),
    STACK_S3_SECRET_KEY: random(),
  };
}

/** The interpolation environment of one run: ports, image tag and where the seed files are. No secret in it. */
export function buildTestEnv({ dir, apiPort, dashboardPort, baseHash }) {
  return {
    STACK_API_PORT: String(apiPort),
    STACK_DASHBOARD_PORT: String(dashboardPort),
    IMAGE_TAG: 'test',
    STACK_SECRETS_SEED: dir,
    ...(baseHash ? { REVAMP_BASE_HASH: baseHash } : {}),
  };
}

/** The arguments every `docker compose` call of a run starts with: the project, its env file and the two compose files */
export function composeArgs(project, envFile) {
  return [
    'compose',
    '-p',
    project,
    '--env-file',
    envFile,
    ...TEST_COMPOSE_FILES.flatMap((file) => ['-f', file]),
  ];
}

/**
 * Builds and starts the stack, runs the smoke container against it, and always removes it again (containers, networks,
 * volumes). `run(cmd, args, { cwd })` resolves `{ status }`. Returns the exit code: the first failure's, else 0. A cleanup
 * that fails turns a passing run into a failing one: a leftover stack is a defect too.
 * @returns {Promise<number>}
 */
export async function runStackTest({ root, project, envFile }, run) {
  const compose = (...args) =>
    run('docker', [...composeArgs(project, envFile), ...args], { cwd: root });
  let code = 0;
  try {
    const up = await compose('up', '-d', '--build', '--wait');
    if (up.status !== 0) {
      code = up.status || 1;
    } else {
      const smoke = await compose('run', '--rm', 'smoke');
      if (smoke.status !== 0) code = smoke.status || 1;
    }
    if (code !== 0) await compose('logs', '--tail', '200');
  } finally {
    const down = await compose('down', '-v', '--remove-orphans');
    if (code === 0 && down.status !== 0) code = down.status || 1;
  }
  return code;
}
