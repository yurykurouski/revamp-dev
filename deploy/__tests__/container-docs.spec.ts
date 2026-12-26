import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { missingPaths, parseTraceabilityTable, pathsIn } from './traceability';
import { IMAGE_SIZE_BUDGETS_MB } from '../../scripts/lib/docker-size.mjs';

/** REV-219: the Containers section of the README stays in step with the environment templates and the compose files */
describe('README › Containers', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf-8');
  const start = readme.indexOf('\n## Containers\n');
  const end = readme.indexOf('\n## CI/CD\n');
  const section = readme.slice(start, end);

  const keysOf = (file: string): string[] =>
    [
      ...fs.readFileSync(path.join(rootDir, file), 'utf-8').matchAll(/^[#\s]*([A-Z][A-Z0-9_]+)=/gm),
    ].map((m) => m[1] ?? '');

  it('names the Chainguard MinIO image and a troubleshooting row for a failed pull (REV-244)', () => {
    const row =
      section.split('\n').find((line) => line.includes('`minio-volume`') && line.startsWith('|')) ??
      '';
    expect(row).toContain('cgr.dev/chainguard/minio');
    expect(row).not.toMatch(/official/i);
    const readmeRows = readme
      .split('\n')
      .filter((line) => line.startsWith('|') && line.includes('unauthorized'));
    expect(readmeRows.length).toBeGreaterThan(0);
  });

  it('documents the image CVE scan: command, fail rule, ignore file and the CI step (REV-267)', () => {
    const scan = section.slice(section.indexOf('#### Security: image scanning (REV-267)'));
    expect(scan.length).toBeGreaterThan(100);
    expect(scan).toContain('image scanning');
    expect(scan).toContain('npm run docker:scan');
    expect(scan).toContain('security/image-scan-ignore.yml');
    expect(scan).toContain('aquasec/trivy:0.77.0');
    expect(scan).toMatch(/HIGH or CRITICAL/);
    expect(scan).toContain('a fixed version exists');
    expect(scan).toContain('expires');
    expect(scan).toContain('Scan images for known CVEs');
    expect(scan).toContain('0 5 * * 1');
    const scripts = readme.slice(readme.indexOf('\n| `npm run docker:scan` |'));
    expect(scripts.startsWith('\n| `npm run docker:scan` |')).toBe(true);
    const ci = readme.slice(readme.indexOf('\n## CI/CD\n'), readme.indexOf('\n## Production\n'));
    expect(ci).toContain('Scan images for known CVEs');
    expect(ci).toContain('every Monday');
  });

  it('pins the Trivy image in the README pin table with the tag the script uses (REV-267)', () => {
    const lib = fs.readFileSync(path.join(rootDir, 'scripts/lib/docker-scan.mjs'), 'utf-8');
    const tag = /TRIVY_IMAGE = 'aquasec\/trivy:([\d.]+)'/.exec(lib)?.[1];
    expect(tag).toBeDefined();
    expect(readme).toMatch(
      new RegExp(`\\| \`aquasec/trivy\` .*\\| \`${tag}\` \\| \`sha256:[0-9a-f]{64}\``),
    );
  });

  it('has the section before CI/CD', () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
  });

  it.each(['.env.example', '.env.production.example'])(
    'documents every variable of %s in the environment table',
    (file) => {
      const keys = [...new Set(keysOf(file))];
      expect(keys.length).toBeGreaterThan(10);
      const missing = keys.filter((key) => !section.includes(`\`${key}\``));
      expect(missing, `variables missing from the README table: ${missing.join(', ')}`).toEqual([]);
    },
  );

  // REV-304: the stack requires nothing any more; every variable it reads is optional, with a default
  it('documents every variable the full stack reads from .env', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf-8');
    const required = [...compose.matchAll(/\$\{([A-Z0-9_]+)(?::\?|:-)/g)].map((m) => m[1] ?? '');
    expect(required).toContain('STACK_API_PORT');
    const missing = [...new Set(required)].filter((key) => !section.includes(`\`${key}\``));
    expect(missing).toEqual([]);
  });

  it('describes every service of the full stack with its published ports', () => {
    const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf-8');
    for (const service of ['api', 'workers', 'dashboard', 'mongo', 'redis', 'minio']) {
      expect(compose).toContain(`\n  ${service}:\n`);
      expect(section, `${service} row`).toContain(`| \`${service}\` |`);
    }
  });

  it('has the diagram, the image table, the resource requirements and the caching strategy', () => {
    expect(section).toContain('```mermaid');
    for (const heading of [
      '### Architecture',
      '### Images',
      '### Resource requirements',
      '### Layer caching and clean-up',
      '### Environment variables',
    ]) {
      expect(section).toContain(heading);
    }
  });

  it('documents the shared base image, its flavors, the variables and the measured build times (REV-266)', () => {
    expect(section).not.toContain('There is no shared custom base image');
    for (const text of [
      'revamp-node-base',
      'docker/base/Dockerfile',
      'npm run docker:base',
      'npm run docker:build',
      'npm run docker:prune',
    ]) {
      expect(section, text).toContain(text);
    }
    for (const name of ['REVAMP_BASE_HASH', 'REVAMP_BASE_ALPINE', 'REVAMP_BASE_BOOKWORM']) {
      expect(section, name).toContain(`\`${name}\``);
    }
    expect(section).toMatch(/\| cold,/);
    expect(section).toMatch(/\| warm,/);
  });

  it('documents the image size budgets, the check and the criterion as done (REV-305)', () => {
    const from = section.indexOf('#### Image size budgets (REV-305)');
    expect(from).toBeGreaterThan(-1);
    const budgets = section.slice(from, section.indexOf('\n### ', from));
    for (const [repository, budget] of Object.entries(IMAGE_SIZE_BUDGETS_MB)) {
      expect(budgets, repository).toContain(`| \`${repository}\` | ${budget} MB |`);
    }
    expect(budgets).toContain('npm run docker:size');
    expect(budgets).toContain('IMAGE_SIZE_BUDGETS_MB');
    const row = section.split('\n').find((line) => line.startsWith('| Image size limits |')) ?? '';
    expect(row.split('|')[2]?.trim()).toBe('Done');
  });

  it('quotes the outdated 22 Nov image sizes only as old figures (REV-266)', () => {
    for (const figure of ['958 MB', '192 MB', '57.6 MB']) {
      // the Metrics table (REV-265) holds the old figure as its measured "Size before" column
      for (const line of readme
        .split('\n')
        .filter((l) => l.includes(figure) && !l.startsWith('| revamp-'))) {
        expect(line, `${figure} must only appear as an old figure`).toContain(
          'the figures of 22 Nov were',
        );
      }
    }
    const images = readme.split('\n').find((l) => l.startsWith('**Images (REV-217)')) ?? '';
    // REV-265: the figures of the Images paragraph are the "Size after" column of the measured Metrics table
    const metrics = section.slice(
      section.indexOf('#### Metrics (REV-265)'),
      section.indexOf('#### Runtime restrictions and shutdown'),
    );
    for (const image of ['revamp-api', 'revamp-workers', 'revamp-dashboard']) {
      const after =
        (metrics.split('\n').find((l) => l.startsWith(`| ${image} |`)) ?? '')
          .split('|')[3]
          ?.trim() ?? '';
      expect(after, `size after of ${image}`).toMatch(/^\d+(\.\d+)? (MB|GB)$/);
      expect(images, `${image}: ${after}`).toContain(after);
    }
  });

  it('does not claim the base follows a new Node patch release outside the --pull paths (REV-266)', () => {
    expect(section).not.toContain('a cached base never keeps an outdated Node');
    expect(section).toContain('`stack:up`');
    expect(section).toMatch(/docker:base`[^.]*--pull/);
  });

  it('compares the dev, test and prod environments and names the test stack and the shared file (REV-268)', () => {
    expect(section).not.toContain('There is no separate test file');
    for (const text of [
      'docker-compose.test.yml',
      'npm run stack:test',
      'docker/compose/data-services.yml',
      '### Environments: dev, test, prod',
    ]) {
      expect(section, text).toContain(text);
    }
    const header =
      section
        .split('\n')
        .find(
          (line) =>
            line.startsWith('|') &&
            /\bdev\b/.test(line) &&
            /\btest\b/.test(line) &&
            /\bprod\b/.test(line),
        ) ?? '';
    expect(header, 'a table whose header row names dev, test and prod').not.toBe('');
    for (const row of [
      'Compose files',
      'Project',
      'Start',
      'Published ports',
      'Volumes',
      'Secrets',
      'LLM keys',
      'Images',
    ]) {
      expect(section, row).toContain(`| ${row}`);
    }
  });

  it('documents the test stack job in CI/CD and the script in the scripts table (REV-268)', () => {
    expect(readme.slice(end)).toContain('**Stack test**');
    expect(readme).toMatch(/\| `npm run stack:test` \|/);
  });

  it('has the clean-up script it documents', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['docker:prune']).toBe('node scripts/docker-images.mjs prune');
    expect(pkg.scripts['docker:base']).toBe('node scripts/docker-images.mjs base');
    expect(pkg.scripts['docker:build']).toBe('node scripts/docker-images.mjs build');
    expect(section).toContain('npm run docker:prune');
  });
});

/** REV-270: the README says what every container runs as, what it keeps, how it stops, and which versions are pinned */
describe('README › Hardening, shutdown and image versions (REV-270)', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf-8');

  it('has the restrictions table, the shutdown deadline and the bump procedure', () => {
    for (const text of [
      'Runs as / why',
      'WORKERS_SHUTDOWN_TIMEOUT_MS',
      'Image versions and bumping',
      'no-new-privileges',
      'Stop grace period',
    ]) {
      expect(readme, text).toContain(text);
    }
  });

  it('names every third-party image of the compose files and Dockerfiles with its pinned tag and a digest', () => {
    const files = [
      'docker-compose.yml',
      'docker-compose.prod.yml',
      'docker/compose/data-services.yml',
      'apps/dashboard/Dockerfile',
      'apps/api/Dockerfile',
      'apps/workers/Dockerfile',
      'docker/base/Dockerfile',
      'docker/loki/Dockerfile',
    ];
    const refs = new Set<string>();
    for (const file of files) {
      const text = fs.readFileSync(path.join(rootDir, file), 'utf-8');
      for (const match of text.matchAll(/^\s*image:\s*(\S+)/gm)) refs.add(match[1] ?? '');
      for (const match of text.matchAll(/^FROM\s+(\S+)(?:\s+AS\s+\S+)?/gim))
        refs.add(match[1] ?? '');
      for (const match of text.matchAll(/NODE_IMAGE[:=]\s*(\S+)/g)) refs.add(match[1] ?? '');
    }
    const third = [...refs].filter(
      (ref) =>
        /^[\w./-]+[:@]/.test(ref) &&
        !/^(revamp-|ghcr\.io\/yurykurouski|\$\{)/.test(ref) &&
        ref !== 'base' &&
        !ref.includes('${'),
    );
    expect(third.length).toBeGreaterThan(5);
    for (const ref of third) {
      const [name, tag] = ref.includes('@')
        ? [ref.split('@')[0] ?? '', ref.split('@')[1] ?? '']
        : (ref.split(':') as [string, string]);
      expect(readme, ref).toContain(ref.includes('@') ? tag : `\`${tag}\``);
      expect(readme, `${name} row`).toContain(name.replace(/^library\//, ''));
    }
    expect(readme).toMatch(/\| `mongo` \| `7\.0` \| `7\.0\.50` \| `sha256:[0-9a-f]{64}`/);
  });
});

/** REV-269: the README documents the monitoring profile */
describe('README › Monitoring profile (REV-269)', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf-8');

  it('has a container-table row for every new service and names the Grafana variables', () => {
    for (const service of ['docker-socket-proxy', 'cadvisor', 'loki', 'alloy', 'grafana']) {
      expect(readme, `${service} row`).toContain(`| \`${service}\` (\`monitoring\``);
      expect(readme, `${service} restrictions row`).toMatch(new RegExp(`\\| \`${service}\` \\| `));
    }
    for (const name of ['STACK_GRAFANA_PORT', 'STACK_GRAFANA_ADMIN_PASSWORD'])
      expect(readme).toContain(`\`${name}\``);
  });

  it('shows the three LogQL examples, a PromQL query and why production stays without the profile', () => {
    for (const query of [
      '{service="api"}',
      '{service="api", level="error"}',
      '{component="audit"}',
      'container_memory_working_set_bytes',
      'Production does not run this profile',
    ]) {
      expect(readme, query).toContain(query);
    }
  });

  it('warns against mounting docker.sock anywhere but the proxy, in the README and the root AGENTS.md', () => {
    expect(readme).toContain('Only `docker-socket-proxy` mounts `/var/run/docker.sock`');
    expect(fs.readFileSync(path.join(rootDir, 'AGENTS.md'), 'utf-8')).toContain(
      'never mount `/var/run/docker.sock` in any other service',
    );
  });
});

/** REV-265: every container has its environment and healthcheck in the README, and the metrics are dated and reproducible */
describe('README › Container details and metrics (REV-265)', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const read = (file: string) => fs.readFileSync(path.join(rootDir, file), 'utf-8');
  const readme = read('README.md');
  const start = readme.indexOf('\n## Containers\n');
  const section = readme.slice(start, readme.indexOf('\n## CI/CD\n'));
  const BUILD_ONLY = ['base-alpine', 'base-bookworm'];

  /** The service names of a compose file (the two-space keys under `services:`) and the text of each block */
  const blocks = (file: string): Record<string, string> => {
    const text = read(file);
    const body = text.slice(text.indexOf('\nservices:\n') + 1).split(/\n(?=[a-z])/)[0] ?? '';
    const found: Record<string, string> = {};
    const parts = body.split(/^(?=  [a-z][a-z0-9-]*:\s*$)/m);
    for (const part of parts) {
      const name = /^  ([a-z][a-z0-9-]*):\s*$/m.exec(part.split('\n')[0] ?? '')?.[1];
      if (name) found[name] = part;
    }
    return found;
  };

  /** The `interval` and `start_period` in effect: the compose healthcheck, else the Dockerfile's HEALTHCHECK. None: no healthcheck. */
  const healthOf = (
    service: string,
    block: string,
  ): { interval?: string; startPeriod?: string } | null => {
    const lines = block.split('\n');
    const at = lines.findIndex((line) => /^\s+healthcheck:\s*$/.test(line));
    let interval: string | undefined;
    let startPeriod: string | undefined;
    let any = false;
    if (at >= 0) {
      any = true;
      const indent = /^\s*/.exec(lines[at] ?? '')?.[0].length ?? 0;
      for (const line of lines.slice(at + 1)) {
        if (line.trim() && (/^\s*/.exec(line)?.[0].length ?? 0) <= indent) break;
        interval ??= /^\s*interval:\s*(\S+)/.exec(line)?.[1];
        startPeriod ??= /^\s*start_period:\s*(\S+)/.exec(line)?.[1];
      }
    }
    const dockerfile = `apps/${service}/Dockerfile`;
    if (fs.existsSync(path.join(rootDir, dockerfile))) {
      const instruction = /^HEALTHCHECK\s+((?:.*\\\n)*.*)$/m.exec(read(dockerfile))?.[1] ?? '';
      if (instruction) {
        any = true;
        interval ??= /--interval=(\S+)/.exec(instruction)?.[1];
        startPeriod ??= /--start-period=(\S+)/.exec(instruction)?.[1];
      }
    }
    // A service that extends the shared data services has its test there
    if (!any && /extends:/.test(block) && /service:\s*(redis|minio|mongo)\b/.test(block)) {
      const shared =
        blocks('docker/compose/data-services.yml')[/service:\s*([a-z-]+)/.exec(block)?.[1] ?? ''] ??
        '';
      if (/^\s+healthcheck:/m.test(shared)) any = true;
    }
    return any ? { interval, startPeriod } : null;
  };

  const table = (() => {
    const lines = section.split('\n');
    const headerAt = lines.findIndex(
      (line) =>
        line.startsWith('|') &&
        line.includes('| Key environment |') &&
        line.includes('| Healthcheck'),
    );
    const header = (lines[headerAt] ?? '').split('|').map((cell) => cell.trim());
    const rows: string[][] = [];
    for (const line of lines.slice(headerAt + 2)) {
      if (!line.startsWith('|')) break;
      rows.push(line.split('|').map((cell) => cell.trim()));
    }
    return { header, rows, found: headerAt >= 0 };
  })();
  const cell = (service: string, column: string): string | undefined => {
    const index = table.header.findIndex((name) => name.startsWith(column));
    return table.rows.find((row) => row[1]?.includes(`\`${service}\``))?.[index];
  };

  it('has a container table with a "Key environment" and a "Healthcheck" column', () => {
    expect(table.found).toBe(true);
    expect(table.header.some((name) => name.startsWith('Healthcheck'))).toBe(true);
  });

  it('keeps the two build-only base services build-only, so the exception stays true', () => {
    const full = blocks('docker-compose.yml');
    for (const name of BUILD_ONLY) expect(full[name], name).toMatch(/^\s+scale:\s*0\s*$/m);
  });

  for (const file of ['docker-compose.yml', 'docker-compose.prod.yml']) {
    describe(file, () => {
      const services = Object.entries(blocks(file)).filter(([name]) => !BUILD_ONLY.includes(name));

      it('finds the services of the compose file', () => {
        expect(services.length).toBeGreaterThan(8);
      });

      it.each(services)(
        '%s has a row with environment and healthcheck cells that match the compose file',
        (name, block) => {
          const healthcheck = cell(name, 'Healthcheck');
          expect(healthcheck, `a README row for \`${name}\``).toBeTruthy();
          expect(cell(name, 'Key environment'), `${name}: key environment`).toBeTruthy();
          const health = healthOf(name, block);
          if (!health) {
            expect(healthcheck, `${name} has no healthcheck`).toContain('one-shot');
            return;
          }
          if (health.interval) expect(healthcheck, `${name}: interval`).toContain(health.interval);
          if (health.startPeriod)
            expect(healthcheck, `${name}: start period`).toContain(health.startPeriod);
        },
      );
    });
  }

  it('names the secret files and the MongoDB URI file in the api and workers rows', () => {
    for (const service of ['api', 'workers']) {
      expect(cell(service, 'Key environment'), service).toContain('JWT_SECRET_FILE');
      expect(cell(service, 'Key environment'), service).toContain('MONGODB_URI_FILE');
    }
  });

  describe('metrics', () => {
    const metrics = section.slice(
      section.indexOf('#### Metrics (REV-265)'),
      section.indexOf('#### Runtime restrictions and shutdown'),
    );

    it('has a dated, reproducible metrics subsection', () => {
      expect(section.indexOf('#### Metrics (REV-265)')).toBeGreaterThan(-1);
      expect(metrics).toContain('npm run stack:metrics');
      expect(metrics).toMatch(/Measured \d{1,2} \w{3} 2026/);
      expect(metrics).toContain('Cold start from empty volumes');
      expect(metrics).toContain('**Total**');
      expect(metrics).toContain('Audit:');
    });

    it.each(['revamp-api', 'revamp-workers', 'revamp-dashboard'])(
      'has measured figures for %s',
      (image) => {
        const row = metrics.split('\n').find((line) => line.startsWith(`| ${image} |`)) ?? '';
        expect(row, `a metrics row for ${image}`).not.toBe('');
        expect(row.match(/\d+(\.\d+)? (s|MB|GB)/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
      },
    );

    it('does not say the figures were not measured', () => {
      expect(readme).not.toContain('has not been measured');
    });
  });

  it('adds the script to package.json and to the Scripts table', () => {
    expect(JSON.parse(read('package.json')).scripts['stack:metrics']).toBe(
      'node scripts/stack-metrics.mjs',
    );
    expect(readme).toContain('| `npm run stack:metrics` |');
  });
});

/** REV-264: every line of the Containerization rubric, in the order of the table */
export const CONTAINER_RUBRIC_ITEMS = [
  // Minimum: images
  'Dockerfile per service',
  'Layer order',
  '.dockerignore',
  'ENV variables for all settings',
  'Volumes for persistent data',
  'EXPOSE ports',
  'Image size limits',
  'Package manager cache removed',
  'No unnecessary tools',
  'Multi-stage build',
  'No sensitive data in images',
  'Non-root USER',
  'Versioned images',
  // Minimum: compose
  'docker-compose.yml for local deployment',
  'All services start with one command',
  'depends_on',
  'Isolated networks',
  'Volumes for the database and uploads',
  'Environment through .env',
  '.env.example',
  // Minimum: documentation
  'README with launch instructions',
  'Description of each image',
  'List of ENV variables',
  'Container architecture diagram',
  'Resource requirements',
  // Maximum: advanced optimization
  'Custom base image',
  'Conditional caching',
  'Build pipeline with image clean-up',
  'Distroless or Alpine',
  'Layer caching strategy documented',
  // Maximum: production-ready features
  'Healthcheck for each container',
  'Resource limits',
  'Graceful shutdown',
  'Restart policies',
  'JSON logging',
  // Maximum: extended configuration
  'Compose files per environment',
  'Override files',
  'Secrets management',
  'Network policies',
  // Maximum: monitoring and debugging
  'Prometheus metrics',
  'Centralized logging',
  'Debug mode',
  'Container performance metrics',
  // Restrictions: security
  'No secrets in Dockerfile, images or commits',
  'No --privileged',
  'No default passwords',
  'No private images in public registries',
  // Restrictions: architecture
  'No root without justification',
  'No latest in production',
  'No hardcoded paths, URLs or configuration',
  'No stateful containers without volumes',
  'No fat container',
  // Restrictions: optimization
  'No node_modules, venv or .git in the image',
  'Layer order respected',
  'No packages installed at runtime',
  'Package manager cache cleared',
  'No images with known CVEs',
  // Restrictions: implementation
  '.dockerignore present',
  'Exit codes and OS signals handled',
  'Logs to stdout/stderr',
  'No unfiltered COPY . .',
  'One process per container',
  // Presentation
  'Compose file with comments',
  'Build pipeline and service diagram',
  'Image descriptions',
  'Container descriptions',
  'Metrics: build time',
  'Metrics: sizes before and after',
  'Metrics: cold start',
  'Metrics: runtime usage',
];

describe('README › Criterion traceability (REV-264)', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf-8');
  // only the Containers section, so the CI/CD table (same header) is never parsed
  const section = readme.slice(readme.indexOf('\n## Containers\n'), readme.indexOf('\n## CI/CD\n'));
  // an absent table fails each test below instead of the whole file
  const rows = (() => {
    try {
      return parseTraceabilityTable(section);
    } catch {
      return [];
    }
  })();

  it('has a row for every line of the containerization rubric', () => {
    expect(rows.length, 'no traceability table in the Containers section').toBeGreaterThan(0);
    expect(rows[0]?.criterion).toBe('Dockerfile per service');
    for (const item of CONTAINER_RUBRIC_ITEMS) {
      expect(
        rows.filter((row) => row.criterion === item),
        item,
      ).toHaveLength(1);
    }
    expect(rows.map((row) => row.criterion)).toEqual(CONTAINER_RUBRIC_ITEMS);
  });

  it('points every row at files that exist', () => {
    expect(missingPaths(rows, rootDir)).toEqual([]);
    for (const row of rows) {
      if (row.status.startsWith('Not done')) continue;
      expect(pathsIn(row.where).length, `${row.criterion} names no file`).toBeGreaterThan(0);
    }
  });

  it('gives a command, a file or a link to verify every row', () => {
    for (const row of rows) {
      expect(row.verify, row.criterion).toMatch(/`[^`]+`|\]\(#|https:\/\//);
    }
  });

  it('uses only the statuses Done, Partly and Not done', () => {
    for (const row of rows) {
      expect(row.status, row.criterion).toMatch(/^(Done|Partly: .{10,}|Not done.*)$/);
    }
  });

  it('never claims Done next to words that say otherwise', () => {
    for (const row of rows.filter((r) => r.status === 'Done')) {
      expect(`${row.where} ${row.verify}`, row.criterion).not.toMatch(/not done|missing|TODO/i);
    }
  });

  it('points the CVE row at the image scanning section (REV-267)', () => {
    const row = rows.find((r) => r.criterion === 'No images with known CVEs');
    expect(row?.where).toContain('#security-image-scanning-rev-267');
  });

  it('declares the metrics port of the workers image', () => {
    expect(fs.readFileSync(path.join(rootDir, 'apps/workers/Dockerfile'), 'utf-8')).toContain(
      'EXPOSE 9101',
    );
  });
});

/** REV-304: the README starts with the Docker-only command and describes the secrets volume */
describe('README › Docker-only start (REV-304)', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf-8');
  const quickStart = readme.slice(
    readme.indexOf('\n## Quick start\n'),
    readme.indexOf('\n## Repository layout\n'),
  );
  const section = readme.slice(readme.indexOf('\n## Containers\n'), readme.indexOf('\n## CI/CD\n'));

  it('opens Quick start with the Docker-only command', () => {
    const run = quickStart.indexOf('docker compose up -d --build --wait');
    expect(run).toBeGreaterThan(-1);
    expect(run).toBeLessThan(quickStart.indexOf('npm run setup'));
  });

  it('no longer says the stack needs a Node helper', () => {
    expect(readme).not.toContain('no Node toolchain on the host beyond the script itself');
  });

  it('names the default compose file and command in the two criteria rows', () => {
    for (const item of [
      'docker-compose.yml for local deployment',
      'All services start with one command',
    ]) {
      const row = parseTraceabilityTable(section).find((r) => r.criterion === item);
      expect(`${row?.where} ${row?.verify}`, item).toContain('docker-compose.yml');
      expect(row?.verify, item).toContain('docker compose up');
    }
  });

  const read = (file: string) => fs.readFileSync(path.join(rootDir, file), 'utf-8');
  /** One line of text, without the comment markers, so a fact can wrap anywhere */
  const flat = (text: string) => text.replace(/\n\s*#?\s*/g, ' ');
  const lineWith = (text: string, start: string) =>
    text.split('\n').find((line) => line.startsWith(start)) ?? '';

  it('says the test stack keeps the secrets volume on disk, not in tmpfs', () => {
    expect(flat(read('docker-compose.test.yml'))).toContain(
      'the data volumes are tmpfs; the secrets volume is an ordinary volume',
    );
    for (const start of ['| Volumes |', '| test |']) {
      expect(lineWith(readme, start), start).toContain('`stack_secrets`');
    }
  });

  it('gives the real reason for FOWNER', () => {
    const why = 'clear an incomplete volume';
    expect(flat(read('docker-compose.yml'))).toMatch(new RegExp(`FOWNER \\(to ${why}`));
    expect(lineWith(readme, '| `secrets-init` (one-shot) |')).toMatch(
      /`FOWNER` \([^)]*incomplete volume/,
    );
    expect(readme).not.toContain('set the mode of files already handed over');
  });

  it('says how to read the credentials for a GUI client', () => {
    const debug = lineWith(readme, '* **Debug mode.**');
    for (const command of [
      'docker compose exec api cat /run/stack-secrets/app/mongodb_uri',
      'docker compose exec minio cat /run/stack-secrets/minio/root_user',
      'docker compose exec minio cat /run/stack-secrets/minio/root_password',
    ]) {
      expect(debug).toContain(command);
    }
  });

  it('says the Grafana password file is that of a fresh grafana_data only', () => {
    expect(lineWith(readme, '* **Open Grafana:**')).toContain('fresh `grafana_data`');
  });

  it('says a complete secrets volume is never extended', () => {
    expect(read('AGENTS.md')).toContain('a complete volume is never extended');
  });

  it('says when the seed of stack:up is used', () => {
    expect(read('scripts/stack-up.mjs')).toContain("(used only on a stack's first start)");
  });

  it('describes secrets-init, the secrets volume and an older stack', () => {
    expect(section).toContain('| `secrets-init` |');
    for (const text of ['stack_secrets', 'run `npm run stack:up` once', 'down -v']) {
      expect(section, text).toContain(text);
    }
  });
});

/** REV-306: the README table of stop grace periods is checked against the compose files, so the two cannot drift */
describe('README › Stop grace periods (REV-306)', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf-8');
  const section = readme.slice(
    readme.indexOf('\n#### Runtime restrictions and shutdown (REV-270)\n'),
    readme.indexOf('\n#### Image versions and bumping (REV-270)\n'),
  );
  type Service = {
    restart?: string;
    stop_grace_period?: string;
    extends?: { service: string };
  };
  const servicesOf = (file: string): Record<string, Service> =>
    (
      parseYaml(fs.readFileSync(path.join(rootDir, file), 'utf-8'), { merge: true }) as {
        services: Record<string, Service>;
      }
    ).services;

  /** `<service> <grace period>` of every service Docker restarts; a data service takes its value from the shared file */
  const inCompose = (): string[] => {
    const shared = servicesOf('docker/compose/data-services.yml');
    const rows = ['docker-compose.yml', 'docker-compose.prod.yml'].flatMap((file) =>
      Object.entries(servicesOf(file))
        .filter(([, service]) => ['unless-stopped', 'always'].includes(service.restart ?? ''))
        .map(([name, service]) => {
          const base = service.extends ? shared[service.extends.service] : undefined;
          return `${name} ${service.stop_grace_period ?? base?.stop_grace_period}`;
        }),
    );
    return [...new Set(rows)].sort();
  };

  const table = (): string[][] => {
    const lines = section.split('\n');
    const header = lines.findIndex(
      (line) => line.startsWith('| Service |') && line.includes('`stop_grace_period`'),
    );
    if (header < 0) return [];
    const rows: string[][] = [];
    for (const line of lines.slice(header + 2)) {
      if (!line.startsWith('|')) break;
      rows.push(
        line
          .split('|')
          .slice(1, -1)
          .map((cell) => cell.trim()),
      );
    }
    return rows;
  };

  it('has one row per long-running service, each with the value of the compose files', () => {
    const rows = table().map(
      (cells) => `${cells[0]?.replaceAll('`', '')} ${cells[1]?.replaceAll('`', '')}`,
    );
    expect(rows.sort()).toEqual(inCompose());
  });

  it('says what each service does on its stop signal and how long the stop took', () => {
    expect(table().length).toBeGreaterThan(10);
    for (const [name, , onStop, measured] of table()) {
      expect(onStop, `${name}: on stop`).toBeTruthy();
      expect(measured, `${name}: measured stop`).toMatch(/\d s, exit \d+/);
    }
  });
});
