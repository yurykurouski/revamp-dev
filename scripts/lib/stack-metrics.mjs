// Logic of `npm run stack:metrics` (REV-265): build times, image sizes and runtime usage of the container stack. Plain Node
// with no dependencies, like stack-test.mjs; scripts/stack-metrics.mjs wires it to the real docker, git and file system,
// scripts/__tests__/stack-metrics.spec.ts tests it with a fake runner and a fake clock.
import fs from 'node:fs';
import path from 'node:path';
import { composeArgs } from './stack-test.mjs';

/** The commit before REV-217 (merge of #131, 22 Nov 2026): three Dockerfiles, no .dockerignore, no full stack yet */
export const BEFORE_COMMIT = 'ece9e8f';

/** The three app images; `warmFile` is the entry file that gets one comment line for the warm build */
export const APP_IMAGES = [
  { image: 'revamp-api', service: 'api', flavor: 'alpine', warmFile: 'apps/api/src/index.ts' },
  {
    image: 'revamp-workers',
    service: 'workers',
    flavor: 'bookworm',
    warmFile: 'apps/workers/src/index.ts',
  },
  {
    image: 'revamp-dashboard',
    service: 'dashboard',
    flavor: 'alpine',
    warmFile: 'apps/dashboard/src/main.tsx',
  },
];

const UNITS = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, KIB: 1024, MIB: 1024 ** 2, GIB: 1024 ** 3 };

/** Bytes of a docker size such as `159.1MiB`, `1.02GB`, `512kB` or `0B`. Anything else throws. */
export function parseByteSize(text) {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([A-Za-z]+)\s*$/.exec(String(text));
  const factor = match ? UNITS[match[2].toUpperCase()] : undefined;
  if (!match || factor === undefined) throw new Error(`Cannot read the size "${text}"`);
  return Math.round(Number(match[1]) * factor);
}

/**
 * One line of `docker stats --no-stream --format '{{json .}}'`. Null for a blank line and for a container that is not
 * `<project>-<service>-<n>`, so another stack's containers never enter the figures.
 */
export function parseStatsLine(line, project) {
  if (!line || !line.trim()) return null;
  const stats = JSON.parse(line);
  const name = String(stats.Name ?? '');
  const prefix = `${project}-`;
  if (!name.startsWith(prefix)) return null;
  const service = name.slice(prefix.length).replace(/-\d+$/, '');
  if (!service) return null;
  const [used, limit] = String(stats.MemUsage).split('/');
  return {
    service,
    memBytes: parseByteSize(used),
    limitBytes: parseByteSize(limit),
    cpuPercent: Number.parseFloat(String(stats.CPUPerc)),
  };
}

/** Mean and max per service over the samples; a service missing from a sample is left out of its mean, not counted as 0 */
export function summarizeSamples(samples) {
  const byService = {};
  for (const sample of samples) {
    for (const entry of sample) (byService[entry.service] ??= []).push(entry);
  }
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const summary = {};
  for (const [service, entries] of Object.entries(byService)) {
    summary[service] = {
      meanMemBytes: mean(entries.map((entry) => entry.memBytes)),
      maxMemBytes: Math.max(...entries.map((entry) => entry.memBytes)),
      meanCpu: mean(entries.map((entry) => entry.cpuPercent)),
      maxCpu: Math.max(...entries.map((entry) => entry.cpuPercent)),
      limitBytes: entries[entries.length - 1].limitBytes,
    };
  }
  return summary;
}

/** Decimal, as `docker images` shows it */
export function formatSize(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e8) return `${Math.round(bytes / 1e6)} MB`;
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

/** Binary, as `docker stats` shows it */
export function formatMiB(bytes) {
  return `${Math.round(bytes / 1024 ** 2)} MiB`;
}

export function formatSeconds(ms) {
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
}

/**
 * Times the builds of every image, each cold on a fresh buildx builder of its own (so no cache is shared and the user's
 * default builder is never used), then warm after a one-line change of the app's entry file, then (when `beforeRoot` is
 * given) the image as it was built before REV-217 with plain buildx. The builders are removed again, also on failure.
 * `run(cmd, args, { cwd, env? })` resolves `{ status, stdout }`. A failed step puts `error` on that image, leaves its
 * remaining figures out and does not stop the other images.
 */
export async function measureBuilds(
  { images, root, beforeRoot, project, envFile, now = Date.now, appendFile = fs.appendFileSync },
  run,
) {
  const results = [];
  const timed = async (step, args, options) => {
    const start = now();
    const done = await run('docker', args, options);
    const ms = now() - start;
    if (done.status !== 0) throw new StepFailed(`${step} failed (exit ${done.status})`);
    return ms;
  };
  const sizeOf = async (tag) => {
    const done = await run('docker', ['image', 'inspect', '-f', '{{.Size}}', tag], { cwd: root });
    const bytes = Number.parseInt(String(done.stdout).trim(), 10);
    if (done.status !== 0 || !Number.isFinite(bytes))
      throw new StepFailed(`reading the size of ${tag} failed (exit ${done.status})`);
    return bytes;
  };
  const withBuilder = async (name, work) => {
    const created = await run(
      'docker',
      ['buildx', 'create', '--name', name, '--driver', 'docker-container'],
      { cwd: root },
    );
    if (created.status !== 0)
      throw new StepFailed(`creating the builder ${name} failed (exit ${created.status})`);
    try {
      return await work();
    } finally {
      await run('docker', ['buildx', 'rm', name], { cwd: root });
    }
  };

  for (const { image, service, warmFile } of images) {
    const result = { image };
    results.push(result);
    try {
      const builder = `${project}-${image}`;
      const build = {
        cwd: root,
        env: { ...process.env, BUILDX_BUILDER: builder, IMAGE_TAG: 'metrics' },
      };
      const composeBuild = [...composeArgs(project, envFile), 'build', service];
      await withBuilder(builder, async () => {
        result.coldMs = await timed(`${image}: cold build`, composeBuild, build);
        appendFile(
          path.join(root, warmFile),
          `\n// stack:metrics warm build ${new Date().toISOString()}\n`,
        );
        result.warmMs = await timed(`${image}: warm build`, composeBuild, build);
        result.sizeBytes = await sizeOf(`${image}:metrics`);
      });
    } catch (error) {
      // A step that failed never assigned its figure; the figures of the steps before it stay
      result.error = errorText(image, error);
      continue;
    }
    if (!beforeRoot) continue;
    try {
      const builder = `${project}-${image}-before`;
      const tag = `revamp-metrics-before-${service}:${BEFORE_COMMIT}`;
      await withBuilder(builder, async () => {
        result.coldBeforeMs = await timed(
          `${image}: cold build before REV-217`,
          [
            'buildx',
            'build',
            '--builder',
            builder,
            '--load',
            '-f',
            `apps/${service}/Dockerfile`,
            '-t',
            tag,
            '.',
          ],
          { cwd: beforeRoot },
        );
        result.sizeBeforeBytes = await sizeOf(tag);
      });
    } catch (error) {
      result.error = errorText(image, error);
    }
  }
  return results;
}

class StepFailed extends Error {}

function errorText(image, error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.startsWith(`${image}:`) ? message : `${image}: ${message}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatDate(date) {
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** The Markdown the README copies: header line, build table, cold start, runtime table, audit line */
export function renderReport({ date, machine, command, commit, builds, coldStartMs, idle, audit }) {
  const figure = (value, format, fallback) => (value === undefined ? fallback : format(value));
  const lines = [
    `Measured ${formatDate(date)} on ${machine}. Command: \`${command}\` at commit \`${String(commit).slice(0, 12)}\`; "before" is \`${BEFORE_COMMIT}\`, the commit before REV-217.`,
    '',
  ];
  if (builds.length > 0)
    lines.push(
      '| Image | Size before | Size after | Cold build before | Cold build | Warm build |',
      '|---|---|---|---|---|---|',
    );
  const errors = [];
  for (const build of builds) {
    // "failed" only for a step that ran and failed; a before figure that was never asked for is "not measured"
    const hasError = Boolean(build.error);
    const miss = (value) => (value !== undefined ? null : hasError ? 'failed' : 'not measured');
    lines.push(
      `| ${build.image} | ${figure(build.sizeBeforeBytes, formatSize, miss(build.sizeBeforeBytes))} | ${figure(build.sizeBytes, formatSize, 'failed')} | ${figure(build.coldBeforeMs, formatSeconds, miss(build.coldBeforeMs))} | ${figure(build.coldMs, formatSeconds, 'failed')} | ${figure(build.warmMs, formatSeconds, 'failed')} |`,
    );
    if (build.error) errors.push(build.error);
  }
  for (const error of errors) lines.push('', `Failed: ${error}`);
  lines.push(
    '',
    `Cold start from empty volumes (images built, \`up -d --wait\` until every service is healthy): ${formatSeconds(coldStartMs)}.`,
    '',
  );

  lines.push(
    '| Container | Idle memory | Idle CPU | Memory during the audit (peak) | CPU during the audit (peak) | Limit |',
    '|---|---|---|---|---|---|',
  );
  const services = [...new Set([...Object.keys(idle), ...Object.keys(audit.usage)])].sort();
  const sum = (summary, key) =>
    services.reduce((total, service) => total + (summary[service]?.[key] ?? 0), 0);
  for (const service of services) {
    const quiet = idle[service];
    const busy = audit.usage[service];
    const limit = (quiet ?? busy).limitBytes;
    lines.push(
      `| ${service} | ${quiet ? formatMiB(quiet.meanMemBytes) : 'n/a'} | ${quiet ? `${quiet.meanCpu.toFixed(1)} %` : 'n/a'} | ${busy ? formatMiB(busy.maxMemBytes) : 'n/a'} | ${busy ? `${busy.maxCpu.toFixed(1)} %` : 'n/a'} | ${formatMiB(limit)} |`,
    );
  }
  lines.push(
    `| **Total** | ${formatMiB(sum(idle, 'meanMemBytes'))} | ${sum(idle, 'meanCpu').toFixed(1)} % | ${formatMiB(sum(audit.usage, 'maxMemBytes'))} | ${sum(audit.usage, 'maxCpu').toFixed(1)} % | |`,
    '',
    `Audit: ${audit.url}, ${formatSeconds(audit.durationMs)} from adding the lead until it left AUDITING, final status ${audit.status}.`,
  );
  return lines.join('\n');
}
