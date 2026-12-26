import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
// @ts-expect-error plain .mjs helper without type declarations
import { BASE_ENV, BASE_VARIANTS } from '../../scripts/lib/docker-images.mjs';
import {
  checkApiKeys,
  checkJwtSecret,
  checkMongoDB,
  checkProductionSettings,
  checkRedis,
  checkS3Storage,
} from '../../scripts/verify-production-env.js';

const ROOT_DIR = path.resolve(__dirname, '../..');
const SHARED_FILE = 'docker/compose/data-services.yml';
type ComposeService = Record<string, any>;
type ComposeDoc = { services: Record<string, ComposeService> } & Record<string, any>;

/** A parsed compose file; the `!reset` and `!override` tags of an override file read as their plain value */
const loadCompose = (file: string): ComposeDoc =>
  parseYaml(fs.readFileSync(path.join(ROOT_DIR, file), 'utf-8'), {
    merge: true,
    customTags: ['!reset', '!override'].flatMap((tag) => [
      {
        tag,
        collection: 'seq' as const,
        resolve: (node: { toJSON(): unknown }) => ({ [tag]: node.toJSON() }),
      },
      {
        tag,
        collection: 'map' as const,
        resolve: (node: { toJSON(): unknown }) => ({ [tag]: node.toJSON() }),
      },
      { tag, resolve: (value: string) => ({ [tag]: value }) },
    ]),
  }) as ComposeDoc;

/** One service of an environment file with its `extends` resolved the way Compose does: lists join, mappings merge, scalars win */
const resolvedService = (file: string, name: string): ComposeService => {
  const own = loadCompose(file).services[name];
  expect(own, `${file} defines ${name}`).toBeDefined();
  const extension = own?.extends as { file: string; service: string } | undefined;
  if (!extension) return own ?? {};
  expect(extension.file).toBe(SHARED_FILE);
  const base = loadCompose(SHARED_FILE).services[extension.service] ?? {};
  const merged: ComposeService = { ...base };
  for (const [key, value] of Object.entries(own ?? {})) {
    if (key === 'extends') continue;
    const before = base[key];
    if (Array.isArray(before) && Array.isArray(value) && key === 'volumes')
      merged[key] = [...before, ...value];
    // Compose adds the string lists of an extended service together (REV-270: a prod `cap_add` came out as the union)
    else if (
      Array.isArray(before) &&
      Array.isArray(value) &&
      ['cap_add', 'cap_drop', 'security_opt', 'tmpfs'].includes(key)
    )
      merged[key] = [...new Set([...before, ...value])];
    else if (
      before &&
      value &&
      typeof before === 'object' &&
      typeof value === 'object' &&
      !Array.isArray(value)
    )
      merged[key] = { ...before, ...value };
    else merged[key] = value;
  }
  return merged;
};

describe('Production Deployment & Infrastructure Verification (REV-20)', () => {
  const rootDir = ROOT_DIR;

  describe('Multi-Stage Dockerfiles Integrity', () => {
    it('apps/api/Dockerfile should implement multi-stage build, healthcheck, and non-root user', () => {
      const filePath = path.join(rootDir, 'apps/api/Dockerfile');
      expect(fs.existsSync(filePath)).toBe(true);

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toContain('FROM base AS builder');
      expect(content).toContain('FROM base AS prod-deps');
      expect(content).toContain(`FROM ${BASE_VARIANTS.alpine} AS runner`);
      expect(content).toContain('USER node');
      expect(content).toContain('EXPOSE 4000');
      expect(content).toContain('HEALTHCHECK');
      expect(content).toContain('/api/v1/health');
      expect(content).toContain('npm prune --omit=dev');
      expect(content).toContain('rm -rf apps/workers apps/dashboard');
    });

    it('apps/workers/Dockerfile should use a slim Node base with one Chromium, run as non-root and report health (REV-217)', () => {
      const filePath = path.join(rootDir, 'apps/workers/Dockerfile');
      expect(fs.existsSync(filePath)).toBe(true);

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toContain('FROM base AS builder');
      expect(content).toContain('FROM base AS prod-deps');
      expect(content).toContain('npm prune --omit=dev');
      expect(content).toContain('rm -rf apps/api apps/dashboard');
      expect(content).toContain(`FROM ${BASE_VARIANTS.bookworm} AS runner`);
      // The browser is installed once, by the installed Playwright version, and the apt lists are removed
      expect(content).toContain('playwright/cli.js install --with-deps --only-shell chromium');
      expect(content.match(/playwright[^\n]*install/g)).toHaveLength(1);
      expect(content).toContain('rm -rf /var/lib/apt/lists/*');
      expect(content).not.toContain('mcr.microsoft.com/playwright');
      expect(content).toContain('USER node');
      expect(content).toContain('HEALTHCHECK');
      expect(content).toContain('/tmp/revamp-workers-heartbeat');
      expect(content).toContain('apps/workers/dist/index.js');
    });

    it('apps/workers/Dockerfile should drop what headless Chromium does not load (REV-305)', () => {
      const content = fs
        .readFileSync(path.join(rootDir, 'apps/workers/Dockerfile'), 'utf-8')
        // comments out, continuation lines joined, so one instruction is one line
        .replace(/^\s*#.*\n/gm, '')
        .replace(/\\\n/g, ' ')
        .replace(/[ \t]+/g, ' ');
      const runner = content.slice(content.indexOf(' AS runner'));
      const install = runner.split('\n').find((line) => line.includes('install --with-deps')) ?? '';

      // Mesa's software GL and the libraries only it needs, by exact name, after Playwright's install in its layer
      const purge = /dpkg --purge --force-depends ([a-z0-9. -]+?) &&/.exec(install);
      expect(purge?.[1]?.split(' ')).toEqual([
        'libgl1-mesa-dri',
        'libllvm15',
        'libz3-4',
        'libedit2',
        'libelf1',
        'libsensors5',
        'libsensors-config',
        'libdrm-amdgpu1',
        'libdrm-nouveau2',
        'libdrm-radeon1',
        // REV-309: nothing loads these since the removals above
        'libxml2',
        'libicu72',
      ]);
      expect(install.indexOf('dpkg --purge')).toBeGreaterThan(
        install.indexOf('install --with-deps'),
      );
      expect(runner.slice(runner.indexOf('dpkg --purge'))).not.toContain('apt-get');
      expect(install).toContain('rm -rf /ms-playwright/ffmpeg-*');

      // sharp's builds for other C libraries go before the runner copies node_modules: a later layer would save nothing
      const prodDeps = content.slice(
        content.indexOf(' AS prod-deps'),
        content.indexOf(' AS builder'),
      );
      expect(prodDeps).toContain(
        "find node_modules/@img -maxdepth 1 \\( -name '*linuxmusl*' -o -name '*wasm32*' \\) -exec rm -rf {} +",
      );
      expect(prodDeps.indexOf('find node_modules/@img')).toBeGreaterThan(
        prodDeps.indexOf('npm prune --omit=dev'),
      );
    });

    it.each(['apps/api/Dockerfile', 'apps/workers/Dockerfile'])(
      '%s should build and ship the shared @revamp/db models (REV-48)',
      (dockerfile) => {
        const content = fs.readFileSync(path.join(rootDir, dockerfile), 'utf-8');
        expect(content).toMatch(
          /--from=prod-deps \/app\/packages\/db\/dist \.\/packages\/db\/dist/,
        );
        const base = fs.readFileSync(path.join(rootDir, 'docker/base/Dockerfile'), 'utf-8');
        expect(base).toContain('COPY packages ./packages');
        expect(base).toContain('npm run build --workspace=@revamp/db');
      },
    );

    it('the app Dockerfiles install nothing themselves: the base holds the dependencies (REV-266)', () => {
      for (const app of ['api', 'workers', 'dashboard']) {
        expect(
          fs.readFileSync(path.join(rootDir, `apps/${app}/Dockerfile`), 'utf-8'),
          app,
        ).not.toContain('npm ci');
      }
    });

    it('the base Dockerfile copies the manifest of every workspace, so npm ci installs the whole tree (REV-266)', () => {
      const base = fs.readFileSync(path.join(rootDir, 'docker/base/Dockerfile'), 'utf-8');
      for (const group of ['apps', 'packages']) {
        for (const entry of fs.readdirSync(path.join(rootDir, group), { withFileTypes: true })) {
          if (
            !entry.isDirectory() ||
            !fs.existsSync(path.join(rootDir, group, entry.name, 'package.json'))
          )
            continue;
          const dir = `${group}/${entry.name}`;
          expect(base, dir).toContain(`COPY ${dir}/package.json ./${dir}/`);
        }
      }
    });

    it('the base Dockerfile defaults to the alpine Node image of the base variants (REV-266)', () => {
      const base = fs.readFileSync(path.join(rootDir, 'docker/base/Dockerfile'), 'utf-8');
      expect(base).toContain(`ARG NODE_IMAGE=${BASE_VARIANTS.alpine}`);
      expect(base).toContain('FROM ${NODE_IMAGE}');
    });

    it('apps/dashboard/Dockerfile should build Vite SPA and serve through Nginx Alpine', () => {
      const filePath = path.join(rootDir, 'apps/dashboard/Dockerfile');
      expect(fs.existsSync(filePath)).toBe(true);

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toContain('FROM base AS builder');
      expect(content).toContain('FROM nginxinc/nginx-unprivileged:1.30.6-alpine AS runner');
      expect(content).toContain('/etc/nginx/conf.d/default.conf');
      expect(content).toContain('/usr/share/nginx/html');
      expect(content).toContain('USER nginx');
      expect(content).toContain('EXPOSE 8080');
      expect(content).toContain('HEALTHCHECK');
    });

    it('the Node runners ship without npm, and the OS packages are brought up to date at build time (REV-267)', () => {
      const runnerOf = (app: string): string =>
        fs
          .readFileSync(path.join(rootDir, `apps/${app}/Dockerfile`), 'utf-8')
          .split(/^FROM .* AS runner$/m)[1] ?? '';
      for (const app of ['api', 'workers']) {
        const runner = runnerOf(app);
        expect(runner, app).toContain('rm -rf /usr/local/lib/node_modules/npm');
        expect(runner, app).toContain('/usr/local/bin/npm');
        expect(runner, app).toContain('/usr/local/bin/npx');
        // npm is removed while still root, before the user switch
        expect(runner.indexOf('rm -rf /usr/local/lib/node_modules/npm'), app).toBeLessThan(
          runner.indexOf('USER node'),
        );
      }
      expect(runnerOf('workers')).toContain('apt-get upgrade -y');
      // REV-291: the API runner applies Alpine security updates too, as root before the user switch
      const api = runnerOf('api');
      expect(api).toContain('apk upgrade --no-cache');
      expect(api.indexOf('apk upgrade')).toBeLessThan(api.indexOf('USER node'));
      const dashboard = runnerOf('dashboard');
      expect(dashboard).toContain('apk upgrade --no-cache');
      // the upgrade needs root; the image still ends as the unprivileged user
      expect(dashboard.indexOf('USER root')).toBeLessThan(dashboard.indexOf('apk upgrade'));
      expect(dashboard.lastIndexOf('USER nginx')).toBeGreaterThan(dashboard.indexOf('apk upgrade'));
    });

    it('every app image runs as a non-root user and the API image ships no curl (REV-217)', () => {
      for (const app of ['api', 'workers', 'dashboard']) {
        const content = fs.readFileSync(path.join(rootDir, `apps/${app}/Dockerfile`), 'utf-8');
        expect(content, `${app} sets a USER`).toMatch(/^USER (node|nginx)$/m);
      }
      const api = fs.readFileSync(path.join(rootDir, 'apps/api/Dockerfile'), 'utf-8');
      expect(api).not.toContain('curl');
    });

    it('the dashboard listens on the unprivileged port its image exposes and nginx proxies to it (REV-217)', () => {
      expect(fs.readFileSync(path.join(rootDir, 'apps/dashboard/nginx.conf'), 'utf-8')).toContain(
        'listen 8080;',
      );
      expect(
        fs.readFileSync(path.join(rootDir, 'deploy/nginx/templates/revamp.conf.template'), 'utf-8'),
      ).toContain('server dashboard:8080;');
    });
  });

  describe('Nginx Reverse Proxy & Dashboard Server Configuration', () => {
    it('apps/dashboard/nginx.conf should configure SPA fallback routing and security headers', () => {
      const filePath = path.join(rootDir, 'apps/dashboard/nginx.conf');
      expect(fs.existsSync(filePath)).toBe(true);

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toContain('try_files $uri $uri/ /index.html;');
      expect(content).toContain('gzip on;');
      expect(content).toContain('X-Content-Type-Options "nosniff"');
      expect(content).toContain('X-Frame-Options "SAMEORIGIN"');
      expect(content).toContain('Cache-Control "public, max-age=31536000, immutable"');
    });

    it('deploy/nginx/nginx.conf logs the request line with a 43-character token segment replaced (REV-259)', () => {
      const content = fs.readFileSync(path.join(rootDir, 'deploy/nginx/nginx.conf'), 'utf-8');
      expect(content).toMatch(/map \$request_uri \$log_uri \{/);
      expect(content).toContain('[A-Za-z0-9_-]{43}');
      const format = /log_format main ([^;]*);/.exec(content)![1]!;
      expect(format).toContain('$log_uri');
      // The raw request line (and the raw URI) would carry an owner's token on every poll
      expect(format).not.toContain('"$request"');
      expect(format).not.toContain('$request_uri');
    });

    it('deploy/nginx/nginx.conf should configure rate limiting and worker performance', () => {
      const filePath = path.join(rootDir, 'deploy/nginx/nginx.conf');
      expect(fs.existsSync(filePath)).toBe(true);

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toContain('worker_processes auto;');
      expect(content).toContain('worker_connections 1024;');
      expect(content).toContain(
        'limit_req_zone $binary_remote_addr zone=api_limit:10m rate=20r/s;',
      );
      expect(content).toContain('server_tokens off;');
      expect(content).toContain('include /etc/nginx/conf.d/*.conf;');
    });

    it('deploy/nginx/templates/revamp.conf.template should configure SSL, HSTS, zero-cache telemetry, and API proxy', () => {
      const filePath = path.join(rootDir, 'deploy/nginx/templates/revamp.conf.template');
      expect(fs.existsSync(filePath)).toBe(true);

      const content = fs.readFileSync(filePath, 'utf-8');
      // HTTP -> HTTPS redirect
      expect(content).toContain('return 301 https://$host$request_uri;');
      expect(content).toContain('.well-known/acme-challenge/');

      // HTTPS & SSL
      expect(content).toContain('listen 443 ssl;');
      expect(content).toContain('http2 on;');
      expect(content).toContain('Strict-Transport-Security "max-age=31536000; includeSubDomains"');
      expect(
        fs.readFileSync(path.join(rootDir, 'deploy/nginx/snippets/tls.conf'), 'utf-8'),
      ).toContain('ssl_protocols TLSv1.2 TLSv1.3;');

      // Rate limiting & Proxy
      expect(content).toContain('limit_req zone=api_limit burst=30 nodelay;');
      expect(content).toContain('proxy_pass http://api_backend;');

      // Telemetry route with no-cache
      expect(content).toContain('location /api/v1/track/');
      expect(content).toContain(
        'Cache-Control "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0"',
      );
    });
  });

  describe('Cloudflare Pages SPA Deployment', () => {
    it('apps/dashboard/public/_redirects should exist with SPA edge fallback rule', () => {
      const filePath = path.join(rootDir, 'apps/dashboard/public/_redirects');
      expect(fs.existsSync(filePath)).toBe(true);

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content.trim()).toMatch(/\/\*\s+\/index\.html\s+200/);
    });
  });

  describe('Local MongoDB service (docker-compose.dev.yml, REV-198)', () => {
    const compose = parseYaml(
      fs.readFileSync(path.join(rootDir, 'docker-compose.dev.yml'), 'utf-8'),
    );
    // REV-268: the start-up command and the data volumes come from the shared file through `extends`
    const mongo = resolvedService('docker-compose.dev.yml', 'mongo');
    const command = [].concat(mongo.command ?? []).join(' ');

    it('runs mongod as the rs0 replica set with a keyFile, reachable from the host', () => {
      expect(command).toContain('--replSet rs0');
      expect(command).toContain('--keyFile /data/configdb/keyfile');
      expect(command).toContain('--bind_ip_all');
    });

    it('keeps the keyFile in a named volume and mounts the setup scripts read-only', () => {
      expect(mongo.volumes).toEqual(
        expect.arrayContaining([
          'mongo_config:/data/configdb',
          './scripts/mongo:/revamp-scripts:ro',
        ]),
      );
      expect(compose.volumes).toHaveProperty('mongo_config');
    });

    it('creates no users through MONGO_INITDB_* (setup creates them, REV-198)', () => {
      const environment = JSON.stringify(mongo.environment ?? {});
      expect(environment).not.toContain('MONGO_INITDB_ROOT');
    });
  });

  describe('.dockerignore (REV-217)', () => {
    const lines = fs
      .readFileSync(path.join(rootDir, '.dockerignore'), 'utf-8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));

    it.each(['**/node_modules', '**/dist', '.git', '.env', '.env.*', '**/__tests__'])(
      'excludes %s',
      (pattern) => {
        expect(lines).toContain(pattern);
      },
    );

    it('lets the sample environment files through', () => {
      expect(lines).toContain('!.env.example');
    });

    it('lets the privacy notice through for the dashboard image, which bundles it (REV-176)', () => {
      expect(lines).toContain('!docs/legal');
      expect(lines).toContain('!docs/legal/*.md');
      // the exceptions come after the lines that exclude `docs` and `*.md`, because the last matching line wins
      const last = (pattern: string) => lines.lastIndexOf(pattern);
      expect(last('!docs/legal')).toBeGreaterThan(last('docs'));
      expect(last('!docs/legal/*.md')).toBeGreaterThan(last('**/*.md'));
      const dockerfile = fs.readFileSync(path.join(rootDir, 'apps/dashboard/Dockerfile'), 'utf-8');
      expect(dockerfile).toContain('COPY docs/legal ./docs/legal');
    });
  });

  describe('Image versions (REV-217)', () => {
    it.each([
      'docker-compose.dev.yml',
      'docker-compose.prod.yml',
      'docker-compose.yml',
      SHARED_FILE,
    ])('%s uses no `latest` image tag', (file) => {
      const content = fs.readFileSync(path.join(rootDir, file), 'utf-8');
      expect(content).not.toMatch(/image:\s*\S+:latest/);
      // An image without a tag or digest is `latest` too
      const images = [...content.matchAll(/^\s*image:\s*(\S+)/gm)].map((match) => match[1] ?? '');
      for (const image of images) expect(image, image).toMatch(/[:@]/);
    });

    it('versions the images CI pushes to GHCR with the commit deploy.sh deploys (REV-211)', () => {
      const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.prod.yml'), 'utf-8');
      for (const name of ['api', 'workers', 'dashboard']) {
        expect(compose).toContain(
          'image: ${IMAGE_REGISTRY:-ghcr.io/yurykurouski}/' +
            `revamp-${name}:` +
            '${IMAGE_TAG:-local}',
        );
      }
      expect(fs.readFileSync(path.join(rootDir, 'deploy/deploy.sh'), 'utf-8')).toContain(
        'export IMAGE_TAG',
      );
    });
  });

  describe('Pinned third-party images (REV-270)', () => {
    /** A patch tag (1.30.9-alpine, v3.17.0, 7.0.50), or a digest */
    const PINNED = [/:v?\d+\.\d+\.\d+([-.][\w.-]+)?$/, /@sha256:[0-9a-f]{64}$/];
    const isPinned = (ref: string): boolean => PINNED.some((pattern) => pattern.test(ref));
    /** Our own images, and the build stages and build arguments a Dockerfile refers to by name */
    const isOwn = (ref: string): boolean =>
      /^(revamp-|\$\{IMAGE_REGISTRY|ghcr\.io\/yurykurouski\/)/.test(ref) ||
      ref.startsWith('${') ||
      ref === 'base';

    const composeImages = [
      'docker-compose.dev.yml',
      'docker-compose.prod.yml',
      'docker-compose.yml',
      'docker-compose.test.yml',
      SHARED_FILE,
    ].flatMap((file) => {
      const content = fs.readFileSync(path.join(rootDir, file), 'utf-8');
      return [...content.matchAll(/^\s*image:\s*(\S+)/gm)].map((match) => ({
        where: file,
        ref: match[1] ?? '',
      }));
    });
    const dockerfiles = [
      'apps/api/Dockerfile',
      'apps/workers/Dockerfile',
      'apps/dashboard/Dockerfile',
      'docker/base/Dockerfile',
      'docker/loki/Dockerfile',
    ];
    const fromImages = dockerfiles.flatMap((file) => {
      const content = fs.readFileSync(path.join(rootDir, file), 'utf-8');
      return [...content.matchAll(/^FROM\s+(\S+)/gm)].map((match) => ({
        where: file,
        ref: match[1] ?? '',
      }));
    });

    it('pins every third-party image in the compose files to a patch tag or a digest', () => {
      const third = composeImages.filter(({ ref }) => !isOwn(ref));
      expect(third.length).toBeGreaterThan(4);
      for (const { where, ref } of third) expect(isPinned(ref), `${where}: ${ref}`).toBe(true);
    });

    it('pins every FROM of the Dockerfiles that is not our base or a build stage', () => {
      const stages = new Set<string>();
      for (const file of dockerfiles) {
        for (const match of fs
          .readFileSync(path.join(rootDir, file), 'utf-8')
          .matchAll(/^FROM\s+\S+\s+AS\s+(\S+)/gim))
          stages.add(match[1] ?? '');
      }
      const third = fromImages.filter(({ ref }) => !isOwn(ref) && !stages.has(ref));
      expect(third.length).toBeGreaterThanOrEqual(2);
      for (const { where, ref } of third) expect(isPinned(ref), `${where}: ${ref}`).toBe(true);
    });

    it('pins the NODE_IMAGE default, the full stack base args and BASE_VARIANTS', () => {
      const base = fs.readFileSync(path.join(rootDir, 'docker/base/Dockerfile'), 'utf-8');
      expect(base.match(/^ARG NODE_IMAGE=(\S+)/m)?.[1]).toSatisfy((ref: string) => isPinned(ref));
      const full = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf-8');
      const args = [...full.matchAll(/NODE_IMAGE:\s*(\S+)/g)].map((match) => match[1] ?? '');
      expect(args).toHaveLength(2);
      for (const ref of [...args, ...(Object.values(BASE_VARIANTS) as string[])])
        expect(isPinned(ref), ref).toBe(true);
    });

    it('pins the image deploy/backup.sh archives the uploads with', () => {
      const script = fs.readFileSync(path.join(rootDir, 'deploy/backup.sh'), 'utf-8');
      const ref = script.match(/TAR_IMAGE="\$\{TAR_IMAGE:-([^}]+)\}"/)?.[1] ?? '';
      expect(isPinned(ref), ref).toBe(true);
    });

    it('keeps the runner images of the apps on the same Node release as BASE_VARIANTS', () => {
      expect(fs.readFileSync(path.join(rootDir, 'apps/api/Dockerfile'), 'utf-8')).toContain(
        `FROM ${BASE_VARIANTS.alpine} AS runner`,
      );
      expect(fs.readFileSync(path.join(rootDir, 'apps/workers/Dockerfile'), 'utf-8')).toContain(
        `FROM ${BASE_VARIANTS.bookworm} AS runner`,
      );
    });
  });

  describe('Healthchecks of every long-running container (REV-270)', () => {
    const longRunning = (file: string): string[] =>
      Object.keys(loadCompose(file).services).filter((name) => {
        const service = resolvedService(file, name);
        return (
          !name.startsWith('base-') &&
          service.restart !== 'no' &&
          service.scale !== 0 &&
          !service.profiles?.includes('smoke')
        );
      });
    const dockerfileCovered: Record<string, string> = {
      api: 'apps/api/Dockerfile',
      workers: 'apps/workers/Dockerfile',
      dashboard: 'apps/dashboard/Dockerfile',
    };

    it.each(['docker-compose.yml', 'docker-compose.prod.yml'])(
      '%s: every long-running service has a healthcheck, or a Dockerfile HEALTHCHECK',
      (file) => {
        const names = longRunning(file);
        expect(names.length).toBeGreaterThan(5);
        for (const name of names) {
          const dockerfile = dockerfileCovered[name];
          if (dockerfile) {
            expect(
              fs.readFileSync(path.join(rootDir, dockerfile), 'utf-8'),
              `${file}: ${name} Dockerfile`,
            ).toContain('HEALTHCHECK');
            continue;
          }
          const check = resolvedService(file, name).healthcheck as
            Record<string, unknown> | undefined;
          expect(check?.test, `${file}: ${name} test`).toBeDefined();
          for (const key of ['interval', 'timeout', 'retries', 'start_period'])
            expect(check?.[key], `${file}: ${name} ${key}`).toBeDefined();
        }
      },
    );

    it('nginx answers /healthz on 127.0.0.1:8081 only, and its healthcheck tests the config and asks it', () => {
      const conf = fs.readFileSync(path.join(rootDir, 'deploy/nginx/nginx.conf'), 'utf-8');
      expect(conf).toContain('listen 127.0.0.1:8081;');
      expect(conf).toContain('location = /healthz');
      const test = (
        resolvedService('docker-compose.prod.yml', 'nginx').healthcheck as { test: string[] }
      ).test.join(' ');
      expect(test).toContain('nginx -t -q');
      expect(test).toContain('http://127.0.0.1:8081/healthz');
    });

    it('no compose file publishes port 8081', () => {
      for (const file of [
        'docker-compose.dev.yml',
        'docker-compose.yml',
        'docker-compose.prod.yml',
        'docker-compose.test.yml',
        SHARED_FILE,
      ]) {
        const text = fs.readFileSync(path.join(rootDir, file), 'utf-8');
        expect(text, file).not.toMatch(/["']?[\d.:]*8081:/);
      }
    });

    it('certbot touches a heartbeat after every renewal attempt and is healthy while it is younger than 13 hours', () => {
      const certbot = resolvedService('docker-compose.prod.yml', 'certbot');
      expect(String(certbot.entrypoint)).toContain('touch /tmp/certbot-heartbeat');
      const check = certbot.healthcheck as { test: string[]; start_period: string };
      expect(check.test.join(' ')).toContain('-mmin -780');
      expect(check.start_period).toBe('120s');
    });

    it('prometheus asks its own /-/healthy endpoint', () => {
      const check = resolvedService('docker-compose.yml', 'prometheus').healthcheck as {
        test: string[];
      };
      expect(check.test.join(' ')).toContain('http://127.0.0.1:9090/-/healthy');
    });
  });

  describe('Runtime restrictions and stop grace periods (REV-270)', () => {
    /** Every capability a service keeps, and why: see the comment next to its `cap_add` and the README container table */
    const CAP_ADD: Record<string, Record<string, string[]>> = {
      'docker-compose.yml': {
        // REV-304: hands the secrets volume to its readers and reads the host seed directory
        'secrets-init': ['CHOWN', 'DAC_OVERRIDE', 'FOWNER'],
        mongo: ['CHOWN', 'SETUID', 'SETGID', 'DAC_OVERRIDE'],
        redis: ['CHOWN', 'SETUID', 'SETGID', 'DAC_READ_SEARCH'],
        'minio-volume': ['CHOWN', 'DAC_READ_SEARCH'],
      },
      'docker-compose.prod.yml': {
        mongo: ['CHOWN', 'SETUID', 'SETGID', 'DAC_OVERRIDE'],
        redis: ['DAC_OVERRIDE'],
        'minio-volume': ['CHOWN', 'DAC_READ_SEARCH'],
        nginx: ['CHOWN', 'SETUID', 'SETGID', 'NET_BIND_SERVICE'],
        certbot: ['DAC_OVERRIDE', 'FOWNER'],
      },
    };
    const GRACE: Record<string, string> = {
      workers: '60s',
      api: '15s',
      mongo: '30s',
      redis: '15s',
      minio: '15s',
      nginx: '15s',
    };
    const READ_ONLY = [
      'api',
      'workers',
      'dashboard',
      'prometheus',
      'nginx',
      'mongo',
      'redis',
      'minio',
      'docker-socket-proxy',
      'cadvisor',
      'loki',
      'alloy',
      'grafana',
      'secrets-init',
    ];
    const servicesOf = (file: string): string[] =>
      Object.keys(loadCompose(file).services).filter((name) => !name.startsWith('base-'));

    describe.each(['docker-compose.yml', 'docker-compose.prod.yml'])('%s', (file) => {
      it('every service has no-new-privileges and drops every capability', () => {
        for (const name of servicesOf(file)) {
          const service = resolvedService(file, name);
          expect(service.security_opt, `${name} security_opt`).toContain('no-new-privileges:true');
          expect(service.cap_drop, `${name} cap_drop`).toContain('ALL');
        }
      });

      it('no service is privileged and every cap_add is the listed, justified set', () => {
        const allowed = CAP_ADD[file] ?? {};
        for (const name of servicesOf(file)) {
          const service = resolvedService(file, name);
          expect(service.privileged, `${name} privileged`).toBeFalsy();
          expect([...(service.cap_add ?? [])].sort(), `${name} cap_add`).toEqual(
            [...(allowed[name] ?? [])].sort(),
          );
        }
      });

      it('gives each long-running service its stop grace period (R1)', () => {
        for (const [name, grace] of Object.entries(GRACE)) {
          if (!servicesOf(file).includes(name)) continue;
          expect(resolvedService(file, name).stop_grace_period, `${name} stop_grace_period`).toBe(
            grace,
          );
        }
      });

      it('runs the apps, nginx and prometheus with a read-only file system', () => {
        for (const name of READ_ONLY) {
          if (!servicesOf(file).includes(name)) continue;
          expect(resolvedService(file, name).read_only, `${name} read_only`).toBe(true);
        }
      });
    });

    it('gives the dev redis the same capabilities as the container stack, and the shared file none (Compose would add them up)', () => {
      expect(loadCompose(SHARED_FILE).services.redis?.cap_add).toBeUndefined();
      expect(
        [...(resolvedService('docker-compose.dev.yml', 'redis').cap_add ?? [])].sort(),
      ).toEqual(['CHOWN', 'DAC_READ_SEARCH', 'SETGID', 'SETUID']);
      for (const name of ['mongo', 'redis', 'minio', 'minio-volume', 'minio-init']) {
        const service = resolvedService('docker-compose.dev.yml', name);
        expect(service.security_opt, `${name} security_opt`).toContain('no-new-privileges:true');
        expect(service.cap_drop, `${name} cap_drop`).toContain('ALL');
      }
    });

    it('lets the workers stop 10 s after their own drain deadline', () => {
      const grace = Number.parseInt(
        resolvedService('docker-compose.prod.yml', 'workers').stop_grace_period,
        10,
      );
      expect(grace * 1000).toBeGreaterThanOrEqual(50_000 + 10_000);
    });

    it('gives every cap_add a comment that names what needs it', () => {
      for (const file of ['docker-compose.yml', 'docker-compose.prod.yml', SHARED_FILE]) {
        const lines = fs.readFileSync(path.join(rootDir, file), 'utf-8').split('\n');
        lines.forEach((line, index) => {
          if (!/^\s+cap_add:/.test(line)) return;
          const above = lines.slice(Math.max(0, index - 6), index).join('\n');
          expect(above, `${file}:${index + 1}`).toMatch(/#.*(needs|needed|because|for)/i);
        });
      }
    });
  });

  describe('S3 storage image (REV-244)', () => {
    const IMAGE = /^cgr\.dev\/chainguard\/minio@sha256:[0-9a-f]{64}$/;
    /** The text of one top-level service: from its `  name:` line to the next service */
    const serviceOf = (content: string, name: string): string => {
      const start = content.indexOf(`\n  ${name}:\n`);
      expect(start, `service ${name}`).toBeGreaterThan(-1);
      const rest = content.slice(start + 1);
      const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n|\n[a-z#]/);
      return next === -1 ? rest : rest.slice(0, next + 1);
    };
    it('defines the image once, in the shared file: one digest-pinned image anyone can pull (REV-268)', () => {
      const shared = loadCompose(SHARED_FILE);
      const images = ['minio', 'minio-volume', 'minio-init'].map(
        (name) => shared.services[name]?.image,
      );
      for (const image of images) expect(image).toMatch(IMAGE);
      expect(new Set(images).size).toBe(1);
      const text = fs.readFileSync(path.join(rootDir, SHARED_FILE), 'utf-8');
      expect(text).not.toContain('quay.io/minio');
      expect(text).not.toContain('minio/mc');
    });

    describe.each(['docker-compose.dev.yml', 'docker-compose.yml'])('%s', (file) => {
      const content = fs.readFileSync(path.join(rootDir, file), 'utf-8');

      it('runs the server, the volume fix and the bucket init from the shared digest-pinned image', () => {
        for (const name of ['minio', 'minio-volume', 'minio-init']) {
          expect(resolvedService(file, name).image, name).toMatch(IMAGE);
        }
        expect(content).not.toContain('quay.io/minio');
        expect(content).not.toContain('minio/mc');
      });

      it('fixes the owner of an existing volume with a one-shot root service before the server starts', () => {
        const volume = resolvedService(file, 'minio-volume');
        expect(volume.user).toBe('0:0');
        expect(String(volume.entrypoint)).toContain('chown -R 65532:65532 /data');
        expect(volume.volumes).toContain('minio_data:/data');
        expect(volume.restart).toBe('no');
        expect(volume.network_mode).toBe('none');
        expect(serviceOf(content, 'minio')).toMatch(
          /minio-volume:\n\s+condition: service_completed_successfully/,
        );
        if (file === 'docker-compose.yml') {
          const text = serviceOf(content, 'minio-volume');
          expect(text).toContain('logging: *logging');
          expect(text).toMatch(/limits: \{ cpus: ['"][\d.]+['"], memory: \w+ \}/);
        }
      });

      it('creates both buckets and makes them anonymously downloadable with the mc of the same image', () => {
        const init = serviceOf(content, 'minio-init');
        // REV-304: the container stack's init reads the keys from files, so its entrypoint is a `- /bin/sh` list
        expect(init).toMatch(
          /entrypoint:[^\n]*\n(?:\s*-\s)?\s*\/bin\/sh|entrypoint: \["\/bin\/sh"/,
        );
        for (const bucket of ['revamp-assets', 'revamp-demos']) {
          expect(init).toContain(`mc mb --ignore-existing myminio/${bucket}`);
          expect(init).toContain(`mc anonymous set download myminio/${bucket}`);
        }
      });
    });
  });

  describe('Shared base image in the compose files (REV-266)', () => {
    type Build = {
      dockerfile?: string;
      args?: Record<string, string>;
      additional_contexts?: Record<string, string>;
    };
    type ComposeFile = {
      services: Record<
        string,
        { build?: Build; scale?: number; network_mode?: string; image?: string }
      >;
    };
    const load = (file: string): ComposeFile =>
      parseYaml(fs.readFileSync(path.join(rootDir, file), 'utf-8')) as ComposeFile;
    const baseOf = (compose: ComposeFile, name: string): string | undefined =>
      compose.services[name]?.build?.additional_contexts?.base;

    it('the full stack builds both base flavors, never starts them, and gives the apps the matching one', () => {
      const compose = load('docker-compose.yml');
      for (const [variant, nodeImage] of Object.entries(BASE_VARIANTS)) {
        const base = compose.services[`base-${variant}`];
        expect(base, `base-${variant}`).toBeDefined();
        expect(base?.build?.dockerfile).toBe('docker/base/Dockerfile');
        expect(base?.build?.args?.NODE_IMAGE).toBe(nodeImage);
        expect(base?.scale).toBe(0);
        expect(base?.network_mode).toBe('none');
        expect(base?.image).toBe('revamp-node-base:' + variant + '-${REVAMP_BASE_HASH:-local}');
      }
      expect(baseOf(compose, 'api')).toBe('service:base-alpine');
      expect(baseOf(compose, 'dashboard')).toBe('service:base-alpine');
      expect(baseOf(compose, 'workers')).toBe('service:base-bookworm');
    });

    it('production holds no base service and takes the base image from the registry or a local tag', () => {
      const compose = load('docker-compose.prod.yml');
      for (const [name, service] of Object.entries(compose.services)) {
        expect(service.build?.dockerfile, `${name} is no base build`).not.toBe(
          'docker/base/Dockerfile',
        );
        expect(name.startsWith('base-'), name).toBe(false);
      }
      const ref = (variant: 'alpine' | 'bookworm'): string =>
        'docker-image://${' + BASE_ENV[variant] + ':-revamp-node-base:' + variant + '-local}';
      expect(baseOf(compose, 'api')).toBe(ref('alpine'));
      expect(baseOf(compose, 'dashboard')).toBe(ref('alpine'));
      expect(baseOf(compose, 'workers')).toBe(ref('bookworm'));
    });
  });

  describe('Shared data services (REV-268)', () => {
    const SERVICES = ['mongo', 'mongo-init', 'redis', 'minio-volume', 'minio', 'minio-init'];
    const ENVIRONMENTS = [
      'docker-compose.dev.yml',
      'docker-compose.yml',
      'docker-compose.prod.yml',
    ];
    const shared = loadCompose(SHARED_FILE);

    it('defines the six data services once, each with its image', () => {
      expect(Object.keys(shared.services).sort()).toEqual([...SERVICES].sort());
      for (const name of SERVICES)
        expect(shared.services[name]?.image, name).toEqual(expect.any(String));
    });

    it.each(ENVIRONMENTS)(
      '%s extends the shared file and names no image of those services itself',
      (file) => {
        const compose = loadCompose(file);
        const present = SERVICES.filter((name) => compose.services[name]);
        // dev has no mongo-init: scripts/mongo/ensure-ready.js runs from the host
        expect(present.length).toBeGreaterThanOrEqual(5);
        for (const name of present) {
          const service = compose.services[name] as ComposeService;
          expect(service.extends, `${file} ${name}`).toEqual({ file: SHARED_FILE, service: name });
          expect(service, `${file} ${name} has no image of its own`).not.toHaveProperty('image');
        }
      },
    );

    it('holds nothing an environment must decide: no relative path, name, port, dependency, secret or service network', () => {
      const text = fs.readFileSync(path.join(rootDir, SHARED_FILE), 'utf-8');
      // a `./` or `../` path would resolve against docker/compose/, not against the file that extends this one
      expect(text).not.toMatch(/(^|[\s"'=:])\.{1,2}\//m);
      for (const [name, service] of Object.entries(shared.services)) {
        for (const key of [
          'container_name',
          'ports',
          'expose',
          'depends_on',
          'secrets',
          'networks',
          'env_file',
          'deploy',
          'logging',
        ]) {
          expect(service, `${name} has no ${key}`).not.toHaveProperty(key);
        }
        expect(String(service.network_mode ?? ''), name).not.toMatch(/^service:/);
      }
    });

    it('is only ever used through extends: no environment includes it', () => {
      for (const file of ENVIRONMENTS) {
        expect(fs.readFileSync(path.join(rootDir, file), 'utf-8')).not.toMatch(/^include:/m);
      }
    });
  });

  describe('Container stack (docker-compose.yml, REV-218)', () => {
    const content = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf-8');
    const dev = fs.readFileSync(path.join(rootDir, 'docker-compose.dev.yml'), 'utf-8');
    /** The text of one top-level service: from its `  name:` line to the next service */
    const service = (name: string): string => {
      const start = content.indexOf(`\n  ${name}:\n`);
      expect(start, `service ${name}`).toBeGreaterThan(-1);
      const rest = content.slice(start + 1);
      const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n|\n[a-z#]/);
      return next === -1 ? rest : rest.slice(0, next + 1);
    };

    it('defines the data services, the one-shot initialisers and the three apps', () => {
      for (const name of [
        'mongo',
        'mongo-init',
        'redis',
        'minio',
        'minio-init',
        'api',
        'workers',
        'dashboard',
      ]) {
        expect(() => service(name)).not.toThrow();
      }
      expect(content).toContain('name: revamp-stack');
    });

    it('publishes only the API, the dashboard, Prometheus and Grafana, and only on 127.0.0.1', () => {
      for (const name of ['mongo', 'mongo-init', 'redis', 'minio', 'minio-init', 'workers']) {
        expect(service(name), `${name} publishes no port`).not.toMatch(/^\s+ports:/m);
      }
      const published = [...content.matchAll(/^\s+- ['"]([^'"]*:\d+)['"]$/gm)].map(
        (match) => match[1] ?? '',
      );
      // The API, the dashboard and, in the optional `monitoring` profile, Prometheus (REV-220) and Grafana (REV-269)
      expect(published).toHaveLength(4);
      for (const port of published) expect(port).toMatch(/^127\.0\.0\.1:/);
    });

    it('uses a frontend and a backend network: the data services are backend only', () => {
      expect(content).toMatch(/^networks:\n {2}frontend:\n {2}backend:/m);
      for (const name of ['mongo', 'redis', 'minio', 'workers']) {
        expect(service(name)).toContain('networks: [backend]');
        expect(service(name)).not.toContain('frontend');
      }
      expect(service('api')).toContain('networks: [frontend, backend]');
      expect(service('dashboard')).toContain('networks: [frontend]');
    });

    it('starts in dependency order: users and buckets exist before the API, the API is healthy before the rest', () => {
      const api = service('api');
      expect(api).toMatch(/mongo-init:\n\s+condition: service_completed_successfully/);
      expect(api).toMatch(/minio-init:\n\s+condition: service_completed_successfully/);
      expect(api).toMatch(/redis:\n\s+condition: service_healthy/);
      for (const name of ['workers', 'dashboard']) {
        expect(service(name)).toMatch(/api:\n\s+condition: service_healthy/);
      }
      expect(service('mongo-init')).toMatch(/network_mode: ['"]service:mongo['"]/);
    });

    it('limits memory and CPU of every long-running service and restarts them on failure', () => {
      for (const name of ['mongo', 'redis', 'minio', 'api', 'workers', 'dashboard']) {
        expect(service(name), `${name} limits`).toMatch(
          /limits: \{ cpus: ['"][\d.]+['"], memory: \w+ \}/,
        );
        expect(service(name), `${name} restart`).toContain('restart: unless-stopped');
      }
    });

    // REV-304: secrets come from the volume secrets-init writes, no longer from `${...:?}` values of .env
    it('takes every secret from the secrets volume and writes no credential or default password in the file', () => {
      expect(content).not.toContain('minioadmin');
      expect(content).not.toContain('${MONGO_ROOT_PASSWORD');
      expect(content).not.toContain('${STACK_S3_SECRET_KEY');
      // The JWT secret, the MongoDB URI and the S3 secret are files, not environment values (REV-220)
      expect(content).not.toContain('${JWT_SECRET');
      expect(content).toContain('JWT_SECRET_FILE: /run/stack-secrets/app/jwt_secret');
      // (`..._PASSWORD__FILE: /run/stack-secrets/...` is a path to a secret file, REV-269)
      expect(content.replace(/PASSWORD__FILE: \/run\/stack-secrets\/[\w/]+/g, '')).not.toMatch(
        /password:?\s*["']?[^$\s"'][\w-]{5,}/i,
      );
    });

    it('keeps the dev infrastructure file from hardcoding the MinIO root credentials (REV-218)', () => {
      expect(dev).toContain('MINIO_ROOT_USER: ${S3_ACCESS_KEY:-minioadmin}');
      expect(dev).toContain('MINIO_ROOT_PASSWORD: ${S3_SECRET_KEY:-minioadmin}');
      expect(dev).not.toMatch(/MINIO_ROOT_(USER|PASSWORD): minioadmin/);
    });

    it('has stack npm scripts and sample variables', () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8')) as {
        scripts: Record<string, string>;
      };
      expect(pkg.scripts['stack:up']).toBe('node scripts/stack-up.mjs');
      expect(pkg.scripts['stack:down']).toContain('docker-compose.yml');
      const env = fs.readFileSync(path.join(rootDir, '.env.example'), 'utf-8');
      for (const name of [
        'STACK_S3_ACCESS_KEY=',
        'STACK_S3_SECRET_KEY=',
        'STACK_API_PORT=',
        'STACK_DASHBOARD_PORT=',
      ]) {
        expect(env).toContain(name);
      }
    });
  });

  describe('Compose file names (REV-304)', () => {
    it('the root default file is the whole system', () => {
      const compose = loadCompose('docker-compose.yml');
      expect(compose.name).toBe('revamp-stack');
      for (const name of ['api', 'workers', 'dashboard']) {
        expect(compose.services[name], name).toBeDefined();
      }
    });

    it('the dev infrastructure lives in docker-compose.dev.yml', () => {
      const compose = loadCompose('docker-compose.dev.yml');
      for (const name of ['mongo', 'redis', 'minio']) {
        expect(compose.services[name], name).toBeDefined();
      }
      expect(compose.services.api).toBeUndefined();
      // No top-level name: the project stays the checkout folder, so the existing dev volumes are kept
      expect(compose).not.toHaveProperty('name');
    });

    it('no script runs the dev infrastructure through the default file', () => {
      const scripts = (dir: string): string[] =>
        fs.readdirSync(path.join(rootDir, dir), { withFileTypes: true }).flatMap((entry) => {
          const relative = `${dir}/${entry.name}`;
          if (entry.isDirectory()) return entry.name === '__tests__' ? [] : scripts(relative);
          return /\.(mjs|js|ts|sh)$/.test(entry.name) ? [relative] : [];
        });
      const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8')) as {
        scripts: Record<string, string>;
      };
      const sources: [string, string][] = [
        ...[...scripts('scripts'), ...scripts('deploy')].map((file): [string, string] => [
          file,
          fs.readFileSync(path.join(rootDir, file), 'utf-8'),
        ]),
        ...Object.entries(pkg.scripts).map(([name, value]): [string, string] => [
          `package.json ${name}`,
          value,
        ]),
      ];
      const offenders: string[] = [];
      for (const [name, text] of sources) {
        // In a string or a comment: `docker compose <verb>` with no -f between the two
        for (const match of text.matchAll(/docker compose (?:up|down|logs|run|exec|ps)\b/g))
          offenders.push(`${name}: ${match[0]}`);
        // As an argument array: 'compose', '<verb>'
        for (const match of text.matchAll(
          /['"]compose['"],\s*['"](?:up|down|logs|run|exec|ps)['"]/g,
        ))
          offenders.push(`${name}: ${match[0].replace(/\s+/g, ' ')}`);
      }
      expect(offenders).toEqual([]);
    });
  });

  describe('Docker-only start (REV-304)', () => {
    const raw = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf-8');
    const compose = loadCompose('docker-compose.yml');
    const READERS = ['mongo-init', 'minio', 'minio-init', 'api', 'workers', 'grafana'];

    it('has no required interpolation', () => {
      expect(raw).not.toMatch(/\$\{[^}]*:\?/);
    });

    it('reads .env only if present', () => {
      for (const name of ['api', 'workers']) {
        expect(compose.services[name]?.env_file, name).toEqual([{ path: '.env', required: false }]);
      }
    });

    it('blanks every *_FILE variable', () => {
      for (const name of ['api', 'workers']) {
        const environment = resolvedService('docker-compose.yml', name).environment as Record<
          string,
          string
        >;
        const files = Object.keys(environment).filter((key) => key.endsWith('_FILE'));
        expect(files.sort(), name).toEqual([
          'JWT_SECRET_FILE',
          'MONGODB_URI_FILE',
          'S3_ACCESS_KEY_FILE',
          'S3_SECRET_KEY_FILE',
        ]);
        for (const key of files) {
          expect(environment[key.slice(0, -'_FILE'.length)], `${name} ${key}`).toBe('');
          expect(environment[key], `${name} ${key}`).toMatch(/^\/run\/stack-secrets\/app\//);
        }
      }
    });

    it('secrets-init is hardened and runs first', () => {
      const init = compose.services['secrets-init'] as ComposeService;
      expect([...(init.cap_add as string[])].sort()).toEqual(['CHOWN', 'DAC_OVERRIDE', 'FOWNER']);
      expect(init.cap_drop).toEqual(['ALL']);
      expect(init.security_opt).toEqual(['no-new-privileges:true']);
      expect(init.read_only).toBe(true);
      expect(init.network_mode).toBe('none');
      expect(init.user).toBe('0:0');
      expect(init.restart).toBe('no');
      // The API image brings a HEALTHCHECK; on a one-shot without network it can only fail, and its probes run in the
      // same 64 MB cgroup as the script and starve it
      expect(init.healthcheck).toEqual({ disable: true });
      expect(init.volumes).toEqual([
        './scripts:/revamp-scripts:ro',
        'stack_secrets:/secrets',
        '${STACK_SECRETS_SEED:-./docker/compose/no-seed}:/seed:ro',
      ]);
      expect(fs.existsSync(path.join(rootDir, 'docker/compose/no-seed/.gitkeep'))).toBe(true);
      for (const name of READERS) {
        const service = resolvedService('docker-compose.yml', name);
        expect(service.depends_on?.['secrets-init'], name).toEqual({
          condition: 'service_completed_successfully',
        });
        expect(service.volumes, name).toContain('stack_secrets:/run/stack-secrets:ro');
      }
    });

    it('has no host secret files', () => {
      expect(compose).not.toHaveProperty('secrets');
      for (const [name, service] of Object.entries(compose.services))
        expect(service, name).not.toHaveProperty('secrets');
    });
  });

  describe('Test stack (docker-compose.test.yml, REV-268)', () => {
    const FILE = 'docker-compose.test.yml';
    const compose = loadCompose(FILE);
    const raw = fs.readFileSync(path.join(rootDir, FILE), 'utf-8');
    /** The file without its comments: the header names what it avoids */
    const text = raw.replace(/^\s*#.*$/gm, '');
    const full = loadCompose('docker-compose.yml');

    it('is an override of the container stack with its own project name', () => {
      expect(compose.name).toBe('revamp-test');
      expect(raw).toContain('npm run stack:test');
      // it adds the smoke service and changes the others only; it never redefines a service of the full file
      for (const name of Object.keys(compose.services)) {
        if (name !== 'smoke')
          expect(full.services[name], `${name} exists in the full file`).toBeDefined();
      }
    });

    it('drops the root .env from the apps, so no LLM key can reach them', () => {
      for (const name of ['api', 'workers']) {
        expect(compose.services[name]?.env_file, name).toEqual({ '!reset': [] });
      }
      expect(text).not.toContain('_API_KEY');
      expect(text).not.toMatch(/env_file:\s*\.env/);
    });

    it('publishes no port itself and adds no way in', () => {
      for (const [name, service] of Object.entries(compose.services)) {
        expect(service, `${name} publishes nothing`).not.toHaveProperty('ports');
        expect(service, `${name} exposes nothing`).not.toHaveProperty('expose');
      }
    });

    it('keeps the data in memory: all four data volumes are tmpfs', () => {
      for (const name of ['mongo_data', 'mongo_config', 'redis_data', 'minio_data']) {
        expect(compose.volumes[name]?.driver_opts, name).toEqual({
          type: 'tmpfs',
          device: 'tmpfs',
        });
      }
    });

    // A tmpfs volume is emptied when no container mounts it, and secrets-init has exited before the first reader starts
    it('keeps the secrets volume on disk until `down -v`, so it outlives secrets-init', () => {
      expect(compose.volumes.stack_secrets?.driver_opts).toBeUndefined();
    });

    // REV-304: secrets-init takes the per-run values from STACK_SECRETS_SEED; the override declares no host secret files
    it('declares no host secret files and never reads .stack-secrets', () => {
      expect(compose).not.toHaveProperty('secrets');
      expect(text).not.toContain('.stack-secrets');
      expect(text).not.toContain('REVAMP_TEST_SECRETS_DIR');
    });

    it('adds a one-shot smoke service on the workers image that mounts its script read-only', () => {
      const smoke = compose.services.smoke as ComposeService;
      expect(smoke.profiles).toEqual(['smoke']);
      expect(smoke.image).toBe('revamp-workers:${IMAGE_TAG:-test}');
      expect(smoke.restart).toBe('no');
      // REV-304: the secrets reach smoke as files of the secrets volume, not as Docker secrets
      expect(smoke.volumes).toEqual([
        './scripts/stack-smoke.mjs:/app/scripts/stack-smoke.mjs:ro',
        'stack_secrets:/run/stack-secrets:ro',
      ]);
      expect(smoke.entrypoint).toEqual(['node', 'scripts/stack-smoke.mjs']);
      expect(smoke).not.toHaveProperty('secrets');
      const files = Object.keys(smoke.environment as Record<string, string>).filter((key) =>
        key.endsWith('_FILE'),
      );
      expect(files.sort()).toEqual([
        'JWT_SECRET_FILE',
        'MONGODB_URI_FILE',
        'S3_ACCESS_KEY_FILE',
        'S3_SECRET_KEY_FILE',
      ]);
      for (const key of files) {
        expect(smoke.environment[key.slice(0, -'_FILE'.length)], key).toBe('');
        expect(smoke.environment[key], key).toMatch(/^\/run\/stack-secrets\/app\//);
      }
      expect(Object.keys(smoke.depends_on)).toEqual([
        'api',
        'workers',
        'dashboard',
        'secrets-init',
      ]);
      expect(smoke.environment.NODE_ENV).toBe('test');
      expect(fs.existsSync(path.join(rootDir, 'scripts/stack-smoke.mjs'))).toBe(true);
    });

    it('never tags or replaces the images of the container stack: the tag comes from IMAGE_TAG, defaulting to test', () => {
      expect(compose.services.smoke?.image).toContain('${IMAGE_TAG:-test}');
      expect(text).not.toMatch(/:local\b/);
    });
  });

  describe('Monitoring profile: Loki, Alloy, cAdvisor, Grafana (REV-269)', () => {
    const FILE = 'docker-compose.yml';
    const compose = loadCompose(FILE);
    const SERVICES = ['docker-socket-proxy', 'cadvisor', 'loki', 'alloy', 'grafana'];
    const read = (file: string): string => fs.readFileSync(path.join(rootDir, file), 'utf-8');
    const asList = (value: unknown): string[] =>
      Array.isArray(value) ? value.map(String) : Object.keys((value as object) ?? {});

    it('defines the five services and puts every one of them, and Prometheus, in the profile `monitoring`', () => {
      for (const name of [...SERVICES, 'prometheus'])
        expect(compose.services[name]?.profiles, name).toEqual(['monitoring']);
    });

    it('gives each of them a limit, restart, logging, a full healthcheck, no-new-privileges and no capability', () => {
      for (const name of SERVICES) {
        const service = resolvedService(FILE, name);
        expect(service.deploy?.resources?.limits?.memory, `${name} memory`).toBeDefined();
        expect(service.deploy?.resources?.limits?.cpus, `${name} cpus`).toBeDefined();
        expect(service.restart, `${name} restart`).toBe('unless-stopped');
        expect(service.logging?.driver, `${name} logging`).toBe('json-file');
        for (const key of ['test', 'interval', 'timeout', 'retries', 'start_period'])
          expect(service.healthcheck?.[key], `${name} healthcheck ${key}`).toBeDefined();
        expect(service.security_opt, `${name} security_opt`).toContain('no-new-privileges:true');
        expect(service.cap_drop, `${name} cap_drop`).toContain('ALL');
        expect(service.privileged, `${name} privileged`).toBeFalsy();
      }
    });

    it('pins the four registry images to a patch tag and builds Loki from a pinned base', () => {
      expect(compose.services.cadvisor?.image).toMatch(
        /^ghcr\.io\/google\/cadvisor:v\d+\.\d+\.\d+$/,
      );
      expect(compose.services.alloy?.image).toMatch(/^grafana\/alloy:v\d+\.\d+\.\d+$/);
      expect(compose.services.grafana?.image).toMatch(/^grafana\/grafana:\d+\.\d+\.\d+$/);
      expect(compose.services['docker-socket-proxy']?.image).toMatch(
        /^tecnativa\/docker-socket-proxy:v\d+\.\d+\.\d+$/,
      );
      const dockerfile = read('docker/loki/Dockerfile');
      expect(dockerfile).toMatch(/^FROM grafana\/loki:\d+\.\d+\.\d+$/m);
      expect(dockerfile).toMatch(/^FROM busybox:\d+\.\d+\.\d+-musl AS tools$/m);
      expect(compose.services.loki?.build?.dockerfile).toBe('docker/loki/Dockerfile');
    });

    it('lets only docker-socket-proxy mount docker.sock, read-only API: POST is off and only containers, info, version, events and networks are on', () => {
      for (const name of Object.keys(compose.services)) {
        const mounts = asList(resolvedService(FILE, name).volumes).filter((volume) =>
          /docker\.sock/.test(typeof volume === 'string' ? volume : JSON.stringify(volume)),
        );
        if (name === 'docker-socket-proxy')
          expect(mounts, name).toEqual(['/var/run/docker.sock:/var/run/docker.sock:ro']);
        else expect(mounts, `${name} must not mount docker.sock`).toEqual([]);
      }
      const environment = compose.services['docker-socket-proxy']?.environment as Record<
        string,
        string
      >;
      expect(environment.POST).toBe('0');
      const on = Object.entries(environment)
        .filter(([, value]) => value === '1')
        .map(([key]) => key)
        .sort();
      expect(on).toEqual(['CONTAINERS', 'EVENTS', 'INFO', 'NETWORKS', 'VERSION']);
      // The text of the compose file names the socket only once, for the proxy
      expect(read(FILE).match(/^\s+- .*docker\.sock/gm)).toHaveLength(1);
    });

    it('joins only the proxy, Alloy and cAdvisor to the internal network monitoring-docker', () => {
      expect(compose.networks?.['monitoring-docker']).toEqual({ internal: true });
      const members = Object.keys(compose.services)
        .filter((name) => asList(compose.services[name]?.networks).includes('monitoring-docker'))
        .sort();
      expect(members).toEqual(['alloy', 'cadvisor', 'docker-socket-proxy']);
      expect(asList(compose.services['docker-socket-proxy']?.networks)).toEqual([
        'monitoring-docker',
      ]);
      // Loki and Grafana, which have no business with the Docker API, are on the backend only
      for (const name of ['loki', 'grafana'])
        expect(asList(compose.services[name]?.networks), name).toEqual(['backend']);
    });

    it('points Alloy and cAdvisor at the proxy and at nothing else for the Docker API', () => {
      expect(compose.services.cadvisor?.command).toContain(
        '--docker=tcp://docker-socket-proxy:2375',
      );
      expect(compose.services.cadvisor?.command).toContain('--docker_only=true');
      // Both Alloy components that talk to the Docker API name the proxy, and the file names no other host
      const hosts = [
        ...read('deploy/alloy/config.alloy').matchAll(/^\s*host\s*=\s*"([^"]+)"/gm),
      ].map((match) => match[1]);
      expect(hosts).toEqual(['tcp://docker-socket-proxy:2375', 'tcp://docker-socket-proxy:2375']);
      expect(read('deploy/alloy/config.alloy')).not.toContain('docker.sock');
    });

    it('publishes only Grafana, on 127.0.0.1', () => {
      for (const name of ['docker-socket-proxy', 'cadvisor', 'loki', 'alloy'])
        expect(compose.services[name]?.ports, `${name} publishes nothing`).toBeUndefined();
      expect(compose.services.grafana?.ports).toEqual([
        '127.0.0.1:${STACK_GRAFANA_PORT:-3000}:3000',
      ]);
    });

    it('closes Grafana to anonymous visitors and sign-up and reads the admin password from a Docker secret file', () => {
      const environment = compose.services.grafana?.environment as Record<string, string>;
      expect(environment.GF_AUTH_ANONYMOUS_ENABLED).toBe('false');
      expect(environment.GF_USERS_ALLOW_SIGN_UP).toBe('false');
      expect(environment.GF_SECURITY_ADMIN_PASSWORD__FILE).toBe(
        '/run/stack-secrets/grafana/admin_password',
      );
      expect(environment).not.toHaveProperty('GF_SECURITY_ADMIN_PASSWORD');
      // REV-304: the password is a file of the secrets volume, read-only, not a host secret file
      expect(compose.services.grafana?.volumes).toContain('stack_secrets:/run/stack-secrets:ro');
      expect(compose).not.toHaveProperty('secrets');
    });

    it('keeps a password or key out of every provisioning and dashboard file', () => {
      const files = [
        'deploy/loki/loki.yml',
        'deploy/alloy/config.alloy',
        'deploy/grafana/provisioning/datasources/datasources.yml',
        'deploy/grafana/provisioning/dashboards/dashboards.yml',
        'deploy/grafana/dashboards/containers.json',
        'deploy/grafana/dashboards/logs.json',
      ];
      for (const file of files) {
        const text = read(file);
        expect(text, file).not.toMatch(
          /^[^#/\n]*\b(password|secretKey|secure_json_data|basicAuthPassword|token|api_?key)\b["']?\s*[:=]\s*["']?\S+/im,
        );
      }
    });

    it('wires Prometheus to cAdvisor: the target is a service, the job keeps only this compose project', () => {
      expect(compose.services.prometheus?.depends_on?.cadvisor).toEqual({
        condition: 'service_healthy',
      });
      const job = (
        parseYaml(read('deploy/prometheus/prometheus.yml')).scrape_configs as Array<
          Record<string, any>
        >
      ).find((entry) => entry.job_name === 'cadvisor');
      expect(job?.metric_relabel_configs).toEqual([
        {
          source_labels: ['container_label_com_docker_compose_project'],
          regex: '__COMPOSE_PROJECT_NAME__',
          action: 'keep',
        },
      ]);
      // The placeholder is replaced with the project name before Prometheus starts, from a tmpfs (the file system is read-only)
      const prometheus = compose.services.prometheus as Record<string, any>;
      expect(prometheus.environment.COMPOSE_PROJECT_NAME).toBe('${COMPOSE_PROJECT_NAME}');
      expect(String(prometheus.entrypoint.join(' '))).toContain(
        's/__COMPOSE_PROJECT_NAME__/$$COMPOSE_PROJECT_NAME/',
      );
      expect(prometheus.command).toContain('--config.file=/tmp/prometheus.yml');
      expect(prometheus.tmpfs).toContain('/tmp');
      expect(prometheus.read_only).toBe(true);
      expect(compose.services.cadvisor?.command).toContain(
        '--whitelisted_container_labels=com.docker.compose.project,com.docker.compose.service',
      );
    });

    it('has a Prometheus target for every host that is a service of the compose file', () => {
      const jobs = parseYaml(read('deploy/prometheus/prometheus.yml')).scrape_configs as Array<
        Record<string, any>
      >;
      const targets = jobs.flatMap((job) =>
        (job.static_configs as Array<{ targets: string[] }>).flatMap((group) => group.targets),
      );
      expect(targets.sort()).toEqual(['api:4000', 'cadvisor:8080', 'workers:9101']);
      for (const target of targets)
        expect(Object.keys(compose.services), target).toContain(target.split(':')[0]);
    });

    it("reads only this project's containers in Alloy and pushes to Loki", () => {
      const alloy = read('deploy/alloy/config.alloy');
      expect(alloy).toContain('"com.docker.compose.project=" + sys.env("COMPOSE_PROJECT_NAME")');
      expect(alloy).toContain('url = "http://loki:3100/loki/api/v1/push"');
      expect(alloy).toContain('stage.labels');
      const environment = compose.services.alloy?.environment as Record<string, string>;
      expect(environment.COMPOSE_PROJECT_NAME).toBe('${COMPOSE_PROJECT_NAME}');
    });

    it('keeps 72 hours of logs on the loki_data volume and publishes nothing from the config', () => {
      const loki = parseYaml(read('deploy/loki/loki.yml'));
      expect(loki.limits_config.retention_period).toBe('72h');
      expect(loki.compactor.retention_enabled).toBe(true);
      expect(loki.schema_config.configs[0].store).toBe('tsdb');
      expect(loki.common.path_prefix).toBe('/loki');
      expect(asList(compose.services.loki?.volumes)).toContain('loki_data:/loki');
      expect(Object.keys(compose.volumes ?? {})).toEqual(
        expect.arrayContaining(['loki_data', 'grafana_data']),
      );
    });

    it('provisions both data sources and both dashboards, and every dashboard panel uses a provisioned data source', () => {
      const sources = parseYaml(read('deploy/grafana/provisioning/datasources/datasources.yml'))
        .datasources as Array<{ uid: string; url: string }>;
      expect(sources.map((source) => source.uid).sort()).toEqual(['loki', 'prometheus']);
      expect(sources.find((source) => source.uid === 'prometheus')?.url).toBe(
        'http://prometheus:9090',
      );
      expect(sources.find((source) => source.uid === 'loki')?.url).toBe('http://loki:3100');
      const provider = parseYaml(read('deploy/grafana/provisioning/dashboards/dashboards.yml'))
        .providers[0];
      expect(provider.options.path).toBe('/etc/grafana/dashboards');
      expect(asList(compose.services.grafana?.volumes)).toContain(
        './deploy/grafana/dashboards:/etc/grafana/dashboards:ro',
      );
      for (const name of ['containers', 'logs']) {
        const dashboard = JSON.parse(read(`deploy/grafana/dashboards/${name}.json`)) as {
          uid: string;
          panels: Array<{
            title: string;
            datasource: { uid: string };
            targets: Array<{ datasource: { uid: string }; expr: string }>;
          }>;
          templating: { list: Array<{ datasource: { uid: string } }> };
        };
        expect(dashboard.uid, name).toBe(`revamp-${name}`);
        expect(dashboard.panels.length, name).toBeGreaterThanOrEqual(3);
        for (const panel of dashboard.panels) {
          expect(['prometheus', 'loki'], `${name}: ${panel.title}`).toContain(panel.datasource.uid);
          for (const target of panel.targets)
            expect(target.datasource.uid, `${name}: ${panel.title}`).toBe(panel.datasource.uid);
        }
        for (const variable of dashboard.templating.list)
          expect(['prometheus', 'loki']).toContain(variable.datasource.uid);
      }
    });

    it('draws CPU, memory against the limit, network and restarts in the containers dashboard, and errors and log lines in the logs dashboard', () => {
      const containers = JSON.parse(read('deploy/grafana/dashboards/containers.json')) as {
        panels: Array<{ targets: Array<{ expr: string }> }>;
      };
      const exprs = containers.panels
        .flatMap((panel) => panel.targets.map((target) => target.expr))
        .join('\n');
      for (const metric of [
        'container_cpu_usage_seconds_total',
        'container_memory_working_set_bytes',
        'container_spec_memory_limit_bytes',
        'container_network_receive_bytes_total',
        'container_network_transmit_bytes_total',
        'changes(container_start_time_seconds',
      ])
        expect(exprs).toContain(metric);
      expect(exprs).toContain('container_label_com_docker_compose_project="$project"');
      const logs = JSON.parse(read('deploy/grafana/dashboards/logs.json')) as {
        panels: Array<{ type: string; targets: Array<{ expr: string }> }>;
      };
      const logExprs = logs.panels
        .flatMap((panel) => panel.targets.map((target) => target.expr))
        .join('\n');
      expect(logExprs).toContain(
        'sum by (service) (count_over_time({project="$project", level="error"}[5m]))',
      );
      expect(logExprs).toContain('service=~"$service", level=~"$level"');
      expect(logs.panels.some((panel) => panel.type === 'logs')).toBe(true);
    });

    it('does not start the monitoring profile in the test stack', () => {
      expect(read('docker-compose.test.yml')).not.toMatch(/monitoring|grafana|loki|cadvisor/i);
      expect(read('scripts/lib/stack-test.mjs')).not.toMatch(/--profile', 'monitoring/);
    });
  });

  describe('Maximum level: logs, metrics, secrets, overrides, debug (REV-220)', () => {
    const read = (file: string): string => fs.readFileSync(path.join(rootDir, file), 'utf-8');

    it('builds every image with BuildKit and installs with a cache mount for npm ci (in the base image, REV-266)', () => {
      for (const file of [
        'apps/api/Dockerfile',
        'apps/workers/Dockerfile',
        'apps/dashboard/Dockerfile',
        'docker/base/Dockerfile',
      ]) {
        expect(read(file).startsWith('# syntax=docker/dockerfile:1')).toBe(true);
      }
      expect(read('docker/base/Dockerfile')).toContain(
        'RUN --mount=type=cache,target=/root/.npm npm ci',
      );
    });

    // REV-304: the files are in the volume secrets-init writes, not host files listed under `secrets:`
    it('gives the API and the workers of the full stack the JWT secret, the MongoDB URI and the S3 keys as files', () => {
      const compose = read('docker-compose.yml');
      expect(compose).not.toMatch(/^secrets:/m);
      expect(
        compose.match(/^ {6}- stack_secrets:\/run\/stack-secrets:ro$/gm)?.length,
      ).toBeGreaterThanOrEqual(2);
      for (const name of ['JWT_SECRET', 'MONGODB_URI', 'S3_ACCESS_KEY', 'S3_SECRET_KEY']) {
        // The root .env value is hidden by an empty one, and the file fills it
        expect(compose).toMatch(new RegExp(`${name}: (""|'')`));
        expect(compose).toContain(`${name}_FILE: /run/stack-secrets/app/`);
      }
      // The passwords of the data services sit in the same .env: the apps get them blanked
      for (const name of [
        'MONGO_ROOT_PASSWORD',
        'MONGO_APP_PASSWORD',
        'MONGO_READ_PASSWORD',
        'MONGO_ADMIN_PASSWORD',
        'STACK_S3_ACCESS_KEY',
        'STACK_S3_SECRET_KEY',
        'STACK_GRAFANA_ADMIN_PASSWORD',
      ]) {
        expect(compose).toMatch(new RegExp(`^  ${name}: (""|'')$`, 'm'));
      }
      expect(read('.gitignore')).toContain('.stack-secrets/');
    });

    it('offers Prometheus as an optional profile that scrapes the API and the workers', () => {
      const compose = read('docker-compose.yml');
      expect(compose).toMatch(
        /prometheus:\n\s+profiles: \[monitoring\]\n\s+image: prom\/prometheus:v\d+\.\d+\.\d+/,
      );
      expect(compose).toContain('127.0.0.1:${STACK_PROMETHEUS_PORT:-9090}:9090');
      const config = read('deploy/prometheus/prometheus.yml');
      expect(config).toContain('api:4000');
      expect(config).toContain('workers:9101');
      expect(config.match(/metrics_path: \/metrics/g)).toHaveLength(3); // the API, the workers and cAdvisor (REV-269)
    });

    it('has a debug override that opens the inspector and the data ports on 127.0.0.1 only', () => {
      const debug = read('docker-compose.debug.yml');
      expect(debug).toContain('--inspect=0.0.0.0:9229');
      const published = [...debug.matchAll(/^\s+- ['"]([^'"]*:\d+)['"]$/gm)].map(
        (match) => match[1] ?? '',
      );
      expect(published.length).toBeGreaterThanOrEqual(5);
      for (const port of published) expect(port).toMatch(/^127\.0\.0\.1:/);
      expect(debug).toContain('LOG_FORMAT: text');
    });

    it('gives the production API and workers the same secrets as files and keeps the file mounts out of the environment', () => {
      const compose = read('docker-compose.prod.yml');
      for (const name of [
        'jwt_secret',
        'mongodb_uri',
        's3_access_key',
        's3_secret_key',
        'redis_url',
        'redis_password',
      ]) {
        expect(compose).toContain(`file: ` + '${SECRETS_DIR:-./.secrets}/' + name);
        expect(compose).toContain(`${name.toUpperCase()}_FILE: /run/secrets/${name}`);
      }
      for (const name of [
        'mongo_root_password',
        'mongo_app_password',
        'mongo_read_password',
        'mongo_admin_password',
      ]) {
        expect(compose).toContain(`file: ` + '${SECRETS_DIR:-./.secrets}/' + name);
      }
      expect(
        compose.match(
          /secrets: \[jwt_secret, mongodb_uri, s3_access_key, s3_secret_key, redis_url, redis_password\]/g,
        ),
      ).toHaveLength(2);
    });

    it('prepares the secrets in deploy.sh before it builds or replaces anything, and hands compose the env file without them', () => {
      const script = read('deploy/deploy.sh');
      const prepare = script.indexOf('prepare-secrets.sh');
      expect(prepare).toBeGreaterThan(-1);
      expect(prepare).toBeGreaterThan(script.indexOf('JWT_SECRET'));
      expect(prepare).toBeLessThan(script.indexOf('"${COMPOSE[@]}" pull'));
      expect(prepare).toBeLessThan(script.indexOf('"${COMPOSE[@]}" up -d'));
      expect(script).toContain('export ENV_FILE="${PROJECT_ROOT}/.env.production.runtime"');
      expect(read('.gitignore')).toContain('.secrets/');
      expect(read('.gitignore')).toContain('.env.production.runtime');
    });

    describe('deploy/prepare-secrets.sh', () => {
      const run = (envText: string) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev220-'));
        const envFile = path.join(dir, 'env');
        fs.writeFileSync(envFile, envText);
        const result = spawnSync(
          'bash',
          [
            path.join(rootDir, 'deploy/prepare-secrets.sh'),
            envFile,
            path.join(dir, 'secrets'),
            path.join(dir, 'runtime'),
          ],
          { encoding: 'utf-8' },
        );
        const secret = (name: string): string =>
          fs.readFileSync(path.join(dir, 'secrets', name), 'utf-8');
        return {
          dir,
          result,
          secret,
          runtime: fs.existsSync(path.join(dir, 'runtime'))
            ? fs.readFileSync(path.join(dir, 'runtime'), 'utf-8')
            : '',
        };
      };

      it('writes one file per secret (last assignment wins, quotes removed) and an env file without them', () => {
        const { dir, result, secret, runtime } = run(
          [
            'PORT=4000',
            'JWT_SECRET="first"',
            'export MONGODB_URI=mongodb+srv://u:p%40@x/db?a=b',
            'S3_SECRET_KEY=s3',
            'S3_ACCESS_KEY_ID=keep',
            'S3_ACCESS_KEY=ak',
            'MONGO_ROOT_PASSWORD=r',
            'MONGO_APP_PASSWORD=a',
            'MONGO_READ_PASSWORD=d',
            'MONGO_ADMIN_PASSWORD=m',
            'REDIS_URL=',
            'CORS_ORIGIN=https://a',
            "JWT_SECRET='final secret'",
            '',
          ].join('\n'),
        );
        try {
          expect(result.status, result.stderr).toBe(0);
          expect(secret('jwt_secret')).toBe('final secret\n');
          expect(secret('mongodb_uri')).toBe('mongodb+srv://u:p%40@x/db?a=b\n');
          expect(secret('s3_secret_key')).toBe('s3\n');
          expect(secret('s3_access_key')).toBe('ak\n');
          expect(secret('mongo_root_password')).toBe('r\n');
          expect(secret('mongo_app_password')).toBe('a\n');
          expect(secret('mongo_read_password')).toBe('d\n');
          expect(secret('mongo_admin_password')).toBe('m\n');
          // An unset secret is an empty file, which the apps read as "not set"
          expect(secret('redis_url')).toBe('\n');
          expect(secret('redis_password')).toBe('\n');
          // A secret's name inside a longer variable name (S3_ACCESS_KEY_ID) is not a secret line
          expect(runtime).toBe('PORT=4000\nS3_ACCESS_KEY_ID=keep\nCORS_ORIGIN=https://a\n');
          expect(fs.statSync(path.join(dir, 'secrets')).mode & 0o777).toBe(0o700);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('fails when the env file does not exist', () => {
        const result = spawnSync(
          'bash',
          [
            path.join(rootDir, 'deploy/prepare-secrets.sh'),
            '/nonexistent/env',
            os.tmpdir(),
            os.tmpdir(),
          ],
          { encoding: 'utf-8' },
        );
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('env file not found');
      });
    });
  });

  describe('Production Orchestration (docker-compose.prod.yml)', () => {
    const read = (file: string): string => fs.readFileSync(path.join(rootDir, file), 'utf-8');
    const compose = parseYaml(read('docker-compose.prod.yml')) as {
      services: Record<string, Record<string, any>>;
      networks: Record<string, Record<string, unknown>>;
      volumes: Record<string, { name: string }>;
      secrets: Record<string, { file: string }>;
    };
    const memoryMb = (name: string): number => {
      const raw = String(compose.services[name]?.deploy?.resources?.limits?.memory ?? '');
      const match = /^(\d+)([MG])$/i.exec(raw);
      expect(match, `${name} has a memory limit`).not.toBeNull();
      return Number(match![1]) * (match![2]!.toUpperCase() === 'G' ? 1024 : 1);
    };

    it('should define all required services, networks, resource limits, and log rotations', () => {
      const content = read('docker-compose.prod.yml');
      for (const name of [
        'api',
        'workers',
        'dashboard',
        'nginx',
        'certbot',
        'mongo',
        'redis',
        'minio',
      ]) {
        expect(content).toContain(`container_name: revamp-prod-${name}`);
      }
      expect(Object.keys(compose.services).sort()).toEqual([
        'api',
        'certbot',
        'dashboard',
        'minio',
        'minio-init',
        'minio-volume',
        'mongo',
        'mongo-init',
        'nginx',
        'redis',
        'workers',
      ]);
      expect(content).toContain('revamp-prod-net:');
      expect(content).toMatch(/driver: ['"]json-file['"]/);
      expect(content).toMatch(/max-size: ['"]20m['"]/);
      expect(content).toMatch(/max-file: ['"]5['"]/);
      expect(content).toContain('condition: service_healthy');
    });

    it('limits the memory of every long-running service to what a 3.8 GB server with 2 GB swap can hold (REV-211)', () => {
      expect(memoryMb('mongo')).toBe(768);
      expect(memoryMb('redis')).toBe(128);
      expect(memoryMb('minio')).toBe(256);
      expect(memoryMb('api')).toBe(384);
      expect(memoryMb('workers')).toBe(1536);
      for (const name of ['dashboard', 'nginx', 'certbot']) expect(memoryMb(name)).toBe(64);
      const total = [
        'mongo',
        'redis',
        'minio',
        'api',
        'workers',
        'dashboard',
        'nginx',
        'certbot',
      ].reduce((sum, name) => sum + memoryMb(name), 0);
      expect(total).toBeLessThanOrEqual(3280);
      expect(String(compose.services.mongo.command)).toContain('--wiredTigerCacheSizeGB 0.25');
    });

    it('limits the CPU of every production service so none can take both vCPUs (REV-310)', () => {
      const cpus = (name: string): number =>
        Number(compose.services[name]?.deploy?.resources?.limits?.cpus);
      const expected: Record<string, number> = {
        workers: 1.5,
        mongo: 1,
        api: 0.75,
        minio: 0.5,
        nginx: 0.5,
        redis: 0.25,
        dashboard: 0.25,
        certbot: 0.25,
        'mongo-init': 0.5,
        'minio-init': 0.5,
        'minio-volume': 0.5,
      };
      for (const [name, value] of Object.entries(expected)) expect(cpus(name), name).toBe(value);
      // A new service without a limit fails here, the one-shots included
      for (const name of Object.keys(compose.services)) {
        expect(cpus(name), name).toBeGreaterThan(0);
        expect(cpus(name), name).toBeLessThanOrEqual(1.5);
      }
    });

    it('keeps MongoDB, Redis and MinIO on an internal network and publishes nothing but 80 and 443 of nginx', () => {
      expect(compose.networks.data).toMatchObject({ internal: true });
      for (const name of ['mongo', 'redis', 'minio', 'minio-init']) {
        expect(compose.services[name]?.networks, name).toEqual(['data']);
      }
      for (const [name, service] of Object.entries(compose.services)) {
        if (name === 'nginx') expect(service.ports).toEqual(['80:80', '443:443']);
        else expect(service.ports, `${name} publishes no port`).toBeUndefined();
      }
      // Workers need the internet (audits) and the data network; the API the same (geocoding, payments)
      for (const name of ['workers', 'api']) {
        expect(compose.services[name]?.networks).toEqual(
          expect.arrayContaining(['revamp-prod-net', 'data']),
        );
      }
      expect(compose.networks['revamp-prod-net']).not.toHaveProperty('internal');
      // One-shot containers that never need a network
      expect(resolvedService('docker-compose.prod.yml', 'minio-volume').network_mode).toBe('none');
      expect(compose.services['mongo-init']?.network_mode).toBe('service:mongo');
    });

    it('starts mongo-init in the network of mongo and the apps with directConnection, as the full stack does', () => {
      // The full stack's URI (scripts/lib/stack-secrets.mjs, REV-304) and the production template connect the same way
      expect(read('scripts/lib/stack-secrets.mjs')).toContain(
        '@mongo:27017/revamp?authSource=admin&replicaSet=rs0&directConnection=true',
      );
      expect(read('.env.production.example')).toMatch(
        /^MONGODB_URI=mongodb:\/\/revamp_app:<MONGO_APP_PASSWORD>@mongo:27017\/revamp\?authSource=admin&replicaSet=rs0&directConnection=true$/m,
      );
      expect(read('scripts/mongo/ensure-ready.js')).toContain("host: 'localhost:27017'");
      expect(compose.services.api?.depends_on).toMatchObject({
        'mongo-init': { condition: 'service_completed_successfully' },
        redis: { condition: 'service_healthy' },
        'minio-init': { condition: 'service_completed_successfully' },
      });
    });

    it('puts no password in the environment of the apps and the data services', () => {
      const content = read('docker-compose.prod.yml');
      expect(content).not.toMatch(/MONGO_(ROOT|APP|READ|ADMIN)_PASSWORD:\s*\S/);
      expect(content).not.toContain('MINIO_ROOT_PASSWORD:');
      expect(content).not.toContain('--requirepass');
      for (const name of ['api', 'workers']) {
        const environment = Object.keys(compose.services[name]?.environment ?? {});
        expect(
          environment.filter(
            (key) => /PASSWORD|SECRET|_URI|_URL/.test(key) && !key.endsWith('_FILE'),
          ),
        ).toEqual([]);
      }
      // Redis and MinIO read theirs from the secret files
      expect(String(compose.services.redis?.command)).toContain('/run/secrets/redis_password');
      expect(String(compose.services.minio?.entrypoint)).toContain('/run/secrets/s3_secret_key');
      expect(compose.services.redis?.secrets).toEqual(['redis_password']);
      // The test is on the generated container list, not on the example values
      expect(content).not.toMatch(/redis_password\)?"?\s*>\s*\/data/);
    });

    it('lets the data services be reached through nginx only, and lets nobody list or write a bucket in MinIO', () => {
      const init = String(compose.services['minio-init']?.entrypoint);
      expect(init).toContain('"Action":["s3:GetObject"]');
      expect(init).not.toContain('s3:ListBucket');
      expect(init).toContain('mc anonymous set-json');
      expect(init).not.toContain('anonymous set download');
      expect(compose.services.nginx?.networks).toContain('data');
    });

    it('pins the images and names the volumes so a backup finds them', () => {
      expect(compose.volumes.minio_data?.name).toBe('revamp-prod-minio-data');
      expect(compose.volumes.mongo_data?.name).toBe('revamp-prod-mongo-data');
      expect(read('deploy/backup.sh')).toContain('revamp-prod-minio-data');
      expect(resolvedService('docker-compose.prod.yml', 'mongo').image).toBe('mongo:7.0.50');
      expect(compose.services.certbot?.image).toBe(`certbot/certbot:v5.11.0`);
      expect(read('deploy/init-cert.sh')).toContain('certbot/certbot:v5.11.0');
    });

    it('renders the nginx server names from the environment and mounts the template, not a fixed config', () => {
      expect(compose.services.nginx?.environment).toMatchObject({
        DASHBOARD_HOST: '${DASHBOARD_HOST:-}',
        FILES_HOST: '${FILES_HOST:-}',
      });
      expect(compose.services.nginx?.volumes).toEqual(
        expect.arrayContaining(['./deploy/nginx/templates:/etc/nginx/templates:ro']),
      );
      expect(fs.existsSync(path.join(rootDir, 'deploy/nginx/conf.d'))).toBe(false);
    });
  });

  describe('Edge: deploy/nginx/templates/revamp.conf.template (REV-211)', () => {
    const template = fs.readFileSync(
      path.join(rootDir, 'deploy/nginx/templates/revamp.conf.template'),
      'utf-8',
    );
    /** The text of the server block that names `host` */
    const serverFor = (host: string): string => {
      const blocks = template
        .split(/\n(?=server \{)/)
        .filter((block) => block.startsWith('server {'));
      const block = blocks.find(
        (b) => b.includes(`server_name ${host};`) && b.includes('listen 443'),
      );
      expect(block, `server for ${host}`).toBeDefined();
      return block!;
    };

    it('refuses unknown host names on both ports, and shows no certificate to them', () => {
      expect(template).toMatch(/listen 80 default_server;[\s\S]*?server_name _;\s*return 444;/);
      expect(template).toMatch(/listen 443 ssl default_server;[\s\S]*?ssl_reject_handshake on;/);
    });

    it('serves only the two named hosts, with the names taken from the environment', () => {
      expect(template).toContain('server_name ${DASHBOARD_HOST} ${FILES_HOST};');
      expect(template).toContain('server_name ${DASHBOARD_HOST};');
      expect(template).toContain('server_name ${FILES_HOST};');
      expect(template).not.toMatch(/server_name (?!_;|\$\{)\S+;/);
      expect(template).toContain('return 301 https://$host$request_uri;');
      expect(template).toContain('.well-known/acme-challenge/');
    });

    it('never serves storage on the dashboard host name, and no metrics', () => {
      const dashboard = serverFor('${DASHBOARD_HOST}');
      expect(dashboard).toMatch(/location \^~ \/storage\/ \{\s*return 404;/);
      expect(dashboard).toMatch(/location = \/metrics \{\s*return 404;/);
      expect(dashboard).not.toContain('storage_backend');
      expect(dashboard).not.toContain('minio');
    });

    it('serves storage read-only on the files host: two buckets, objects only, no listing, no query, no write', () => {
      const files = serverFor('${FILES_HOST}');
      expect(files).toContain('location ~ ^/storage/(revamp-assets|revamp-demos)/.+[^/]$');
      expect(files).toMatch(/limit_except GET HEAD \{\s*deny all;/);
      expect(files).toMatch(/if \(\$args != ""\) \{\s*return 404;/);
      expect(files).toMatch(/location \/ \{\s*return 404;/);
      expect(files).toContain('proxy_set_header Authorization "";');
      // The pages are framed by the dashboard from another origin: only it may frame them
      expect(files).toContain('frame-ancestors https://${DASHBOARD_HOST}');
      expect(files).not.toContain('X-Frame-Options');
      expect(files).not.toContain('api_backend');
      expect(files).not.toContain('dashboard_backend');
    });

    it('waits up to 450 s for prototype edits, 60 s for the rest of the API, and tightens sign-in', () => {
      expect(template).toMatch(/location \/api\/v1\/mvp\/ \{[\s\S]*?proxy_read_timeout 450s;/);
      expect(template).toMatch(/location \/api\/v1\/ \{[\s\S]*?proxy_read_timeout 60s;/);
      expect(template).toMatch(/location \/api\/v1\/auth\/ \{\s*limit_req zone=auth_limit/);
      expect(fs.readFileSync(path.join(rootDir, 'deploy/nginx/nginx.conf'), 'utf-8')).toContain(
        'zone=auth_limit:10m rate=5r/s',
      );
    });

    it('includes only snippets that exist', () => {
      for (const [, name] of template.matchAll(/include \/etc\/nginx\/snippets\/([\w.-]+);/g)) {
        expect(fs.existsSync(path.join(rootDir, 'deploy/nginx/snippets', name!)), name).toBe(true);
      }
    });
  });

  describe('Deployment Automation Script (deploy/deploy.sh)', () => {
    it('refuses to deploy without a JWT_SECRET of 32+ characters, before it pulls or replaces containers (REV-206)', () => {
      const script = fs.readFileSync(path.join(rootDir, 'deploy/deploy.sh'), 'utf-8');
      const check = script.indexOf('JWT_SECRET_VALUE=');
      expect(check, 'deploy.sh checks JWT_SECRET').toBeGreaterThan(-1);
      expect(check).toBeLessThan(script.indexOf('"${COMPOSE[@]}" pull'));
      expect(check).toBeLessThan(script.indexOf('"${COMPOSE[@]}" up -d'));
      expect(script).toMatch(/JWT_SECRET[\s\S]{0,400}exit 1/);
    });

    it('should have bash strict mode, pull instead of build, a rollback and a healthcheck loop', () => {
      const filePath = path.join(rootDir, 'deploy/deploy.sh');
      expect(fs.existsSync(filePath)).toBe(true);

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toContain('#!/usr/bin/env bash');
      expect(content).toContain('set -euo pipefail');
      expect(content).toContain('.env.production');
      expect(content).toContain('COMPOSE=(docker compose -f docker-compose.prod.yml)');
      expect(content).toContain('up -d --no-build --remove-orphans');
      expect(content).not.toMatch(/compose[^\n]* build/);
      expect(content).toContain('http://localhost:4000/api/v1/health');
      expect(content).toContain('docker image prune -f');
      expect(content).toContain('Rolling back to');
    });

    it('never puts the registry token on a command line: stdin only, in a throwaway Docker config', () => {
      const content = fs.readFileSync(path.join(rootDir, 'deploy/deploy.sh'), 'utf-8');
      expect(content).toContain('--password-stdin');
      expect(content).toContain('IFS= read -r REGISTRY_TOKEN');
      expect(content).toMatch(/DOCKER_CONFIG_DIR="\$\(mktemp -d\)"/);
      expect(content).toContain('rm -rf "${DOCKER_CONFIG_DIR}"');
      expect(content).not.toMatch(/docker login[^\n]*(-p |--password )/);
    });

    describe('run against a fake docker', () => {
      interface Setup {
        dir: string;
        envText?: string;
        /** Commands (as logged, e.g. `exec`) that fail while this release tag is in use: probe, pull, up */
        failOn?: string[];
        tag?: string;
        current?: string;
        stdin?: string;
        args?: string[];
        /** What the fake migration step reports as `[Migrate] applied <n>` (default 0) */
        migrated?: number;
      }

      const GOOD_ENV = [
        'JWT_SECRET=' + 'j'.repeat(40),
        'DASHBOARD_HOST=app.example.com',
        'FILES_HOST=files.example.com',
        'MONGODB_URI=mongodb://revamp_app:appPw1@mongo:27017/revamp?authSource=admin&replicaSet=rs0&directConnection=true',
        'REDIS_URL=redis://:redisPw1@redis:6379',
        'REDIS_PASSWORD=redisPw1',
        'S3_ACCESS_KEY=ak',
        'S3_SECRET_KEY=sk',
        'MONGO_ROOT_PASSWORD=rootPw1',
        'MONGO_APP_PASSWORD=appPw1',
        'MONGO_READ_PASSWORD=readPw1',
        'MONGO_ADMIN_PASSWORD=adminPw1',
        'REGISTRATION_MODE=invite',
        '',
      ].join('\n');

      /** A project directory with copies of the scripts, a fake `docker` that logs every call, and no git */
      const project = (setup: Omit<Setup, 'dir'> = {}) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev211-'));
        fs.mkdirSync(path.join(dir, 'deploy'));
        fs.mkdirSync(path.join(dir, 'bin'));
        for (const file of ['deploy.sh', 'prepare-secrets.sh']) {
          fs.copyFileSync(path.join(rootDir, 'deploy', file), path.join(dir, 'deploy', file));
        }
        // init-cert.sh is covered on its own; here it only has to be called
        fs.writeFileSync(
          path.join(dir, 'deploy/init-cert.sh'),
          '#!/usr/bin/env bash\necho "init-cert $DASHBOARD_HOST $FILES_HOST" >> "$FAKE_LOG"\n',
          { mode: 0o755 },
        );
        fs.writeFileSync(path.join(dir, 'docker-compose.prod.yml'), 'services: {}\n');
        fs.writeFileSync(path.join(dir, '.env.production'), setup.envText ?? GOOD_ENV);
        if (setup.current !== undefined) {
          fs.mkdirSync(path.join(dir, '.release'));
          fs.writeFileSync(path.join(dir, '.release/current'), `${setup.current}\n`);
        }
        const log = path.join(dir, 'docker.log');
        fs.writeFileSync(log, '');
        // Logs "<IMAGE_TAG> <DOCKER_CONFIG set?> <args>"; FAIL_ON lists "<tag>:<command>" pairs that exit 1
        fs.writeFileSync(
          path.join(dir, 'bin/docker'),
          [
            '#!/usr/bin/env bash',
            'cmd="$1"; [ "$cmd" = compose ] && cmd="compose-$4"; [ "$1" = compose ] && [ "$2" = version ] && cmd=compose-version',
            'if [ "$1" = compose ]; then for a in "$@"; do case "$a" in pull|up|restart|logs|run) cmd="compose-$a";; esac; done; fi',
            'stdin=""; if [ "$1" = login ]; then stdin="$(cat)"; fi',
            'echo "${IMAGE_TAG:-unset}|${DOCKER_CONFIG:+config}|$*|stdin=$stdin" >> "$FAKE_LOG"',
            'case " $FAIL_ON " in *" ${IMAGE_TAG:-unset}:$cmd "*) exit 1;; esac',
            'if [ "$cmd" = compose-run ]; then echo "[Migrate] applied ${FAKE_MIGRATED:-0}"; fi',
            'if [ "$1" = image ] && [ "$2" = ls ]; then printf "%s\\n" "$FAKE_IMAGES" | grep "$5" || true; fi',
            'exit 0',
            '',
          ].join('\n'),
          { mode: 0o755 },
        );
        return { dir, log };
      };

      const run = (setup: Omit<Setup, 'dir'> & { images?: string } = {}) => {
        const { dir, log } = project(setup);
        const result = spawnSync(
          'bash',
          [path.join(dir, 'deploy/deploy.sh'), '--skip-pull', ...(setup.args ?? [])],
          {
            encoding: 'utf-8',
            input: setup.stdin ?? '',
            env: {
              PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
              HOME: dir,
              IMAGE_TAG: setup.tag ?? 'newtag',
              HEALTH_RETRIES: '2',
              HEALTH_RETRY_DELAY: '0',
              FAKE_LOG: log,
              FAIL_ON: (setup.failOn ?? []).join(' '),
              FAKE_IMAGES: setup.images ?? '',
              FAKE_MIGRATED: String(setup.migrated ?? 0),
            },
          },
        );
        const calls = fs.readFileSync(log, 'utf-8').split('\n').filter(Boolean);
        const release = (name: string): string | undefined => {
          const file = path.join(dir, '.release', name);
          return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8').trim() : undefined;
        };
        const results = (key: string): string[] =>
          result.stdout
            .split('\n')
            .filter((l) => l.startsWith(`DEPLOY_RESULT ${key}=`))
            .map((l) => l.slice(`DEPLOY_RESULT ${key}=`.length));
        return { dir, result, calls, release, results };
      };

      describe('machine-readable result and migration step (REV-276)', () => {
        const rm = (dir: string) => fs.rmSync(dir, { recursive: true, force: true });

        it('migrates with the new image before it switches, and reports every key once', () => {
          const { dir, result, calls, results } = run({ current: 'oldtag' });
          try {
            expect(result.status, result.stderr + result.stdout).toBe(0);
            const migrate = calls.findIndex((c) =>
              c.includes(
                'run --rm --no-TTY api node apps/api/dist/scripts/migrate.js --apply --release newtag',
              ),
            );
            const up = calls.findIndex((c) => c.includes('up -d --no-build'));
            expect(migrate).toBeGreaterThanOrEqual(0);
            expect(calls[migrate]!.split('|')[0]).toBe('newtag');
            expect(migrate).toBeLessThan(up);
            expect(results('host')).toEqual(['app.example.com']);
            expect(results('release')).toEqual(['newtag']);
            expect(results('previous')).toEqual(['oldtag']);
            expect(results('migrations')).toEqual(['none']);
            expect(results('outcome')).toEqual(['deployed']);
          } finally {
            rm(dir);
          }
        });

        it('reports applied:<n> from the "[Migrate] applied <n>" line', () => {
          const { dir, result, results } = run({ current: 'oldtag', migrated: 2 });
          try {
            expect(result.status).toBe(0);
            expect(results('migrations')).toEqual(['applied:2']);
          } finally {
            rm(dir);
          }
        });

        it('stops before the switch when the migration fails, and leaves the running release alone', () => {
          const { dir, result, calls, release, results } = run({
            current: 'oldtag',
            failOn: ['newtag:compose-run'],
          });
          try {
            expect(result.status).toBe(1);
            expect(calls.some((c) => c.includes('up -d'))).toBe(false);
            expect(calls.some((c) => c.includes('restart nginx'))).toBe(false);
            expect(release('current')).toBe('oldtag');
            expect(results('migrations')).toEqual(['failed']);
            expect(results('outcome')).toEqual(['failed_before_switch']);
          } finally {
            rm(dir);
          }
        });

        it('reports rolled_back when the previous release is healthy again', () => {
          const { dir, result, results } = run({ current: 'oldtag', failOn: ['newtag:exec'] });
          try {
            expect(result.status).toBe(1);
            expect(results('previous')).toEqual(['oldtag']);
            expect(results('outcome')).toEqual(['rolled_back']);
          } finally {
            rm(dir);
          }
        });

        it('reports rollback_failed when the previous release is not healthy either', () => {
          const { dir, result, results } = run({
            current: 'oldtag',
            failOn: ['newtag:exec', 'oldtag:exec'],
          });
          try {
            expect(result.status).toBe(1);
            expect(results('outcome')).toEqual(['rollback_failed']);
          } finally {
            rm(dir);
          }
        });

        it('reports failed_no_previous on a first deployment, with previous=none', () => {
          const { dir, result, results } = run({ failOn: ['newtag:exec'] });
          try {
            expect(result.status).toBe(1);
            expect(results('previous')).toEqual(['none']);
            expect(results('outcome')).toEqual(['failed_no_previous']);
          } finally {
            rm(dir);
          }
        });

        it('reports failed_before_switch when a preflight check fails, and when the pull fails', () => {
          const preflight = run({ envText: GOOD_ENV.replace(/JWT_SECRET=.*/, 'JWT_SECRET=short') });
          const pull = run({ current: 'oldtag', failOn: ['newtag:compose-pull'] });
          try {
            expect(preflight.result.status).toBe(1);
            expect(preflight.results('outcome')).toEqual(['failed_before_switch']);
            expect(pull.result.status).not.toBe(0);
            expect(pull.results('outcome')).toEqual(['failed_before_switch']);
          } finally {
            rm(preflight.dir);
            rm(pull.dir);
          }
        });

        it('passes RELEASE to the API from IMAGE_TAG', () => {
          const env = resolvedService('docker-compose.prod.yml', 'api').environment as Record<
            string,
            string
          >;
          expect(env.RELEASE).toBe('${IMAGE_TAG:-local}');
        });
      });

      it('pulls, starts the new release and records it as current with the old one as previous', () => {
        const { dir, result, calls, release } = run({ current: 'oldtag' });
        try {
          expect(result.status, result.stderr + result.stdout).toBe(0);
          expect(
            calls.some((c) => c.startsWith('newtag||compose -f docker-compose.prod.yml pull')),
          ).toBe(true);
          expect(calls.some((c) => c.includes('up -d --no-build --remove-orphans'))).toBe(true);
          expect(calls.some((c) => c.includes('restart nginx'))).toBe(true);
          expect(calls.some((c) => c.includes(' build'))).toBe(false);
          expect(
            calls.some((c) => c.startsWith('init-cert app.example.com files.example.com')),
          ).toBe(true);
          expect(release('current')).toBe('newtag');
          expect(release('previous')).toBe('oldtag');
          // The secrets were prepared before anything was pulled
          expect(fs.readFileSync(path.join(dir, '.secrets/mongo_app_password'), 'utf-8')).toBe(
            'appPw1\n',
          );
          expect(fs.readFileSync(path.join(dir, '.env.production.runtime'), 'utf-8')).not.toContain(
            'appPw1',
          );
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('rolls back to the previous release when the new one never gets healthy, and keeps the old one as current', () => {
        const { dir, result, calls, release } = run({ current: 'oldtag', failOn: ['newtag:exec'] });
        try {
          expect(result.status).toBe(1);
          expect(result.stdout).toContain('Rolling back to oldtag');
          const ups = calls.filter((c) => c.includes('up -d --no-build'));
          expect(ups.map((c) => c.split('|')[0])).toEqual(['newtag', 'oldtag']);
          expect(release('current')).toBe('oldtag');
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('rolls back when the new containers cannot even start', () => {
        const { dir, result, calls, release } = run({
          current: 'oldtag',
          failOn: ['newtag:compose-up'],
        });
        try {
          expect(result.status).toBe(1);
          expect(
            calls.filter((c) => c.includes('up -d --no-build')).map((c) => c.split('|')[0]),
          ).toEqual(['newtag', 'oldtag']);
          expect(release('current')).toBe('oldtag');
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('fails without a rollback on a first deployment, and records nothing', () => {
        const { dir, result, release } = run({ failOn: ['newtag:exec'] });
        try {
          expect(result.status).toBe(1);
          expect(result.stdout).toContain('no previous release to roll back to');
          expect(release('current')).toBeUndefined();
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('changes nothing when the pull fails', () => {
        const { dir, result, calls, release } = run({
          current: 'oldtag',
          failOn: ['newtag:compose-pull'],
        });
        try {
          expect(result.status).not.toBe(0);
          expect(calls.some((c) => c.includes('up -d'))).toBe(false);
          expect(release('current')).toBe('oldtag');
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('removes images older than the previous release and keeps the current and the previous', () => {
        const base = 'ghcr.io/yurykurouski/revamp-api';
        const { dir, result, calls } = run({
          current: 'oldtag',
          images: [`${base}:newtag`, `${base}:oldtag`, `${base}:ancient`].join('\n'),
        });
        try {
          expect(result.status, result.stderr).toBe(0);
          const removed = calls.filter((c) => c.includes('image rm')).map((c) => c.split('|')[2]);
          expect(removed).toEqual([`image rm ${base}:ancient`]);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('logs in with a token from stdin for the pull only, in a throwaway Docker config, and never on a command line', () => {
        const token = 'ghs_TOKEN_FROM_STDIN_1234567890';
        const { dir, result, calls } = run({
          stdin: `${token}\n`,
          args: ['--registry-login-stdin'],
        });
        try {
          expect(result.status, result.stderr).toBe(0);
          const login = calls.find((c) => c.includes('|login '));
          expect(login).toBeDefined();
          expect(login).toContain(
            `|config|login ghcr.io -u github-actions --password-stdin|stdin=${token}`,
          );
          // Only the pull sees the temporary config
          const pull = calls.find((c) => c.includes(' pull'))!;
          expect(pull.split('|')[1]).toBe('config');
          expect(calls.find((c) => c.includes('up -d'))!.split('|')[1]).toBe('');
          // The token appears nowhere but the login's stdin, and nothing of it is left on disk or in the output
          expect(calls.filter((c) => c.includes(token))).toHaveLength(1);
          expect(result.stdout + result.stderr).not.toContain(token);
          expect(fs.readdirSync(dir).filter((f) => f.startsWith('config'))).toEqual([]);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('refuses --registry-login-stdin with an empty stdin before touching anything', () => {
        const { dir, result, calls } = run({ stdin: '', args: ['--registry-login-stdin'] });
        try {
          expect(result.status).toBe(1);
          expect(calls).toEqual([]);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it.each([
        [
          'a missing host name',
          GOOD_ENV.replace('DASHBOARD_HOST=app.example.com\n', ''),
          'DASHBOARD_HOST',
        ],
        [
          'a missing Mongo password',
          GOOD_ENV.replace('MONGO_ROOT_PASSWORD=rootPw1', 'MONGO_ROOT_PASSWORD='),
          'MONGO_ROOT_PASSWORD',
        ],
        [
          'a missing Redis password',
          GOOD_ENV.replace('REDIS_PASSWORD=redisPw1', 'REDIS_PASSWORD='),
          'REDIS_PASSWORD',
        ],
        [
          'a placeholder in the Mongo URI',
          GOOD_ENV.replace('appPw1@mongo', '<MONGO_APP_PASSWORD>@mongo'),
          'PLACEHOLDER',
        ],
        [
          'a Mongo URI with another password',
          GOOD_ENV.replace('MONGO_APP_PASSWORD=appPw1', 'MONGO_APP_PASSWORD=other'),
          'MONGO_APP_PASSWORD',
        ],
        [
          'a Redis URL with another password',
          GOOD_ENV.replace('REDIS_PASSWORD=redisPw1', 'REDIS_PASSWORD=other'),
          'REDIS_PASSWORD',
        ],
        ['a short JWT secret', GOOD_ENV.replace(/JWT_SECRET=.*/, 'JWT_SECRET=short'), 'JWT_SECRET'],
      ])('refuses %s before it pulls or replaces anything', (_label, envText, mention) => {
        const { dir, result, calls } = run({ envText });
        try {
          expect(result.status).toBe(1);
          expect(result.stdout).toContain(mention);
          expect(calls.some((c) => c.includes('pull') || c.includes('up -d'))).toBe(false);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('warns, and still deploys, when no model API key is set and sign-up is open', () => {
        const { dir, result } = run({
          envText: GOOD_ENV.replace('REGISTRATION_MODE=invite\n', ''),
        });
        try {
          expect(result.status, result.stderr).toBe(0);
          expect(result.stdout).toContain('No model API key');
          expect(result.stdout).toContain("REGISTRATION_MODE is not 'invite'");
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('stays quiet about the model key when one is set', () => {
        const { dir, result } = run({ envText: GOOD_ENV + 'ANTHROPIC_API_KEY=sk-ant-x\n' });
        try {
          expect(result.stdout).not.toContain('No model API key');
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });
    });
  });

  describe('deploy/init-cert.sh (REV-211)', () => {
    const script = path.join(rootDir, 'deploy/init-cert.sh');
    const run = (env: Record<string, string>, certificatesOutput: string) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev211-cert-'));
      fs.mkdirSync(path.join(dir, 'bin'));
      const log = path.join(dir, 'docker.log');
      fs.writeFileSync(
        path.join(dir, 'bin/docker'),
        [
          '#!/usr/bin/env bash',
          'echo "$*" >> "$FAKE_LOG"',
          'case "$*" in *" certificates "*) printf "%s\\n" "$CERTS";; esac',
          'exit 0',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
      const result = spawnSync('bash', [script], {
        encoding: 'utf-8',
        env: {
          PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
          FAKE_LOG: log,
          CERTS: certificatesOutput,
          ...env,
        },
      });
      const calls = fs.existsSync(log)
        ? fs.readFileSync(log, 'utf-8').split('\n').filter(Boolean)
        : [];
      return { dir, result, calls };
    };
    const hosts = { DASHBOARD_HOST: 'app.example.com', FILES_HOST: 'files.example.com' };

    it('requests one certificate for both names with the standalone method on port 80', () => {
      const { dir, result, calls } = run(
        { ...hosts, CERTBOT_EMAIL: 'me@example.com' },
        'No certificates found.',
      );
      try {
        expect(result.status, result.stderr).toBe(0);
        const issue = calls.find((c) => c.includes('certonly'))!;
        expect(issue).toContain(
          'run --rm -p 80:80 -v revamp-letsencrypt-certs:/etc/letsencrypt certbot/certbot:v5.11.0 certonly --standalone',
        );
        expect(issue).toContain('--cert-name revamp');
        expect(issue).toContain('-d app.example.com -d files.example.com');
        expect(issue).toContain('-m me@example.com');
        expect(issue).not.toContain('--staging');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('uses the staging service on request', () => {
      const { dir, calls } = run(
        { ...hosts, CERTBOT_EMAIL: 'me@example.com', CERTBOT_STAGING: '1' },
        '',
      );
      try {
        expect(calls.find((c) => c.includes('certonly'))).toContain('--staging');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('does nothing, and does not touch port 80, when the certificate already covers both names', () => {
      const existing =
        '  Certificate Name: revamp\n    Domains: app.example.com files.example.com\n    Expiry Date: 2027-01-01';
      const { dir, result, calls } = run({ ...hosts }, existing);
      try {
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('nothing to do');
        expect(calls.some((c) => c.includes('certonly'))).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it.each([
      [
        'certbot 5 output (Identifiers:)',
        '  Certificate Name: revamp\n    Identifiers: app.example.com files.example.com\n    Expiry Date: 2027-01-01',
      ],
      [
        'the old Domains: output',
        '  Certificate Name: revamp\n    Domains: app.example.com files.example.com',
      ],
      [
        'an expired certificate (expiry is not checked here)',
        '  Certificate Name: revamp\n    Domains: app.example.com files.example.com\n    Expiry Date: 2020-01-01 (INVALID: EXPIRED)',
      ],
    ])('is a no-op for %s', (_label, existing) => {
      const { dir, result, calls } = run({ ...hosts }, existing);
      try {
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('nothing to do');
        expect(calls.some((c) => c.includes('certonly'))).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it.each([
      ['only the files host is listed', '    Identifiers: files.example.com'],
      [
        'a name differs by one character where a dot is',
        '    Identifiers: appXexample.com filesXexample.com',
      ],
      [
        'the names are only parts of longer ones',
        '    Domains: www.app.example.com files.example.com.evil.net',
      ],
    ])('asks again when %s', (_label, existing) => {
      const { dir, calls } = run({ ...hosts, CERTBOT_EMAIL: 'me@example.com' }, existing);
      try {
        expect(calls.some((c) => c.includes('certonly'))).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('asks again when the certificate misses one of the names', () => {
      const { dir, calls } = run(
        { ...hosts, CERTBOT_EMAIL: 'me@example.com' },
        '    Domains: app.example.com',
      );
      try {
        expect(calls.some((c) => c.includes('certonly'))).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it.each([
      ['no email for a first certificate', { ...hosts }, 2],
      ['no host names', { CERTBOT_EMAIL: 'me@example.com' }, 2],
      [
        'a host name that is not a plain name',
        {
          DASHBOARD_HOST: 'a.com; rm -rf /',
          FILES_HOST: 'f.example.com',
          CERTBOT_EMAIL: 'me@example.com',
        },
        2,
      ],
    ])('refuses %s', (_label, env, status) => {
      const { dir, result, calls } = run(env, '');
      try {
        expect(result.status).toBe(status);
        expect(calls.some((c) => c.includes('certonly'))).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe('deploy/ssh-gate.sh (REV-211)', () => {
    const gate = path.join(rootDir, 'deploy/ssh-gate.sh');
    const check = (command: string | undefined) =>
      spawnSync('bash', [gate, '--check'], {
        encoding: 'utf-8',
        env: {
          PATH: process.env.PATH ?? '',
          ...(command === undefined ? {} : { SSH_ORIGINAL_COMMAND: command }),
        },
      });
    const sha = 'a'.repeat(40);
    const deploy = (tail: string) =>
      `set -e; cd /opt/revamp; git fetch origin main; git merge --ff-only ${sha}; ./deploy/deploy.sh ${tail}`;

    it.each([
      deploy('--skip-pull'),
      deploy('--skip-pull --registry-login-stdin'),
      deploy('--skip-pull --registry-login-stdin --registry-user github-actions'),
    ])('allows the command CI sends: %s', (command) => {
      expect(check(command).status).toBe(0);
    });

    it.each([
      ['an interactive login', undefined],
      ['a shell', 'bash'],
      ['another command', 'cat /etc/shadow'],
      ['a chained command', deploy('--skip-pull') + '; rm -rf /'],
      ['a command substitution in the path', deploy('--skip-pull').replace('/opt/revamp', '$(id)')],
      ['a path with a space', deploy('--skip-pull').replace('/opt/revamp', '/opt/re vamp')],
      ['a short revision', deploy('--skip-pull').replace(sha, 'abc123')],
      ['a branch name instead of a commit', deploy('--skip-pull').replace(sha, 'main')],
      ['an unknown deploy.sh flag', deploy('--skip-pull --evil')],
      [
        'a different script',
        deploy('--skip-pull').replace('./deploy/deploy.sh', './deploy/other.sh'),
      ],
    ])('refuses %s', (_label, command) => {
      const result = check(command);
      expect(result.status).toBe(126);
      expect(result.stderr).toContain('may only run the deployment');
    });
  });

  describe('deploy/server-setup.sh and deploy/backup.sh (REV-211)', () => {
    const read = (file: string): string => fs.readFileSync(path.join(rootDir, file), 'utf-8');

    it.each([
      'server-setup.sh',
      'backup.sh',
      'restore.sh',
      'init-cert.sh',
      'ssh-gate.sh',
      'deploy.sh',
      'prepare-secrets.sh',
    ])('%s is strict, executable and syntactically valid bash', (file) => {
      const full = path.join(rootDir, 'deploy', file);
      expect(read(`deploy/${file}`)).toContain('set -euo pipefail');
      expect(fs.statSync(full).mode & 0o111, `${file} is executable`).not.toBe(0);
      expect(spawnSync('bash', ['-n', full], { encoding: 'utf-8' }).status).toBe(0);
    });

    it('runs shellcheck cleanly when it is installed', () => {
      const probe = spawnSync('shellcheck', ['--version'], { encoding: 'utf-8' });
      if (probe.error) return;
      const files = [
        'server-setup.sh',
        'backup.sh',
        'restore.sh',
        'init-cert.sh',
        'ssh-gate.sh',
        'deploy.sh',
        'prepare-secrets.sh',
      ].map((f) => path.join(rootDir, 'deploy', f));
      const result = spawnSync('shellcheck', ['-S', 'warning', ...files], { encoding: 'utf-8' });
      expect(result.stdout, result.stdout).toBe('');
    });

    it('server-setup.sh refuses to run as a normal user and without a deploy key', () => {
      const script = path.join(rootDir, 'deploy/server-setup.sh');
      const result = spawnSync('bash', [script], {
        encoding: 'utf-8',
        env: { PATH: process.env.PATH ?? '' },
      });
      // Not root here (tests never run as root): the guard answers before anything is changed
      if (process.getuid?.() !== 0) {
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('Run as root');
      }
    });

    it('server-setup.sh does what the ticket needs: Docker, swap, deploy user, ufw, SSH keys only, upgrades, metadata block, cron', () => {
      const setup = read('deploy/server-setup.sh');
      expect(setup).toContain('docker-compose-plugin');
      expect(setup).toContain('SWAP_SIZE="${SWAP_SIZE:-2G}"');
      expect(setup).toContain("grep -q '^/swapfile ' /etc/fstab");
      expect(setup).toContain('usermod -aG docker "${DEPLOY_USER}"');
      expect(setup).toContain('command="/usr/local/sbin/revamp-ssh-gate",restrict');
      for (const rule of [
        'ufw default deny incoming',
        'ufw allow "${SSH_PORT}/tcp"',
        'ufw allow 80/tcp',
        'ufw allow 443/tcp',
      ])
        expect(setup).toContain(rule);
      expect(setup).toContain('PasswordAuthentication no');
      expect(setup).toContain('PermitRootLogin prohibit-password');
      expect(setup).toContain('sshd -t');
      expect(setup).toContain('unattended-upgrades');
      expect(setup).toContain('Automatic-Reboot "false"');
      expect(setup).toContain('METADATA_ADDRESS="169.254.169.254"');
      expect(setup).toContain('iptables -C DOCKER-USER -d ${METADATA_ADDRESS} -j DROP');
      expect(setup).toContain('iptables -I DOCKER-USER 1 -d ${METADATA_ADDRESS} -j DROP');
      expect(setup).toContain('/etc/cron.d/revamp');
      expect(setup).toContain('./deploy/backup.sh');
      // Passwords are turned off only when a key can still log in
      expect(setup.indexOf('refusing to turn passwords off')).toBeLessThan(
        setup.indexOf('PasswordAuthentication no'),
      );
    });

    it('server-setup.sh checks the public key it is given', () => {
      const script = path.join(rootDir, 'deploy/server-setup.sh');
      // Root is needed to get past the first guard, so only the pattern is checked here
      expect(read('deploy/server-setup.sh')).toContain(
        '(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp[0-9]+)',
      );
      expect(fs.existsSync(script)).toBe(true);
    });

    describe('backup.sh', () => {
      const run = (env: Record<string, string>, opts: { failMongo?: boolean } = {}) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev211-backup-'));
        fs.mkdirSync(path.join(dir, 'bin'));
        const log = path.join(dir, 'docker.log');
        fs.writeFileSync(
          path.join(dir, 'bin/docker'),
          [
            '#!/usr/bin/env bash',
            'echo "$*" >> "$FAKE_LOG"',
            'if [ "$1" = exec ]; then [ -n "$FAIL_MONGO" ] && { echo partial; exit 1; }; echo "dump-bytes"; fi',
            'if [ "$1" = run ]; then last=""; for a in "$@"; do last="$a"; done; for a in "$@"; do case "$a" in /backup/*) echo tar > "$BACKUP_DIR/${a#/backup/}";; esac; done; fi',
            'exit 0',
            '',
          ].join('\n'),
          { mode: 0o755 },
        );
        const backupDir = path.join(dir, 'backups');
        const result = spawnSync('bash', [path.join(rootDir, 'deploy/backup.sh')], {
          encoding: 'utf-8',
          env: {
            PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
            FAKE_LOG: log,
            BACKUP_DIR: backupDir,
            FAIL_MONGO: opts.failMongo ? '1' : '',
            ...env,
          },
        });
        return {
          dir,
          backupDir,
          result,
          calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf-8') : '',
        };
      };

      it('dumps the database as revamp_app from inside the container and archives the storage volume', () => {
        const { dir, backupDir, result, calls } = run({});
        try {
          expect(result.status, result.stderr).toBe(0);
          const files = fs.readdirSync(backupDir).sort();
          expect(
            files.filter((f) => f.startsWith('mongo-') && f.endsWith('.archive.gz')),
          ).toHaveLength(1);
          expect(
            files.filter((f) => f.startsWith('storage-') && f.endsWith('.tar.gz')),
          ).toHaveLength(1);
          expect(files.some((f) => f.endsWith('.partial'))).toBe(false);
          expect(calls).toContain('exec revamp-prod-mongo sh -c');
          expect(calls).toContain('/run/secrets/mongo_app_password');
          // the mongo image declares VOLUME /data/db and /data/configdb, so nothing may be mounted at or under /data
          expect(calls).toContain('-v revamp-prod-minio-data:/source:ro');
          expect(calls).not.toMatch(/:\/data(\/|:|\s|$)/);
          expect(calls).toContain('--network none');
          expect(calls).toMatch(/tar -C \/source /);
          expect(fs.statSync(backupDir).mode & 0o777).toBe(0o700);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('keeps the newest BACKUP_KEEP of each kind and removes the older ones', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev211-keep-'));
        const backupDir = path.join(dir, 'backups');
        fs.mkdirSync(backupDir);
        for (let day = 1; day <= 9; day++) {
          for (const name of [
            `mongo-2026120${day}T031500Z.archive.gz`,
            `storage-2026120${day}T031500Z.tar.gz`,
          ])
            fs.writeFileSync(path.join(backupDir, name), 'x');
        }
        fs.rmSync(dir, { recursive: true, force: true });
        const { dir: dir2, backupDir: backupDir2, result } = run({ BACKUP_KEEP: '3' });
        try {
          for (let day = 1; day <= 9; day++) {
            for (const name of [
              `mongo-2026120${day}T031500Z.archive.gz`,
              `storage-2026120${day}T031500Z.tar.gz`,
            ])
              fs.writeFileSync(path.join(backupDir2, name), 'x');
          }
          const second = spawnSync('bash', [path.join(rootDir, 'deploy/backup.sh')], {
            encoding: 'utf-8',
            env: {
              PATH: `${path.join(dir2, 'bin')}:${process.env.PATH}`,
              FAKE_LOG: path.join(dir2, 'docker.log'),
              BACKUP_DIR: backupDir2,
              FAIL_MONGO: '',
              BACKUP_KEEP: '3',
            },
          });
          expect(result.status).toBe(0);
          expect(second.status, second.stderr).toBe(0);
          const files = fs.readdirSync(backupDir2);
          expect(files.filter((f) => f.startsWith('mongo-'))).toHaveLength(3);
          expect(files.filter((f) => f.startsWith('storage-'))).toHaveLength(3);
          // The newest survive: the fresh one and the last two of the nine
          expect(files).toContain('mongo-20261209T031500Z.archive.gz');
          expect(files).not.toContain('mongo-20261201T031500Z.archive.gz');
        } finally {
          fs.rmSync(dir2, { recursive: true, force: true });
        }
      });

      it('leaves no partial file and fails when the dump fails', () => {
        const { dir, backupDir, result } = run({}, { failMongo: true });
        try {
          expect(result.status).not.toBe(0);
          expect(fs.readdirSync(backupDir)).toEqual([]);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('refuses a BACKUP_KEEP that is not a positive number', () => {
        const { dir, result } = run({ BACKUP_KEEP: '0' });
        try {
          expect(result.status).toBe(2);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });
    });

    describe('restore.sh (REV-299)', () => {
      const MONGO = 'mongo-20261210T031500Z.archive.gz';
      const STORAGE = 'storage-20261210T031500Z.tar.gz';

      // A fake docker that logs every call and the stdin of `exec -i`; the export prints a file, and an env flag fails a step
      const setup = () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev299-restore-'));
        fs.mkdirSync(path.join(dir, 'bin'));
        fs.mkdirSync(path.join(dir, 'backups'));
        fs.writeFileSync(path.join(dir, 'backups', MONGO), 'MONGO-ARCHIVE-BYTES');
        fs.writeFileSync(path.join(dir, 'backups', STORAGE), 'tar');
        fs.writeFileSync(
          path.join(dir, 'bin/docker'),
          [
            '#!/usr/bin/env bash',
            'echo "$*" >> "$FAKE_LOG"',
            'case "$*" in',
            '  *privacy-reapply*--export*) [ -n "$FAIL_EXPORT" ] && exit 1; echo \'{"version":1,"export":"EXPORT-FILE"}\'; exit 0;;',
            '  *privacy-reapply*--apply*) cat > "$FAKE_DIR/applied.json"; [ -n "$FAIL_APPLY" ] && exit 1; exit 0;;',
            '  *mongorestore*) cat > "$FAKE_DIR/restore-stdin"; exit 0;;',
            'esac',
            'if [ "$1" = exec ] && [ "$2" = revamp-prod-mongo ]; then echo dump-bytes; fi',
            'if [ "$1" = run ]; then for a in "$@"; do case "$a" in /backup/*) echo tar > "$BACKUP_DIR/${a#/backup/}";; esac; done; fi',
            'exit 0',
            '',
          ].join('\n'),
          { mode: 0o755 },
        );
        return dir;
      };
      const run = (
        dir: string,
        args: string[],
        env: Record<string, string> = {},
      ): { status: number | null; stdout: string; stderr: string; calls: string } => {
        const log = path.join(dir, 'docker.log');
        const result = spawnSync('bash', [path.join(rootDir, 'deploy/restore.sh'), ...args], {
          encoding: 'utf-8',
          env: {
            PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
            FAKE_LOG: log,
            FAKE_DIR: dir,
            BACKUP_DIR: path.join(dir, 'backups'),
            TMPDIR: dir,
            HEALTH_RETRY_DELAY: '0',
            FAIL_EXPORT: '',
            FAIL_APPLY: '',
            ...env,
          },
        });
        return {
          status: result.status,
          stdout: result.stdout,
          stderr: result.stderr,
          calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf-8') : '',
        };
      };

      it('refuses without --yes, without a file, with a missing file and with a file that is not a backup', () => {
        const dir = setup();
        try {
          const archive = path.join(dir, 'backups', MONGO);
          const noYes = run(dir, [archive]);
          expect(noYes.status).toBe(2);
          expect(noYes.stderr).toContain('--yes');
          expect(noYes.stdout).toContain('Backup time (UTC): 2026-12-10T03:15:00Z');
          expect(run(dir, ['--yes']).status).toBe(2);
          expect(
            run(dir, ['--yes', path.join(dir, 'backups', 'mongo-missing.archive.gz')]).status,
          ).toBe(1);
          fs.writeFileSync(path.join(dir, 'backups', 'other.gz'), 'x');
          expect(run(dir, ['--yes', path.join(dir, 'backups', 'other.gz')]).stderr).toContain(
            'Not a backup.sh file',
          );
          expect(
            run(dir, ['--yes', archive, path.join(dir, 'backups', 'nope.tar.gz')]).status,
          ).toBe(1);
          expect(run(dir, ['--bogus', archive]).status).toBe(2);
          // Every refusal came before any docker call
          expect(run(dir, [archive]).calls).toBe('');
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('exports from the live API, backs up, stops the apps, restores as revamp_app, then re-applies and starts the workers', () => {
        const dir = setup();
        try {
          const { status, stderr, calls } = run(dir, [
            '--yes',
            path.join(dir, 'backups', MONGO),
            path.join(dir, 'backups', STORAGE),
          ]);
          expect(status, stderr).toBe(0);
          const lines = calls.trim().split('\n');
          const at = (needle: string): number => lines.findIndex((l) => l.includes(needle));
          expect(lines[0]).toContain(
            'exec revamp-prod-api node apps/api/dist/scripts/privacy-reapply.js --export --since 2026-12-10T03:15:00Z',
          );
          // order: export, safety backup, stop, restore, volume, start, apply, workers
          const order = [
            at('--export'),
            at('exec revamp-prod-mongo sh -c mongodump') >= 0
              ? at('exec revamp-prod-mongo sh -c mongodump')
              : at('mongodump'),
            at('stop revamp-prod-workers revamp-prod-api'),
            at('mongorestore'),
            at('-v revamp-prod-minio-data:/target'),
            at('start revamp-prod-api'),
            at('--apply'),
            at('start revamp-prod-workers'),
          ];
          expect(
            order.every((i) => i >= 0),
            JSON.stringify(order),
          ).toBe(true);
          expect([...order].sort((a, b) => a - b)).toEqual(order);
          expect(at('stop revamp-prod-minio')).toBeGreaterThan(-1);
          expect(at('start revamp-prod-minio')).toBeGreaterThan(
            at('-v revamp-prod-minio-data:/target'),
          );
          // The archive and the exported file travel on stdin
          expect(fs.readFileSync(path.join(dir, 'restore-stdin'), 'utf-8')).toBe(
            'MONGO-ARCHIVE-BYTES',
          );
          expect(fs.readFileSync(path.join(dir, 'applied.json'), 'utf-8')).toContain('EXPORT-FILE');
          // The data services are never stopped; the volume is mounted away from /data and read-only for the archive
          expect(calls).not.toMatch(/stop revamp-prod-(mongo|redis)\b/);
          expect(calls).toContain('--network none');
          expect(calls).toContain(`-v ${path.join(dir, 'backups')}:/backup:ro`);
          expect(calls).not.toMatch(/:\/data(\/|:|\s|$)/);
          // The exported file is removed with its directory
          expect(fs.readdirSync(dir).filter((f) => f.startsWith('tmp.'))).toEqual([]);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('reads the password from the secret file inside the container and never puts it in argv', () => {
        const script = fs.readFileSync(path.join(rootDir, 'deploy/restore.sh'), 'utf-8');
        const inner = script.slice(script.indexOf("<< 'INNER'"), script.indexOf('\nINNER\n'));
        expect(inner).toContain('/run/secrets/mongo_app_password');
        expect(inner).toContain('--config "${cfg}"');
        expect(inner).toContain('umask 077');
        expect(inner).toContain('trap \'rm -f "$cfg"\' EXIT');
        expect(inner).toContain('--username revamp_app');
        expect(inner).not.toMatch(/--password|--uri|mongodb:\/\//);
        expect(script).not.toMatch(/\.env|MONGO_[A-Z_]*PASSWORD=|MONGODB_URI/);
        const dir = setup();
        try {
          const { calls } = run(dir, ['--yes', path.join(dir, 'backups', MONGO)]);
          expect(calls).toContain('exec -i revamp-prod-mongo sh -c');
          // (the safety backup that runs first is backup.sh and keeps its own, older command)
          expect(calls.slice(calls.indexOf('exec -i revamp-prod-mongo'))).not.toMatch(
            /--password|--uri/,
          );
          expect(calls).not.toContain('mongo_root_password');
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('stops before changing anything when the export fails, unless --without-erasures', () => {
        const dir = setup();
        try {
          const archive = path.join(dir, 'backups', MONGO);
          const failed = run(dir, ['--yes', archive], { FAIL_EXPORT: '1' });
          expect(failed.status).toBe(1);
          expect(failed.stderr).toContain('nothing was changed');
          expect(failed.calls).not.toMatch(/stop |mongorestore/);
          fs.rmSync(path.join(dir, 'docker.log'), { force: true });
          const skipped = run(dir, ['--yes', '--without-erasures', archive], { FAIL_EXPORT: '1' });
          expect(skipped.status, skipped.stderr).toBe(0);
          expect(skipped.calls).not.toContain('privacy-reapply');
          expect(skipped.calls).toContain('start revamp-prod-workers');
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });

      it('leaves the workers stopped and keeps the file when the re-apply fails', () => {
        const dir = setup();
        try {
          const { status, stderr, calls } = run(dir, ['--yes', path.join(dir, 'backups', MONGO)], {
            FAIL_APPLY: '1',
          });
          expect(status).toBe(1);
          expect(stderr).toContain('Workers stay stopped');
          expect(stderr).toContain('--apply <');
          expect(calls).not.toContain('start revamp-prod-workers');
          const kept = stderr.match(/< (\S+reapply\.json)/)?.[1];
          expect(kept && fs.existsSync(kept)).toBe(true);
          expect(fs.statSync(kept as string).mode & 0o777).toBe(0o600);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });
    });
  });

  describe('Environment Configuration Template (.env.production.example)', () => {
    const content = fs.readFileSync(path.join(rootDir, '.env.production.example'), 'utf-8');
    const value = (key: string): string | undefined =>
      new RegExp(`^${key}=(.*)$`, 'm').exec(content)?.[1];

    it('should contain all required production configuration keys without exposed secrets', () => {
      for (const key of [
        'DASHBOARD_HOST',
        'FILES_HOST',
        'CERTBOT_EMAIL',
        'REGISTRATION_MODE',
        'MONGODB_URI',
        'MONGO_ROOT_PASSWORD',
        'MONGO_APP_PASSWORD',
        'MONGO_READ_PASSWORD',
        'MONGO_ADMIN_PASSWORD',
        'REDIS_URL',
        'REDIS_PASSWORD',
        'S3_ENDPOINT',
        'S3_ACCESS_KEY',
        'S3_SECRET_KEY',
        'S3_PUBLIC_URL',
        'JWT_SECRET',
        'ANTHROPIC_API_KEY',
        'AUDIT_CONCURRENCY',
        'AI_CONCURRENCY',
        'DEPLOY_CONCURRENCY',
      ]) {
        expect(value(key), key).toBeDefined();
      }
      // Every secret is blank in the template: nothing to leak, and deploy.sh refuses to run until it is filled in
      for (const key of [
        'JWT_SECRET',
        'MONGO_ROOT_PASSWORD',
        'MONGO_APP_PASSWORD',
        'MONGO_READ_PASSWORD',
        'MONGO_ADMIN_PASSWORD',
        'REDIS_PASSWORD',
        'S3_ACCESS_KEY',
        'S3_SECRET_KEY',
        'ANTHROPIC_API_KEY',
        'OPENAI_API_KEY',
      ]) {
        expect(value(key), key).toBe('');
      }
      expect(value('REGISTRATION_MODE')).toBe('invite');
      expect(value('S3_FORCE_PATH_STYLE')).toBe('true');
      expect(value('REDIS_TLS')).toBe('false');
      expect(value('AUDIT_CONCURRENCY')).toBe('1');
      // Delivery is simulated (REV-221): no platform-wide email provider
      expect(content).not.toContain('RESEND_API_KEY');
      expect(content).not.toContain('SENDGRID_API_KEY');
      expect(content).not.toContain('EMAIL_PROVIDER');
      // No plain passwords
      expect(content).not.toContain('password123');
      expect(content).not.toContain('supersecret');
    });

    it('uses placeholder host names, never the real server', () => {
      expect(content).not.toContain('sslip.io\n');
      expect(value('DASHBOARD_HOST')).toBe('app.example.com');
      expect(value('FILES_HOST')).toBe('files.example.com');
      expect(value('S3_PUBLIC_URL')).toBe('https://files.example.com/storage');
      expect(value('DASHBOARD_HOST')).not.toBe(value('FILES_HOST'));
    });

    it('keeps the buckets off the dashboard origin', () => {
      expect(new URL(value('S3_PUBLIC_URL')!).host).toBe(value('FILES_HOST'));
      expect(new URL(value('CORS_ORIGIN')!).host).toBe(value('DASHBOARD_HOST'));
    });
  });

  describe('Preflight Diagnostics Script (scripts/verify-production-env.ts)', () => {
    it('checkApiKeys should return diagnostic details', () => {
      const result = checkApiKeys();
      expect(result).toHaveProperty('service', 'API Keys & Secrets');
      expect(['SUCCESS', 'WARNING', 'FAILED']).toContain(result.status);
      expect(result).toHaveProperty('details');
    });

    it('checkJwtSecret fails when the sign-in secret is missing or shorter than 32 characters (REV-206)', () => {
      const original = process.env.JWT_SECRET;
      try {
        delete process.env.JWT_SECRET;
        expect(checkJwtSecret()).toMatchObject({ service: 'JWT secret', status: 'FAILED' });
        process.env.JWT_SECRET = 'x'.repeat(31);
        expect(checkJwtSecret().status).toBe('FAILED');
        process.env.JWT_SECRET = 'x'.repeat(32);
        expect(checkJwtSecret().status).toBe('SUCCESS');
      } finally {
        if (original === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = original;
      }
    });

    it('checkApiKeys warns, and never fails, when no model key is set (REV-211)', () => {
      const keys = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY'] as const;
      const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
      try {
        for (const key of keys) delete process.env[key];
        expect(checkApiKeys()).toMatchObject({ status: 'WARNING' });
        process.env.GEMINI_API_KEY = 'g';
        expect(checkApiKeys().status).toBe('SUCCESS');
      } finally {
        for (const key of keys) {
          if (saved[key] === undefined) delete process.env[key];
          else process.env[key] = saved[key];
        }
      }
    });

    describe('checkProductionSettings (REV-211)', () => {
      const good = {
        DASHBOARD_HOST: 'app.example.com',
        FILES_HOST: 'files.example.com',
        S3_PUBLIC_URL: 'https://files.example.com/storage',
        REDIS_PASSWORD: 'x',
        REGISTRATION_MODE: 'invite',
      };

      it('passes a complete invitation-only setup', () => {
        expect(checkProductionSettings(good).status).toBe('SUCCESS');
      });

      it.each([
        ['no host names', { DASHBOARD_HOST: '', FILES_HOST: '' }],
        [
          'the same host for both',
          { FILES_HOST: 'app.example.com', S3_PUBLIC_URL: 'https://app.example.com/storage' },
        ],
        ['storage on the dashboard host', { S3_PUBLIC_URL: 'https://app.example.com/storage' }],
        ['storage on a third host', { S3_PUBLIC_URL: 'https://other.example.com/storage' }],
        ['no public storage address', { S3_PUBLIC_URL: '' }],
        ['a public storage address that is not a URL', { S3_PUBLIC_URL: 'files.example.com' }],
        ['no Redis password', { REDIS_PASSWORD: '' }],
      ])('fails for %s', (_label, override) => {
        expect(checkProductionSettings({ ...good, ...override }).status).toBe('FAILED');
      });

      it('only warns when sign-up is open', () => {
        expect(checkProductionSettings({ ...good, REGISTRATION_MODE: 'open' }).status).toBe(
          'WARNING',
        );
        const unset = Object.fromEntries(
          Object.entries(good).filter(([key]) => key !== 'REGISTRATION_MODE'),
        );
        expect(checkProductionSettings(unset).status).toBe('WARNING');
      });
    });

    it('checkJwtSecret never prints the secret (REV-206)', () => {
      const original = process.env.JWT_SECRET;
      process.env.JWT_SECRET = 'super-secret-value-that-is-long-enough-123';
      try {
        expect(JSON.stringify(checkJwtSecret())).not.toContain('super-secret-value');
      } finally {
        if (original === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = original;
      }
    });

    it('checkMongoDB should fail gracefully when connection is invalid', async () => {
      const originalUri = process.env.MONGODB_URI;
      process.env.MONGODB_URI = 'mongodb://127.0.0.1:29999/nonexistent';

      const result = await checkMongoDB();
      expect(result.service).toBe('MongoDB');
      expect(result.status).toBe('FAILED');
      expect(result.message).toBeDefined();

      process.env.MONGODB_URI = originalUri;
    }, 10000);

    it('checkRedis should fail gracefully when connection is invalid', async () => {
      const originalUrl = process.env.REDIS_URL;
      const originalHost = process.env.REDIS_HOST;
      const originalPort = process.env.REDIS_PORT;

      process.env.REDIS_URL = 'redis://127.0.0.1:29999';

      const result = await checkRedis();
      expect(result.service).toBe('Redis');
      expect(result.status).toBe('FAILED');

      process.env.REDIS_URL = originalUrl;
      process.env.REDIS_HOST = originalHost;
      process.env.REDIS_PORT = originalPort;
    });

    it('checkS3Storage should return warning when credentials are not configured', async () => {
      const originalEndpoint = process.env.S3_ENDPOINT;
      delete process.env.S3_ENDPOINT;

      const result = await checkS3Storage();
      expect(result.service).toBe('S3 storage');
      expect(result.status).toBe('WARNING');

      process.env.S3_ENDPOINT = originalEndpoint;
    });
  });
});

describe('Stop grace periods (REV-306)', () => {
  /** The services Docker restarts: the one-shots (`restart: 'no'`) and the `scale: 0` base images are exempt */
  const longRunning = (file: string): string[] =>
    Object.keys(loadCompose(file).services).filter((name) =>
      ['unless-stopped', 'always'].includes(resolvedService(file, name).restart),
    );

  it.each(['docker-compose.yml', 'docker-compose.dev.yml', 'docker-compose.prod.yml'])(
    '%s: every long-running service sets stop_grace_period',
    (file) => {
      const services = longRunning(file);
      expect(services.length).toBeGreaterThanOrEqual(3);
      for (const name of services) {
        expect(resolvedService(file, name).stop_grace_period, `${file} ${name}`).toMatch(/^\d+s$/);
      }
    },
  );

  it.each([
    ['docker-compose.yml', 'dashboard', '10s'],
    ['docker-compose.prod.yml', 'dashboard', '10s'],
    ['docker-compose.prod.yml', 'certbot', '10s'],
    ['docker-compose.yml', 'prometheus', '30s'],
    ['docker-compose.yml', 'loki', '30s'],
    ['docker-compose.yml', 'grafana', '15s'],
    ['docker-compose.yml', 'alloy', '15s'],
    ['docker-compose.yml', 'cadvisor', '10s'],
    ['docker-compose.yml', 'docker-socket-proxy', '10s'],
  ])('%s: %s waits the documented %s', (file, name, grace) => {
    expect(resolvedService(file, name).stop_grace_period).toBe(grace);
  });

  it.each(['docker-compose.test.yml', 'docker-compose.debug.yml'])(
    '%s changes no grace period',
    (file) => {
      expect(fs.readFileSync(path.join(ROOT_DIR, file), 'utf-8')).not.toContain(
        'stop_grace_period',
      );
    },
  );
});
