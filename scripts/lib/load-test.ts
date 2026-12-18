/**
 * REV-216: the pure, tested parts of `npm run test:load` (scripts/load-test.ts): arguments, percentiles, the scenario
 * summary and the Markdown table. Nothing here starts a process or opens a connection.
 */

export interface LoadOptions {
  durationSeconds: number;
  connections: number;
  loginRequests: number;
  /** Add lead requests per second */
  addLeadRate: number;
  /** The Redis database index the run uses; never 0 (the dev workers read it) */
  redisDb: number;
  quick: boolean;
  out: string | undefined;
}

const DEFAULTS: LoadOptions = {
  durationSeconds: 20,
  connections: 20,
  loginRequests: 400,
  addLeadRate: 2,
  redisDb: 13,
  quick: false,
  out: undefined,
};

/** The `--quick` smoke profile: each scenario 3 s, 50 sign-ins, 6 leads (2 req/s for 3 s) */
const QUICK: Partial<LoadOptions> = { durationSeconds: 3, loginRequests: 50 };

function intFlag(name: string, raw: string | undefined, min: number, max: number): number {
  if (raw === undefined || raw.startsWith('--')) throw new Error(`${name} needs a value.`);
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}, got "${raw}".`);
  }
  return n;
}

export function parseLoadArgs(argv: readonly string[]): LoadOptions {
  const o: LoadOptions = { ...DEFAULTS };
  const explicit: Partial<LoadOptions> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    switch (flag) {
      case '--quick':
        o.quick = true;
        break;
      case '--duration':
        explicit.durationSeconds = intFlag(flag, argv[++i], 1, 3600);
        break;
      case '--connections':
        explicit.connections = intFlag(flag, argv[++i], 1, 1000);
        break;
      case '--redis-db': {
        const db = intFlag(flag, argv[++i], 0, 15);
        if (db === 0) {
          throw new Error('Refusing --redis-db 0: it is the dev Redis database the workers read.');
        }
        explicit.redisDb = db;
        break;
      }
      case '--out': {
        const value = argv[++i];
        if (!value || value.startsWith('--')) throw new Error('--out needs a file path.');
        explicit.out = value;
        break;
      }
      default:
        throw new Error(`Unknown argument: ${flag}`);
    }
  }
  return { ...o, ...(o.quick ? QUICK : {}), ...explicit };
}

/** Nearest-rank percentile of an ascending array; 0 for an empty one */
export function percentile(sortedAscending: readonly number[], p: number): number {
  if (p < 0 || p > 100) throw new Error('The percentile must be between 0 and 100.');
  if (sortedAscending.length === 0) return 0;
  const rank = Math.max(1, Math.ceil((p / 100) * sortedAscending.length));
  return sortedAscending[Math.min(rank, sortedAscending.length) - 1] as number;
}

export interface ScenarioInput {
  name: string;
  /** Latency of each answered request in ms */
  samples: readonly number[];
  /** Count of answers by HTTP status */
  statuses: Readonly<Record<number, number>>;
  errors: number;
  timeouts: number;
  durationMs: number;
  expectedStatus: number;
}

export interface ScenarioSummary {
  name: string;
  requests: number;
  durationMs: number;
  requestsPerSecond: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  expectedStatus: number;
  unexpectedStatuses: Record<number, number>;
  errors: number;
  timeouts: number;
  /** (unexpected statuses + socket errors + timeouts) / requests */
  errorRate: number;
}

export function summarize(input: ScenarioInput): ScenarioSummary {
  const sorted = [...input.samples].sort((a, b) => a - b);
  const unexpectedStatuses: Record<number, number> = {};
  let unexpected = 0;
  for (const [status, count] of Object.entries(input.statuses)) {
    if (Number(status) !== input.expectedStatus) {
      unexpectedStatuses[Number(status)] = count;
      unexpected += count;
    }
  }
  const requests = sorted.length;
  const failures = unexpected + input.errors + input.timeouts;
  return {
    name: input.name,
    requests,
    durationMs: input.durationMs,
    requestsPerSecond: input.durationMs > 0 ? (requests / input.durationMs) * 1000 : 0,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.length > 0 ? (sorted[sorted.length - 1] as number) : 0,
    expectedStatus: input.expectedStatus,
    unexpectedStatuses,
    errors: input.errors,
    timeouts: input.timeouts,
    errorRate: requests > 0 ? failures / requests : 0,
  };
}

/** A unique, never-resolving URL for Add lead number `n` of run `runId` (`.example` is reserved, nothing is fetched) */
export function loadLeadUrl(runId: string, n: number): string {
  return `https://loadtest-${runId}-${n}.example/`;
}

export interface MachineInfo {
  cpuModel: string;
  cpuCount: number;
  totalMemoryGb: number;
  os: string;
  node: string;
  loadAverageStart: number;
  loadAverageEnd: number;
}

export type QueueCounts = Record<string, number>;

const ms = (n: number) => n.toFixed(1);

export function formatMarkdown(
  machine: MachineInfo,
  summaries: readonly ScenarioSummary[],
  queueCounts?: QueueCounts,
  leadsCreated?: number,
): string {
  const lines = [
    '| Scenario | Requests | Req/s | p50 ms | p95 ms | p99 ms | max ms | Errors | Error rate |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const s of summaries) {
    const failures =
      Object.values(s.unexpectedStatuses).reduce((a, b) => a + b, 0) + s.errors + s.timeouts;
    lines.push(
      `| ${s.name} | ${s.requests} | ${s.requestsPerSecond.toFixed(1)} | ${ms(s.p50)} | ${ms(s.p95)} | ${ms(s.p99)} | ${ms(s.max)} | ${failures} | ${(s.errorRate * 100).toFixed(2)} % |`,
    );
  }
  lines.push(
    '',
    `Machine: ${machine.cpuModel}, ${machine.cpuCount} CPUs, ${machine.totalMemoryGb.toFixed(1)} GB RAM, ${machine.os}, Node ${machine.node}.`,
    `Load average (1 min): ${machine.loadAverageStart.toFixed(2)} at the start, ${machine.loadAverageEnd.toFixed(2)} at the end.`,
  );
  if (leadsCreated !== undefined) {
    lines.push(`Leads created by the add-lead scenario (read back from the API): ${leadsCreated}.`);
  }
  if (queueCounts) {
    lines.push(
      `Audit queue after the run: ${Object.entries(queueCounts)
        .map(([k, v]) => `${k}: ${v}`)
        .join(', ')}.`,
    );
  }
  return lines.join('\n');
}
