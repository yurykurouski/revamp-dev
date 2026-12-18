/**
 * REV-216: `npm run test:load` measures the main API reads, sign-in and Add lead against a throw-away copy of the system.
 *
 *   1. an in-memory MongoDB replica set on a free port, seeded with the demo dataset (the same as `npm run test:e2e`);
 *   2. the API on a free port, started with the environment of scripts/lib/e2e-stack.ts (no `.env`, no model, payment,
 *      captcha or admin setting) and NO workers: Add lead writes the lead and queues the audit job, nothing crawls,
 *      calls a model or sends an email;
 *   3. Redis: the dev Redis is shared, so the API gets a spare database index (default 13, never 0). The run refuses to
 *      start when that index is not empty and, at the end, runs FLUSHDB on that index only.
 *
 * Four autocannon scenarios run one after another; latencies are taken per response and the percentiles are computed
 * here (scripts/lib/load-test.ts). A Markdown table goes to stdout, a JSON report to reports/load-test/. Not a gate and
 * not run by CI. Teardown stops only the processes started here, by their own handles.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import autocannon from 'autocannon';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { QUEUE_NAMES } from '@revamp/shared-types';
import {
  buildApiEnv,
  findFreePorts,
  makeJwtSecret,
  redisAnswers,
  stopChild,
  waitUntil,
} from './lib/e2e-stack.js';
import { seedDemoData } from './lib/demo-seed.js';
import {
  formatMarkdown,
  loadLeadUrl,
  parseLoadArgs,
  summarize,
  type LoadOptions,
  type MachineInfo,
  type ScenarioSummary,
} from './lib/load-test.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'node_modules', '.bin');
const HOST = '127.0.0.1';
const DB_NAME = 'revamp-loadtest';
const OWNER_EMAIL = 'demo-owner@revamp-demo.test';
const OWNER_PASSWORD = 'demo-owner-password';
const KEEP_LINES = 80;

let apiChild: ChildProcess | undefined;
let apiTail: string[] = [];
let replSet: MongoMemoryReplSet | undefined;
let tempDir: string | undefined;
let spareRedis: Redis | undefined;
let redisDbToFlush: number | undefined;
let tornDown = false;

const log = (message: string) => console.log(`[load-test] ${message}`);

async function teardown(): Promise<void> {
  if (tornDown) return;
  tornDown = true;
  // The API goes first so it cannot write to Redis after the flush
  if (apiChild) await stopChild(apiChild, 5000);
  if (spareRedis && redisDbToFlush !== undefined && redisDbToFlush !== 0) {
    // FLUSHDB (never FLUSHALL) on the connection that selected the spare index only
    await spareRedis.flushdb().catch(() => undefined);
    log(`Flushed Redis database ${redisDbToFlush} (the spare index of this run).`);
  }
  if (spareRedis) spareRedis.disconnect();
  if (replSet) await replSet.stop().catch(() => undefined);
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  log('Stopped everything this run started.');
}

function machine(loadStart: number): MachineInfo {
  const cpus = os.cpus();
  return {
    cpuModel: cpus[0]?.model ?? 'unknown',
    cpuCount: cpus.length,
    totalMemoryGb: os.totalmem() / 1024 ** 3,
    os: `${os.platform()} ${os.release()}`,
    node: process.version,
    loadAverageStart: loadStart,
    loadAverageEnd: os.loadavg()[0] ?? 0,
  };
}

interface ScenarioSpec {
  name: string;
  expectedStatus: number;
  connections: number;
  /** Fixed request count instead of a duration */
  amount?: number;
  overallRate?: number;
  setupRequest: (req: autocannon.Request, context: object) => autocannon.Request;
}

async function runScenario(
  origin: string,
  spec: ScenarioSpec,
  durationSeconds: number,
): Promise<ScenarioSummary> {
  log(`Scenario ${spec.name}...`);
  const samples: number[] = [];
  const statuses: Record<number, number> = {};
  const started = Date.now();
  const result = await new Promise<autocannon.Result>((resolve, reject) => {
    const instance = autocannon(
      {
        url: origin,
        connections: spec.connections,
        ...(spec.amount !== undefined ? { amount: spec.amount } : { duration: durationSeconds }),
        ...(spec.overallRate !== undefined ? { overallRate: spec.overallRate } : {}),
        timeout: 10,
        requests: [{ setupRequest: spec.setupRequest }],
      },
      (error, res) => (error ? reject(error) : resolve(res)),
    );
    instance.on('response', (_client, statusCode, _bytes, responseTime) => {
      samples.push(responseTime);
      statuses[statusCode] = (statuses[statusCode] ?? 0) + 1;
    });
  });
  return summarize({
    name: spec.name,
    samples,
    statuses,
    errors: result.errors,
    timeouts: result.timeouts,
    durationMs: Date.now() - started,
    expectedStatus: spec.expectedStatus,
  });
}

async function main(options: LoadOptions): Promise<number> {
  const redisHost = process.env['E2E_REDIS_HOST'] || HOST;
  const redisPort = Number(process.env['E2E_REDIS_PORT'] || 6379);
  if (!(await redisAnswers(redisHost, redisPort, 2000))) {
    throw new Error(
      `Redis does not answer on ${redisHost}:${redisPort}. Start it with \`npm run docker:up\`.`,
    );
  }
  if (options.redisDb === 0) throw new Error('Refusing Redis database 0.');
  // Claim the spare index only when it is empty; teardown flushes it only after this check passed
  const probe = new Redis({
    host: redisHost,
    port: redisPort,
    db: options.redisDb,
    lazyConnect: true,
  });
  await probe.connect();
  const existing = await probe.dbsize();
  if (existing > 0) {
    probe.disconnect();
    throw new Error(
      `Redis database ${options.redisDb} holds ${existing} keys: refusing to start. Pick another index with --redis-db.`,
    );
  }
  spareRedis = probe;
  redisDbToFlush = options.redisDb;

  const loadStart = os.loadavg()[0] ?? 0;
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'revamp-load-'));
  const apiCwd = path.join(tempDir, 'run', 'api');
  fs.mkdirSync(apiCwd, { recursive: true });
  const [apiPort] = (await findFreePorts(1)) as [number];
  const origin = `http://${HOST}:${apiPort}`;

  log('Starting an in-memory MongoDB replica set...');
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await replSet.waitUntilRunning();
  const mongoUri = replSet.getUri(DB_NAME);
  const seeded = await seedDemoData(mongoUri, 'http://127.0.0.1:9');
  log(`Seeded ${seeded.leads} demo leads and ${seeded.users} demo users.`);

  const env = {
    ...buildApiEnv(
      {
        apiPort,
        previewOrigin: origin,
        mongoUri,
        redisHost,
        redisPort,
        jwtSecret: makeJwtSecret(),
      },
      process.env,
    ),
    // The spare database index: queued jobs and counters stay out of db 0
    REDIS_URL: `redis://${redisHost}:${redisPort}/${options.redisDb}`,
  };
  const child = spawn(path.join(BIN, 'tsx'), [path.join(ROOT, 'apps', 'api', 'src', 'index.ts')], {
    cwd: apiCwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  apiChild = child;
  const keep = (data: Buffer) => {
    apiTail.push(...data.toString().split('\n').filter(Boolean));
    apiTail.splice(0, Math.max(0, apiTail.length - KEEP_LINES));
  };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);

  try {
    await waitUntil(async () => (await fetch(`${origin}/api/v1/health`)).ok, {
      timeoutMs: 60_000,
      intervalMs: 250,
      label: 'The API',
      abort: () =>
        child.exitCode !== null || child.signalCode !== null
          ? `exited (code ${child.exitCode ?? child.signalCode})`
          : undefined,
    });
  } catch (error) {
    console.error(apiTail.join('\n'));
    throw error;
  }

  const api = `${origin}/api/v1`;
  const login = await fetch(`${api}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: OWNER_EMAIL, password: OWNER_PASSWORD }),
  });
  if (!login.ok) throw new Error(`Sign-in as the demo owner failed: ${login.status}`);
  const token = ((await login.json()) as { data: { token: string } }).data.token;
  const auth = { authorization: `Bearer ${token}` };

  const list = await fetch(`${api}/leads?page=1&limit=100`, { headers: auth });
  if (!list.ok) throw new Error(`Listing the leads failed: ${list.status}`);
  const listBody = (await list.json()) as {
    data: Array<{ _id?: string; id?: string }>;
    pagination: { total: number };
  };
  const leadsBefore = listBody.pagination.total;
  const ids = listBody.data.map((l) => String(l._id ?? l.id)).filter(Boolean);
  if (ids.length === 0) throw new Error('The demo data has no leads to read.');
  log(`${ids.length} lead ids for the detail scenario.`);

  const runId = Date.now().toString(36);
  let detailCounter = 0;
  let addCounter = 0;
  const json = { 'content-type': 'application/json' };
  const addRate = options.addLeadRate;
  const specs: ScenarioSpec[] = [
    {
      name: 'leads-list',
      expectedStatus: 200,
      connections: options.connections,
      setupRequest: (req) => ({
        ...req,
        method: 'GET',
        path: '/api/v1/leads?page=1&limit=20',
        headers: auth,
      }),
    },
    {
      name: 'lead-detail',
      expectedStatus: 200,
      connections: options.connections,
      setupRequest: (req) => ({
        ...req,
        method: 'GET',
        path: `/api/v1/leads/${ids[detailCounter++ % ids.length]}`,
        headers: auth,
      }),
    },
    {
      name: 'login',
      expectedStatus: 200,
      connections: Math.min(10, options.connections),
      amount: options.loginRequests,
      setupRequest: (req) => ({
        ...req,
        method: 'POST',
        path: '/api/v1/auth/login',
        headers: json,
        body: JSON.stringify({ email: OWNER_EMAIL, password: OWNER_PASSWORD }),
      }),
    },
    {
      name: 'add-lead',
      expectedStatus: 201,
      connections: 2,
      overallRate: addRate,
      setupRequest: (req) => {
        addCounter += 1;
        return {
          ...req,
          method: 'POST',
          path: '/api/v1/leads',
          headers: { ...json, ...auth },
          body: JSON.stringify({
            businessName: `Load test ${runId} ${addCounter}`,
            originalUrl: loadLeadUrl(runId, addCounter),
            niche: 'dental',
          }),
        };
      },
    },
  ];

  const summaries: ScenarioSummary[] = [];
  for (const spec of specs)
    summaries.push(await runScenario(origin, spec, options.durationSeconds));

  // autocannon drops the requests still in flight when its time is up; the API finishes them anyway
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const after = await fetch(`${api}/leads?page=1&limit=1`, { headers: auth });
  if (!after.ok) throw new Error(`Counting the leads failed: ${after.status}`);
  const leadsCreated =
    ((await after.json()) as { pagination: { total: number } }).pagination.total - leadsBefore;

  // The audit jobs Add lead queued: nothing runs them, so they all wait
  const queue = new Queue(QUEUE_NAMES.AUDIT, {
    connection: { host: redisHost, port: redisPort, db: options.redisDb },
  });
  let queueCounts: Record<string, number>;
  try {
    queueCounts = await queue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed');
  } finally {
    await queue.close();
  }

  const info = machine(loadStart);
  const markdown = formatMarkdown(info, summaries, queueCounts, leadsCreated);
  console.log(`\n${markdown}\n`);

  const outPath = path.resolve(
    ROOT,
    options.out ??
      path.join('reports', 'load-test', `${new Date().toISOString().replace(/[:.]/g, '-')}.json`),
  );
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      { generatedAt: new Date().toISOString(), options, machine: info, summaries, queueCounts },
      null,
      2,
    ),
  );
  log(`Report written to ${outPath}`);

  const bad = summaries.filter((s) => s.errorRate > 0.01);
  for (const s of bad) {
    console.error(
      `[load-test] ${s.name}: error rate ${(s.errorRate * 100).toFixed(2)} % (statuses ${JSON.stringify(s.unexpectedStatuses)}, errors ${s.errors}, timeouts ${s.timeouts})`,
    );
  }
  if (bad.length > 0) console.error(apiTail.slice(-20).join('\n'));
  return bad.length > 0 ? 1 : 0;
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    log(`${signal}: stopping...`);
    void teardown().then(() => process.exit(130));
  });
}

let options: LoadOptions;
try {
  options = parseLoadArgs(process.argv.slice(2));
} catch (error) {
  console.error(`[load-test] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

main(options)
  .then(async (code) => {
    await teardown();
    process.exit(code);
  })
  .catch(async (error: unknown) => {
    console.error(`[load-test] Failed: ${error instanceof Error ? error.message : String(error)}`);
    await teardown();
    process.exit(1);
  });
