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

/** The image's size in bytes, or null when `docker image inspect` fails */
function imageSize(ref) {
  try {
    const out = execFileSync('docker', ['image', 'inspect', '--format', '{{.Size}}', ref], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const bytes = Number(out.trim());
    return Number.isFinite(bytes) && bytes > 0 ? bytes : null;
  } catch {
    return null;
  }
}

const sizes = Object.fromEntries(
  Object.keys(IMAGE_SIZE_BUDGETS_MB).map((repository) => [
    repository,
    imageSize(`${repository}:${tag}`),
  ]),
);
const rows = checkImageSizes(sizes);
const table = formatSizeTable(rows);
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Image sizes (${tag})\n\n${table}\n`);
}

for (const row of rows) {
  if (row.status === 'warn') {
    console.log(`::warning::${row.repository} is within 10 % of its budget`);
  } else if (row.status === 'over') {
    console.log(
      `::error::${row.repository} is over its budget (${row.sizeMb} MB > ${row.budgetMb} MB)`,
    );
  } else if (row.status === 'missing') {
    console.log(
      `::error::${row.repository}:${tag} not found: build it with npm run docker:build (or npm run stack:test for :test)`,
    );
  }
}
process.exitCode = exitCode(rows);
