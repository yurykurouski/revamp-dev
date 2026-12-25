#!/usr/bin/env node
// `npm run stack:test` (REV-268): builds the whole system in containers under a throw-away project, runs the smoke
// container against it (health, sign-up, demo data, sign-in, a served demo page, the dashboard) and removes everything,
// also when a step fails or the run is interrupted. docker-compose.test.yml is the override it uses.
//
// It never reads or writes the root .env or .stack-secrets/, and never touches `revamp-stack`, `revamp-mongo` or the dev
// data: its project is `revamp-test-<random>`, its images are `:test`, its credentials are generated into a temp directory
// that is deleted at the end, and it picks its own free ports on 127.0.0.1.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDocker, fail, log, writeStackSecretFiles } from './lib/dev-stack.mjs';
import { baseHash, resolveImageIds } from './lib/docker-images.mjs';
import {
  buildTestEnv,
  buildTestSecrets,
  composeArgs,
  freePorts,
  runStackTest,
  testProjectName,
} from './lib/stack-test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const started = Date.now();

let dir;
let current;
let interrupted = false;

/** Runs a command with the terminal attached. Resolves `{ status }` (130 when a signal ended it); a failed start is status 1 */
function run(cmd, args, { cwd }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: 'inherit' });
    if (!args.includes('down')) current = child;
    child.once('error', (error) => {
      console.error(`Could not run ${cmd}: ${error.message}`);
      resolve({ status: 1 });
    });
    child.once('exit', (status, signal) => resolve({ status: status ?? (signal ? 130 : 1) }));
  });
}

/** Ctrl+C reaches docker too (same process group); SIGTERM does not, so it is passed on. The cleanup runs either way. */
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (interrupted) return;
    interrupted = true;
    log.step(`${signal}: stopping and removing the test stack`);
    current?.kill(signal);
  });
}

let code = 1;
let project = '';
try {
  log.step('Checking Docker');
  checkDocker();

  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'revamp-stack-test-'));
  fs.chmodSync(dir, 0o700);
  project = testProjectName();
  const [apiPort, dashboardPort] = await freePorts(2);
  // REV-266: the same content-hashed base images as `npm run stack:up`, so a build shares its layers with that stack
  const hash = baseHash(root, resolveImageIds());
  const env = buildTestEnv({ dir, apiPort, dashboardPort, baseHash: hash });
  const envFile = path.join(dir, 'test.env');
  fs.writeFileSync(
    envFile,
    `${Object.entries(env)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n')}\n`,
    { mode: 0o600 },
  );
  writeStackSecretFiles(root, buildTestSecrets(), dir);
  log.ok(
    `Project ${project}: API on 127.0.0.1:${apiPort}, dashboard on 127.0.0.1:${dashboardPort}, images revamp-*:test`,
  );

  log.step('Building, starting and smoke-testing the stack (the first build takes a few minutes)');
  code = await runStackTest({ root, project, envFile }, run);
  if (interrupted) code = 130;
  const seconds = Math.round((Date.now() - started) / 1000);
  if (code === 0) log.ok(`Test stack passed in ${seconds} s and was removed`);
  else
    console.error(
      `\nTest stack FAILED (exit ${code}) after ${seconds} s; the stack was removed. See the output above.`,
    );
} catch (error) {
  // The compose project may exist already: remove it, the temp dir is deleted below
  if (project && dir)
    await run(
      'docker',
      [...composeArgs(project, path.join(dir, 'test.env')), 'down', '-v', '--remove-orphans'],
      { cwd: root },
    );
  fail(error);
} finally {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
