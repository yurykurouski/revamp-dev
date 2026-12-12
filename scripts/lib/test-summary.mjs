// REV-273: turns Vitest's JSON report (reports/vitest.json) into a Markdown run summary (plain Node, no dependencies).
import fs from 'node:fs';
import path from 'node:path';

export class TestSummaryError extends Error {}

const MAX_REASON = 200;
const MAX_FAILURES = 30;
const SLOWEST = 5;

/** Escapes text that is inserted into Markdown (table cells, bullets) and flattens newlines. */
export function escapeMd(text) {
  return String(text)
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** `1.5 s` below a minute, `2 min 5 s` from one minute on. */
export function formatDuration(ms) {
  if (ms >= 60000) {
    const total = Math.round(ms / 1000);
    return `${Math.floor(total / 60)} min ${total % 60} s`;
  }
  return `${(ms / 1000).toFixed(1)} s`;
}

export function readReport(file) {
  if (!fs.existsSync(file)) {
    throw new TestSummaryError(`${file} not found: run \`npm run test:coverage\` first`);
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    throw new TestSummaryError(`${file} is not valid JSON`);
  }
}

const firstLine = (text) => {
  const line = String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '');
  return (line ?? '').slice(0, MAX_REASON);
};

export function summarizeTests(report, rootDir) {
  const results = report.testResults ?? [];
  const rel = (file) => path.relative(rootDir, file).split(path.sep).join('/');
  const start = report.startTime ?? Math.min(...results.map((r) => r.startTime));
  const end = results.length ? Math.max(...results.map((r) => r.endTime)) : start;
  const totals = {
    passed: report.numPassedTests ?? 0,
    failed: report.numFailedTests ?? 0,
    skipped: report.numPendingTests ?? 0,
    todo: report.numTodoTests ?? 0,
    files: results.length,
    durationMs: Math.max(0, end - start),
  };
  const failures = [];
  for (const result of results) {
    const failedAssertions = (result.assertionResults ?? []).filter((a) => a.status === 'failed');
    for (const a of failedAssertions) {
      failures.push({
        file: rel(result.name),
        name: a.fullName ?? a.title,
        reason: firstLine(a.failureMessages?.[0]),
      });
    }
    if (failedAssertions.length === 0 && result.status === 'failed') {
      failures.push({
        file: rel(result.name),
        name: null,
        reason: firstLine(result.message) || 'failed without a message in the report',
      });
    }
  }
  const slowest = results
    .map((r) => ({ file: rel(r.name), ms: r.endTime - r.startTime }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, SLOWEST);
  return { totals, failures, slowest };
}

export function renderTestMarkdown(summary) {
  const t = summary.totals;
  const lines = [
    '### Tests',
    '',
    `**${t.passed} tests passed**, ${t.failed} failed, ${t.skipped} skipped, ${t.todo} todo, in ${t.files} files (${formatDuration(t.durationMs)})`,
    '',
  ];
  if (summary.failures.length > 0) {
    lines.push(`#### Failed tests (${summary.failures.length})`, '');
    for (const f of summary.failures.slice(0, MAX_FAILURES)) {
      const where = f.name === null ? `\`${f.file}\`` : `\`${f.file}\` › ${escapeMd(f.name)}`;
      lines.push(`- ${where}: ${escapeMd(f.reason)}`);
    }
    if (summary.failures.length > MAX_FAILURES) {
      lines.push(`- …and ${summary.failures.length - MAX_FAILURES} more`);
    }
    lines.push('');
  }
  lines.push('#### Slowest files', '', '| File | Time |', '|---|---|');
  for (const s of summary.slowest) lines.push(`| ${escapeMd(s.file)} | ${formatDuration(s.ms)} |`);
  lines.push('');
  return lines.join('\n');
}
