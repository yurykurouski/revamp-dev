import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// REV-297: an email address reaches the logs only through maskEmail (@revamp/db). The scan parses every
// non-test source file of the API, the workers and the db package and flags a console call that carries
// an identifier or property named like an address, unless it sits inside a maskEmail(...) call.
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const SCANNED = ['apps/api/src', 'apps/workers/src', 'packages/db/src'];
const CONSOLE_METHODS = new Set(['log', 'info', 'warn', 'error', 'debug']);
const ADDRESS_NAME = /(email|recipient|^to$|address)/i;

/**
 * Allow-list: `file:expression`, each with the reason. `sender.address` is the studio's own sending
 * address, a business identity and not a person's data. Never widen the pattern instead.
 */
const ALLOWED: Record<string, string> = {
  'apps/workers/src/workers/email.worker.ts:sender.address':
    "the studio's own sender address (business identity, REV-221)",
  'apps/api/src/scripts/migrate-contact-rights.ts:report.addressesToSuppress':
    'a count of address hashes, not an address',
  'apps/api/src/scripts/migrate-lead-statuses.ts:to':
    'the target lead status of the migration, not a recipient',
};

interface Offender {
  line: number;
  expression: string;
}

/** Console calls in `source` that interpolate an address-like name outside maskEmail(...) */
function findUnmaskedAddressLogs(source: string, fileName = 'x.ts'): Offender[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const offenders: Offender[] = [];

  const isConsoleCall = (n: ts.Node): n is ts.CallExpression =>
    ts.isCallExpression(n) &&
    ts.isPropertyAccessExpression(n.expression) &&
    ts.isIdentifier(n.expression.expression) &&
    n.expression.expression.text === 'console' &&
    CONSOLE_METHODS.has(n.expression.name.text);

  const isMaskCall = (n: ts.Node): boolean =>
    ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'maskEmail';

  const inspect = (n: ts.Node): void => {
    if (isMaskCall(n)) return; // everything inside maskEmail(...) is masked
    if (ts.isPropertyAccessExpression(n)) {
      if (ADDRESS_NAME.test(n.name.text)) {
        offenders.push({
          line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
          expression: n.getText(sf),
        });
        return;
      }
    } else if (ts.isIdentifier(n)) {
      const parent = n.parent;
      // The name part of `a.b` is handled above; the left side `a` is still an identifier to check
      const isPropName = ts.isPropertyAccessExpression(parent) && parent.name === n;
      if (!isPropName && ADDRESS_NAME.test(n.text)) {
        offenders.push({
          line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
          expression: n.text,
        });
      }
      return;
    }
    ts.forEachChild(n, inspect);
  };

  const visit = (n: ts.Node): void => {
    if (isConsoleCall(n)) {
      n.arguments.forEach(inspect);
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return offenders;
}

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '__tests__') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else if (name.endsWith('.ts') && !name.endsWith('.spec.ts') && !name.endsWith('.d.ts'))
      files.push(full);
  }
  return files;
}

describe('findUnmaskedAddressLogs (REV-297)', () => {
  it('flags a raw address in a template, also over several lines', () => {
    const src = 'console.log(\n  `sent to ${recipientEmail}`,\n);';
    expect(findUnmaskedAddressLogs(src)).toEqual([{ line: 2, expression: 'recipientEmail' }]);
  });
  it('flags property accesses and plain arguments', () => {
    expect(findUnmaskedAddressLogs('console.error("x", data.to);')).toHaveLength(1);
    expect(findUnmaskedAddressLogs('console.warn(user.email);')).toHaveLength(1);
    expect(findUnmaskedAddressLogs('console.info("a" + address);')).toHaveLength(1);
  });
  it('accepts an address inside maskEmail', () => {
    expect(findUnmaskedAddressLogs('console.log(`to ${maskEmail(data.to)}`);')).toEqual([]);
  });
  it('ignores words in the text and calls that are not console logs', () => {
    expect(findUnmaskedAddressLogs('console.log("no email here");')).toEqual([]);
    expect(findUnmaskedAddressLogs('send(recipientEmail);')).toEqual([]);
  });
});

describe('no raw address in application logs (REV-297)', () => {
  it('every console call masks an address through maskEmail', () => {
    const offenders: string[] = [];
    for (const dir of SCANNED) {
      for (const file of walk(join(ROOT, dir))) {
        const rel = relative(ROOT, file).split(sep).join('/');
        for (const o of findUnmaskedAddressLogs(readFileSync(file, 'utf8'), file)) {
          if (ALLOWED[`${rel}:${o.expression}`]) continue;
          offenders.push(`${rel}:${o.line}  ${o.expression}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
