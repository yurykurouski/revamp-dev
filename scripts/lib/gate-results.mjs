// REV-274: the result of the parallel gate jobs. Plain Node, no dependencies (like the other scripts).

/**
 * `needs` is the `needs` context of the Gates job: `{ <job id>: { result, outputs } }`.
 * ok only when every listed job succeeded; failure, cancelled and skipped all fail, and so does no job at all.
 */
export function evaluateGateResults(needs) {
  const jobs = Object.entries(needs ?? {});
  const lines = jobs.map(([name, job]) => `${name}: ${String(job?.result)}`);
  const ok = jobs.length > 0 && jobs.every(([, job]) => job?.result === 'success');
  return { ok, lines };
}

/** The same results as a Markdown table for the job summary */
export function gateSummaryMarkdown(needs) {
  const rows = Object.entries(needs ?? {}).map(
    ([name, job]) =>
      `| ${name} | ${job?.result === 'success' ? 'passed' : 'FAILED'} | ${String(job?.result)} |`,
  );
  return ['### Gates', '', '| Job | Outcome | Result |', '|---|---|---|', ...rows, ''].join('\n');
}
