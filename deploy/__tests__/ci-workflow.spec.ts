import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { parse } from 'yaml';

// REV-177: the GitHub Actions pipeline runs the local gates on every PR and deploys main.
const rootDir = path.resolve(__dirname, '../..');
const workflowPath = path.join(rootDir, '.github/workflows/ci.yml');

interface Step {
  id?: string;
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  'continue-on-error'?: boolean;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}
interface Job {
  name?: string;
  env?: Record<string, string>;
  needs?: string | string[];
  'timeout-minutes'?: number;
  if?: string;
  steps: Step[];
  permissions?: Record<string, string>;
  environment?: string | { name: string };
  concurrency?: unknown;
}
interface Workflow {
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs: Record<string, Job>;
}

const readWorkflow = (): { raw: string; wf: Workflow } => {
  const raw = fs.readFileSync(workflowPath, 'utf-8');
  return { raw, wf: parse(raw) as Workflow };
};

const rootScripts = (): Record<string, string> =>
  (
    JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8')) as {
      scripts: Record<string, string>;
    }
  ).scripts;

const runs = (job: Job): string[] => job.steps.flatMap((s) => (s.run ? [s.run] : []));

describe('CI/CD workflow (.github/workflows/ci.yml, REV-177)', () => {
  it('exists and parses as YAML', () => {
    expect(fs.existsSync(workflowPath)).toBe(true);
    const { wf } = readWorkflow();
    expect(wf.jobs).toBeTypeOf('object');
  });

  it('runs on every pull request, on push to main and on manual dispatch', () => {
    const { wf } = readWorkflow();
    expect(wf.on).toHaveProperty('pull_request');
    expect(wf.on).toHaveProperty('workflow_dispatch');
    expect((wf.on.push as { branches: string[] }).branches).toEqual(['main']);
  });

  it('grants the token read-only repository access by default', () => {
    const { wf } = readWorkflow();
    expect(wf.permissions).toEqual({ contents: 'read' });
  });

  it('has one job named Gates, the stable name of the required status check, and unique job names (REV-274)', () => {
    const { wf } = readWorkflow();
    expect(wf.jobs.gates?.name).toBe('Gates');
    const names = Object.values(wf.jobs).map((j) => j.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((n) => n === 'Gates')).toHaveLength(1);
    expect(wf.jobs.checks?.name).toBe('Audit, format, lint, typecheck');
    expect(wf.jobs.test?.name).toBe('Test');
    expect(wf.jobs.build?.name).toBe('Build');
    expect(wf.jobs.e2e?.name).toBe('E2E');
  });

  it('checks: install, audit (REV-262), format check (REV-272), build:packages, typecheck, lint (REV-273: writes the JSON report and is summarized), in that order', () => {
    const { wf } = readWorkflow();
    const commands = runs(wf.jobs.checks!).filter((r) => r.startsWith('npm '));
    expect(commands).toEqual([
      'npm ci',
      'npm audit --audit-level=high',
      'npm run format:check',
      'npm run build:packages',
      'npm run typecheck',
      'npm run lint:ci',
      'npm run lint:summary',
    ]);
  });

  it('test: install, Playwright, build:packages, tests with coverage (REV-179, in place of npm test; REV-273: summarized)', () => {
    const { wf } = readWorkflow();
    const commands = runs(wf.jobs.test!).filter(
      (r) => r.startsWith('npm ') || r.includes('playwright install'),
    );
    expect(commands).toEqual([
      'npm ci',
      'npx playwright install --with-deps chromium',
      'npm run build:packages',
      'npm run test:coverage',
      'npm run test:summary',
      'npm run coverage:summary',
    ]);
  });

  it('build: build:packages, then build, then uploads the build-output artifact (REV-274)', () => {
    const { wf } = readWorkflow();
    expect(runs(wf.jobs.build!)).toEqual(['npm ci', 'npm run build:packages', 'npm run build']);
    const steps = wf.jobs.build!.steps;
    const upload = steps.find((s) => s.uses?.startsWith('actions/upload-artifact@'))!;
    expect(upload.name).toBe('Upload build output');
    expect(steps.indexOf(upload)).toBe(steps.length - 1);
    expect(upload.with?.name).toBe('build-output');
    const paths = String(upload.with?.path)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    expect(paths).toEqual(['apps/api/dist', 'apps/workers/dist', 'apps/dashboard/dist']);
    expect(upload.with?.['if-no-files-found']).toBe('error');
    expect(upload.with?.['retention-days']).toBe(14);
  });

  it('runs checks, test and build on every trigger, each command in one job only, and installs Chromium and the MongoDB binary only in test (REV-274)', () => {
    const { wf } = readWorkflow();
    const split = ['checks', 'test', 'build'] as const;
    for (const id of split) {
      expect(wf.jobs[id]!.if, id).toBeUndefined();
      expect(wf.jobs[id]!.needs, id).toBeUndefined();
      expect(wf.jobs[id]!.permissions, id).toBeUndefined();
      const setup = wf.jobs[id]!.steps.find((s) => s.uses?.startsWith('actions/setup-node@'));
      expect(setup?.with?.cache, id).toBe('npm');
    }
    const all = split.flatMap((id) => runs(wf.jobs[id]!));
    for (const command of [
      'npm audit --audit-level=high',
      'npm run format:check',
      'npm run typecheck',
      'npm run lint:ci',
      'npm run test:coverage',
      'npm run build',
    ]) {
      expect(
        all.filter((r) => r === command),
        command,
      ).toHaveLength(1);
    }
    for (const id of ['checks', 'build'] as const) {
      expect(wf.jobs[id]!.env?.['MONGOMS_DISABLE_POSTINSTALL']).toBe('1');
      expect(runs(wf.jobs[id]!).join('\n')).not.toContain('playwright');
      expect(wf.jobs[id]!.env?.['MONGOMS_DOWNLOAD_DIR']).toBeUndefined();
      expect(JSON.stringify(wf.jobs[id]!.steps)).not.toContain('mongodb-binaries');
    }
    expect(wf.jobs.test!.env?.['MONGOMS_DISABLE_POSTINSTALL']).toBeUndefined();
  });

  it('e2e: the browser specs run in their own job that Gates waits for, with Redis on the image data-services.yml pins and the report kept on failure (REV-213)', () => {
    const { wf } = readWorkflow();
    const job = wf.jobs.e2e as Job & {
      services?: Record<string, { image: string; ports?: string[] }>;
    };
    expect(job.if).toBeUndefined();
    expect(job.needs).toBeUndefined();
    expect(job.permissions).toBeUndefined();
    expect(
      runs(job).filter((r) => r.startsWith('npm ') || r.includes('playwright install')),
    ).toEqual([
      'npm ci',
      'npx playwright install --with-deps chromium',
      'npm run build:packages',
      'npm run test:e2e',
    ]);
    // The MongoDB binary comes from the same cache as the Test job's
    expect(job.env?.['MONGOMS_DOWNLOAD_DIR']).toBe(wf.jobs.test!.env?.['MONGOMS_DOWNLOAD_DIR']);
    expect(JSON.stringify(job.steps)).toContain('mongodb-7.0.14-');
    // Redis: a service container on the pinned image of docker/compose/data-services.yml, published where the specs look
    const dataServices = parse(
      fs.readFileSync(path.join(rootDir, 'docker/compose/data-services.yml'), 'utf-8'),
    ) as { services: Record<string, { image: string }> };
    expect(job.services?.['redis']?.image).toBe(dataServices.services['redis']!.image);
    expect(job.services?.['redis']?.ports).toContain('6379:6379');
    // The report and traces are uploaded when the specs fail
    const upload = job.steps.find((s) => s.uses?.startsWith('actions/upload-artifact@'))!;
    expect(upload.if).toBe('failure()');
    expect(upload.with?.name).toBe('playwright-report');
    expect(upload.with?.path).toBe('reports/playwright/');
    // The orchestrator, the specs and the config are the files the job runs
    expect(rootScripts()['test:e2e']).toBe('tsx scripts/e2e.ts');
    for (const file of ['scripts/e2e.ts', 'e2e/playwright.config.ts']) {
      expect(fs.existsSync(path.join(rootDir, file)), file).toBe(true);
    }
  });

  it('collects the results in the Gates job with if: always(), so a failed job fails it instead of skipping it (REV-274)', () => {
    const { wf } = readWorkflow();
    const gates = wf.jobs.gates!;
    expect(gates.needs).toEqual(['checks', 'test', 'build', 'e2e']);
    expect(gates.if).toBe('always()');
    expect(gates.permissions).toBeUndefined();
    expect(gates['timeout-minutes']).toBeLessThanOrEqual(5);
    const collect = gates.steps.filter((s) => s.run);
    expect(collect).toHaveLength(1);
    expect(collect[0]!.run).toBe('node scripts/gate-results.mjs');
    expect(collect[0]!.env?.['RESULTS']).toBe('${{ toJSON(needs) }}');
    expect(runs(gates).join('\n')).not.toContain('npm ci');
    expect(fs.existsSync(path.join(rootDir, 'scripts/gate-results.mjs'))).toBe(true);
  });

  it('writes the test count and the lint result to the run summary and uploads both reports even when the job fails (REV-273)', () => {
    const { checks, test } = readWorkflow().wf.jobs;
    const lintSteps = checks!.steps;
    const testSteps = test!.steps;
    const steps = [...lintSteps, ...testSteps];
    const named = (name: string) => steps.findIndex((s) => s.name === name);
    const lintSummary = steps[named('Lint summary')]!;
    const testSummary = steps[named('Test summary')]!;
    expect(lintSummary.if).toContain('always()');
    expect(lintSummary.if).toContain("hashFiles('reports/eslint.json')");
    expect(testSummary.if).toContain('always()');
    expect(testSummary.if).toContain("hashFiles('reports/vitest.json')");

    const uploads = steps.filter((s) => s.uses?.startsWith('actions/upload-artifact@'));
    const upload = (artifact: string) => uploads.find((s) => s.with?.name === artifact)!;
    for (const [artifact, file] of [
      ['lint-report', 'reports/eslint.json'],
      ['test-report', 'reports/vitest.json'],
    ] as const) {
      const step = upload(artifact);
      expect(step, artifact).toBeDefined();
      expect(step.if).toContain('always()');
      expect(step.with?.path).toBe(file);
      expect(step.with?.['if-no-files-found']).toBe('ignore');
    }
    const at = (step: Step) => steps.indexOf(step);
    expect(at(upload('lint-report'))).toBeGreaterThan(
      steps.findIndex((s) => s.run === 'npm run lint:ci'),
    );
    expect(at(upload('lint-report'))).toBeLessThan(named('Test with coverage'));
    expect(at(upload('test-report'))).toBeGreaterThan(named('Test with coverage'));

    const scripts = rootScripts();
    expect(scripts['test:coverage']).toContain('--reporter=json');
    expect(scripts['test:coverage']).toContain('--outputFile.json=reports/vitest.json');
    expect(scripts['lint:ci']).toContain('--format json');
    expect(scripts['lint:ci']).toContain('--output-file reports/eslint.json');
  });

  it('runs Prettier as the format check, with no write flag (REV-272)', () => {
    const scripts = rootScripts();
    expect(scripts['format:check']).toBe('prettier --check .');
    expect(scripts['format']).toBe('prettier --write .');
    const { wf } = readWorkflow();
    const steps = wf.jobs.checks!.steps;
    const check = steps.findIndex((s) => s.run === 'npm run format:check');
    expect(check).toBeGreaterThanOrEqual(0);
    expect(steps[check]!.name).toBe('Format check');
    expect(check).toBeLessThan(steps.findIndex((s) => s.run === 'npm run lint:ci'));
    expect(check).toBeLessThan(steps.findIndex((s) => s.run === 'npm run build:packages'));
  });

  it('ignores what must not be reformatted (REV-272)', () => {
    const lines = fs
      .readFileSync(path.join(rootDir, '.prettierignore'), 'utf-8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    for (const entry of [
      '*.md',
      'package-lock.json',
      '**/__tests__/fixtures/',
      '**/__snapshots__/',
      '**/dist/',
      '**/coverage/',
      '.claude/',
    ]) {
      expect(lines).toContain(entry);
    }
  });

  it('installs the Playwright Chromium the browser tests need before running them', () => {
    const { wf } = readWorkflow();
    const all = runs(wf.jobs.test!);
    const install = all.findIndex(
      (r) => r.includes('playwright install') && r.includes('chromium'),
    );
    expect(install).toBeGreaterThanOrEqual(0);
    expect(install).toBeLessThan(all.indexOf('npm run test:coverage'));
  });

  it('enforces coverage in the test step and uploads the HTML report as an artifact even when it fails (REV-179)', () => {
    const { wf } = readWorkflow();
    const steps = wf.jobs.test!.steps;
    expect(runs(wf.jobs.test!)).not.toContain('npm test');
    const test = steps.findIndex((s) => s.run === 'npm run test:coverage');
    const summary = steps.find((s) => s.run === 'npm run coverage:summary');
    expect(summary?.if).toContain('always()');
    const upload = steps.findIndex(
      (s) =>
        s.uses?.startsWith('actions/upload-artifact@') && s.with?.['name'] === 'coverage-report',
    );
    expect(upload).toBeGreaterThan(test);
    expect(steps[upload]!.if).toContain('always()');
    expect(String(steps[upload]!.with?.['path'])).toContain('coverage');
    expect(steps[upload]!.with?.['if-no-files-found']).toBe('ignore');
  });

  it('caches the MongoDB test binary (pinned in package.json) before the tests (REV-201)', () => {
    const { wf } = readWorkflow();
    const steps = wf.jobs.test!.steps;
    const cache = steps.findIndex(
      (s) =>
        s.uses?.startsWith('actions/cache@') &&
        String(s.with?.['path'] ?? '').includes('mongodb-binaries'),
    );
    // mongodb-memory-server's postinstall downloads the binary during npm ci, so the cache is restored
    // before it, and MONGOMS_DOWNLOAD_DIR points both the download and the tests at the cached path
    const install = steps.findIndex((s) => s.run === 'npm ci');
    expect(cache).toBeGreaterThanOrEqual(0);
    expect(cache).toBeLessThan(install);
    expect(wf.jobs.test!.env?.['MONGOMS_DOWNLOAD_DIR']).toBe(steps[cache]!.with?.['path']);
    const pinned = (
      JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8')) as {
        config?: { mongodbMemoryServer?: { version?: string } };
      }
    ).config?.mongodbMemoryServer?.version;
    expect(pinned).toMatch(/^7\.0\.\d+$/);
    expect(String(steps[cache]!.with?.['key'])).toContain(`mongodb-${pinned}`);
  });

  it('references only npm scripts that exist in the root package.json', () => {
    const { raw } = readWorkflow();
    const scripts = rootScripts();
    const referenced = [...raw.matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1]);
    expect(referenced.length).toBeGreaterThan(0);
    for (const name of referenced) expect(scripts, `npm run ${name}`).toHaveProperty(name);
  });

  it('runs the test stack on every trigger the gates run on, with no secret and no write access (REV-268)', () => {
    const { raw, wf } = readWorkflow();
    const job = wf.jobs['stack-test'];
    expect(job).toBeDefined();
    expect(job!.name).toBe('Stack test');
    // the same triggers as the gate jobs: none has a condition (`gates` runs `always()` to collect), so all run on every PR, push and dispatch
    expect(job!.if).toBeUndefined();
    expect(wf.jobs.checks?.if).toBeUndefined();
    expect(job!.needs).toBeUndefined();
    expect(job!['timeout-minutes']).toBeLessThanOrEqual(40);
    const setup = job!.steps.find((s) => s.uses?.startsWith('actions/setup-node@'));
    expect(setup?.with?.['node-version']).toBe(22);
    expect(runs(job!)).toContain('npm run stack:test');
    // the job reads the workflow's default permissions (contents: read): no packages, no registry login, no secret
    expect(job!.permissions).toBeUndefined();
    const text = JSON.stringify(job);
    expect(text).not.toContain('secrets.');
    expect(text).not.toContain('docker login');
    expect(rootScripts()['stack:test']).toBe('node scripts/stack-test.mjs');
    expect(raw).toContain('Stack test');
  });

  it('checks image sizes right after stack:test (REV-305)', () => {
    const { wf } = readWorkflow();
    const steps = wf.jobs['stack-test']!.steps;
    const stackIndex = steps.findIndex((s) => s.run === 'npm run stack:test');
    const sizeIndex = steps.findIndex((s) => s.run === 'npm run docker:size -- --tag test');
    expect(sizeIndex).toBe(stackIndex + 1);
    expect(steps[sizeIndex]?.['continue-on-error']).toBeUndefined();
    expect(steps[sizeIndex]?.if).toBeUndefined();
    expect(sizeIndex).toBeLessThan(steps.findIndex((s) => s.run?.includes('npm run docker:scan')));
    expect(rootScripts()['docker:size']).toBe('node scripts/docker-size.mjs');
  });

  it('scans the images stack:test built for known CVEs, with a cached Trivy DB, in the Stack test job (REV-267)', () => {
    const { wf } = readWorkflow();
    const job = wf.jobs['stack-test']!;
    const names = job.steps.map((s) => s.name);
    const scanIndex = job.steps.findIndex((s) => s.run?.includes('npm run docker:scan'));
    const stackIndex = job.steps.findIndex((s) => s.run === 'npm run stack:test');
    expect(scanIndex).toBeGreaterThan(stackIndex);
    // the scan script imports `yaml`, so dependencies are installed after stack:test and before the scan
    const installIndex = job.steps.findIndex((s) => s.run?.startsWith('npm ci'));
    expect(installIndex).toBeGreaterThan(stackIndex);
    expect(installIndex).toBeLessThan(scanIndex);
    expect(job.steps[installIndex]?.run).toContain('--ignore-scripts');
    expect(job.steps.find((s) => s.uses?.startsWith('actions/setup-node@'))?.with?.cache).toBe(
      'npm',
    );
    expect(names[scanIndex]).toBe('Scan images for known CVEs');
    expect(job.steps[scanIndex]?.run).toContain('--tag test');
    expect(job.steps[scanIndex]?.run).toContain('--cache-dir ~/.cache/trivy-ci');
    // REV-288: a third-party finding only warns, except in the weekly scheduled run
    expect(job.steps[scanIndex]?.run).toContain(
      "--third-party ${{ github.event_name == 'schedule' && 'fail' || 'warn' }}",
    );
    expect(job.steps[scanIndex]?.['continue-on-error']).toBeUndefined();
    // no condition: it fails the job, and is skipped only because an earlier step failed
    expect(job.steps[scanIndex]?.if).toBeUndefined();
    // the DB cache comes first, keyed by date with a prefix to fall back on
    const cacheIndex = job.steps.findIndex((s) => s.uses?.startsWith('actions/cache@'));
    expect(cacheIndex).toBeGreaterThan(stackIndex);
    expect(cacheIndex).toBeLessThan(scanIndex);
    expect(job.steps[cacheIndex]?.with?.path).toBe('~/.cache/trivy-ci');
    expect(String(job.steps[cacheIndex]?.with?.key)).toMatch(/^trivy-db-.*date/);
    expect(job.steps[cacheIndex]?.with?.['restore-keys']).toBe('trivy-db-${{ runner.os }}-');
    // the scan stays inside the job's time budget and needs no secret
    expect(job['timeout-minutes']).toBeLessThanOrEqual(40);
    expect(JSON.stringify(job)).not.toContain('secrets.');
    expect(rootScripts()['docker:scan']).toBe('node scripts/docker-scan.mjs');
  });

  it('runs weekly on a schedule, and the schedule never pushes images or deploys (REV-267)', () => {
    const { wf } = readWorkflow();
    expect(wf.on.schedule).toEqual([{ cron: '0 5 * * 1' }]);
    for (const name of ['images', 'image-retention', 'deploy']) {
      const job = wf.jobs[name]!;
      expect(job.if, name).toContain("github.event_name == 'push'");
      expect(job.if, name).toContain("github.event_name == 'workflow_dispatch'");
      expect(job.if, name).not.toContain('schedule');
    }
    expect(wf.jobs.checks?.if).toBeUndefined();
    expect(wf.jobs.gates?.if).toBe('always()');
    expect(wf.jobs['stack-test']?.if).toBeUndefined();
  });

  it('pushes images and deploys only after the gates pass, only from main, never on a pull request', () => {
    const { wf } = readWorkflow();
    const { images, deploy } = wf.jobs;
    expect(images).toBeDefined();
    // REV-268: an image is built only from a commit whose container stack passed the smoke run too
    expect(images!.needs).toEqual(['gates', 'stack-test']);
    expect(deploy).toBeDefined();
    // The deploy needs the images, which need the gates: so it needs the gates too
    expect(deploy.needs).toBe('images');
    for (const job of [images, deploy]) {
      expect(job.if).toContain("github.ref == 'refs/heads/main'");
      expect(job.if).toContain("github.event_name == 'push'");
      expect(job.if).toContain("github.event_name == 'workflow_dispatch'");
      expect(job.if).not.toContain('pull_request');
    }
    expect(deploy.environment).toBe('production');
    expect(deploy.concurrency).toBeDefined();
  });

  it('grants packages: write to the images job and the retention job only (REV-211, REV-266)', () => {
    const { wf, raw } = readWorkflow();
    expect(wf.permissions).toEqual({ contents: 'read' });
    expect(wf.jobs.images.permissions).toEqual({ contents: 'read', packages: 'write' });
    // The deploy job only reads packages (the token it hands to the server for the pull); the gates job has no extras
    expect(wf.jobs.deploy.permissions).toEqual({ contents: 'read', packages: 'read' });
    expect(wf.jobs.gates.permissions).toBeUndefined();
    expect(wf.jobs['image-retention'].permissions).toEqual({ contents: 'read', packages: 'write' });
    expect(
      raw
        .split('\n')
        .filter((line) => !line.trim().startsWith('#') && line.includes('packages: write')),
    ).toHaveLength(2);
    expect(raw).not.toMatch(/permissions:\s*write-all/);
  });

  it('builds the production images once with Buildx bake, tags them with the commit, pushes them to GHCR with the job token and caches the layers in Actions (REV-211, REV-274)', () => {
    const { wf } = readWorkflow();
    const steps = wf.jobs.images!.steps;
    const login = steps.find((s) => s.run?.includes('docker login ghcr.io'));
    expect(login?.run).toContain('--password-stdin');
    expect(login?.env?.['REGISTRY_TOKEN']).toBe('${{ github.token }}');
    const commands = runs(wf.jobs.images!).join('\n');
    expect(commands).toContain('IMAGE_TAG=${GITHUB_SHA::12}');
    expect(commands).toContain('>> "$GITHUB_ENV"');
    // docker compose build uses the default driver, which cannot write the Actions cache
    expect(commands).not.toContain('docker compose');

    const buildx = steps.find((s) => s.uses?.startsWith('docker/setup-buildx-action@'))!;
    expect(buildx.with?.['use']).toBe(false);
    expect(buildx.id).toBe('buildx');

    const bake = steps.find((s) => s.uses?.startsWith('docker/bake-action@'))!;
    expect(bake).toBeDefined();
    expect(steps.indexOf(buildx)).toBeLessThan(steps.indexOf(bake));
    expect(bake.env?.['ENV_FILE']).toBe('.env.production.example');
    expect(bake.with?.['files']).toBe('docker-compose.prod.yml');
    expect(bake.with?.['targets']).toBe('api,workers,dashboard');
    expect(bake.with?.['push']).toBe(true);
    expect(bake.with?.['pull']).toBe(true);
    // each pushed tag is one manifest, so one GHCR package version
    expect(bake.with?.['provenance']).toBe(false);
    expect(bake.with?.['builder']).toBe('${{ steps.buildx.outputs.name }}');
    const set = String(bake.with?.['set'])
      .split('\n')
      .map((l) => l.trim());
    for (const target of ['api', 'workers', 'dashboard']) {
      expect(set).toContain(`${target}.cache-from=type=gha,scope=images-${target}`);
      expect(set).toContain(`${target}.cache-to=type=gha,mode=max,scope=images-${target}`);
    }
    // The token never reaches a command line
    expect(commands).not.toMatch(/docker login[^\n]*(-p |--password )/);
  });

  it('builds or reuses the shared base images before it builds the apps (REV-266)', () => {
    const { wf } = readWorkflow();
    const steps = wf.jobs.images.steps;
    const baseIndex = steps.findIndex((s) => s.run?.includes('scripts/docker-images.mjs base'));
    const buildIndex = steps.findIndex((s) => s.uses?.startsWith('docker/bake-action@'));
    const loginIndex = steps.findIndex((s) => s.run?.includes('docker login ghcr.io'));
    expect(baseIndex).toBeGreaterThan(loginIndex);
    expect(baseIndex).toBeLessThan(buildIndex);
    const base = steps[baseIndex]?.run ?? '';
    expect(base).toContain('--push');
    expect(base).toContain('--registry ghcr.io/yurykurouski');
    expect(base).toContain('>> "$GITHUB_ENV"');
    // The script needs Node on the runner
    expect(steps.findIndex((s) => s.uses?.startsWith('actions/setup-node'))).toBeLessThan(
      baseIndex,
    );
  });

  it('keeps the last image versions in GHCR in a job that never blocks the deploy (REV-266)', () => {
    const { wf } = readWorkflow();
    const retention = wf.jobs['image-retention'] as Job & {
      'continue-on-error'?: boolean;
      strategy?: { matrix?: { package?: string[] } };
    };
    expect(retention).toBeDefined();
    expect(retention.needs).toBe('images');
    expect(retention['continue-on-error']).toBe(true);
    expect(retention.if).toBe(wf.jobs.images.if);
    expect(retention.strategy?.matrix?.package).toEqual([
      'revamp-api',
      'revamp-workers',
      'revamp-dashboard',
      'revamp-node-base',
    ]);
    const step = retention.steps.find((s) =>
      s.uses?.startsWith('actions/delete-package-versions@'),
    );
    expect(step?.with?.['package-name']).toBe('${{ matrix.package }}');
    expect(step?.with?.['package-type']).toBe('container');
    expect(step?.with?.['min-versions-to-keep']).toBe(
      "${{ matrix.package == 'revamp-node-base' && 12 || 30 }}",
    );
    // A failed clean-up must never hold back a release
    expect(wf.jobs.deploy.needs).toBe('images');
  });

  it('deploys with deploy/deploy.sh, which pulls and never builds, and hands the pull a token over stdin only (REV-211)', () => {
    const { wf } = readWorkflow();
    const commands = runs(wf.jobs.deploy).join('\n');
    expect(commands).not.toContain('docker compose');
    expect(commands).toContain('./deploy/deploy.sh --skip-pull --registry-login-stdin');
    // The server is moved to exactly the commit whose gates passed.
    expect(commands).toContain('git merge --ff-only');
    expect(commands).toContain('GITHUB_SHA');
    expect(commands).toMatch(/printf '%s\\n' "\$REGISTRY_TOKEN" \| ssh /);
    const deployStep = wf.jobs.deploy.steps.find((s) => s.run?.includes('deploy.sh'));
    expect(deployStep?.env?.['REGISTRY_TOKEN']).toBe('${{ github.token }}');
    // The token is in no ssh argument: the remote command line holds only the flag
    const remote = /"(set -e; cd [^"]*)"/.exec(deployStep!.run!)?.[1] ?? '';
    expect(remote).not.toContain('REGISTRY_TOKEN');
    expect(fs.existsSync(path.join(rootDir, 'deploy/deploy.sh'))).toBe(true);
  });

  it('sends the command the server-side deploy key gate allows (REV-211)', () => {
    const { wf } = readWorkflow();
    const deployStep = wf.jobs.deploy.steps.find((s) => s.run?.includes('deploy.sh'))!;
    const remote = /"(set -e; cd [^"]*)"/
      .exec(deployStep.run!)![1]!
      .replace('$remote_path', '/opt/revamp')
      .replace('$GITHUB_SHA', 'f'.repeat(40));
    const result = spawnSync('bash', [path.join(rootDir, 'deploy/ssh-gate.sh'), '--check'], {
      encoding: 'utf-8',
      env: { PATH: process.env.PATH ?? '', SSH_ORIGINAL_COMMAND: remote },
    });
    expect(result.status, `${remote}: ${result.stderr}`).toBe(0);
  });

  it('checks the public URL after deploy and writes the deploy summary (REV-276)', () => {
    const { wf } = readWorkflow();
    const steps = wf.jobs.deploy.steps;
    const index = (name: string) => steps.findIndex((s) => s.name === name);

    // The scripts come from the checkout; setup-node runs them
    expect(steps[0]?.uses).toMatch(/^actions\/checkout@/);
    expect(steps[1]?.uses).toMatch(/^actions\/setup-node@/);
    expect(steps[1]?.with?.['node-version']).toBe(22);

    const deploy = steps[index('Deploy with deploy/deploy.sh')]!;
    expect(deploy.run).toContain('set -o pipefail');
    expect(deploy.run).toContain('tee "$RUNNER_TEMP/deploy.log"');
    // The remote command is unchanged, so deploy/ssh-gate.sh still allows it (asserted by the gate test above)
    expect(deploy.run).toContain(
      '"set -e; cd $remote_path; git fetch origin main; git merge --ff-only $GITHUB_SHA; ./deploy/deploy.sh --skip-pull --registry-login-stdin"',
    );

    const smoke = steps[index('Public smoke check')]!;
    expect(index('Public smoke check')).toBeGreaterThan(index('Deploy with deploy/deploy.sh'));
    expect(smoke.if).toBe("steps.settings.outputs.configured == 'true'");
    expect(smoke.run).toContain('node scripts/smoke-check.mjs');
    expect(smoke.run).toContain('/api/v1/health');
    expect(smoke.run).toContain('${GITHUB_SHA::12}');
    expect(smoke.run).toContain('DEPLOY_RESULT host=');
    expect(smoke.run).toContain('SMOKE_RESULT pass');
    expect(smoke.run).toContain('SMOKE_RESULT fail');

    const summary = steps[index('Deploy summary')]!;
    expect(index('Deploy summary')).toBeGreaterThan(index('Public smoke check'));
    expect(summary.if).toContain('always()');
    expect(summary.if).toContain("steps.settings.outputs.configured == 'true'");
    expect(summary.run).toContain('node scripts/deploy-summary.mjs');

    const last = steps[steps.length - 1]!;
    expect(last.name).toBe('Remove SSH key');
    expect(last.if).toBe('always()');
  });

  it('keeps skipping the SSH steps with a warning while deploy settings are missing', () => {
    const { wf } = readWorkflow();
    const steps = wf.jobs.deploy.steps;
    const settings = steps.find((s) => s.id === 'settings')!;
    expect(settings.run).toContain('::warning::Deploy skipped');
    expect(settings.run).toContain('configured=false');
    for (const name of ['Set up SSH', 'Deploy with deploy/deploy.sh']) {
      expect(steps.find((s) => s.name === name)?.if).toBe(
        "steps.settings.outputs.configured == 'true'",
      );
    }
    // The images are pushed either way: the images job does not look at the deploy settings
    expect(JSON.stringify(wf.jobs.images)).not.toContain('DEPLOY_HOST');
  });

  it('checks the host key instead of trusting any server', () => {
    const { raw } = readWorkflow();
    expect(raw).toContain('known_hosts');
    expect(raw).not.toMatch(/StrictHostKeyChecking\s*=?\s*no/i);
  });

  it('reads every secret from GitHub secrets and holds no secret literal', () => {
    const { raw } = readWorkflow();
    const secretRefs = [...raw.matchAll(/\$\{\{\s*secrets\.([A-Z0-9_]+)\s*\}\}/g)].map((m) => m[1]);
    expect(new Set(secretRefs)).toEqual(
      new Set(['DEPLOY_HOST', 'DEPLOY_SSH_KEY', 'DEPLOY_KNOWN_HOSTS']),
    );
    // DEPLOY_USER is a variable, not a secret (REV-274): a secret is masked in the logs, so the outcome `deployed`
    // printed as `***ed` in the deploy log and summary
    const varRefs = [...raw.matchAll(/\$\{\{\s*vars\.([A-Z0-9_]+)\s*(?:\|\|[^}]*)?\}\}/g)].map(
      (m) => m[1],
    );
    expect(new Set(varRefs)).toEqual(new Set(['DEPLOY_USER', 'DEPLOY_PATH', 'DEPLOY_PORT']));

    const literals: RegExp[] = [
      /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
      /\bsk-[A-Za-z0-9_-]{16,}/,
      /\bre_[A-Za-z0-9]{16,}/,
      /\bgh[pousr]_[A-Za-z0-9]{20,}/,
      /\bAKIA[0-9A-Z]{16}\b/,
      /mongodb(\+srv)?:\/\/[^\s'"]*:[^\s'"]*@/,
      /rediss?:\/\/[^\s'"]*:[^\s'"]*@/,
      /(password|secret|token|api_key)\s*[:=]\s*['"]?[A-Za-z0-9/+_-]{8,}/i,
    ];
    for (const pattern of literals) expect(raw, String(pattern)).not.toMatch(pattern);
  });

  it('never writes the production env file from the workflow (it lives on the server)', () => {
    const { raw } = readWorkflow();
    expect(raw).not.toMatch(/>\s*\.env\.production\b/);
  });
});
