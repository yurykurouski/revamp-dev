#!/usr/bin/env node
// REV-305: `npm run docker:size` checks every app image against its size budget and fails when one is over it or missing.
// Flags: --tag <tag> (app image tag, default `local`; CI passes `test`, the images `npm run stack:test` built).
// The table goes to the terminal and, when set, to $GITHUB_STEP_SUMMARY. Plain Node, no dependencies.
// Logic and budgets: scripts/lib/docker-size.mjs.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import {
  IMAGE_SIZE_BUDGETS_MB,
  checkImageSizes,
  exitCode,
  formatSizeTable,
  SIZE_METHOD,
  createTarSizeCounter,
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

/** The apparent size of the files of `ref`, from the export of a container that is created, never started, and removed */
async function exportSize(ref) {
  const id = docker('create', '--pull', 'never', ref).trim();
  try {
    const counter = createTarSizeCounter();
    const child = spawn('docker', ['export', id], { stdio: ['ignore', 'pipe', 'inherit'] });
    const exit = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    exit.catch(() => {}); // awaited below; a failed parse must not leave it unhandled
    try {
      for await (const chunk of child.stdout) counter.write(chunk);
    } catch (error) {
      child.kill();
      throw error;
    }
    const code = await exit;
    if (code !== 0) throw new Error(`\`docker export\` exited with ${code}`);
    return counter.total();
  } finally {
    docker('rm', id);
  }
}

/** The image's size in bytes, or null when there is no image or it cannot be measured */
async function imageSize(repository) {
  const ref = `${repository}:${tag}`;
  try {
    docker('image', 'inspect', '--format', '{{.Id}}', ref);
  } catch {
    return null;
  }
  try {
    return await exportSize(ref);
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

// one after the other: two exports at once would only compete for the disk
const sizes = {};
for (const repository of Object.keys(IMAGE_SIZE_BUDGETS_MB)) {
  sizes[repository] = await imageSize(repository);
}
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
