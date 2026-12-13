#!/usr/bin/env node
// REV-276: node scripts/deploy-summary.mjs <log file>. Writes the deploy table to $GITHUB_STEP_SUMMARY and stdout.
// Never fails the job: the deploy step and the smoke check do.
import fs from 'node:fs';
import { parseDeployLog, renderSummary } from './lib/deploy-summary.mjs';

let text = '';
try {
  text = fs.readFileSync(process.argv[2] ?? '', 'utf8');
} catch {
  // a missing log gives (unknown) cells
}
const markdown = renderSummary(parseDeployLog(text));
console.log(markdown);
if (process.env.GITHUB_STEP_SUMMARY) {
  try {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  } catch (error) {
    console.error(`Could not write the step summary: ${error}`);
  }
}
