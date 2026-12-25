// Helpers for `npm run setup` and `npm run dev` (REV-95).
// Plain Node with no dependencies: setup runs before `npm install`.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomToken } from './random-token.mjs';

export const MIN_NODE_MAJOR = 20;

/** Long-running infrastructure services; `minio-init` is a one-shot job run after them. */
export const INFRA_SERVICES = ['mongo', 'redis', 'minio'];

/** Packages the apps import from their compiled `dist`, in build order. */
export const PACKAGES = ['shared-types', 'validation', 'db'];

export const APPS = [
  { name: 'api', workspace: '@revamp/api', color: 36, port: 4000 },
  { name: 'workers', workspace: '@revamp/workers', color: 35 },
  { name: 'dashboard', workspace: '@revamp/dashboard', color: 32, port: 5173 },
];

/** The dev infrastructure file (REV-304): the default docker-compose.yml is the whole system */
export const DEV_COMPOSE_FILE = 'docker-compose.dev.yml';

/** The arguments of a `docker` call that runs `compose` against the dev infrastructure */
export function devCompose(...args) {
  return ['compose', '-f', DEV_COMPOSE_FILE, ...args];
}

export const LLM_KEY_VARS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY'];

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
export const paint = (code, text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);

export const log = {
  step: (msg) => console.log(`\n${paint('1;34', '▸')} ${paint(1, msg)}`),
  ok: (msg) => console.log(`  ${paint(32, '✓')} ${msg}`),
  warn: (msg) => console.log(`  ${paint(33, '!')} ${msg}`),
  info: (msg) => console.log(`    ${msg}`),
};

/** Thrown for a failed check; `hint` tells the user how to fix it. */
export class SetupError extends Error {
  constructor(message, hint) {
    super(message);
    this.name = 'SetupError';
    this.hint = hint;
  }
}

/** Prints a SetupError (or any error) and exits with status 1. */
export function fail(error) {
  console.error(`\n${paint('1;31', '✗')} ${paint(1, error.message)}`);
  if (error.hint) console.error(`  ${error.hint.split('\n').join('\n  ')}`);
  process.exit(1);
}

/** Throws unless `version` (e.g. `v22.1.0`) is at least MIN_NODE_MAJOR. */
export function checkNodeVersion(version) {
  const major = Number.parseInt(String(version).replace(/^v/, ''), 10);
  if (!Number.isFinite(major) || major < MIN_NODE_MAJOR) {
    throw new SetupError(
      `Node.js ${MIN_NODE_MAJOR}+ is required, found ${version}.`,
      'Install the current LTS from https://nodejs.org (or run `nvm install --lts`).',
    );
  }
  return major;
}

export const DOCKER_INFO_TIMEOUT_MS = 20000;

/**
 * Throws unless the Docker CLI, Docker Compose v2 and a running daemon are available.
 * `run(cmd, args, options)` returns `{ status, stderr, error }` (spawnSync-like) so tests can stub it.
 */
export function checkDocker(run = runQuiet) {
  const cli = run('docker', ['--version']);
  if (cli.error || cli.status !== 0) {
    throw new SetupError(
      'Docker is not installed.',
      'Install Docker Desktop (https://www.docker.com/products/docker-desktop) and start it.',
    );
  }
  if (run('docker', ['compose', 'version']).status !== 0) {
    throw new SetupError(
      'Docker Compose v2 (`docker compose`) is not available.',
      'Update Docker Desktop, or install the compose plugin: https://docs.docker.com/compose/install/',
    );
  }
  // `docker info` hangs while Docker Desktop is starting; don't hang with it.
  const info = run('docker', ['info'], { timeout: DOCKER_INFO_TIMEOUT_MS });
  if (info.error?.code === 'ETIMEDOUT') {
    throw new SetupError(
      `Docker did not answer within ${DOCKER_INFO_TIMEOUT_MS / 1000} s.`,
      'Docker Desktop may still be starting. Wait until it says it is running, then try again\n(restart Docker Desktop if it stays stuck).',
    );
  }
  if (info.status !== 0) {
    const reason = (info.stderr || '').split('\n').find((line) => /error/i.test(line));
    throw new SetupError(
      'Docker is installed but not running.',
      `${reason ? `Docker says: ${reason.trim()}\n` : ''}Start (or restart) Docker Desktop, wait until it says it is running, then try again.`,
    );
  }
}

/** Copies `.env.example` to `.env` unless `.env` exists. Returns true when it created the file. */
export function ensureEnvFile(root) {
  const target = path.join(root, '.env');
  if (fs.existsSync(target)) return false;
  fs.copyFileSync(path.join(root, '.env.example'), target);
  return true;
}

/** Passwords of the local MongoDB users (REV-198); `npm run setup` generates them into `.env`. */
export const MONGO_PASSWORD_VARS = [
  'MONGO_ROOT_PASSWORD',
  'MONGO_APP_PASSWORD',
  'MONGO_READ_PASSWORD',
  'MONGO_ADMIN_PASSWORD',
];

/** The URI every `.env` had before REV-198: no user, so it is moved to the revamp_app one. */
export const LEGACY_MONGODB_URI = 'mongodb://localhost:27017/revamp';

/** URI of the local MongoDB for `user` (users live in `admin`, roles on `revamp`, single-node rs0). */
export function mongoUri(user, password) {
  return `mongodb://${encodeURIComponent(user)}:${encodeURIComponent(password)}@localhost:27017/revamp?authSource=admin&replicaSet=rs0&directConnection=true`;
}

const randomMongoPassword = () => randomToken(18);

/**
 * Gives `.env` a password for every MongoDB user and points the old default MONGODB_URI at revamp_app.
 * Existing passwords and a custom URI (Atlas, another host) are kept; a custom URI gets a warning.
 */
export function ensureMongoSecrets(root, randomPassword = randomMongoPassword) {
  const file = path.join(root, '.env');
  const original = fs.readFileSync(file, 'utf8');
  const env = parseEnv(original);
  let lines = original.split('\n');
  const setLine = (name, value) => {
    const index = lines.findIndex((line) =>
      new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`).test(line),
    );
    if (index >= 0) {
      lines[index] = `${name}=${value}`;
      return true;
    }
    return false;
  };

  const added = [];
  const appended = [];
  for (const name of MONGO_PASSWORD_VARS) {
    if (env[name]) continue;
    env[name] = randomPassword();
    added.push(name);
    if (!setLine(name, env[name])) appended.push(`${name}=${env[name]}`);
  }

  const appUri = mongoUri('revamp_app', env.MONGO_APP_PASSWORD);
  let uriUpdated = false;
  let warning;
  if (!env.MONGODB_URI || env.MONGODB_URI === LEGACY_MONGODB_URI) {
    if (!setLine('MONGODB_URI', appUri)) appended.push(`MONGODB_URI=${appUri}`);
    uriUpdated = true;
  } else if (env.MONGODB_URI !== appUri) {
    warning =
      'MONGODB_URI in .env points somewhere else and was left unchanged. For the local MongoDB, ' +
      'use the revamp_app user: mongodb://revamp_app:<MONGO_APP_PASSWORD>@localhost:27017/revamp?authSource=admin&replicaSet=rs0&directConnection=true';
  }

  if (appended.length) {
    if (lines[lines.length - 1] === '') lines.pop();
    lines = [
      ...lines,
      '',
      '# MongoDB users (REV-198), generated by npm run setup',
      ...appended,
      '',
    ];
  }
  if (added.length || uriUpdated) fs.writeFileSync(file, lines.join('\n'));
  return warning ? { added, uriUpdated, warning } : { added, uriUpdated };
}

/** The API refuses to start with a shorter JWT_SECRET (apps/api/src/config/env.ts) */
export const JWT_SECRET_MIN_LENGTH = 32;

/**
 * Gives `.env` a JWT_SECRET for the sign-in tokens (REV-206) when it has none, or one shorter than the API
 * accepts. An existing long enough secret is kept, so tokens survive a restart. Returns true when it wrote one.
 */
export function ensureJwtSecret(root, randomSecret = () => randomToken(48)) {
  const file = path.join(root, '.env');
  const original = fs.readFileSync(file, 'utf8');
  if ((parseEnv(original).JWT_SECRET ?? '').length >= JWT_SECRET_MIN_LENGTH) return false;
  const secret = randomSecret();
  const lines = original.split('\n');
  const index = lines.findIndex((line) => /^\s*(?:export\s+)?JWT_SECRET\s*=/.test(line));
  if (index >= 0) {
    lines[index] = `JWT_SECRET=${secret}`;
  } else {
    if (lines[lines.length - 1] === '') lines.pop();
    lines.push(
      '',
      '# Signs the sign-in tokens (REV-206), generated by npm run setup',
      `JWT_SECRET=${secret}`,
      '',
    );
  }
  fs.writeFileSync(file, lines.join('\n'));
  return true;
}

/** MinIO root credentials of the container stack (docker-compose.yml, REV-218); separate from S3_* so the dev MinIO is untouched. */
export const STACK_S3_VARS = ['STACK_S3_ACCESS_KEY', 'STACK_S3_SECRET_KEY'];

/** REV-269: the admin password of Grafana (the `monitoring` profile); handed to the container as a Docker secret file */
export const STACK_GRAFANA_VAR = 'STACK_GRAFANA_ADMIN_PASSWORD';

/**
 * Gives `.env` the MinIO credentials and the Grafana admin password the container stack needs, generated and never a
 * default. An existing value is kept. Returns the names it wrote. `randomValue(name)` makes one value; the default is
 * 24 random bytes for the Grafana password and 18 for the MinIO credentials.
 */
export function ensureStackSecrets(
  root,
  randomValue = (name) => randomToken(name === STACK_GRAFANA_VAR ? 24 : 18),
) {
  const file = path.join(root, '.env');
  const original = fs.readFileSync(file, 'utf8');
  const env = parseEnv(original);
  const lines = original.split('\n');
  const added = [];
  const appended = [];
  for (const name of [...STACK_S3_VARS, STACK_GRAFANA_VAR]) {
    if (env[name]) continue;
    const value = randomValue(name);
    added.push(name);
    const index = lines.findIndex((line) =>
      new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`).test(line),
    );
    if (index >= 0) lines[index] = `${name}=${value}`;
    else appended.push(`${name}=${value}`);
  }
  if (appended.length) {
    if (lines[lines.length - 1] === '') lines.pop();
    lines.push(
      '',
      '# MinIO credentials (REV-218) and the Grafana admin password (REV-269) of the container stack, generated by npm run stack:up',
      ...appended,
      '',
    );
  }
  if (added.length) fs.writeFileSync(file, lines.join('\n'));
  return added;
}

/** Where `npm run stack:up` writes the Docker secret files of the container stack (REV-220); git-ignored */
export const STACK_SECRETS_DIR = '.stack-secrets';

/** URI of the `revamp_app` user for the apps inside the container stack: the `mongo` container, replica set rs0 */
export function stackMongoUri(appPassword) {
  return `mongodb://revamp_app:${encodeURIComponent(appPassword)}@mongo:27017/revamp?authSource=admin&replicaSet=rs0&directConnection=true`;
}

/**
 * Writes the three Docker secret files docker-compose.yml mounts into the API and the workers: the JWT secret, the
 * MongoDB URI of the `revamp_app` user (it holds the password) and the stack's S3 secret key. The directory is private
 * to the owner; the files are world-readable because the containers run as another user and Docker bind-mounts them
 * as they are. A fourth file, `grafana_admin_password` (REV-269, the `monitoring` profile), is written when `env` holds the
 * password; `npm run stack:up` always has it, `npm run stack:test` never starts that profile and has none. Returns the file names it wrote. `dir` defaults to .stack-secrets/ in `root`; `npm run stack:test`
 * (REV-268) passes a per-run temp directory.
 */
export function writeStackSecretFiles(root, env, dir = path.join(root, STACK_SECRETS_DIR)) {
  const needed = {
    jwt_secret: env.JWT_SECRET,
    mongodb_uri: env.MONGO_APP_PASSWORD,
    s3_secret_key: env.STACK_S3_SECRET_KEY,
  };
  for (const [name, value] of Object.entries(needed)) {
    if (!value)
      throw new SetupError(
        `Cannot write the ${name} secret.`,
        'A value is missing in .env; run `npm run stack:up` again after `npm run setup`.',
      );
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const contents = {
    jwt_secret: env.JWT_SECRET,
    mongodb_uri: stackMongoUri(env.MONGO_APP_PASSWORD),
    s3_secret_key: env.STACK_S3_SECRET_KEY,
    ...(env[STACK_GRAFANA_VAR] ? { grafana_admin_password: env[STACK_GRAFANA_VAR] } : {}),
  };
  for (const [name, value] of Object.entries(contents)) {
    const file = path.join(dir, name);
    fs.rmSync(file, { force: true });
    fs.writeFileSync(file, `${value}\n`, { mode: 0o444 });
    fs.chmodSync(file, 0o444);
  }
  return Object.keys(contents);
}

/** Minimal dotenv parser: KEY=value lines, optional quotes, `#` comments. */
export function parseEnv(text) {
  const env = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    const quoted = value.match(/^(['"])(.*)\1$/);
    if (quoted) value = quoted[2];
    else value = value.replace(/\s+#.*$/, '');
    env[match[1]] = value;
  }
  return env;
}

/**
 * Which LLM providers the workers can use (API keys set in `env`, and the Claude Code CLI when
 * `cliFound`) and what is still missing. The design critique picks the CLI on its own; MVP copy
 * uses it only when MVP_LLM_PROVIDER=claude-cli, since without a key it falls back to no provider.
 */
export function llmAdvice(env, cliFound) {
  const keyed = LLM_KEY_VARS.filter((key) => env[key]).map((key) =>
    key.replace('_API_KEY', '').toLowerCase(),
  );
  const providers = cliFound ? [...keyed, 'claude-cli'] : keyed;
  const warnings = [];
  if (!providers.length) {
    warnings.push(
      'No LLM provider configured. Audits and MVP generation will fail until you add one:',
      'put ANTHROPIC_API_KEY or OPENAI_API_KEY in .env, or install and log in to the Claude Code CLI',
      'and set MVP_LLM_PROVIDER=claude-cli in .env.',
    );
  } else if (!keyed.length && !env.MVP_LLM_PROVIDER) {
    warnings.push(
      'Only the Claude Code CLI was found. Set MVP_LLM_PROVIDER=claude-cli in .env so MVP generation uses it too.',
    );
  }
  return { providers, warnings };
}

/** True when `cmd` resolves on PATH (or is an existing file path). */
export function commandExists(cmd) {
  if (!cmd) return false;
  if (cmd.includes('/') || cmd.includes('\\')) return fs.existsSync(cmd);
  const probe =
    process.platform === 'win32'
      ? runQuiet('where', [cmd])
      : runQuiet('sh', ['-c', `command -v "${cmd}"`]);
  return probe.status === 0;
}

function newestMtime(dir) {
  let newest = 0;
  if (!fs.existsSync(dir)) return newest;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const mtime = entry.isDirectory() ? newestMtime(full) : fs.statSync(full).mtimeMs;
    if (mtime > newest) newest = mtime;
  }
  return newest;
}

/**
 * Names of the packages whose `dist` is missing or older than their `src` or `package.json`,
 * so `npm run dev` rebuilds them only when needed (e.g. after a `git pull`).
 */
export function stalePackages(root, packages = PACKAGES) {
  return packages.filter((name) => {
    const dir = path.join(root, 'packages', name);
    const entry = path.join(dir, 'dist', 'index.js');
    if (!fs.existsSync(entry)) return true;
    const built = fs.statSync(entry).mtimeMs;
    return (
      newestMtime(path.join(dir, 'src')) > built ||
      fs.statSync(path.join(dir, 'package.json')).mtimeMs > built
    );
  });
}

/** Resolves true when something accepts TCP connections on `port` at localhost (IPv4 or IPv6). */
export function isPortInUse(port, timeoutMs = 500) {
  const probe = (host) =>
    new Promise((resolve) => {
      const socket = net.connect({ port, host });
      const done = (busy) => {
        socket.destroy();
        resolve(busy);
      };
      socket.setTimeout(timeoutMs, () => done(false));
      socket.once('connect', () => done(true));
      socket.once('error', () => done(false));
    });
  return Promise.all([probe('127.0.0.1'), probe('::1')]).then((results) => results.some(Boolean));
}

/**
 * Splits a stream chunk into complete lines, each prefixed with `prefix`.
 * Returns the prefixed text and the unfinished tail to carry into the next chunk.
 */
export function prefixLines(prefix, chunk, carry = '') {
  const lines = (carry + chunk).split(/\r?\n/);
  const rest = lines.pop();
  return { text: lines.map((line) => `${prefix} ${line}\n`).join(''), rest };
}

/** `name` padded to the longest app name, colored, in brackets: `[api      ]`. */
export function appPrefix(app, apps = APPS) {
  const width = Math.max(...apps.map((a) => a.name.length));
  return paint(app.color, `[${app.name.padEnd(width)}]`);
}

export function runQuiet(cmd, args, options = {}) {
  return spawnSync(cmd, args, {
    encoding: 'utf8',
    stdio: 'pipe',
    shell: process.platform === 'win32',
    ...options,
  });
}

/** Runs a command with inherited output; throws a SetupError with `hint` when it fails. */
export function runOrFail(cmd, args, { cwd, hint } = {}) {
  const result = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error || result.status !== 0) {
    throw new SetupError(`\`${[cmd, ...args].join(' ')}\` failed.`, hint);
  }
}

export const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

/** Exit codes of scripts/mongo/ensure-ready.js. */
export const ENSURE_READY_EXIT = { ok: 0, failed: 1, rootPasswordMismatch: 2 };

/**
 * Initiates the rs0 replica set and creates or updates the MongoDB users (REV-198) by running
 * scripts/mongo/ensure-ready.js inside the mongo container. Passwords travel in the environment,
 * never in argv. Returns the script's output lines (one per user, no passwords).
 */
export function ensureMongoReady(root, env, run = runQuiet) {
  const missing = MONGO_PASSWORD_VARS.filter((name) => !env[name]);
  if (missing.length) {
    throw new SetupError(
      `.env has no ${missing.join(', ')}; run \`npm run setup\` to generate the MongoDB passwords.`,
      'Setup keeps every value already in .env and only adds the missing ones.',
    );
  }
  const passEnv = MONGO_PASSWORD_VARS.flatMap((name) => ['-e', name]);
  const result = run(
    'docker',
    devCompose(
      'exec',
      '-T',
      ...passEnv,
      'mongo',
      'mongosh',
      '--quiet',
      '--norc',
      '/revamp-scripts/ensure-ready.js',
    ),
    {
      cwd: root,
      env: {
        ...process.env,
        ...Object.fromEntries(MONGO_PASSWORD_VARS.map((name) => [name, env[name]])),
      },
    },
  );
  if (result.status === ENSURE_READY_EXIT.rootPasswordMismatch) {
    throw new SetupError(
      'MongoDB already has users, and MONGO_ROOT_PASSWORD in .env does not log in as revamp_root.',
      'The data volume was set up with another .env. Either put the old MONGO_ROOT_PASSWORD back into .env,\n' +
        'or start over with `docker compose -f docker-compose.dev.yml down -v` (this deletes all local MongoDB, Redis and MinIO data).',
    );
  }
  if (result.error || result.status !== 0) {
    throw new SetupError(
      'Could not set up the MongoDB users and replica set.',
      `${(result.stderr || result.error?.message || '').trim()}\nRun \`docker compose -f docker-compose.dev.yml logs mongo\` for the server side.`,
    );
  }
  return (result.stdout || '').split('\n').filter(Boolean);
}

/**
 * Starts MongoDB, Redis and MinIO and waits until they are healthy, makes sure the MongoDB users and
 * replica set exist (REV-198), then creates the MinIO buckets. Used by setup, dev and docker:up.
 */
export function startInfrastructure(root) {
  const secrets = ensureMongoSecrets(root);
  if (secrets.added.length) log.ok(`Generated ${secrets.added.join(', ')} in .env`);
  if (secrets.uriUpdated) log.ok('MONGODB_URI in .env now logs in as revamp_app');
  if (secrets.warning) log.warn(secrets.warning);
  if (ensureJwtSecret(root)) log.ok('Generated JWT_SECRET in .env');

  const portsHint =
    'Check that Docker is running and that ports 27017, 6379, 9000 and 9001 are free\n' +
    '(another MongoDB/Redis on this machine will clash). See `docker compose -f docker-compose.dev.yml logs`.';
  runOrFail('docker', devCompose('up', '-d', '--wait', ...INFRA_SERVICES), {
    cwd: root,
    hint: portsHint,
  });
  const env = parseEnv(fs.readFileSync(path.join(root, '.env'), 'utf8'));
  for (const line of ensureMongoReady(root, env)) log.ok(line);
  const init = runQuiet('docker', devCompose('run', '--rm', 'minio-init'), { cwd: root });
  if (init.status !== 0) {
    throw new SetupError(
      'Could not create the MinIO buckets.',
      `${(init.stderr || '').trim()}\nRun \`docker compose -f docker-compose.dev.yml run --rm minio-init\` to see the full output.`,
    );
  }
}

/** Spawns an app's dev server in its own process group so the whole tree can be stopped. */
export function spawnApp(app, root) {
  return spawn(npm, ['run', 'dev', '--silent', `--workspace=${app.workspace}`], {
    cwd: root,
    // Output is piped for the prefixes; keep the apps' colors anyway.
    env: process.env.NO_COLOR ? process.env : { ...process.env, FORCE_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    shell: process.platform === 'win32',
  });
}

/** Stops a child started by spawnApp together with its descendants (npm → tsx → node). */
export function stopProcessTree(child, signal = 'SIGTERM') {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  try {
    if (process.platform === 'win32')
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
    else process.kill(-child.pid, signal);
  } catch {
    // Already gone.
  }
}
