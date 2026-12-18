import { LEAD_STATUSES } from '@revamp/shared-types';
import type { IAnalyticsOverview, LeadStatus } from '@revamp/shared-types';
import type { TenantScope } from '../data/tenant-scope.js';

const has = (field: string) => ({ $cond: [{ $eq: [{ $type: field }, 'date'] }, 1, 0] });

/** `part / whole` as a ratio of 0..1, computed in code; 0 while there is nothing to divide by (the page shows "no data") */
export const ratio = (part: number, whole: number): number => (whole > 0 ? part / whole : 0);

/**
 * The studio's analytics (REV-196): leads by status, the simulated sends and their opens and clicks, and the mean audit
 * score. Everything is counted from stored records by aggregation; rates and the average are computed here, not by a
 * model (§3.2.2). Each aggregation runs behind the studio's scope.
 */
export async function getAnalyticsOverview(scope: TenantScope): Promise<IAnalyticsOverview> {
  const [statusRows, emailRows, scoreRows] = await Promise.all([
    scope.leads
      .aggregate<{ _id: string | null; count: number }>([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ])
      .exec(),
    scope.campaigns
      .aggregate<{ sent: number; opened: number; clicked: number }>([
        {
          $group: {
            _id: null,
            sent: { $sum: has('$sentAt') },
            opened: { $sum: has('$metrics.openedAt') },
            clicked: { $sum: has('$metrics.clickedAt') },
          },
        },
      ])
      .exec(),
    scope.leads
      .aggregate<{ scoredLeads: number; total: number }>([
        { $match: { totalScore: { $type: 'number' } } },
        { $group: { _id: null, scoredLeads: { $sum: 1 }, total: { $sum: '$totalScore' } } },
      ])
      .exec(),
  ]);

  const byStatus = Object.fromEntries(LEAD_STATUSES.map((status) => [status, 0])) as Record<
    LeadStatus,
    number
  >;
  let total = 0;
  for (const row of statusRows) {
    total += row.count;
    if (row._id && row._id in byStatus) byStatus[row._id as LeadStatus] = row.count;
  }

  const { sent = 0, opened = 0, clicked = 0 } = emailRows[0] ?? {};
  const scoredLeads = scoreRows[0]?.scoredLeads ?? 0;
  const average = scoredLeads > 0 ? Math.round((scoreRows[0]!.total / scoredLeads) * 10) / 10 : 0;

  return {
    leads: { total, byStatus },
    emails: {
      sent,
      opened,
      clicked,
      openRate: ratio(opened, sent),
      clickRate: ratio(clicked, sent),
    },
    score: { scoredLeads, average },
  };
}
