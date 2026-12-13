// REV-276: turns the `DEPLOY_RESULT key=value` lines of deploy/deploy.sh (and the job's `SMOKE_RESULT pass|fail`) into
// the Markdown table of the job summary. Plain Node, no dependencies.

export function parseDeployLog(text) {
  const result = {};
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    const kv = /^DEPLOY_RESULT ([a-z_]+)=(.*)$/.exec(line);
    if (kv) result[kv[1]] = kv[2].trim();
    const smoke = /^SMOKE_RESULT (pass|fail)$/.exec(line);
    if (smoke) result.smoke = smoke[1];
  }
  return result;
}

const UNKNOWN = '(unknown)';

function sentence(outcome, previous) {
  switch (outcome) {
    case 'rolled_back':
      return `Rolled back: release ${previous} is running again.`;
    case 'rollback_failed':
      return 'Rollback failed: the previous release is not healthy either.';
    case 'failed_before_switch':
      return `Failed before the switch: release ${previous} was not touched.`;
    case 'failed_no_previous':
      return 'Failed, and there was no previous release to go back to.';
    default:
      return '';
  }
}

export function renderSummary(parsed) {
  const code = (v) => (v ? `\`${v}\`` : UNKNOWN);
  const plain = (v) => v || UNKNOWN;
  const lines = [
    '### Deploy',
    '| Release | Previous | Migrations | Outcome | Public check |',
    '|---|---|---|---|---|',
    `| ${code(parsed.release)} | ${code(parsed.previous)} | ${plain(parsed.migrations)} | ${plain(parsed.outcome)} | ${parsed.smoke ?? 'not run'} |`,
  ];
  const text = sentence(parsed.outcome, parsed.previous ?? UNKNOWN);
  if (text) lines.push('', text);
  return `${lines.join('\n')}\n`;
}
