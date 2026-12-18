/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import i18n, { switchLanguage } from '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ru } from '../../i18n/locales/ru.js';
import { LEAD_STATUSES, type IAnalyticsOverview, type LeadStatus } from '@revamp/shared-types';
import { ApiError } from '../../api/client.js';
import { analyticsApi } from '../../api/analytics.js';
import {
  buttonByText,
  flushAll,
  mountApp,
  type Mounted,
} from '../../components/__tests__/marketFixtures.js';
import { AnalyticsPage } from '../AnalyticsPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const zeros = Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0])) as Record<LeadStatus, number>;
const overview = (extra: Partial<IAnalyticsOverview> = {}): IAnalyticsOverview => ({
  leads: { total: 12, byStatus: { ...zeros, NEEDS_APPROVAL: 4, SENT: 6, OPENED: 2 } },
  emails: { sent: 8, opened: 2, clicked: 1, openRate: 0.25, clickRate: 0.125 },
  score: { scoredLeads: 10, average: 72.4 },
  ...extra,
});

describe('AnalyticsPage (REV-196)', () => {
  let app: Mounted | undefined;
  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
  });
  afterEach(async () => {
    app?.unmount();
    app = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await switchLanguage('en');
  });
  const mount = async () =>
    (app = await mountApp(React.createElement(AnalyticsPage), '/analytics'));
  const tile = (id: string) =>
    app!.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.textContent!;
  const row = (status: string) =>
    app!.container.querySelector<HTMLElement>(`[data-testid="funnel-${status}"]`)!;

  it('shows the heading, the four tiles and a funnel row for every status', async () => {
    vi.spyOn(analyticsApi, 'overview').mockResolvedValue(overview());
    await mount();
    expect(app!.container.querySelector('h1')!.textContent).toBe(en.analytics.title);
    expect(tile('analytics-leads')).toContain('12');
    expect(tile('analytics-open-rate')).toContain('25%');
    expect(tile('analytics-open-rate')).toContain('of 8 emails');
    expect(tile('analytics-click-rate')).toContain('12.5%');
    expect(tile('analytics-score')).toContain('72.4');
    expect(tile('analytics-score')).toContain('of 10 scored leads');
    for (const status of LEAD_STATUSES) {
      expect(row(status).textContent).toContain(en.statuses[status]);
    }
    expect(row('SENT').textContent).toContain('6');
    expect(row('QUEUED').textContent).toContain('0');
  });

  it('draws the bars in proportion to the largest count', async () => {
    vi.spyOn(analyticsApi, 'overview').mockResolvedValue(overview());
    await mount();
    const width = (status: string) =>
      getComputedStyle(row(status).querySelector('[aria-hidden] > div')!).width;
    expect(width('SENT')).toBe('100%');
    expect(width('NEEDS_APPROVAL')).not.toBe('100%');
    expect(width('QUEUED')).toBe('0%');
  });

  it('says the sent emails are simulated and never that they were delivered', async () => {
    vi.spyOn(analyticsApi, 'overview').mockResolvedValue(overview());
    await mount();
    const text = app!.container.textContent!;
    expect(text).toContain(en.analytics.sim);
    expect(text).not.toMatch(/(were|was|been|are|is) delivered/i);
    expect(text).toContain('never delivered');
  });

  it('shows "—" and a short reason, not 0 %, when nothing was sent and nothing is scored', async () => {
    vi.spyOn(analyticsApi, 'overview').mockResolvedValue(
      overview({
        emails: { sent: 0, opened: 0, clicked: 0, openRate: 0, clickRate: 0 },
        score: { scoredLeads: 0, average: 0 },
      }),
    );
    await mount();
    for (const id of ['analytics-open-rate', 'analytics-click-rate']) {
      expect(tile(id)).toContain('—');
      expect(tile(id)).toContain(en.analytics.noEmails);
      expect(tile(id)).not.toContain('0%');
    }
    expect(tile('analytics-score')).toContain('—');
    expect(tile('analytics-score')).toContain(en.analytics.noScores);
    expect(app!.container.textContent).not.toContain(en.analytics.sim);
  });

  it('shows an empty state for a studio with no leads', async () => {
    vi.spyOn(analyticsApi, 'overview').mockResolvedValue(
      overview({
        leads: { total: 0, byStatus: zeros },
        emails: { sent: 0, opened: 0, clicked: 0, openRate: 0, clickRate: 0 },
        score: { scoredLeads: 0, average: 0 },
      }),
    );
    await mount();
    expect(app!.container.textContent).toContain(en.analytics.empty);
    expect(app!.container.querySelector('[data-testid="analytics-leads"]')).toBeNull();
  });

  it('shows the error and retries', async () => {
    const spy = vi
      .spyOn(analyticsApi, 'overview')
      .mockRejectedValueOnce(new ApiError('Boom', 500))
      .mockResolvedValue(overview());
    await mount();
    expect(app!.container.textContent).toContain('Could not load analytics: Boom');
    const retry = buttonByText(app!.container, en.analytics.retry)!;
    retry.click();
    await flushAll();
    await flushAll();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(tile('analytics-leads')).toContain('12');
  });

  it('is shown in Russian too', async () => {
    await switchLanguage('ru');
    vi.spyOn(analyticsApi, 'overview').mockResolvedValue(overview());
    await mount();
    expect(i18n.language).toBe('ru');
    expect(app!.container.querySelector('h1')!.textContent).toBe(ru.analytics.title);
    expect(tile('analytics-open-rate')).toContain(ru.analytics.tileOpenRate);
    expect(row('SENT').textContent).toContain(ru.statuses.SENT);
    expect(app!.container.textContent).toContain(ru.analytics.sim);
  });
});
