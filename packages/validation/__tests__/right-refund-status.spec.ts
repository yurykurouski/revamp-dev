import { describe, expect, it } from 'vitest';
import { RIGHT_REFUND_STATUSES } from '@revamp/shared-types';
import { RIGHT_REFUND_TRANSITIONS, canRightRefundTransition, rightRefundStatusesInto } from '../src/index';

describe('right refund status table (REV-258)', () => {
  it('PENDING moves to CREATED or FAILED; CREATED to SUCCEEDED or FAILED; SUCCEEDED and FAILED are final', () => {
    expect(RIGHT_REFUND_TRANSITIONS.PENDING).toEqual(['CREATED', 'FAILED']);
    expect(RIGHT_REFUND_TRANSITIONS.CREATED).toEqual(['SUCCEEDED', 'FAILED']);
    expect(RIGHT_REFUND_TRANSITIONS.SUCCEEDED).toEqual([]);
    expect(RIGHT_REFUND_TRANSITIONS.FAILED).toEqual([]);
  });

  it('rightRefundStatusesInto(CREATED) is PENDING only', () => {
    expect(rightRefundStatusesInto('CREATED')).toEqual(['PENDING']);
  });

  it('rightRefundStatusesInto(FAILED) is PENDING and CREATED', () => {
    expect(rightRefundStatusesInto('FAILED')).toEqual(['PENDING', 'CREATED']);
  });

  it('rightRefundStatusesInto(SUCCEEDED) is CREATED only', () => {
    expect(rightRefundStatusesInto('SUCCEEDED')).toEqual(['CREATED']);
  });

  it('canRightRefundTransition refuses an unknown status', () => {
    expect(canRightRefundTransition('NOPE', 'CREATED')).toBe(false);
    expect(canRightRefundTransition(null, 'CREATED')).toBe(false);
    expect(canRightRefundTransition(undefined, 'CREATED')).toBe(false);
    expect(canRightRefundTransition('PENDING', 'SUCCEEDED')).toBe(false);
  });

  it('every status has an entry', () => {
    expect(Object.keys(RIGHT_REFUND_TRANSITIONS).sort()).toEqual([...RIGHT_REFUND_STATUSES].sort());
  });
});
