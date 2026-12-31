/**
 * REV-213: `npm run test:e2e` runs the browser specs in e2e/ against a throw-away copy of the system.
 *
 *   1. an in-memory MongoDB replica set on a free port, seeded in this process with the demo dataset;
 *   2. the production build of the dashboard (VITE_API_URL pointing at the API below) in a temp directory, served by
 *      `vite preview` on a free port;
 *   3. the API on a free port, started with an environment built from scratch (scripts/lib/e2e-stack.ts): no
 *      `--env-file`, no root `.env`, no payment, captcha, model or admin setting;
 *   4. Playwright (Chromium) against that dashboard.
 *
 * Nothing here touches the dev database (`revamp-mongo`), the dev ports (4000, 5173, 4100, 5174) or a worker. The only
 * shared service is Redis (`E2E_REDIS_HOST`, `E2E_REDIS_PORT`, default 127.0.0.1:6379): the API keeps its rate-limit
 * counters there, and the specs call no route that queues a job. Teardown always runs: it stops only the processes
 * started here, by their own handles, then the replica set, then deletes the temp directory.
 *
 * REV-315: `--demo` (`npm run demo:rehearse`) plays the demo acts in e2e/demo/, which write. It adds the real workers
 * with no provider configured, an in-memory object storage and a spare Redis database (`E2E_DEMO_REDIS_DB`, default 15):
 * claimed only when empty, flushed only after the API and workers have stopped. `--video` records every act.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Redis } from 'ioredis';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import {
  buildApiEnv,
  findFreePorts,
  makeJwtSecret,
  redisAnswers,
  stopChild,
  waitUntil,
} from './lib/e2e-stack.js';
import {
  buildWorkerEnv,
  demoRedisDb,
  startMemoryStorage,
  type MemoryStorage,
} from './lib/demo-rehearsal.js';
import { publishDemoPages, seedDemoData } from './lib/demo-seed.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'node_modules', '.bin');
const HOST = '127.0.0.1';
const DB_NAME = 'revamp-e2e';
const KEEP_LINES = 80;

interface Started {
  name: string;
  child: ChildProcess;
  tail: string[];
}

const started: Started[] = [];
let replSet: MongoMemoryReplSet | undefined;
let tempDir: string | undefined;
let storage: MemoryStorage | undefined;
/** Set only after the index was found empty: teardown flushes this connection's database and no other */
let claimedRedis: Redis | undefined;
let tearingDown: Promise<void> | undefined;

const log = (message: string) => console.log(`[e2e] ${message}`);

/** Starts a child with its output kept (last lines only) for the failure report */
function start(
  name: string,
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string> },
): Started {
  if (tearingDown) throw new Error(`Not starting ${name}: the run is stopping.`);
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const entry: Started = { name, child, tail: [] };
  const keep = (data: Buffer) => {
    entry.tail.push(...data.toString().split('\n').filter(Boolean));
    entry.tail.splice(0, Math.max(0, entry.tail.length - KEEP_LINES));
  };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  started.push(entry);
  return entry;
}

function printTail(entry: Started): void {
  console.error(`[e2e] --- last output of ${entry.name} ---`);
  console.error(entry.tail.join('\n'));
  console.error(`[e2e] --- end of ${entry.name} ---`);
}

/** Runs a command to completion with its output shown; resolves with the exit code */
function run(
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string | undefined> },
): Promise<number> {
  return new Promise((resolve, reject) => {
    if (tearingDown) return reject(new Error('The run is stopping.'));
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env as NodeJS.ProcessEnv,
      stdio: 'inherit',
    });
    // Teardown (a signal) must reach a long-running step too
    const entry: Started = { name: `${command} ${args[0] ?? ''}`.trim(), child, tail: [] };
    started.push(entry);
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

/** Every caller waits for the same run of it, so a signal and the end of `main` never cut it short */
function teardown(): Promise<void> {
  tearingDown ??= stopEverything();
  return tearingDown;
}

async function stopEverything(): Promise<void> {
  // Newest first: Playwright, the workers, the API, the preview. The workers force their own close after 5 s
  for (const { child } of [...started].reverse()) await stopChild(child, 10_000);
  if (claimedRedis) {
    await claimedRedis.flushdb().catch(() => undefined);
    claimedRedis.disconnect();
    log('Flushed the Redis database of this run.');
  }
  if (storage) await storage.close();
  if (replSet) await replSet.stop().catch(() => undefined);
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  log('Stopped everything this run started.');
}

/** `--screenshots [dir]` (default reports/screenshots) or an `E2E_SCREENSHOTS_DIR` that is already set */
function screenshotsDirFromArgs(args: string[]): string | undefined {
  const at = args.indexOf('--screenshots');
  if (at === -1) return process.env['E2E_SCREENSHOTS_DIR'] || undefined;
  const next = args[at + 1];
  return path.resolve(
    ROOT,
    next && !next.startsWith('--') ? next : path.join('reports', 'screenshots'),
  );
}

/** Takes the spare Redis database of a rehearsal; refuses one that holds anything */
async function claimRedisDb(host: string, port: number, db: number): Promise<void> {
  const probe = new Redis({ host, port, db, lazyConnect: true });
  await probe.connect();
  const keys = await probe.dbsize();
  if (keys > 0) {
    probe.disconnect();
    throw new Error(
      `Redis database ${db} holds ${keys} keys: refusing to start. Pick another index with E2E_DEMO_REDIS_DB.`,
    );
  }
  claimedRedis = probe;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const demo = args.includes('--demo');
  const redisHost = process.env['E2E_REDIS_HOST'] || HOST;
  const redisPort = Number(process.env['E2E_REDIS_PORT'] || 6379);
  if (!(await redisAnswers(redisHost, redisPort, 2000))) {
    throw new Error(
      `Redis does not answer on ${redisHost}:${redisPort}. Start it with \`npm run docker:up\` (CI uses a service container).`,
    );
  }

  const redisDb = demo ? demoRedisDb(process.env['E2E_DEMO_REDIS_DB']) : undefined;
  if (redisDb !== undefined) await claimRedisDb(redisHost, redisPort, redisDb);

  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'revamp-e2e-'));
  // The API reads `../../.env` of its working directory (dotenv): two levels down, that is a file that never exists
  const apiCwd = path.join(tempDir, 'run', 'api');
  fs.mkdirSync(apiCwd, { recursive: true });
  const distDir = path.join(tempDir, 'dashboard');

  const [apiPort, previewPort, storagePort] = (await findFreePorts(3)) as [number, number, number];
  if (demo) storage = await startMemoryStorage(storagePort);
  const apiOrigin = `http://${HOST}:${apiPort}`;
  const previewOrigin = `http://${HOST}:${previewPort}`;
  log(`API ${apiOrigin}, dashboard ${previewOrigin}`);

  log('Starting an in-memory MongoDB replica set...');
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await replSet.waitUntilRunning();
  const mongoUri = replSet.getUri(DB_NAME);
  const seeded = await seedDemoData(mongoUri, storage?.origin ?? 'http://127.0.0.1:9');
  if (storage) await publishDemoPages(mongoUri, storage, seeded.pages);
  log(`Seeded ${seeded.leads} demo leads and ${seeded.users} demo users.`);

  log('Building the dashboard (production build)...');
  const buildEnv = {
    PATH: process.env['PATH'],
    HOME: process.env['HOME'],
    TMPDIR: process.env['TMPDIR'],
    VITE_API_URL: `${apiOrigin}/api/v1`,
  };
  const buildCode = await run(
    path.join(BIN, 'vite'),
    ['build', '--outDir', distDir, '--emptyOutDir', '--sourcemap', 'false', '--logLevel', 'error'],
    { cwd: path.join(ROOT, 'apps', 'dashboard'), env: buildEnv },
  );
  if (buildCode !== 0) throw new Error(`The dashboard build failed (exit code ${buildCode}).`);

  const preview = start(
    'dashboard preview',
    path.join(BIN, 'vite'),
    ['preview', '--outDir', distDir, '--host', HOST, '--port', String(previewPort), '--strictPort'],
    { cwd: path.join(ROOT, 'apps', 'dashboard'), env: buildEnv as Record<string, string> },
  );
  const apiEnv = {
    ...buildApiEnv(
      { apiPort, previewOrigin, mongoUri, redisHost, redisPort, jwtSecret: makeJwtSecret() },
      process.env,
    ),
    ...(storage
      ? {
          REDIS_URL: `redis://${redisHost}:${redisPort}/${redisDb}`,
          S3_ENDPOINT: storage.origin,
          // Act 10: the demo owner is the platform admin of this stack
          PLATFORM_ADMIN_EMAILS: 'demo-owner@revamp-demo.test',
        }
      : {}),
  };
  const api = start(
    'API',
    path.join(BIN, 'tsx'),
    [path.join(ROOT, 'apps', 'api', 'src', 'index.ts')],
    { cwd: apiCwd, env: apiEnv },
  );
  const workers = demo
    ? start(
        'workers',
        path.join(BIN, 'tsx'),
        [
          '--import',
          pathToFileURL(path.join(ROOT, 'scripts', 'lib', 'demo-mx.mjs')).href,
          path.join(ROOT, 'apps', 'workers', 'src', 'index.ts'),
        ],
        { cwd: apiCwd, env: buildWorkerEnv(apiEnv) },
      )
    : undefined;

  const exited = (entry: Started) => () =>
    entry.child.exitCode !== null || entry.child.signalCode !== null
      ? `${entry.name} exited (code ${entry.child.exitCode ?? entry.child.signalCode})`
      : undefined;
  const ok = async (url: string) => (await fetch(url)).ok;
  try {
    await waitUntil(() => ok(`${apiOrigin}/api/v1/health`), {
      timeoutMs: 60_000,
      intervalMs: 250,
      label: 'The API',
      abort: exited(api),
    });
    await waitUntil(() => ok(previewOrigin), {
      timeoutMs: 30_000,
      intervalMs: 250,
      label: 'The dashboard preview',
      abort: exited(preview),
    });
    if (workers) {
      await waitUntil(
        async () => workers.tail.some((line) => line.includes('All background workers are active')),
        { timeoutMs: 40_000, intervalMs: 250, label: 'The workers', abort: exited(workers) },
      );
    }
  } catch (error) {
    if (workers) printTail(workers);
    printTail(api);
    printTail(preview);
    throw error;
  }
  log('Everything is up. Running Playwright...');

  // REV-214: `--screenshots [dir]` runs only the layout guard and saves a full-page screenshot of every state
  const screenshotsDir = demo ? undefined : screenshotsDirFromArgs(args);
  const code = await run(
    path.join(BIN, 'playwright'),
    [
      'test',
      '-c',
      path.join(ROOT, 'e2e', ...(demo ? ['demo'] : []), 'playwright.config.ts'),
      ...(screenshotsDir ? ['mobile-layout'] : []),
    ],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        ...(screenshotsDir ? { E2E_SCREENSHOTS_DIR: screenshotsDir } : {}),
        E2E_BASE_URL: previewOrigin,
        E2E_API_URL: `${apiOrigin}/api/v1`,
        ...(demo
          ? {
              E2E_REDIS_URL: apiEnv.REDIS_URL,
              E2E_VIDEO: args.includes('--video') ? '1' : '',
            }
          : {}),
      },
    },
  );
  if (code !== 0) {
    if (workers) printTail(workers);
    printTail(api);
  }
  return code;
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  // `on`, not `once`: npm and tsx send the signal again, and without a listener tsx would exit in the middle of the teardown
  process.on(signal, () => {
    if (tearingDown) return;
    log(`${signal}: stopping...`);
    void teardown().then(() => process.exit(130));
  });
}

main()
  .then(async (code) => {
    await teardown();
    process.exit(code);
  })
  .catch(async (error: unknown) => {
    console.error(`[e2e] Failed: ${error instanceof Error ? error.message : String(error)}`);
    await teardown();
    process.exit(1);
  });
