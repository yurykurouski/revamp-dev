// REV-179: prints the per-workspace coverage table; in GitHub Actions it also goes to the job summary.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CoverageSummaryError,
  readSummary,
  renderMarkdown,
  summarize,
} from './lib/coverage-summary.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  const markdown = renderMarkdown(
    summarize(readSummary(path.join(rootDir, 'coverage', 'coverage-summary.json')), rootDir),
  );
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
} catch (error) {
  if (!(error instanceof CoverageSummaryError)) throw error;
  console.error(error.message);
  process.exit(1);
}
