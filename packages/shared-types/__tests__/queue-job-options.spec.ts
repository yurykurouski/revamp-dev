import { describe, expect, it } from 'vitest';
import { JOB_RETRY_OPTIONS, QUEUE_JOB_OPTIONS, QUEUE_NAMES } from '../src/index';

describe('QUEUE_JOB_OPTIONS (REV-70)', () => {
  it('has an entry for every queue name', () => {
    expect(Object.keys(QUEUE_JOB_OPTIONS).sort()).toEqual(Object.values(QUEUE_NAMES).sort());
  });

  it.each([
    [QUEUE_NAMES.AUDIT, 3, 3000],
    [QUEUE_NAMES.AI_GENERATION, 3, 5000],
    [QUEUE_NAMES.DEPLOY, 3, 5000],
    [QUEUE_NAMES.EMAIL_DISPATCH, 3, 5000],
    [QUEUE_NAMES.DISCOVERY, 2, 10000],
  ])(
    '%s retries %i times with an exponential backoff of %i ms (blueprint §6)',
    (name, attempts, delay) => {
      expect(QUEUE_JOB_OPTIONS[name].attempts).toBe(attempts);
      expect(QUEUE_JOB_OPTIONS[name]).toHaveProperty('backoff', { type: 'exponential', delay });
    },
  );

  it.each([QUEUE_NAMES.EMAIL_TEST, QUEUE_NAMES.MVP_PAGE, QUEUE_NAMES.OWNER_PREVIEW])(
    '%s has one attempt and no backoff',
    (name) => {
      expect(QUEUE_JOB_OPTIONS[name].attempts).toBe(1);
      expect(QUEUE_JOB_OPTIONS[name]).not.toHaveProperty('backoff');
    },
  );
});

describe('JOB_RETRY_OPTIONS (REV-70)', () => {
  it('keeps the verification and refund policies', () => {
    expect(JOB_RETRY_OPTIONS.VERIFY_PURCHASE).toEqual({
      attempts: 4,
      backoff: { type: 'exponential', delay: 60_000 },
    });
    expect(JOB_RETRY_OPTIONS.PARTIAL_REFUND).toEqual({
      attempts: 5,
      backoff: { type: 'exponential', delay: 30_000 },
    });
  });
});
