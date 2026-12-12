// REV-273: turns ESLint's JSON report (reports/eslint.json) into a Markdown run summary (plain Node, no dependencies).
import fs from 'node:fs';
import path from 'node:path';
import { escapeMd } from './test-summary.mjs';

export class LintSummaryError extends Error {}

const MAX_RULES = 10;
const MAX_PROBLEMS = 50;
const NO_RULE = '(parse error)';

export function readLintReport(file) {
  if (!fs.existsSync(file)) {
    throw new LintSummaryError(`${file} not found: run \`npm run lint:ci\` first`);
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    throw new LintSummaryError(`${file} is not valid JSON`);
  }
}

export function summarizeLint(results, rootDir) {
  let errors = 0;
  let warnings = 0;
  const rules = new Map();
  const problems = [];
  for (const result of results) {
    const file = path.relative(rootDir, result.filePath).split(path.sep).join('/');
    errors += Math.max(result.errorCount ?? 0, result.fatalErrorCount ?? 0);
    warnings += result.warningCount ?? 0;
    for (const m of result.messages ?? []) {
      const severity = m.severity === 2 ? 'error' : 'warning';
      const rule = m.ruleId ?? null;
      const key = rule ?? NO_RULE;
      const entry = rules.get(key) ?? { rule: key, errors: 0, warnings: 0 };
      if (severity === 'error') entry.errors += 1;
      else entry.warnings += 1;
      rules.set(key, entry);
      problems.push({
        file,
        line: m.line ?? 0,
        column: m.column ?? 0,
        severity,
        rule,
        message: m.message,
      });
    }
  }
  const total = (r) => r.errors + r.warnings;
  return {
    errors,
    warnings,
    files: results.length,
    rules: [...rules.values()].sort((a, b) => total(b) - total(a) || a.rule.localeCompare(b.rule)),
    problems: problems.sort(
      (a, b) =>
        (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1) ||
        a.file.localeCompare(b.file) ||
        a.line - b.line,
    ),
  };
}

export function renderLintMarkdown(summary) {
  const lines = [
    '### Lint',
    '',
    `**${summary.errors} errors, ${summary.warnings} warnings** in ${summary.files} files`,
    '',
  ];
  if (summary.problems.length > 0) {
    lines.push('| Rule | Errors | Warnings |', '|---|---|---|');
    for (const r of summary.rules.slice(0, MAX_RULES)) {
      lines.push(`| ${escapeMd(r.rule)} | ${r.errors} | ${r.warnings} |`);
    }
    lines.push('', '#### Problems', '');
    for (const p of summary.problems.slice(0, MAX_PROBLEMS)) {
      lines.push(
        `- \`${p.file}:${p.line}:${p.column}\` ${p.severity} ${escapeMd(p.message)} ${p.rule === null ? NO_RULE : `(${escapeMd(p.rule)})`}`,
      );
    }
    if (summary.problems.length > MAX_PROBLEMS) {
      lines.push(`- …and ${summary.problems.length - MAX_PROBLEMS} more`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
