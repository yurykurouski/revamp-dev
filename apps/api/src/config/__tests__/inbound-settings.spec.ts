import { describe, expect, it } from 'vitest';
import { env, inboundLotPriceCents, inboundPlacement, scanSettings } from '../env.js';

describe('inbound lot settings (REV-257)', () => {
  it('the fixed inbound price defaults to 14900', () => {
    expect(inboundLotPriceCents).toBe(14900);
  });

  it('inboundPlacement uses LOT_RELEASE_HOURS_UTC and LOT_RELEASE_MIN_LEAD_MINUTES', () => {
    const now = new Date('2026-12-05T08:30:00Z');
    expect(scanSettings.releaseHoursUtc).toEqual([9, 17]);
    // 08:30 + 60 min = 09:30, so the first slot is 17:00; after a cooldown it is the first slot at or after its end
    expect(inboundPlacement.releaseAt(now).toISOString()).toBe('2026-12-05T17:00:00.000Z');
    expect(inboundPlacement.releaseAt(now, new Date('2026-12-20T09:00:00Z')).toISOString()).toBe(
      '2026-12-20T09:00:00.000Z',
    );
    expect(inboundPlacement.reopenLeadFrom).toEqual(['UNSUBSCRIBED']);
    expect(inboundPlacement.supersedable).toEqual(['DRAFT', 'OPEN']);
    expect(env.API_PREFIX).toBeTruthy();
  });
});
