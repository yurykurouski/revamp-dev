#!/usr/bin/env node
// REV-274: the Gates job of ci.yml. RESULTS holds toJSON(needs); exit 0 when every job succeeded, 1 when not, 2 on bad input.
import { appendFileSync } from 'node:fs';
import { evaluateGateResults, gateSummaryMarkdown } from './lib/gate-results.mjs';

let needs;
try {
  needs = JSON.parse(process.env.RESULTS ?? '');
} catch {
  console.error('RESULTS is missing or is not JSON (expected toJSON(needs)).');
  process.exit(2);
}
if (needs === null || typeof needs !== 'object' || Array.isArray(needs)) {
  console.error('RESULTS must be a JSON object of jobs.');
  process.exit(2);
}

const { ok, lines } = evaluateGateResults(needs);
for (const line of lines) console.log(line);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, gateSummaryMarkdown(needs));
}
if (!ok) {
  console.error(lines.length === 0 ? 'No gate job reported.' : 'A gate job did not succeed.');
  process.exit(1);
}
console.log('All gate jobs passed.');
