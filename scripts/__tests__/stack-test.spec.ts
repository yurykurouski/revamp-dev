import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without type declarations (it runs before `npm install`)
import * as stackTest from '../lib/stack-test.mjs';
// @ts-expect-error plain .mjs helper without type declarations
import { isPortInUse, writeStackSecretFiles } from '../lib/dev-stack.mjs';

const {
  TEST_COMPOSE_FILES,
  buildTestEnv,
  composeArgs,
  freePort,
  freePorts,
  runStackTest,
  testProjectName,
} = stackTest;

type Call = { cmd: string; args: string[] };

/** A fake runner: records every call and answers with the status chosen for the first compose subcommand it matches */
function fakeRun(statuses: Record<string, number> = {}) {
  const calls: Call[] = [];
  const run = async (cmd: string, args: string[]) => {
    calls.push({ cmd, args });
    const sub = ['up', 'run', 'logs', 'down'].find((word) => args.includes(word)) ?? '';
    return { status: statuses[sub] ?? 0 };
  };
  const subs = () =>
    calls.map((call) => ['up', 'run', 'logs', 'down'].find((word) => call.args.includes(word)));
  return { calls, run, subs };
}

describe('testProjectName (REV-268)', () => {
  it('is revamp-test- and six hex digits, different on every call', () => {
    const names = new Set([
      testProjectName(),
      testProjectName(),
      testProjectName(),
      testProjectName(),
    ]);
    for (const name of names) expect(name).toMatch(/^revamp-test-[0-9a-f]{6}$/);
    expect(names.size).toBeGreaterThan(1);
  });
});

describe('buildTestEnv (REV-268)', () => {
  const options = { dir: '/tmp/secrets', apiPort: 41000, dashboardPort: 41001 };

  it('holds every value the full stack interpolates, and no LLM key', () => {
    const env = buildTestEnv(options);
    for (const key of [
      'MONGO_ROOT_PASSWORD',
      'MONGO_APP_PASSWORD',
      'MONGO_READ_PASSWORD',
      'MONGO_ADMIN_PASSWORD',
      'STACK_S3_ACCESS_KEY',
      'STACK_S3_SECRET_KEY',
      'JWT_SECRET',
      'MONGODB_URI',
    ]) {
      expect(env[key], key).toEqual(expect.any(String));
      expect(env[key].length, key).toBeGreaterThan(5);
    }
    expect(Object.keys(env).filter((key) => /_API_KEY$/.test(key))).toEqual([]);
    expect(env.JWT_SECRET.length).toBeGreaterThanOrEqual(32);
  });

  it('never builds a secret that starts with "-" (REV-275)', () => {
    for (let i = 0; i < 200; i += 1) {
      for (const [key, value] of Object.entries(buildTestEnv(options))) {
        expect(String(value).startsWith('-'), key).toBe(false);
      }
    }
  });

  it('carries the ports, the tag and the secrets directory of the run', () => {
    const env = buildTestEnv(options);
    expect(env).toMatchObject({
      STACK_API_PORT: '41000',
      STACK_DASHBOARD_PORT: '41001',
      IMAGE_TAG: 'test',
      REVAMP_TEST_SECRETS_DIR: '/tmp/secrets',
    });
  });

  it('points the app user at the mongo container with directConnection, as stack:up does', () => {
    const env = buildTestEnv(options);
    expect(env.MONGODB_URI).toBe(
      `mongodb://revamp_app:${encodeURIComponent(env.MONGO_APP_PASSWORD)}@mongo:27017/revamp?authSource=admin&replicaSet=rs0&directConnection=true`,
    );
  });

  it('draws new passwords on every call and uses no password twice', () => {
    const first = buildTestEnv(options);
    const second = buildTestEnv(options);
    expect(second.MONGO_APP_PASSWORD).not.toBe(first.MONGO_APP_PASSWORD);
    expect(second.JWT_SECRET).not.toBe(first.JWT_SECRET);
    const secrets = [
      'MONGO_ROOT_PASSWORD',
      'MONGO_APP_PASSWORD',
      'MONGO_READ_PASSWORD',
      'MONGO_ADMIN_PASSWORD',
      'STACK_S3_SECRET_KEY',
      'JWT_SECRET',
    ].map((key) => first[key]);
    expect(new Set(secrets).size).toBe(secrets.length);
  });

  it('adds the base image hash only when it is given', () => {
    expect(buildTestEnv(options)).not.toHaveProperty('REVAMP_BASE_HASH');
    expect(buildTestEnv({ ...options, baseHash: 'abc123' }).REVAMP_BASE_HASH).toBe('abc123');
  });

  it('writes values a dotenv file keeps as they are', () => {
    const env = buildTestEnv(options);
    for (const [key, value] of Object.entries(env)) expect(value, key).not.toMatch(/[\s"'$#]/);
  });
});

describe('the test stack and the monitoring secret (REV-269)', () => {
  it('needs no Grafana password: the monitoring profile is never started, so its secret file is not written', () => {
    const env = buildTestEnv({ dir: '/tmp/secrets', apiPort: 1, dashboardPort: 2 });
    expect(env).not.toHaveProperty('STACK_GRAFANA_ADMIN_PASSWORD');
    expect(TEST_COMPOSE_FILES.join(' ')).not.toMatch(/monitoring/);
  });
});

describe('composeArgs (REV-268)', () => {
  it('names the project, the env file and both compose files, in that order', () => {
    expect(TEST_COMPOSE_FILES).toEqual(['docker-compose.full.yml', 'docker-compose.test.yml']);
    expect(composeArgs('revamp-test-abc123', '/tmp/x/test.env')).toEqual([
      'compose',
      '-p',
      'revamp-test-abc123',
      '--env-file',
      '/tmp/x/test.env',
      '-f',
      'docker-compose.full.yml',
      '-f',
      'docker-compose.test.yml',
    ]);
  });
});

describe('runStackTest (REV-268)', () => {
  const options = { root: '/repo', project: 'revamp-test-abc123', envFile: '/tmp/x/test.env' };

  it('builds and waits, runs the smoke container, and removes everything', async () => {
    const { calls, run, subs } = fakeRun();
    expect(await runStackTest(options, run)).toBe(0);
    expect(subs()).toEqual(['up', 'run', 'down']);
    const [up, smoke, down] = calls.map((call) => call.args);
    expect(up).toEqual(expect.arrayContaining(['up', '-d', '--build', '--wait']));
    expect(smoke).toEqual(expect.arrayContaining(['run', '--rm', 'smoke']));
    expect(down).toEqual(expect.arrayContaining(['down', '-v', '--remove-orphans']));
    for (const call of calls)
      expect(call.args.slice(0, 3)).toEqual(['compose', '-p', 'revamp-test-abc123']);
  });

  it('runs docker in the repository, so the compose files and the mounted script resolve', async () => {
    const seen: unknown[] = [];
    await runStackTest(options, async (_cmd: string, _args: string[], opts: unknown) => {
      seen.push(opts);
      return { status: 0 };
    });
    for (const opts of seen) expect(opts).toMatchObject({ cwd: '/repo' });
  });

  it('prints the logs and removes the stack when the build or the wait fails, and never runs the smoke', async () => {
    const { run, subs } = fakeRun({ up: 1 });
    expect(await runStackTest(options, run)).toBe(1);
    expect(subs()).toEqual(['up', 'logs', 'down']);
  });

  it('prints the logs and removes the stack when a smoke step fails, and returns its code', async () => {
    const { calls, run, subs } = fakeRun({ run: 1 });
    expect(await runStackTest(options, run)).toBe(1);
    expect(subs()).toEqual(['up', 'run', 'logs', 'down']);
    expect(calls[2]?.args).toEqual(expect.arrayContaining(['logs', '--tail', '200']));
  });

  it('keeps the exit code of the failing step', async () => {
    expect(await runStackTest(options, fakeRun({ run: 7 }).run)).toBe(7);
    expect(await runStackTest(options, fakeRun({ up: 18 }).run)).toBe(18);
  });

  it('still removes the stack when running docker throws', async () => {
    const calls: string[] = [];
    const run = async (_cmd: string, args: string[]) => {
      calls.push(args.includes('down') ? 'down' : 'other');
      if (!args.includes('down')) throw new Error('spawn failed');
      return { status: 0 };
    };
    await expect(runStackTest(options, run)).rejects.toThrow('spawn failed');
    expect(calls.at(-1)).toBe('down');
  });

  it('does not let a failing cleanup hide a passing run, but does not report it as passed either', async () => {
    expect(await runStackTest(options, fakeRun({ down: 1 }).run)).not.toBe(0);
  });
});

describe('freePort (REV-268)', () => {
  it('returns a port nothing listens on once the probe is closed', async () => {
    const port = await freePort();
    expect(port).toBeGreaterThan(1023);
    expect(await isPortInUse(port)).toBe(false);
  });

  it('returns distinct ports for several requests at once', async () => {
    const ports = await freePorts(3);
    expect(new Set(ports).size).toBe(3);
  });
});

describe('writeStackSecretFiles with a target directory (REV-268)', () => {
  let root: string;
  let dir: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'rev268-root-'));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev268-secrets-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes there and not into .stack-secrets', () => {
    const env = { JWT_SECRET: 'j'.repeat(40), MONGO_APP_PASSWORD: 'pw', STACK_S3_SECRET_KEY: 's3' };
    expect(writeStackSecretFiles(root, env, dir)).toEqual([
      'jwt_secret',
      'mongodb_uri',
      's3_secret_key',
    ]);
    expect(fs.readdirSync(dir).sort()).toEqual(['jwt_secret', 'mongodb_uri', 's3_secret_key']);
    expect(fs.existsSync(path.join(root, '.stack-secrets'))).toBe(false);
  });
});
