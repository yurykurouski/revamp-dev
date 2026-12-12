import { describe, expect, it } from 'vitest';
import {
  API_ERROR_CODES,
  LEDGER_ENTRY_TYPES,
  RIGHT_REFUND_CAUSES,
  RIGHT_REFUND_STATUSES,
} from '../src/index';

describe('right refund constants (REV-258)', () => {
  it('RIGHT_REFUND_STATUSES are PENDING, CREATED, SUCCEEDED, FAILED', () => {
    expect([...RIGHT_REFUND_STATUSES]).toEqual(['PENDING', 'CREATED', 'SUCCEEDED', 'FAILED']);
  });

  it('the three partial refund ledger types are ledger entry types', () => {
    for (const t of [
      'PARTIAL_REFUND_CREATED',
      'PARTIAL_REFUND_SUCCEEDED',
      'PARTIAL_REFUND_FAILED',
    ]) {
      expect(LEDGER_ENTRY_TYPES).toContain(t);
    }
  });

  it('OWNER_WITHDRAWAL_INVALID and OWNER_WITHDRAWAL_NOT_ALLOWED are API error codes', () => {
    expect(API_ERROR_CODES).toContain('OWNER_WITHDRAWAL_INVALID');
    expect(API_ERROR_CODES).toContain('OWNER_WITHDRAWAL_NOT_ALLOWED');
  });

  it('RIGHT_REFUND_CAUSES are opt_out and owner_withdrawal', () => {
    expect([...RIGHT_REFUND_CAUSES]).toEqual(['opt_out', 'owner_withdrawal']);
  });
});
