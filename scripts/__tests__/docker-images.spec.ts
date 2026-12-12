import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without type declarations
import * as images from '../lib/docker-images.mjs';

const {
  BASE_DOCKERFILE,
  baseHash,
  baseInputFiles,
  baseRef,
  ensureBase,
  parseImageRows,
  pruneImages,
  resolveImageIds,
  selectImagesToRemove,
} = images;

const repoRoot = path.resolve(__dirname, '..', '..');

let root: string;
const put = (rel: string, content = 'x') => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const IDS = { alpine: 'sha256:aaa', bookworm: 'sha256:bbb' };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'docker-images-'));
  put('package.json');
  put('package-lock.json');
  put('tsconfig.base.json');
  put('apps/api/package.json');
  put('apps/workers/package.json');
  put('apps/api/src/index.ts');
  put('packages/db/src/x.ts');
  put('packages/db/src/__tests__/a.spec.ts');
  put('packages/db/dist/x.js');
  put('packages/db/node_modules/y/index.js');
  put('packages/db/README.md');
  put('docker/base/Dockerfile');
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('baseInputFiles', () => {
  it('lists the files the base image copies and skips the ones .dockerignore drops', () => {
    const files = baseInputFiles(root);
    expect(files).toEqual(
      expect.arrayContaining([
        'package-lock.json',
        'apps/api/package.json',
        'packages/db/src/x.ts',
        'docker/base/Dockerfile',
      ]),
    );
    for (const skipped of [
      'apps/api/src/index.ts',
      'packages/db/src/__tests__/a.spec.ts',
      'packages/db/dist/x.js',
      'packages/db/node_modules/y/index.js',
      'packages/db/README.md',
    ]) {
      expect(files).not.toContain(skipped);
    }
    expect([...files].sort()).toEqual(files);
  });

  it('covers every COPY source of the real base Dockerfile', () => {
    const dockerfile = fs.readFileSync(path.join(repoRoot, BASE_DOCKERFILE), 'utf8');
    const inputs: string[] = baseInputFiles(repoRoot);
    const copies = dockerfile
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^COPY\s/.test(line) && !line.includes('--from'));
    expect(copies.length).toBeGreaterThan(0);
    for (const line of copies) {
      const parts = line.replace(/^COPY\s+(--\S+\s+)*/, '').split(/\s+/);
      const sources = parts.slice(0, -1);
      for (const src of sources) {
        expect(src).not.toMatch(/[*?]/);
        const clean = src.replace(/^\.\//, '').replace(/\/$/, '');
        expect(
          inputs.some((file) => file === clean || file.startsWith(`${clean}/`)),
          `${line}: ${src} is not hashed`,
        ).toBe(true);
      }
    }
  });
});

describe('baseHash', () => {
  it('is 12 hex characters and stable', () => {
    const hash = baseHash(root, IDS);
    expect(hash).toMatch(/^[0-9a-f]{12}$/);
    expect(baseHash(root, IDS)).toBe(hash);
  });

  it.each(['package-lock.json', 'packages/db/src/x.ts', 'apps/workers/package.json'])(
    'changes with %s',
    (rel) => {
      const before = baseHash(root, IDS);
      put(rel, 'changed');
      expect(baseHash(root, IDS)).not.toBe(before);
    },
  );

  it('changes with a Node image id', () => {
    expect(baseHash(root, { ...IDS, alpine: 'sha256:ccc' })).not.toBe(baseHash(root, IDS));
  });

  it.each(['apps/api/src/index.ts', 'packages/db/src/__tests__/a.spec.ts'])('ignores %s', (rel) => {
    const before = baseHash(root, IDS);
    put(rel, 'changed');
    expect(baseHash(root, IDS)).toBe(before);
  });
});

describe('baseRef', () => {
  it('builds the tag with and without a registry', () => {
    expect(baseRef('alpine', 'abc123def456')).toBe('revamp-node-base:alpine-abc123def456');
    expect(baseRef('alpine', 'abc123def456', 'ghcr.io/x')).toBe(
      'ghcr.io/x/revamp-node-base:alpine-abc123def456',
    );
  });
});

describe('parseImageRows', () => {
  it('parses one JSON object per line and skips blank lines', () => {
    const rows = parseImageRows(
      [
        '{"Repository":"revamp-api","Tag":"local","ID":"sha256:aaa111","CreatedAt":"2026-12-10 15:18:11 +0100 CET"}',
        '',
        '{"Repository":"revamp-api","Tag":"old","ID":"sha256:bbb222","CreatedAt":"2026-12-09 10:00:00 +0100 CET"}',
      ].join('\n'),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ repository: 'revamp-api', tag: 'local', id: 'sha256:aaa111' });
    expect(rows[0].createdAt).toBeInstanceOf(Date);
    expect(rows[0].createdAt.getTime()).toBeGreaterThan(rows[1].createdAt.getTime());
  });
});

describe('selectImagesToRemove', () => {
  const row = (repository: string, tag: string, id: string, day: number) => ({
    repository,
    tag,
    id,
    createdAt: new Date(Date.UTC(2026, 11, day)),
  });

  it('keeps the two newest images of a repository', () => {
    const rows = [
      row('revamp-api', 'a', 'sha256:1', 1),
      row('revamp-api', 'b', 'sha256:2', 2),
      row('revamp-api', 'c', 'sha256:3', 3),
      row('revamp-api', 'd', 'sha256:4', 4),
    ];
    expect(selectImagesToRemove(rows, []).sort()).toEqual(['revamp-api:a', 'revamp-api:b']);
  });

  it('counts the alpine and bookworm tag families separately', () => {
    const rows = [1, 2, 3].flatMap((n) => [
      row('revamp-node-base', `alpine-h${n}`, `sha256:a${n}`, n),
      row('revamp-node-base', `bookworm-h${n}`, `sha256:b${n}`, n),
    ]);
    expect(selectImagesToRemove(rows, []).sort()).toEqual([
      'revamp-node-base:alpine-h1',
      'revamp-node-base:bookworm-h1',
    ]);
  });

  it('keeps every tag of a kept image id', () => {
    const rows = [
      row('revamp-node-base', 'alpine-h2', 'sha256:a2', 2),
      row('revamp-node-base', 'alpine-h3', 'sha256:a3', 3),
      row('revamp-node-base', 'alpine-local', 'sha256:a3', 3),
    ];
    expect(selectImagesToRemove(rows, [])).toEqual([]);
  });

  it('keeps an image that is in use by ref or by id prefix', () => {
    const rows = [
      row('revamp-api', 'a', 'sha256:111111111111aaaa', 1),
      row('revamp-api', 'b', 'sha256:222222222222bbbb', 2),
      row('revamp-api', 'c', 'sha256:333333333333cccc', 3),
      row('revamp-api', 'd', 'sha256:444444444444dddd', 4),
    ];
    expect(selectImagesToRemove(rows, ['revamp-api:a']).sort()).toEqual(['revamp-api:b']);
    expect(selectImagesToRemove(rows, ['111111111111']).sort()).toEqual(['revamp-api:b']);
  });

  it('never touches other repositories or untagged rows', () => {
    const rows = [
      row('revamp-mongo', 'x', 'sha256:1', 1),
      row('mongo', '7.0', 'sha256:2', 1),
      row('revamp-api', '<none>', 'sha256:3', 1),
      row('revamp-mongo', 'y', 'sha256:4', 2),
      row('revamp-mongo', 'z', 'sha256:5', 3),
    ];
    expect(selectImagesToRemove(rows, [])).toEqual([]);
  });
});

type Call = { cmd: string; args: string[] };
/** A fake runner: records every call; `answer` returns the result for a call (default: success, no output). */
function fakeRun(
  answer: (line: string) => Partial<{ status: number; stdout: string }> = () => ({}),
) {
  const calls: Call[] = [];
  const run = (cmd: string, args: string[]) => {
    calls.push({ cmd, args });
    return { status: 0, stdout: '', stderr: '', ...answer([cmd, ...args].join(' ')) };
  };
  const lines = () => calls.map((call) => [call.cmd, ...call.args].join(' '));
  return { run, calls, lines };
}

describe('resolveImageIds', () => {
  it('uses the digest of each Node image', () => {
    const fake = fakeRun((line) => ({
      stdout: line.includes(images.BASE_VARIANTS.alpine) ? '"sha256:aaa"\n' : '"sha256:bbb"\n',
    }));
    expect(resolveImageIds(fake.run)).toEqual({ alpine: 'sha256:aaa', bookworm: 'sha256:bbb' });
  });

  it('falls back to the image names when the registry cannot be reached', () => {
    const fake = fakeRun(() => ({ status: 1 }));
    expect(resolveImageIds(fake.run)).toEqual({
      alpine: images.BASE_VARIANTS.alpine,
      bookworm: images.BASE_VARIANTS.bookworm,
    });
  });
});

describe('ensureBase', () => {
  const answerInspect = (present: boolean) => (line: string) => {
    if (line.includes('imagetools')) return { status: 1 };
    if (line.startsWith('docker image inspect') || line.startsWith('docker manifest inspect'))
      return { status: present ? 0 : 1 };
    return {};
  };

  it('locally skips a base that exists and still tags it -local', () => {
    const fake = fakeRun(answerInspect(true));
    const refs = ensureBase(root, {}, fake.run);
    expect(fake.lines().filter((line) => line.startsWith('docker build '))).toEqual([]);
    expect(fake.lines().filter((line) => line.startsWith('docker tag'))).toHaveLength(2);
    expect(refs.REVAMP_BASE_ALPINE).toMatch(/^revamp-node-base:alpine-[0-9a-f]{12}$/);
    expect(refs.REVAMP_BASE_BOOKWORM).toMatch(/^revamp-node-base:bookworm-[0-9a-f]{12}$/);
    expect(
      fake
        .lines()
        .filter((line) => line.startsWith('docker tag'))
        .join('\n'),
    ).toContain('revamp-node-base:alpine-local');
  });

  it('locally builds a missing base once per variant with the hash tag and the -local tag', () => {
    const fake = fakeRun(answerInspect(false));
    ensureBase(root, {}, fake.run);
    const builds = fake.lines().filter((line) => line.startsWith('docker build '));
    expect(builds).toHaveLength(2);
    expect(builds[0]).toContain(`NODE_IMAGE=${images.BASE_VARIANTS.alpine}`);
    expect(builds[0]).toContain('-t revamp-node-base:alpine-local');
    expect(builds[0]).toMatch(/-t revamp-node-base:alpine-[0-9a-f]{12} /);
    expect(builds[1]).toContain(`NODE_IMAGE=${images.BASE_VARIANTS.bookworm}`);
    expect(builds[1]).toContain('-t revamp-node-base:bookworm-local');
    expect(builds[0]).toContain(`-f ${BASE_DOCKERFILE}`);
    for (const build of builds) {
      expect(build).toContain('--pull');
      expect(build).not.toContain('--provenance=false');
    }
  });

  it('with --push reuses a base that is in the registry', () => {
    const fake = fakeRun(answerInspect(true));
    const refs = ensureBase(root, { push: true }, fake.run);
    expect(fake.lines().filter((line) => /^docker (build |push )/.test(line))).toEqual([]);
    expect(refs.REVAMP_BASE_ALPINE).toMatch(
      /^ghcr\.io\/yurykurouski\/revamp-node-base:alpine-[0-9a-f]{12}$/,
    );
  });

  it('with --push builds a missing base with --pull and the source label, then pushes it', () => {
    const fake = fakeRun(answerInspect(false));
    ensureBase(root, { push: true, registry: 'ghcr.io/yurykurouski' }, fake.run);
    const lines = fake.lines();
    const builds = lines.filter((line) => line.startsWith('docker build '));
    expect(builds).toHaveLength(2);
    for (const build of builds) {
      expect(build).toContain('--pull');
      expect(build).toContain('--provenance=false');
      expect(build).toContain(
        '--label org.opencontainers.image.source=https://github.com/yurykurouski/Revamp-dev',
      );
      expect(build).toMatch(
        /-t ghcr\.io\/yurykurouski\/revamp-node-base:(alpine|bookworm)-[0-9a-f]{12}/,
      );
    }
    expect(lines.filter((line) => line.startsWith('docker push '))).toHaveLength(2);
    expect(lines.findIndex((line) => line.startsWith('docker build '))).toBeLessThan(
      lines.findIndex((line) => line.startsWith('docker push ')),
    );
  });

  it('throws when a build fails', () => {
    const fake = fakeRun((line) =>
      line.startsWith('docker build ') ? { status: 1 } : answerInspect(false)(line),
    );
    expect(() => ensureBase(root, {}, fake.run)).toThrow(/docker build/);
  });
});

describe('pruneImages', () => {
  const row = (repository: string, tag: string, id: string, day: number) =>
    JSON.stringify({
      Repository: repository,
      Tag: tag,
      ID: id,
      CreatedAt: `2026-12-0${day} 10:00:00 +0100 CET`,
    });
  const listing = [
    row('revamp-api', 'a', 'sha256:111111111111aaaa', 1),
    row('revamp-api', 'b', 'sha256:222222222222bbbb', 2),
    row('revamp-api', 'c', 'sha256:333333333333cccc', 3),
    row('revamp-api', 'd', 'sha256:444444444444dddd', 4),
    row('revamp-mongo', 'x', 'sha256:555555555555eeee', 1),
  ].join('\n');

  it('removes superseded images without -f, spares the ones containers use, then prunes dangling layers and cache', () => {
    const fake = fakeRun((line) => {
      if (line.startsWith('docker image ls')) return { stdout: listing };
      if (line.startsWith('docker ps')) return { stdout: 'revamp-api:a\nmongo:7.0\n' };
      return {};
    });
    const removed = pruneImages({}, fake.run);
    expect(removed).toEqual(['revamp-api:b']);
    const lines = fake.lines();
    expect(lines).toContain('docker image rm revamp-api:b');
    expect(lines.filter((line) => line.startsWith('docker image rm'))).toHaveLength(1);
    expect(lines.some((line) => /image rm .*-f/.test(line) || /image rm -f/.test(line))).toBe(
      false,
    );
    expect(lines).toContain('docker image prune -f');
    expect(lines).toContain('docker builder prune -f --filter until=168h');
  });

  it('keeps going when one removal fails', () => {
    const fake = fakeRun((line) => {
      if (line.startsWith('docker image ls')) return { stdout: listing };
      if (line === 'docker image rm revamp-api:a') return { status: 1 };
      return {};
    });
    const removed = pruneImages({}, fake.run);
    expect(removed).toEqual(['revamp-api:b']);
    expect(fake.lines()).toContain('docker image rm revamp-api:a');
    expect(fake.lines()).toContain('docker image prune -f');
  });

  it('skips the cache prune when told to', () => {
    const fake = fakeRun((line) => (line.startsWith('docker image ls') ? { stdout: listing } : {}));
    pruneImages({ caches: false }, fake.run);
    expect(fake.lines().some((line) => /prune/.test(line))).toBe(false);
  });

  it('limits itself to the repositories it is given', () => {
    const fake = fakeRun((line) => (line.startsWith('docker image ls') ? { stdout: listing } : {}));
    expect(pruneImages({ repositories: ['revamp-cleanup-test'] }, fake.run)).toEqual([]);
  });
});
