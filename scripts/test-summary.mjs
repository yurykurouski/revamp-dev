// REV-273: prints the test count, failed tests and slowest files from reports/vitest.json; in GitHub Actions it also goes to the job summary.
// Optional first argument: the report path (default: reports/vitest.json in the repository root).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TestSummaryError,
  readReport,
  renderTestMarkdown,
  summarizeTests,
} from './lib/test-summary.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  const file = process.argv[2] ?? path.join(rootDir, 'reports', 'vitest.json');
  const markdown = renderTestMarkdown(summarizeTests(readReport(file), rootDir));
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
} catch (error) {
  if (!(error instanceof TestSummaryError)) throw error;
  console.error(error.message);
  process.exit(1);
}
