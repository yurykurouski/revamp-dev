#!/usr/bin/env node
// `npm run stack:metrics` (REV-265): measures the container stack and prints the Markdown the README's "Metrics" tables
// are copied from: cold and warm build time and the size of each app image (and of the image as built before REV-217),
// the cold start of the whole stack from empty volumes, and memory and CPU of every container idle and during one audit.
//
//   npm run stack:metrics                  everything, about 30 to 40 minutes on a laptop (eight builds on fresh builders)
//   npm run stack:metrics -- --no-before   skip the three builds of the commit before REV-217
//   npm run stack:metrics -- --no-builds   runtime figures only (builds the images untimed, with the default builder)
//   npm run stack:metrics -- --audit-url <url>   the site the one audit looks at (default https://www.w3.org/)
//   npm run stack:metrics -- --keep-images       leave the :metrics images in place
//
// It runs `HEAD` as committed (`git archive`: uncommitted changes are not measured) in a temp directory, under the project
// `revamp-metrics-<random>` with the throw-away test override (docker-compose.test.yml: tmpfs volumes, generated secrets,
// no .env, so no model or email key). Each image is built on a buildx builder of its own, so the cache of every build
// starts empty. It never reads the root .env and never touches `revamp-stack`, `revamp-mongo`, the dev data, the
// `:local` / `:test` images or the default builder; it removes the project, its volumes, its builders, its `:metrics`
// images and its temp directory at the end, also when a step fails or the run is interrupted (the shared base images
// `revamp-node-base:*` stay: they are content-hashed and shared with `stack:up`).
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDocker, fail, log, writeStackSecretFiles } from './lib/dev-stack.mjs';
import { baseHash, resolveImageIds } from './lib/docker-images.mjs';
import {
  APP_IMAGES,
  BEFORE_COMMIT,
  measureBuilds,
  parseStatsLine,
  renderReport,
  summarizeSamples,
} from './lib/stack-metrics.mjs';
import { buildTestEnv, buildTestSecrets, composeArgs, freePorts } from './lib/stack-test.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const started = Date.now();

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const auditUrl = args.includes('--audit-url')
  ? args[args.indexOf('--audit-url') + 1]
  : 'https://www.w3.org/';
if (!auditUrl || auditUrl.startsWith('--')) {
  console.error('--audit-url needs a URL');
  process.exit(2);
}
const noBefore = flag('--no-before');
const noBuilds = flag('--no-builds');
const keepImages = flag('--keep-images');

const IDLE_WAIT_MS = 30_000;
const IDLE_SAMPLES = 10;
const AUDIT_TIMEOUT_MS = 300_000;

// Quiet build output: a failed build still prints its error
process.env.BUILDKIT_PROGRESS = 'quiet';
process.env.COMPOSE_PROGRESS = 'quiet';

let current;
let interrupted = false;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A cleanup command still runs after an interrupt; anything else is refused once the run was interrupted */
const isCleanup = (cmdArgs) => cmdArgs.includes('down') || cmdArgs.includes('rm');

/** Runs a command; resolves `{ status, stdout }` (130 when a signal ended it, 1 when it could not start) */
function run(cmd, cmdArgs, { cwd, env } = {}) {
  if (interrupted && !isCleanup(cmdArgs)) return Promise.resolve({ status: 130, stdout: '' });
  return new Promise((resolve) => {
    const child = spawn(cmd, cmdArgs, {
      cwd,
      env: env ?? process.env,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    if (!isCleanup(cmdArgs)) current = child;
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.once('error', (error) => {
      console.error(`Could not run ${cmd}: ${error.message}`);
      resolve({ status: 1, stdout });
    });
    child.once('exit', (status, signal) =>
      resolve({ status: status ?? (signal ? 130 : 1), stdout }),
    );
  });
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (interrupted) return;
    interrupted = true;
    log.step(`${signal}: stopping and removing everything this run created`);
    current?.kill(signal);
  });
}

/** One failed step: named, so the exit message says which */
class StepError extends Error {}

function capture(cmd, cmdArgs, options = {}) {
  const done = spawnSync(cmd, cmdArgs, { encoding: 'utf-8', ...options });
  return done.status === 0 ? done.stdout.trim() : '';
}

function machineDescription() {
  const cpu = os.cpus()[0]?.model ?? 'unknown CPU';
  const ram = `${Math.round(os.totalmem() / 1024 ** 3)} GB`;
  const dockerInfo = capture('docker', [
    'info',
    '--format',
    '{{.ServerVersion}}|{{.NCPU}}|{{.MemTotal}}',
  ]).split('|');
  const compose = capture('docker', ['compose', 'version', '--short']);
  const dockerMem = Number(dockerInfo[2])
    ? `${(Number(dockerInfo[2]) / 1024 ** 3).toFixed(2)} GiB`
    : '?';
  return `${cpu}, ${ram}, ${os.type()} ${os.release()}; Docker ${dockerInfo[0] || '?'} (${dockerInfo[1] || '?'} CPUs and ${dockerMem} given to Docker), Compose ${compose || '?'}`;
}

function extractTree(commit, target) {
  fs.mkdirSync(target, { recursive: true });
  const archive = spawnSync('git', ['archive', commit], { cwd: root, maxBuffer: 1024 ** 3 });
  if (archive.status !== 0)
    throw new StepError(`git archive ${commit} failed: ${archive.stderr?.toString() ?? ''}`);
  const untar = spawnSync('tar', ['-x', '-C', target], { input: archive.stdout });
  if (untar.status !== 0) throw new StepError(`unpacking ${commit} failed`);
}

let code = 1;
let dir;
let project = '';
let envFile = '';
let afterDir = '';
const imagesToRemove = [];
try {
  log.step('Checking Docker');
  checkDocker();

  const commit = capture('git', ['rev-parse', 'HEAD'], { cwd: root });
  if (!commit) throw new StepError('this is not a git checkout (git rev-parse HEAD failed)');
  if (!noBefore && !capture('git', ['cat-file', '-t', BEFORE_COMMIT], { cwd: root })) {
    throw new StepError(
      `the commit ${BEFORE_COMMIT} (before REV-217) is not in this clone; fetch the history or use --no-before`,
    );
  }

  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'revamp-stack-metrics-'));
  fs.chmodSync(dir, 0o700);
  project = `revamp-metrics-${crypto.randomBytes(3).toString('hex')}`;
  afterDir = path.join(dir, 'after');
  const beforeDir = path.join(dir, 'before');
  log.step(
    `Unpacking ${commit.slice(0, 12)} (HEAD as committed: uncommitted changes are not measured)${noBefore ? '' : ` and ${BEFORE_COMMIT}`}`,
  );
  extractTree(commit, afterDir);
  if (!noBefore) extractTree(BEFORE_COMMIT, beforeDir);

  const [apiPort, dashboardPort] = await freePorts(2);
  const hash = baseHash(afterDir, resolveImageIds());
  const env = {
    ...buildTestEnv({ dir, apiPort, dashboardPort, baseHash: hash }),
    IMAGE_TAG: 'metrics',
  };
  envFile = path.join(dir, 'metrics.env');
  fs.writeFileSync(
    envFile,
    `${Object.entries(env)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n')}\n`,
    { mode: 0o600 },
  );
  writeStackSecretFiles(afterDir, buildTestSecrets(), dir);
  imagesToRemove.push(...APP_IMAGES.map(({ image }) => `${image}:metrics`));
  if (!noBefore)
    imagesToRemove.push(
      ...APP_IMAGES.map(({ service }) => `revamp-metrics-before-${service}:${BEFORE_COMMIT}`),
    );
  log.ok(
    `Project ${project}: API on 127.0.0.1:${apiPort}, dashboard on 127.0.0.1:${dashboardPort}, images revamp-*:metrics`,
  );

  const compose = (...rest) =>
    run('docker', [...composeArgs(project, envFile), ...rest], { cwd: afterDir });

  // 1. Builds
  let builds = [];
  if (noBuilds) {
    log.step('Building the images (untimed, default builder)');
    const built = await compose('build', ...APP_IMAGES.map(({ service }) => service));
    if (built.status !== 0) throw new StepError(`build failed (exit ${built.status})`);
  } else {
    log.step(
      `Measuring builds: each image cold on a fresh builder, then warm${noBefore ? '' : `, then as built at ${BEFORE_COMMIT}`}`,
    );
    builds = await measureBuilds(
      {
        images: APP_IMAGES,
        root: afterDir,
        beforeRoot: noBefore ? null : beforeDir,
        project,
        envFile,
      },
      run,
    );
    const failed = builds.filter((build) => build.error);
    if (failed.length > 0)
      throw new StepError(`build step failed: ${failed.map((build) => build.error).join('; ')}`);
    for (const build of builds)
      log.ok(
        `${build.image}: cold ${Math.round(build.coldMs / 1000)} s, warm ${Math.round(build.warmMs / 1000)} s`,
      );
  }

  // 2. Cold start from empty (tmpfs) volumes
  log.step('Cold start: up -d --wait');
  const upStart = Date.now();
  const up = await compose('up', '-d', '--wait', '--no-build');
  const coldStartMs = Date.now() - upStart;
  if (up.status !== 0) {
    await compose('logs', '--tail', '100');
    throw new StepError(`cold start failed (exit ${up.status})`);
  }
  log.ok(`Every service healthy after ${(coldStartMs / 1000).toFixed(1)} s`);

  const sample = async () => {
    const stats = await run('docker', ['stats', '--no-stream', '--format', '{{json .}}']);
    if (stats.status !== 0) throw new StepError(`docker stats failed (exit ${stats.status})`);
    return stats.stdout
      .split('\n')
      .map((line) => parseStatsLine(line, project))
      .filter(Boolean);
  };

  // 3. Idle
  log.step(`Idle: waiting ${IDLE_WAIT_MS / 1000} s, then ${IDLE_SAMPLES} samples`);
  await sleep(IDLE_WAIT_MS);
  const idleSamples = [];
  for (let i = 0; i < IDLE_SAMPLES && !interrupted; i += 1) idleSamples.push(await sample());
  if (interrupted) throw new StepError('interrupted');
  const idle = summarizeSamples(idleSamples);

  // 4. One audit
  log.step(`Audit: adding a lead for ${auditUrl}`);
  const api = `http://127.0.0.1:${apiPort}/api/v1`;
  const call = async (url, init, step) => {
    let response;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
    } catch (error) {
      throw new StepError(`${step}: ${error.message}`);
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok)
      throw new StepError(`${step}: HTTP ${response.status} ${body?.error?.code ?? ''}`.trim());
    return body;
  };
  const headers = { 'content-type': 'application/json' };
  const registered = await call(
    `${api}/auth/register`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        email: `metrics-${crypto.randomBytes(4).toString('hex')}@example.com`,
        password: crypto.randomBytes(18).toString('base64url'),
        organizationName: 'Metrics studio',
      }),
    },
    'register',
  );
  const token = registered?.data?.token;
  if (typeof token !== 'string' || !token)
    throw new StepError('register: no token in the response');
  const auth = { ...headers, authorization: `Bearer ${token}` };

  const auditStart = Date.now();
  const created = await call(
    `${api}/leads`,
    {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ businessName: 'Metrics audit', originalUrl: auditUrl }),
    },
    'add lead',
  );
  const leadId = created?.data?.id;
  if (!leadId) throw new StepError('add lead: no id in the response');

  const auditSamples = [];
  let status = 'QUEUED';
  let auditMs = 0;
  while (Date.now() - auditStart < AUDIT_TIMEOUT_MS && !interrupted) {
    auditSamples.push(await sample());
    const lead = await call(`${api}/leads/${leadId}`, { headers: auth }, 'lead status');
    status = lead?.data?.lead?.status ?? 'UNKNOWN';
    if (status !== 'QUEUED' && status !== 'AUDITING') {
      auditMs = Date.now() - auditStart;
      break;
    }
  }
  if (interrupted) throw new StepError('interrupted');
  if (auditMs === 0)
    throw new StepError(`audit did not leave ${status} within ${AUDIT_TIMEOUT_MS / 1000} s`);
  log.ok(`Audit left AUDITING after ${(auditMs / 1000).toFixed(1)} s, status ${status}`);

  // 5. Report
  console.log(
    `\n${renderReport({
      date: new Date(),
      machine: machineDescription(),
      command: `npm run stack:metrics${args.length > 0 ? ` -- ${args.join(' ')}` : ''}`,
      commit,
      builds,
      coldStartMs,
      idle,
      audit: { url: auditUrl, durationMs: auditMs, status, usage: summarizeSamples(auditSamples) },
    })}\n`,
  );
  log.ok(`Done in ${Math.round((Date.now() - started) / 1000)} s`);
  code = 0;
} catch (error) {
  if (error instanceof StepError) {
    console.error(`\nstack:metrics FAILED at: ${error.message}`);
    code = interrupted ? 130 : 1;
  } else {
    fail(error);
  }
} finally {
  if (interrupted) code = 130;
  if (project && envFile && fs.existsSync(envFile)) {
    await run('docker', [...composeArgs(project, envFile), 'down', '-v', '--remove-orphans'], {
      cwd: afterDir || root,
    });
  }
  if (!keepImages) {
    for (const image of imagesToRemove) {
      // No -f: an image that is still in use (or never built) is left and reported, never forced
      const removed = await run('docker', ['image', 'rm', image]);
      if (removed.status !== 0) console.error(`(could not remove ${image}; it may not exist)`);
    }
  }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
