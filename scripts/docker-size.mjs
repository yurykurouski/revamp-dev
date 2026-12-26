#!/usr/bin/env node
// REV-305: `npm run docker:size` checks every app image against its size budget and fails when one is over it or missing.
// Flags: --tag <tag> (app image tag, default `local`; CI passes `test`, the images `npm run stack:test` built).
// The table goes to the terminal and, when set, to $GITHUB_STEP_SUMMARY. Plain Node, no dependencies.
// Logic and budgets: scripts/lib/docker-size.mjs.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import {
  IMAGE_SIZE_BUDGETS_MB,
  checkImageSizes,
  exitCode,
  formatSizeTable,
  SIZE_METHOD,
  unpackedSize,
} from './lib/docker-size.mjs';

const args = process.argv.slice(2);
let tag = 'local';
const tagIndex = args.indexOf('--tag');
if (tagIndex !== -1) {
  tag = args[tagIndex + 1];
  if (!tag || tag.startsWith('--')) {
    console.error('--tag needs a value');
    process.exit(2);
  }
}

const docker = (...command) =>
  execFileSync('docker', command, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });

/** Why an image that exists has no size */
const unmeasured = {};

/** The image's unpacked size in bytes, or null when there is no image or it cannot be measured */
function imageSize(repository) {
  const ref = `${repository}:${tag}`;
  let inspected;
  try {
    inspected = Number(docker('image', 'inspect', '--format', '{{.Size}}', ref).trim());
  } catch {
    return null;
  }
  try {
    return unpackedSize(
      docker('history', '--no-trunc', '--human=false', '--format', '{{.Size}}', ref),
      inspected,
    );
  } catch (error) {
    unmeasured[repository] = error.message;
    return null;
  }
}

function storageDriver() {
  try {
    return docker('info', '--format', '{{.Driver}}').trim();
  } catch {
    return 'unknown';
  }
}

const sizes = Object.fromEntries(
  Object.keys(IMAGE_SIZE_BUDGETS_MB).map((repository) => [repository, imageSize(repository)]),
);
const rows = checkImageSizes(sizes);
const table = formatSizeTable(rows);
const method = `Method: ${SIZE_METHOD}; storage driver: ${storageDriver()}`;
console.log(`${method}\n\n${table}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### Image sizes (${tag})\n\n${method}\n\n${table}\n`,
  );
}

for (const row of rows) {
  if (row.status === 'warn') {
    console.log(`::warning::${row.repository} is within 10 % of its budget`);
  } else if (row.status === 'over') {
    console.log(
      `::error::${row.repository} is over its budget (${row.sizeMb} MB > ${row.budgetMb} MB)`,
    );
  } else if (row.status === 'missing' && unmeasured[row.repository]) {
    console.log(`::error::${row.repository}:${tag} not measured: ${unmeasured[row.repository]}`);
  } else if (row.status === 'missing') {
    console.log(
      `::error::${row.repository}:${tag} not found: build it with npm run docker:build (or npm run stack:test for :test)`,
    );
  }
}
process.exitCode = exitCode(rows);
