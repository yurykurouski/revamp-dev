import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { missingPaths, parseTraceabilityTable, pathsIn } from './traceability';

/** REV-271: the CI/CD section of the README stays in step with .github/workflows/ci.yml and the CI/CD rubric */
const rootDir = path.resolve(__dirname, '../..');
const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf-8');
const rawWorkflow = fs.readFileSync(path.join(rootDir, '.github/workflows/ci.yml'), 'utf-8');
const workflow = parse(rawWorkflow) as {
  jobs: Record<string, { name: string; steps: Array<{ with?: Record<string, unknown> }> }>;
};
const section = readme.slice(readme.indexOf('\n## CI/CD\n'), readme.indexOf('\n## Production\n'));
const jobNames = Object.values(workflow.jobs).map((job) => job.name);
const mermaid = /```mermaid\n([\s\S]*?)```/.exec(section)?.[1] ?? '';

const RUBRIC_ITEMS = [
  'Pipeline diagram',
  'Tool description',
  'What is automated and why',
  'List of artifacts',
  'Environments',
  'CI: lint',
  'CI: format check',
  'CI: build',
  'CI: unit tests',
  'CI: e2e / integration tests',
  'CD: deploy',
  'Starts on push, pull request and manually',
  'Dependency caching',
  'Produces artifacts',
  'Form of deployment',
  'Fails on build or test errors',
  'Readable stage logs',
  'Reports the number of tests and linter results',
  'Cancels deployment on a failed build',
  'Checks that the server started',
  'Secrets in secure storage',
  'No secrets in code or YAML',
  'Static security analysis',
  'No manual artifact upload',
  'Not one command in one job',
  'Not fully manual deployment',
  'Rollback mechanism',
  'Zero downtime deploy',
  'Blue/Green or canary',
  'Automatic database migration in CD',
  'Docker multi-stage build',
  'Docker Compose with multiple services',
  'Kubernetes',
  'Prometheus and Grafana',
  'Auto-tagging images with versions',
  'Pipeline notifications',
  'CI/CD logs in separate storage',
  'Test coverage above 70 %',
  'Vulnerability analysis',
  'SonarQube or SonarCloud',
  'Successful pipeline required',
  'Code review required',
  'Infrastructure as code',
];

const tableAfterHeader = (headerStart: string): string[][] => {
  const lines = section.split('\n');
  const start = lines.findIndex((line) => line.startsWith(headerStart));
  if (start === -1) return [];
  const rows: string[][] = [];
  for (let i = start + 2; i < lines.length && (lines[i] ?? '').startsWith('|'); i++) {
    rows.push(
      (lines[i] ?? '')
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((cell) => cell.trim()),
    );
  }
  return rows;
};

describe('README › CI/CD', () => {
  it('names every job of ci.yml in the stage list and in the diagram', () => {
    expect(jobNames.length).toBeGreaterThan(0);
    expect(mermaid.length).toBeGreaterThan(0);
    for (const name of jobNames) {
      expect(section, `stage list: ${name}`).toContain(`**${name}**`);
      expect(mermaid, `diagram: ${name}`).toContain(name);
    }
  });

  it('documents exactly the secrets and variables ci.yml reads', () => {
    const used = new Set(
      [...rawWorkflow.matchAll(/\b(?:secrets|vars)\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1] ?? ''),
    );
    used.delete('GITHUB_TOKEN');
    const documented = new Set(
      tableAfterHeader('| Name | Kind |')
        .filter((cells) => cells[1] === 'secret' || cells[1] === 'variable')
        .map((cells) => (cells[0] ?? '').replace(/`/g, '')),
    );
    expect([...documented].sort()).toEqual([...used].sort());
  });

  it('says why GitHub Actions and what each stage automates and why', () => {
    expect(section).toContain('### Why GitHub Actions');
    for (const name of jobNames) {
      const line = section.split('\n').find((l) => l.startsWith(`- **${name}**`));
      expect(line, `stage line of ${name}`).toBeDefined();
      expect(line).toMatch(/\b(why|because)\b/i);
    }
  });

  it('lists the artifacts with the retention ci.yml sets', () => {
    const days = Object.values(workflow.jobs)
      .flatMap((job) => job.steps)
      .map((step) => step.with?.['retention-days'])
      .find((value) => value !== undefined);
    const rows = tableAfterHeader('| Artifact').map((cells) => cells.join(' | '));
    expect(rows.length).toBeGreaterThan(0);
    const row = (needle: string): string => rows.find((r) => r.includes(needle)) ?? '';
    expect(row('coverage-report')).toContain(`${String(days)} days`);
    for (const needle of [
      'revamp-api',
      'revamp-workers',
      'revamp-dashboard',
      '.release/current',
      '.release/previous',
    ]) {
      expect(row(needle), needle).not.toBe('');
    }
    expect(row('build-output')).toContain('`Build`');
    expect(row('build-output')).toContain(`${String(days)} days`);
    expect(row('build-output')).toContain('REV-274');
    expect(row('build-output')).not.toContain('Not done');
  });

  it('names the parallel jobs and says Gates only collects their results (REV-274)', () => {
    for (const name of ['Audit, format, lint, typecheck', 'Test', 'Build', 'Gates']) {
      expect(section, name).toContain(`- **${name}**`);
    }
    const gates = section.split('\n').find((l) => l.startsWith('- **Gates**')) ?? '';
    expect(gates).toContain('collects the results');
    expect(gates).toContain('if: always()');
    expect(gates).toContain('skipped');
  });

  it('has an environments table and links the dev/test/prod comparison', () => {
    const rows = tableAfterHeader('| Environment');
    expect(rows.map((cells) => cells[0])).toEqual(
      expect.arrayContaining(['dev', 'test', 'production']),
    );
    expect(section).toContain('(#environments-dev-test-prod)');
  });

  it('has a criterion row for every rubric item', () => {
    const rows = parseTraceabilityTable(section);
    for (const item of RUBRIC_ITEMS) {
      expect(
        rows.some((row) => row.criterion.includes(item)),
        `no row for "${item}"`,
      ).toBe(true);
    }
  });

  it('points every row at files that exist', () => {
    const rows = parseTraceabilityTable(section);
    expect(missingPaths(rows, rootDir)).toEqual([]);
    const without = rows.filter(
      (row) => pathsIn(row.where).length === 0 && !row.status.startsWith('Not done'),
    );
    expect(without.map((row) => row.criterion)).toEqual([]);
  });

  it('marks the rows of open CI/CD tickets as not done', () => {
    const rows = parseTraceabilityTable(section).filter((row) =>
      /REV-27[2-6]/.test(`${row.status} ${row.where} ${row.verify}`),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.status, row.criterion).toMatch(/^(Not done|Partly)/);
  });

  it('links one successful and one failed run', () => {
    expect(section).toMatch(
      /successful run.*https:\/\/github\.com\/yurykurouski\/revamp-dev\/actions\/runs\/\d+/i,
    );
    expect(section).toMatch(
      /failed run.*https:\/\/github\.com\/yurykurouski\/revamp-dev\/actions\/runs\/\d+/i,
    );
  });

  it('names the maximum-level directions it claims', () => {
    const line = section.split('\n').find((l) => l.startsWith('Directions claimed:')) ?? '';
    expect(line).toContain('Direction 2');
    expect(line).toContain('Direction 4');
  });

  it('describes the ruleset on main as it is', () => {
    expect(section).not.toContain('block merge only once');
    expect(section).not.toContain('Branch protection on `main`');
    expect(section).toContain('.github/rulesets/main.json');
    expect(section).toContain('required checks');
    expect(section).toContain('`Gates`');
    expect(section).toContain('`Stack test`');
  });
});

describe('traceability › pathsIn', () => {
  it('returns paths and strips a line suffix', () => {
    expect(pathsIn('`apps/api/Dockerfile`, `deploy/deploy.sh:201`')).toEqual([
      'apps/api/Dockerfile',
      'deploy/deploy.sh',
    ]);
  });
  it('skips commands', () => {
    expect(pathsIn('`npm run lint`')).toEqual([]);
  });
  it('skips registry names', () => {
    expect(pathsIn('`ghcr.io/yurykurouski/revamp-api`')).toEqual([]);
  });
  it('keeps well-known root files', () => {
    expect(pathsIn('`package.json`, `.dockerignore`')).toEqual(['package.json', '.dockerignore']);
  });
});
