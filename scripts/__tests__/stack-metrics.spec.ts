import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without type declarations (it runs before `npm install`)
import * as metrics from '../lib/stack-metrics.mjs';

const {
  APP_IMAGES,
  BEFORE_COMMIT,
  formatMiB,
  formatSeconds,
  formatSize,
  measureBuilds,
  parseByteSize,
  parseStatsLine,
  renderReport,
  summarizeSamples,
} = metrics;

type Call = { cmd: string; args: string[]; cwd?: string; env?: Record<string, string | undefined> };
type Result = { status: number; stdout: string };

/** A fake runner: records every call; `answer` can fail or answer a call (default: status 0, empty output) */
function fakeRun(answer: (call: Call) => Partial<Result> | undefined = () => undefined) {
  const calls: Call[] = [];
  const run = async (
    cmd: string,
    args: string[],
    options: { cwd?: string; env?: Record<string, string | undefined> } = {},
  ): Promise<Result> => {
    const call = { cmd, args, cwd: options.cwd, env: options.env };
    calls.push(call);
    return { status: 0, stdout: '', ...answer(call) };
  };
  return { calls, run };
}

/** A clock that advances one second per reading, so every timed step lasts exactly 1000 ms */
function fakeClock() {
  let t = 0;
  return () => {
    t += 1000;
    return t;
  };
}

const isBuild = (call: Call) => call.args.includes('build');
const sizeCall = (call: Call) => call.args.includes('inspect');

describe('parseByteSize (REV-265)', () => {
  it('parses docker sizes in decimal and binary units', () => {
    expect(parseByteSize('159.1MiB')).toBe(Math.round(159.1 * 1024 ** 2));
    expect(parseByteSize('7.651GiB')).toBe(Math.round(7.651 * 1024 ** 3));
    expect(parseByteSize('1.02GB')).toBe(1.02e9);
    expect(parseByteSize('512kB')).toBe(512e3);
    expect(parseByteSize('512KB')).toBe(512e3);
    expect(parseByteSize('3KiB')).toBe(3 * 1024);
    expect(parseByteSize('84.6MB')).toBe(84.6e6);
    expect(parseByteSize('0B')).toBe(0);
    expect(parseByteSize(' 12B ')).toBe(12);
  });

  it('throws on anything else', () => {
    expect(() => parseByteSize('n/a')).toThrow();
    expect(() => parseByteSize('')).toThrow();
    expect(() => parseByteSize('12')).toThrow();
    expect(() => parseByteSize('12 TB')).toThrow();
  });
});

describe('parseStatsLine (REV-265)', () => {
  const project = 'revamp-metrics-ab12cd';

  it('reads one docker stats line of the project; CPU above 100 % (several cores) and GiB parse', () => {
    const line = JSON.stringify({
      Name: `${project}-workers-1`,
      CPUPerc: '143.20%',
      MemUsage: '1.2GiB / 2GiB',
    });
    expect(parseStatsLine(line, project)).toEqual({
      service: 'workers',
      memBytes: Math.round(1.2 * 1024 ** 3),
      limitBytes: 2 * 1024 ** 3,
      cpuPercent: 143.2,
    });
  });

  it('ignores containers outside the project, so another stack never enters the figures', () => {
    expect(
      parseStatsLine(
        JSON.stringify({ Name: 'revamp-mongo', CPUPerc: '1%', MemUsage: '1MiB / 2GiB' }),
        project,
      ),
    ).toBeNull();
    expect(
      parseStatsLine(
        JSON.stringify({
          Name: 'revamp-metrics-ffffff-api-1',
          CPUPerc: '1%',
          MemUsage: '1MiB / 2GiB',
        }),
        project,
      ),
    ).toBeNull();
    expect(
      parseStatsLine(
        JSON.stringify({ Name: 'revamp-stack-api-1', CPUPerc: '1%', MemUsage: '1MiB / 2GiB' }),
        project,
      ),
    ).toBeNull();
  });

  it('keeps hyphens in the service name and reads kB and B', () => {
    const proxy = JSON.stringify({
      Name: `${project}-docker-socket-proxy-1`,
      CPUPerc: '0.00%',
      MemUsage: '22MiB / 64MiB',
    });
    expect(parseStatsLine(proxy, project)?.service).toBe('docker-socket-proxy');
    const tiny = JSON.stringify({
      Name: `${project}-redis-1`,
      CPUPerc: '0.05%',
      MemUsage: '900kB / 64MiB',
    });
    expect(parseStatsLine(tiny, project)).toMatchObject({ service: 'redis', memBytes: 900e3 });
    const bytes = JSON.stringify({
      Name: `${project}-redis-1`,
      CPUPerc: '0.00%',
      MemUsage: '0B / 0B',
    });
    expect(parseStatsLine(bytes, project)).toMatchObject({ memBytes: 0, limitBytes: 0 });
  });

  it('returns null for a blank line', () => {
    expect(parseStatsLine('', project)).toBeNull();
    expect(parseStatsLine('   ', project)).toBeNull();
  });
});

describe('summarizeSamples (REV-265)', () => {
  const mib = 1024 ** 2;

  it('gives mean and max per service; a service missing from a sample is not a zero', () => {
    const summary = summarizeSamples([
      [{ service: 'api', memBytes: 100 * mib, limitBytes: 512 * mib, cpuPercent: 1 }],
      [
        { service: 'api', memBytes: 300 * mib, limitBytes: 512 * mib, cpuPercent: 5 },
        { service: 'workers', memBytes: 800 * mib, limitBytes: 2048 * mib, cpuPercent: 120 },
      ],
    ]);
    expect(summary['api']).toEqual({
      meanMemBytes: 200 * mib,
      maxMemBytes: 300 * mib,
      meanCpu: 3,
      maxCpu: 5,
      limitBytes: 512 * mib,
    });
    expect(summary['workers']).toEqual({
      meanMemBytes: 800 * mib,
      maxMemBytes: 800 * mib,
      meanCpu: 120,
      maxCpu: 120,
      limitBytes: 2048 * mib,
    });
  });

  it('is empty without samples', () => {
    expect(summarizeSamples([])).toEqual({});
  });
});

describe('formatting (REV-265)', () => {
  it('writes sizes, MiB and seconds the way the README does', () => {
    expect(formatSize(3.27e9)).toBe('3.27 GB');
    expect(formatSize(216043567)).toBe('216 MB');
    expect(formatSize(59.8e6)).toBe('59.8 MB');
    expect(formatMiB(125.4 * 1024 ** 2)).toBe('125 MiB');
    expect(formatSeconds(19_480)).toBe('19.5 s');
    expect(formatSeconds(187_300)).toBe('187 s');
  });
});

describe('measureBuilds (REV-265)', () => {
  const api = APP_IMAGES[0];
  const workers = APP_IMAGES[1];
  const base = {
    root: '/work/after',
    beforeRoot: null,
    project: 'revamp-metrics-ab12cd',
    envFile: '/tmp/m.env',
  };

  it('builds each image cold on a fresh builder, then warm after a one-line change, and removes the builder', async () => {
    const { calls, run } = fakeRun((call) =>
      sizeCall(call) ? { stdout: '216043567\n' } : undefined,
    );
    const appended: Array<{ file: string; text: string }> = [];
    const results = await measureBuilds(
      {
        ...base,
        images: [api],
        now: fakeClock(),
        appendFile: (file: string, text: string) => appended.push({ file, text }),
      },
      run,
    );

    const builder = 'revamp-metrics-ab12cd-revamp-api';
    expect(calls[0]).toMatchObject({
      cmd: 'docker',
      args: ['buildx', 'create', '--name', builder, '--driver', 'docker-container'],
    });
    const builds = calls.filter(isBuild);
    expect(builds).toHaveLength(2);
    for (const build of builds) {
      expect(build.cmd).toBe('docker');
      expect(build.args).toEqual([
        'compose',
        '-p',
        base.project,
        '--env-file',
        base.envFile,
        '-f',
        'docker-compose.full.yml',
        '-f',
        'docker-compose.test.yml',
        'build',
        'api',
      ]);
      expect(build.cwd).toBe('/work/after');
      expect(build.env).toMatchObject({ BUILDX_BUILDER: builder, IMAGE_TAG: 'metrics' });
    }
    expect(appended).toHaveLength(1);
    expect(appended[0].file).toBe('/work/after/apps/api/src/index.ts');
    expect(appended[0].text).toContain('stack:metrics warm build');
    // order: create, cold build, append (between the builds), warm build, size, remove last
    expect(calls.findIndex((call) => sizeCall(call))).toBeGreaterThan(calls.indexOf(builds[1]));
    expect(calls.find(sizeCall)?.args).toEqual([
      'image',
      'inspect',
      '-f',
      '{{.Size}}',
      'revamp-api:metrics',
    ]);
    expect(calls.at(-1)?.args).toEqual(['buildx', 'rm', builder]);
    expect(results).toEqual([
      { image: 'revamp-api', coldMs: 1000, warmMs: 1000, sizeBytes: 216043567 },
    ]);
  });

  it('builds the before image from the old Dockerfile with plain buildx in the before tree, on a builder of its own', async () => {
    const { calls, run } = fakeRun((call) =>
      sizeCall(call) ? { stdout: '1020000000\n' } : undefined,
    );
    const results = await measureBuilds(
      {
        ...base,
        beforeRoot: '/work/before',
        images: [api],
        now: fakeClock(),
        appendFile: () => undefined,
      },
      run,
    );
    const before = calls.find((call) => call.cwd === '/work/before' && call.args.includes('build'));
    expect(before?.args).toEqual([
      'buildx',
      'build',
      '--builder',
      'revamp-metrics-ab12cd-revamp-api-before',
      '--load',
      '-f',
      'apps/api/Dockerfile',
      '-t',
      `revamp-metrics-before-api:${BEFORE_COMMIT}`,
      '.',
    ]);
    expect(
      calls.some(
        (call) => call.args.join(' ') === 'buildx rm revamp-metrics-ab12cd-revamp-api-before',
      ),
    ).toBe(true);
    expect(
      calls.find(
        (call) =>
          sizeCall(call) && call.args.includes(`revamp-metrics-before-api:${BEFORE_COMMIT}`),
      ),
    ).toBeTruthy();
    expect(results[0]).toMatchObject({
      image: 'revamp-api',
      coldBeforeMs: 1000,
      sizeBeforeBytes: 1020000000,
    });
  });

  it('reports a failed build with its image and no figure, still removes the builder, and goes on with the next image', async () => {
    const { calls, run } = fakeRun((call) => {
      if (isBuild(call) && call.env?.['BUILDX_BUILDER'] === 'revamp-metrics-ab12cd-revamp-workers')
        return { status: 1 };
      return sizeCall(call) ? { stdout: '100\n' } : undefined;
    });
    const results = await measureBuilds(
      { ...base, images: [workers, api], now: fakeClock(), appendFile: () => undefined },
      run,
    );
    expect(results[0].image).toBe('revamp-workers');
    expect(results[0].error).toMatch(/revamp-workers.*cold build.*failed.*exit 1/);
    expect(results[0].coldMs).toBeUndefined();
    expect(results[0].warmMs).toBeUndefined();
    expect(results[0].sizeBytes).toBeUndefined();
    expect(
      calls.some(
        (call) => call.args.join(' ') === 'buildx rm revamp-metrics-ab12cd-revamp-workers',
      ),
    ).toBe(true);
    // the other image still ran
    expect(results[1]).toMatchObject({
      image: 'revamp-api',
      coldMs: 1000,
      warmMs: 1000,
      sizeBytes: 100,
    });
    expect(results[1].error).toBeUndefined();
  });

  it('removes the builder when a step throws, and reports the error', async () => {
    const calls: Call[] = [];
    const run = async (cmd: string, args: string[]): Promise<Result> => {
      calls.push({ cmd, args });
      if (args.includes('build')) throw new Error('docker vanished');
      return { status: 0, stdout: '' };
    };
    const results = await measureBuilds(
      { ...base, images: [api], now: fakeClock(), appendFile: () => undefined },
      run,
    );
    expect(results[0].error).toMatch(/docker vanished/);
    expect(calls.at(-1)?.args).toEqual(['buildx', 'rm', 'revamp-metrics-ab12cd-revamp-api']);
  });

  it('a failed builder creation is a failed image, never a figure', async () => {
    const { run } = fakeRun((call) => (call.args.includes('create') ? { status: 1 } : undefined));
    const results = await measureBuilds(
      { ...base, images: [api], now: fakeClock(), appendFile: () => undefined },
      run,
    );
    expect(results[0].error).toMatch(/revamp-api/);
    expect(results[0].coldMs).toBeUndefined();
  });

  it('a failed before build leaves the after figures in place and names the before step', async () => {
    const { run } = fakeRun((call) => {
      if (call.args[0] === 'buildx' && call.args[1] === 'build') return { status: 1 };
      return sizeCall(call) ? { stdout: '5\n' } : undefined;
    });
    const results = await measureBuilds(
      {
        ...base,
        beforeRoot: '/work/before',
        images: [api],
        now: fakeClock(),
        appendFile: () => undefined,
      },
      run,
    );
    expect(results[0]).toMatchObject({ coldMs: 1000, warmMs: 1000, sizeBytes: 5 });
    expect(results[0].coldBeforeMs).toBeUndefined();
    expect(results[0].error).toMatch(/before/);
  });
});

describe('renderReport (REV-265)', () => {
  const mib = 1024 ** 2;
  const usage = (mem: number, cpu: number, limit = 512) => ({
    meanMemBytes: mem * mib,
    maxMemBytes: mem * 2 * mib,
    meanCpu: cpu,
    maxCpu: cpu * 2,
    limitBytes: limit * mib,
  });
  const input = {
    date: new Date('2026-12-12T10:00:00Z'),
    machine: 'Apple M1 Pro, 16 GB, macOS; Docker 29.7.2 (8 CPUs, 7.65 GiB), Compose v5.4.0',
    command: 'npm run stack:metrics',
    commit: '23c795c3a1b2d4e5f6a7',
    builds: [
      {
        image: 'revamp-api',
        coldMs: 60_000,
        warmMs: 9_500,
        coldBeforeMs: 120_000,
        sizeBytes: 216e6,
        sizeBeforeBytes: 400e6,
      },
      { image: 'revamp-workers', error: 'revamp-workers: cold build failed (exit 1)' },
      { image: 'revamp-dashboard', coldMs: 30_000, warmMs: 5_000, sizeBytes: 84.6e6 },
    ],
    coldStartMs: 41_200,
    idle: { api: usage(100, 1), workers: usage(300, 2, 2048) },
    audit: {
      url: 'https://www.w3.org/',
      durationMs: 22_300,
      status: 'AUDITED',
      usage: { api: usage(120, 3), workers: usage(500, 90, 2048) },
    },
  };
  const report: string = renderReport(input);

  it('names the date, the machine, the command and the commit; before is the commit before REV-217', () => {
    expect(report).toContain('Measured 12 Dec 2026');
    expect(report).toContain('Apple M1 Pro');
    expect(report).toContain('`npm run stack:metrics`');
    expect(report).toContain('`23c795c3a1b2`');
    expect(report).toContain(`\`${BEFORE_COMMIT}\``);
  });

  it('has a build table row for every image, with "failed" for a failed build and "not measured" for a missing before figure', () => {
    for (const image of ['revamp-api', 'revamp-workers', 'revamp-dashboard'])
      expect(report).toContain(`| ${image} |`);
    expect(report).toContain(
      '| Image | Size before | Size after | Cold build before | Cold build | Warm build |',
    );
    expect(report).toMatch(/\| revamp-api \| 400 MB \| 216 MB \| 120 s \| 60 s \| 9\.5 s \|/);
    expect(report).toMatch(/\| revamp-workers \| .*failed/);
    expect(report).toMatch(
      /\| revamp-dashboard \| not measured \| 84\.6 MB \| not measured \| 30\.0 s \| 5\.0 s \|/,
    );
    expect(report).toContain('revamp-workers: cold build failed (exit 1)');
  });

  it('states the cold start, one runtime row per service sorted by name, a total row, and the audit', () => {
    expect(report).toContain('Cold start from empty volumes');
    expect(report).toContain('41.2 s');
    expect(report).toContain(
      '| Container | Idle memory | Idle CPU | Memory during the audit (peak) | CPU during the audit (peak) | Limit |',
    );
    expect(report.indexOf('| api |')).toBeLessThan(report.indexOf('| workers |'));
    expect(report).toContain('| **Total** | 400 MiB |');
    expect(report).toContain(
      'Audit: https://www.w3.org/, 22.3 s from adding the lead until it left AUDITING, final status AUDITED.',
    );
  });

  it('leaves the build table out when no build was measured (--no-builds)', () => {
    const text: string = renderReport({ ...input, builds: [] });
    expect(text).not.toContain('| Image |');
    expect(text).toContain('Cold start from empty volumes');
  });
});
