import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  LEAD_STATUSES,
  LOT_STATUSES,
  RIGHT_REFUND_STATUSES,
  type LeadStatus,
} from '@revamp/shared-types';
import {
  INBOUND_GRANT_REOPENABLE,
  LEAD_TRANSITIONS,
  LOT_LIVE_STATUSES,
  LOT_TRANSITIONS,
  OUTREACH_APPROVABLE_STATUSES,
  OUTREACH_REJECTABLE_STATUSES,
  RIGHT_REFUND_TRANSITIONS,
  canApproveOutreach,
  canLotTransition,
  canRejectLead,
  canRightRefundTransition,
  canTransition,
  leadStatusesInto,
  lotStatusesInto,
  rightRefundStatusesInto,
} from '../src/index.js';

// REV-215: the three state machines checked as properties, not as hand-picked edges. fast-check draws 100 cases per
// property with a random seed; a failure prints the seed and the shrunk counterexample, so it can be replayed.

/** Anything but a status: random text, the names an object has by default, and the empty values */
const notAStatus = (statuses: readonly string[]) =>
  fc
    .oneof(
      fc.string(),
      fc.constantFrom('__proto__', 'constructor', 'toString', 'hasOwnProperty', '', ' '),
      fc.constantFrom(...statuses).map((s) => s.toLowerCase()),
    )
    .filter((s) => !statuses.includes(s));

interface Machine<S extends string> {
  name: string;
  statuses: readonly S[];
  table: Readonly<Record<S, readonly S[]>>;
  can: (from: string | null | undefined, to: S) => boolean;
  into: (to: S) => S[];
}

/** The statuses a walk can reach: `steps` picks an allowed edge at each move (an index into the exits) */
function walk<S extends string>(
  table: Readonly<Record<S, readonly S[]>>,
  start: S,
  steps: readonly number[],
): S[] {
  const path: S[] = [start];
  let at = start;
  for (const pick of steps) {
    const exits = table[at];
    if (exits.length === 0) break;
    at = exits[pick % exits.length];
    path.push(at);
  }
  return path;
}

function reachableFrom<S extends string>(
  table: Readonly<Record<S, readonly S[]>>,
  start: S,
): Set<S> {
  const seen = new Set<S>([start]);
  const queue: S[] = [start];
  while (queue.length > 0) {
    const at = queue.shift() as S;
    for (const next of table[at]) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

const walkSteps = fc.array(fc.nat(), { maxLength: 40 });

function sharedProperties<S extends string>(m: Machine<S>): void {
  const status = fc.constantFrom(...m.statuses);

  describe(`${m.name}: properties every status table has`, () => {
    it('the sources of a target are exactly the statuses that can move to it', () => {
      fc.assert(
        fc.property(status, (to) => {
          const into = m.into(to);
          expect(new Set(into)).toEqual(new Set(m.statuses.filter((from) => m.can(from, to))));
          expect(new Set(into).size).toBe(into.length);
        }),
      );
    });

    it('agrees with the table, for every pair', () => {
      fc.assert(
        fc.property(status, status, (from, to) => {
          expect(m.can(from, to)).toBe(m.table[from].includes(to));
          expect(m.into(to).includes(from)).toBe(m.can(from, to));
        }),
      );
    });

    it('rejects a string that is not a status, null and undefined', () => {
      fc.assert(
        fc.property(notAStatus(m.statuses), status, (from, to) => {
          expect(m.can(from, to)).toBe(false);
        }),
      );
      fc.assert(
        fc.property(fc.constantFrom(null, undefined), status, (from, to) => {
          expect(m.can(from, to)).toBe(false);
        }),
      );
    });

    it('lists no status as its own next status', () => {
      fc.assert(
        fc.property(status, (s) => {
          expect(m.table[s]).not.toContain(s);
        }),
      );
    });

    it('has a row for every status and only known statuses in the rows', () => {
      expect(new Set(Object.keys(m.table))).toEqual(new Set(m.statuses));
      fc.assert(
        fc.property(status, (s) => {
          for (const next of m.table[s]) expect(m.statuses).toContain(next);
          expect(new Set(m.table[s]).size).toBe(m.table[s].length);
        }),
      );
    });

    it('a walk of allowed moves only ever makes allowed moves', () => {
      fc.assert(
        fc.property(status, walkSteps, (start, steps) => {
          const path = walk(m.table, start, steps);
          for (let i = 1; i < path.length; i++) expect(m.can(path[i - 1], path[i])).toBe(true);
        }),
      );
    });
  });
}

describe('lead state machine (properties)', () => {
  sharedProperties<LeadStatus>({
    name: 'lead',
    statuses: LEAD_STATUSES,
    table: LEAD_TRANSITIONS,
    can: canTransition,
    into: (to) => leadStatusesInto(to),
  });

  const status = fc.constantFrom(...LEAD_STATUSES);

  it('includeSelf is the sources plus the target itself', () => {
    fc.assert(
      fc.property(status, (to) => {
        const plain = leadStatusesInto(to);
        const withSelf = leadStatusesInto(to, { includeSelf: true });
        expect(new Set(withSelf)).toEqual(new Set([...plain, to]));
        expect(withSelf).toContain(to);
      }),
    );
  });

  it('every status is reachable from QUEUED', () => {
    expect(reachableFrom(LEAD_TRANSITIONS, 'QUEUED')).toEqual(new Set(LEAD_STATUSES));
  });

  it('UNSUBSCRIBED is one move away from every status it is not already, whatever the walk', () => {
    fc.assert(
      fc.property(walkSteps, (steps) => {
        const at = walk(LEAD_TRANSITIONS, 'QUEUED', steps).at(-1) as LeadStatus;
        if (at === 'UNSUBSCRIBED') return;
        expect(canTransition(at, 'UNSUBSCRIBED')).toBe(true);
      }),
    );
    for (const s of LEAD_STATUSES) {
      if (s !== 'UNSUBSCRIBED') expect(canTransition(s, 'UNSUBSCRIBED')).toBe(true);
    }
  });

  it('ENGAGED and REJECTED leave only to UNSUBSCRIBED; UNSUBSCRIBED leaves only to AUDITED, the inbound grant', () => {
    expect(LEAD_TRANSITIONS.ENGAGED).toEqual(['UNSUBSCRIBED']);
    expect(LEAD_TRANSITIONS.REJECTED).toEqual(['UNSUBSCRIBED']);
    expect(LEAD_TRANSITIONS.UNSUBSCRIBED).toEqual(['AUDITED']);
    fc.assert(
      fc.property(status, (from) => {
        expect(canTransition(from, 'AUDITED') && from === 'UNSUBSCRIBED').toBe(
          INBOUND_GRANT_REOPENABLE.includes(from),
        );
      }),
    );
  });

  it('never goes back to a status before SENT after SENT, unless the inbound grant reopens it', () => {
    const beforeSent = new Set<LeadStatus>([
      'QUEUED',
      'AUDITING',
      'AUDIT_FAILED',
      'AUDITED',
      'GENERATING',
      'NEEDS_APPROVAL',
      'SCHEDULED',
    ]);
    fc.assert(
      fc.property(walkSteps, (steps) => {
        const path = walk(LEAD_TRANSITIONS, 'SENT', steps);
        let reopened = false;
        for (let i = 1; i < path.length; i++) {
          if (path[i - 1] === 'UNSUBSCRIBED' && path[i] === 'AUDITED') reopened = true;
          if (!reopened) expect(beforeSent.has(path[i])).toBe(false);
        }
      }),
    );
  });

  it('can approve and reject exactly where the table says, for any text', () => {
    fc.assert(
      fc.property(fc.oneof(status, notAStatus(LEAD_STATUSES), fc.constant(null)), (s) => {
        const known = LEAD_STATUSES.includes(s as LeadStatus);
        expect(canApproveOutreach(s)).toBe(known && canTransition(s, 'SCHEDULED'));
        expect(canRejectLead(s)).toBe(known && canTransition(s, 'REJECTED') && s !== 'SCHEDULED');
      }),
    );
    expect(new Set(OUTREACH_APPROVABLE_STATUSES)).toEqual(new Set(leadStatusesInto('SCHEDULED')));
    expect(OUTREACH_REJECTABLE_STATUSES).not.toContain('SCHEDULED');
  });
});

describe('lot state machine (properties)', () => {
  sharedProperties({
    name: 'lot',
    statuses: LOT_STATUSES,
    table: LOT_TRANSITIONS,
    can: canLotTransition,
    into: lotStatusesInto,
  });

  it('every status but the first is reachable from DRAFT, and nothing leads back to DRAFT', () => {
    expect(reachableFrom(LOT_TRANSITIONS, 'DRAFT')).toEqual(new Set(LOT_STATUSES));
    expect(lotStatusesInto('DRAFT')).toEqual([]);
  });

  it('SOLD and WITHDRAWN are final: a walk that reaches one stays there', () => {
    fc.assert(
      fc.property(walkSteps, (steps) => {
        const path = walk(LOT_TRANSITIONS, 'DRAFT', steps);
        const at = path.at(-1);
        if (at === 'SOLD' || at === 'WITHDRAWN') {
          expect(LOT_TRANSITIONS[at]).toEqual([]);
          for (const next of LOT_STATUSES) expect(canLotTransition(at, next)).toBe(false);
        }
        // a final status only ever ends the walk
        for (const s of path.slice(0, -1)) expect(['SOLD', 'WITHDRAWN']).not.toContain(s);
      }),
    );
  });

  it('the live statuses are exactly the ones with an exit', () => {
    fc.assert(
      fc.property(fc.constantFrom(...LOT_STATUSES), (s) => {
        expect(LOT_LIVE_STATUSES.includes(s)).toBe(LOT_TRANSITIONS[s].length > 0);
      }),
    );
  });

  it('only RESERVED may return to OPEN, and only an OPEN lot may be reserved', () => {
    expect(new Set(lotStatusesInto('OPEN'))).toEqual(new Set(['DRAFT', 'RESERVED']));
    expect(lotStatusesInto('RESERVED')).toEqual(['OPEN']);
    expect(lotStatusesInto('SOLD')).toEqual(['RESERVED']);
  });
});

describe('right refund state machine (properties)', () => {
  sharedProperties({
    name: 'right refund',
    statuses: RIGHT_REFUND_STATUSES,
    table: RIGHT_REFUND_TRANSITIONS,
    can: canRightRefundTransition,
    into: rightRefundStatusesInto,
  });

  it('every status is reachable from PENDING, and nothing leads back to PENDING', () => {
    expect(reachableFrom(RIGHT_REFUND_TRANSITIONS, 'PENDING')).toEqual(
      new Set(RIGHT_REFUND_STATUSES),
    );
    expect(rightRefundStatusesInto('PENDING')).toEqual([]);
  });

  it('FAILED is final and SUCCEEDED may only move to FAILED, whatever the walk', () => {
    expect(RIGHT_REFUND_TRANSITIONS.FAILED).toEqual([]);
    expect(RIGHT_REFUND_TRANSITIONS.SUCCEEDED).toEqual(['FAILED']);
    fc.assert(
      fc.property(walkSteps, (steps) => {
        const path = walk(RIGHT_REFUND_TRANSITIONS, 'PENDING', steps);
        const i = path.indexOf('SUCCEEDED');
        if (i >= 0) for (const s of path.slice(i + 1)) expect(s).toBe('FAILED');
        const f = path.indexOf('FAILED');
        if (f >= 0) expect(f).toBe(path.length - 1);
      }),
    );
  });

  it('a refund is never SUCCEEDED without having been CREATED first', () => {
    fc.assert(
      fc.property(walkSteps, (steps) => {
        const path = walk(RIGHT_REFUND_TRANSITIONS, 'PENDING', steps);
        if (path.includes('SUCCEEDED')) {
          expect(path.indexOf('CREATED')).toBeGreaterThanOrEqual(0);
          expect(path.indexOf('CREATED')).toBeLessThan(path.indexOf('SUCCEEDED'));
        }
      }),
    );
  });
});
