#!/usr/bin/env node
// REV-266: `npm run docker:base`, `docker:build` and `docker:prune`.
//   base   builds the shared base images when their content hash is new (or reuses them) and prints
//          `REVAMP_BASE_ALPINE=<ref>` and `REVAMP_BASE_BOOKWORM=<ref>` on stdout; every log goes to stderr, so CI
//          can append stdout to $GITHUB_ENV. Flags: --push (use and fill the registry), --registry <host/path>.
//   build  builds the three app images of the full stack from the base, then removes superseded images.
//   prune  removes superseded images of this project (keeps what a container uses and the newest two per
//          repository and flavor), dangling images and build cache older than a week.
//          Flag: --repositories a,b (default: the project's four repositories; with it, nothing else is pruned).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROJECT_REPOSITORIES,
  baseHash,
  ensureBase,
  pruneImages,
  resolveImageIds,
  runStreamed,
} from './lib/docker-images.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE =
  'Usage: node scripts/docker-images.mjs <base|build|prune> [--push] [--registry <host/path>] [--repositories a,b]';

const [command, ...flags] = process.argv.slice(2);
const flagValue = (name) => {
  const index = flags.indexOf(name);
  return index === -1 ? undefined : flags[index + 1];
};

try {
  if (command === 'base') {
    const refs = ensureBase(root, {
      push: flags.includes('--push'),
      registry: flagValue('--registry'),
    });
    for (const [key, value] of Object.entries(refs)) console.log(`${key}=${value}`);
  } else if (command === 'build') {
    const hash = baseHash(root, resolveImageIds());
    console.error(`Building the full stack images from base ${hash}`);
    const result = runStreamed('docker', ['compose', '-f', 'docker-compose.full.yml', 'build'], {
      cwd: root,
      env: { ...process.env, REVAMP_BASE_HASH: hash },
    });
    if (result.status !== 0)
      throw new Error('`docker compose -f docker-compose.full.yml build` failed.');
    pruneImages();
  } else if (command === 'prune') {
    const custom = flagValue('--repositories')?.split(',').filter(Boolean);
    // With --repositories only those images are touched: no dangling-image or build-cache prune
    const removed = pruneImages({ repositories: custom ?? PROJECT_REPOSITORIES, caches: !custom });
    console.error(`Removed ${removed.length} superseded image${removed.length === 1 ? '' : 's'}.`);
  } else {
    console.error(USAGE);
    process.exit(2);
  }
} catch (error) {
  console.error(`\n✗ ${error.message}`);
  process.exit(1);
}
