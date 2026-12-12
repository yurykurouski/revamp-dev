// REV-273: prints the lint result (errors, warnings, top rules, problems) from reports/eslint.json; in GitHub Actions it also goes to the job summary.
// Optional first argument: the report path (default: reports/eslint.json in the repository root).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LintSummaryError,
  readLintReport,
  renderLintMarkdown,
  summarizeLint,
} from './lib/lint-summary.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  const file = process.argv[2] ?? path.join(rootDir, 'reports', 'eslint.json');
  const summary = summarizeLint(readLintReport(file), rootDir);
  // one plain line per problem, so the log stays readable without the stylish output
  for (const p of summary.problems) {
    console.log(
      `${p.file}:${p.line}:${p.column}  ${p.severity}  ${p.message}  ${p.rule ?? ''}`.trimEnd(),
    );
  }
  const markdown = renderLintMarkdown(summary);
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
} catch (error) {
  if (!(error instanceof LintSummaryError)) throw error;
  console.error(error.message);
  process.exit(1);
}
