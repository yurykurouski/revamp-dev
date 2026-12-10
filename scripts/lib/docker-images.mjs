// Helpers for `npm run docker:base`, `docker:build` and `docker:prune` (REV-266).
// Plain Node with no dependencies, the same style as dev-stack.mjs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const BASE_REPOSITORY = 'revamp-node-base';
/** One base flavor per C library: sharp and msgpackr-extract ship native builds per libc. */
export const BASE_VARIANTS = { alpine: 'node:22-alpine', bookworm: 'node:22-bookworm-slim' };
export const BASE_ENV = { alpine: 'REVAMP_BASE_ALPINE', bookworm: 'REVAMP_BASE_BOOKWORM' };
export const DEFAULT_REGISTRY = 'ghcr.io/yurykurouski';
export const PROJECT_REPOSITORIES = ['revamp-node-base', 'revamp-api', 'revamp-workers', 'revamp-dashboard'];
export const BASE_DOCKERFILE = 'docker/base/Dockerfile';

const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'build', '.vite', 'coverage', '__tests__']);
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
  for (const variant of Object.keys(imageIds).sort()) hash.update(`${variant}=${imageIds[variant]}\n`);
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
    return wanted.length >= 12 && /^[0-9a-f]+$/.test(wanted) && (id.startsWith(wanted) || wanted.startsWith(id.slice(0, 12)));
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
    const keep = new Set([...newestByImage.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([id]) => id));
    for (const row of group) if (isInUse(row, inUse)) keep.add(row.id);
    for (const row of group) if (!keep.has(row.id)) remove.push(`${row.repository}:${row.tag}`);
  }
  return remove;
}
