// Helpers for `npm run docker:base`, `docker:build` and `docker:prune` (REV-266).
// Plain Node with no dependencies, the same style as dev-stack.mjs.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const BASE_REPOSITORY = 'revamp-node-base';
/** One base flavor per C library: sharp and msgpackr-extract ship native builds per libc. */
export const BASE_VARIANTS = {
  alpine: 'node:22.24.0-alpine',
  bookworm: 'node:22.24.0-bookworm-slim',
};
export const BASE_ENV = { alpine: 'REVAMP_BASE_ALPINE', bookworm: 'REVAMP_BASE_BOOKWORM' };
export const DEFAULT_REGISTRY = 'ghcr.io/yurykurouski';
export const PROJECT_REPOSITORIES = [
  'revamp-node-base',
  'revamp-api',
  'revamp-workers',
  'revamp-dashboard',
];
export const BASE_DOCKERFILE = 'docker/base/Dockerfile';

const SKIPPED_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  'build',
  '.vite',
  'coverage',
  '__tests__',
]);
const SKIPPED_FILE = /(\.tsbuildinfo|\.spec\.ts|\.test\.ts|\.md|\.log)$|^\.DS_Store$/;

function walk(root, rel, out) {
  const dir = path.join(root, rel);
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const entryRel = `${rel}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) walk(root, entryRel, out);
    } else if (entry.isFile() && !SKIPPED_FILE.test(entry.name)) {
      out.push(entryRel);
    }
  }
}

/** Sorted posix paths (relative to `root`) that go into the base image and so into its hash. */
export function baseInputFiles(root) {
  const files = [];
  for (const name of ['package.json', 'package-lock.json', 'tsconfig.base.json']) {
    if (fs.existsSync(path.join(root, name))) files.push(name);
  }
  const appsDir = path.join(root, 'apps');
  if (fs.existsSync(appsDir)) {
    for (const entry of fs.readdirSync(appsDir, { withFileTypes: true })) {
      const manifest = `apps/${entry.name}/package.json`;
      if (entry.isDirectory() && fs.existsSync(path.join(root, manifest))) files.push(manifest);
    }
  }
  walk(root, 'packages', files);
  walk(root, 'docker/base', files);
  return [...new Set(files)].sort();
}

/** sha256 over every input path and its bytes, then every `variant=imageId`; the first 12 hex characters. */
export function baseHash(root, imageIds) {
  const hash = crypto.createHash('sha256');
  for (const file of baseInputFiles(root)) {
    hash.update(file);
    hash.update('\0');
    hash.update(fs.readFileSync(path.join(root, file)));
    hash.update('\0');
  }
  for (const variant of Object.keys(imageIds).sort())
    hash.update(`${variant}=${imageIds[variant]}\n`);
  return hash.digest('hex').slice(0, 12);
}

export function baseRef(variant, hash, registry) {
  const name = `${BASE_REPOSITORY}:${variant}-${hash}`;
  return registry ? `${registry}/${name}` : name;
}

/** Parses `docker image ls --format '{{json .}}'` output. */
export function parseImageRows(text) {
  return String(text)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const row = JSON.parse(line);
      const iso = String(row.CreatedAt)
        .replace(/\s+[A-Za-z]{2,5}$/, '')
        .replace(/^(\S+) (\S+) ([+-])(\d\d)(\d\d)$/, '$1T$2$3$4:$5');
      return { repository: row.Repository, tag: row.Tag, id: row.ID, createdAt: new Date(iso) };
    });
}

const hex = (id) => String(id).replace(/^sha256:/, '');

function isInUse(row, inUse) {
  const id = hex(row.id);
  return inUse.some((entry) => {
    if (entry === `${row.repository}:${row.tag}`) return true;
    const wanted = hex(entry);
    return (
      wanted.length >= 12 &&
      /^[0-9a-f]+$/.test(wanted) &&
      (id.startsWith(wanted) || wanted.startsWith(id.slice(0, 12)))
    );
  });
}

/**
 * Refs (`repo:tag`) to remove. Per repository and tag family (the tag text before the first '-'), the two
 * newest distinct image IDs stay, with every tag of a kept ID and everything a container uses.
 */
export function selectImagesToRemove(rows, inUse, repositories = PROJECT_REPOSITORIES) {
  const groups = new Map();
  for (const row of rows) {
    if (!repositories.includes(row.repository) || row.tag === '<none>') continue;
    const family = row.tag.includes('-') ? row.tag.slice(0, row.tag.indexOf('-')) : '';
    const key = `${row.repository}\0${family}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const remove = [];
  for (const group of groups.values()) {
    const newestByImage = new Map();
    for (const row of group) {
      const seen = newestByImage.get(row.id);
      if (!seen || row.createdAt > seen) newestByImage.set(row.id, row.createdAt);
    }
    const keep = new Set(
      [...newestByImage.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 2)
        .map(([id]) => id),
    );
    for (const row of group) if (isInUse(row, inUse)) keep.add(row.id);
    for (const row of group) if (!keep.has(row.id)) remove.push(`${row.repository}:${row.tag}`);
  }
  return remove;
}

// ---------------------------------------------------------------------------------------------------------
// Commands (REV-266). Every function takes an injectable runner `run(cmd, args, options)` that returns
// `{ status, stdout, stderr }`, so the tests drive them without Docker.
// ---------------------------------------------------------------------------------------------------------

/** Default runner: runs the command and captures its output. */
export function runCaptured(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  };
}

/** Runner for long builds: the output goes to stderr, so stdout stays clean for `KEY=VALUE` lines. */
export function runStreamed(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    stdio: ['ignore', process.stderr, process.stderr],
    ...options,
  });
  return { status: result.status ?? 1, stdout: '', stderr: '', error: result.error };
}

const note = (message) => console.error(`  ${message}`);
const REPOSITORY_URL = 'https://github.com/yurykurouski/Revamp-dev';

/**
 * The identity of each Node image: the registry digest, so a patched `node:22.24.0-alpine` changes the hash (R3).
 * Without a reachable registry the image name stands in, with a warning.
 */
export function resolveImageIds(run = runCaptured) {
  const ids = {};
  for (const [variant, image] of Object.entries(BASE_VARIANTS)) {
    const result = run('docker', [
      'buildx',
      'imagetools',
      'inspect',
      image,
      '--format',
      '{{json .Manifest.Digest}}',
    ]);
    const digest = result.status === 0 ? String(result.stdout).trim().replace(/^"|"$/g, '') : '';
    if (digest) {
      ids[variant] = digest;
    } else {
      ids[variant] = image;
      note(
        `! could not read the digest of ${image}; the base hash uses the image name, so a patched Node image is not noticed`,
      );
    }
  }
  return ids;
}

function runChecked(run, cmd, args, what) {
  const result = run(cmd, args);
  if (result.status !== 0) throw new Error(`\`${[cmd, ...args].join(' ')}\` failed (${what}).`);
}

/**
 * Makes sure both base flavors exist and returns the refs the compose files take (REVAMP_BASE_ALPINE, ...).
 * Locally the image is looked up and built when missing, and always tagged `<variant>-local`. With `push`
 * the registry is asked first: a base that is already there is reused, a missing one is built and pushed.
 */
export function ensureBase(root, { registry, push = false } = {}, run = runStreamedOrCaptured) {
  const hash = baseHash(root, resolveImageIds(run));
  const refs = {};
  for (const [variant, nodeImage] of Object.entries(BASE_VARIANTS)) {
    const ref = baseRef(variant, hash, push ? (registry ?? DEFAULT_REGISTRY) : undefined);
    const local = `${BASE_REPOSITORY}:${variant}-local`;
    refs[BASE_ENV[variant]] = ref;
    const present = push
      ? run('docker', ['manifest', 'inspect', ref]).status === 0
      : run('docker', ['image', 'inspect', ref]).status === 0;
    if (present) {
      note(push ? `${ref}: reused from the registry` : `${ref}: up to date`);
      if (!push) runChecked(run, 'docker', ['tag', ref, local], 'tag');
      continue;
    }
    note(`${ref}: building`);
    // --pull in both modes: the hash names the registry digest of the Node image, so the build must use that image
    const args = [
      'build',
      '--pull',
      '-f',
      BASE_DOCKERFILE,
      '--build-arg',
      `NODE_IMAGE=${nodeImage}`,
    ];
    // --provenance=false (push only): one manifest per tag, so one GHCR package version and retention cannot split a tag
    if (push)
      args.push(
        '--provenance=false',
        '--label',
        `org.opencontainers.image.source=${REPOSITORY_URL}`,
      );
    args.push('-t', ref);
    if (!push) args.push('-t', local);
    args.push('.');
    runChecked(run, 'docker', args, 'base build');
    if (push) runChecked(run, 'docker', ['push', ref], 'base push');
  }
  return refs;
}

function runStreamedOrCaptured(cmd, args, options) {
  // Build and push stream their progress; every other call needs its output.
  return cmd === 'docker' && ['build', 'push'].includes(args[0])
    ? runStreamed(cmd, args, options)
    : runCaptured(cmd, args, options);
}

/**
 * Removes superseded project images (never with -f), then dangling images and old build cache (unless `caches` is false).
 * Returns the refs it removed.
 */
export function pruneImages(
  { repositories = PROJECT_REPOSITORIES, caches = true } = {},
  run = runCaptured,
) {
  const rows = parseImageRows(run('docker', ['image', 'ls', '--format', '{{json .}}']).stdout);
  const inUse = String(run('docker', ['ps', '-a', '--format', '{{.Image}}']).stdout)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const removed = [];
  for (const ref of selectImagesToRemove(rows, inUse, repositories)) {
    if (run('docker', ['image', 'rm', ref]).status === 0) {
      removed.push(ref);
      note(`removed ${ref}`);
    } else {
      note(`kept ${ref} (docker would not remove it)`);
    }
  }
  // `caches: false` limits the run to the listed repositories (the clean-up test must not touch the shared cache)
  if (caches) {
    run('docker', ['image', 'prune', '-f']);
    run('docker', ['builder', 'prune', '-f', '--filter', 'until=168h']);
  }
  return removed;
}
