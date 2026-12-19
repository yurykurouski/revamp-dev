import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// REV-294: the accounting records are kept for five years and no code deletes them (the Privacy Notice, section 5):
// the ledger, reservations, refunds, lots and contact rights. (The suppression list is not scanned: an owner's consent
// deletes the entry of the address it opts back in, REV-257; no retention rule touches it.) A retention sweep or an erase may
// delete a lead, an owner request or their children, never one of these. Scans every non-test source file of `apps` and
// `packages` for a delete call on those models.
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const SCANNED = ['apps', 'packages'];
const KEPT_MODELS = ['LedgerEntry', 'LotReservation', 'RightRefund', 'Lot', 'ContactRight'];
const DELETE_CALLS = [
  'deleteMany',
  'deleteOne',
  'findOneAndDelete',
  'findByIdAndDelete',
  'findOneAndRemove',
  'findByIdAndRemove',
  'remove',
  'bulkWrite',
  'drop',
];
export const DELETE_ON_KEPT_MODEL = new RegExp(
  `\\b(${KEPT_MODELS.join('|')})\\s*\\.\\s*(?:collection\\s*\\.\\s*)?(${DELETE_CALLS.join('|')})\\b`,
);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (['node_modules', 'dist', '__tests__', 'coverage'].includes(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(spec|test)\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

describe('retention guard (REV-294)', () => {
  it('no source file deletes a ledger entry, reservation, refund, lot or contact right', () => {
    const offenders: string[] = [];
    for (const top of SCANNED)
      for (const file of sourceFiles(join(ROOT, top))) {
        const source = readFileSync(file, 'utf8');
        source.split('\n').forEach((line, index) => {
          if (DELETE_ON_KEPT_MODEL.test(line))
            offenders.push(
              `${relative(ROOT, file).split(sep).join('/')}:${index + 1}: ${line.trim()}`,
            );
        });
      }
    expect(offenders).toEqual([]);
  });

  it('the pattern catches a delete on a kept model and ignores the others', () => {
    for (const bad of [
      'await LedgerEntry.deleteMany({});',
      'LotReservation.deleteOne({ _id })',
      'await RightRefund.collection.drop()',
      'ContactRight .bulkWrite(ops)',
    ])
      expect(DELETE_ON_KEPT_MODEL.test(bad), bad).toBe(true);
    for (const fine of [
      'await Lead.deleteMany({})',
      'await PlatformEmail.deleteMany({ ownerRequestId })',
      'LedgerEntry.create({})',
      'await Lot.find({})',
      'LotReservationSchema.index({})',
    ])
      expect(DELETE_ON_KEPT_MODEL.test(fine), fine).toBe(false);
  });
});
