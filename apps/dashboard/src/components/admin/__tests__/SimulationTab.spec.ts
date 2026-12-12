/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import type { ISimulationReport, ISimulationRuleMetrics } from '@revamp/shared-types';
import '../../../i18n/index.js';
import { en } from '../../../i18n/locales/en.js';
import { ApiError, adminApi } from '../../../api/client.js';
import { formatMoney } from '../../../i18n/languages.js';
import {
  buttonByText,
  flushAll,
  mountApp,
  typeInto,
  type Mounted,
} from '../../__tests__/marketFixtures.js';
import { SimulationTab } from '../SimulationTab.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const metrics = (extra: Partial<ISimulationRuleMetrics> = {}): ISimulationRuleMetrics => ({
  revenueCents: 438500,
  soldCount: 108,
  unsoldShare: 0.784,
  buyerHHI: 0.09,
  topBuyerShare: 0.0926,
  overpaidShare: 0.4444,
  overpaymentCents: 44704,
  meanSurplusCents: 878,
  capBoundShare: 0.1234,
  thin: false,
  ...extra,
});
const report: ISimulationReport = {
  params: { seed: 42, lots: 500, studios: 12, releases: 20 },
  currency: 'EUR',
  assumptions: ['Synthetic simulation — not market data: all generated.', 'Size: 500 lots.'],
  scenarios: [
    {
      name: 'valueSigma 0.3, maskSigma 0.2',
      valueSigma: 0.3,
      maskSigma: 0.2,
      rightsLimit: 10,
      meanBudgetCents: 2500,
      listingCutOff: 30,
      results: {
        audit: metrics(),
        flat: metrics({ revenueCents: 450000, soldCount: 20, thin: true }),
        declining: metrics({ revenueCents: 458500 }),
      },
    },
    {
      name: 'valueSigma 0.6, maskSigma 0.5',
      valueSigma: 0.6,
      maskSigma: 0.5,
      rightsLimit: null,
      meanBudgetCents: 7500,
      listingCutOff: 30,
      results: { audit: metrics(), flat: metrics(), declining: metrics() },
    },
  ],
  summary: ['valueSigma 0.3, maskSigma 0.2: highest revenue declining.'],
};

describe('SimulationTab (REV-239)', () => {
  let app: Mounted | undefined;
  beforeEach(() =>
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    }),
  );
  afterEach(() => {
    app?.unmount();
    app = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mount = async () => (app = await mountApp(React.createElement(SimulationTab)));
  const field = (name: string) =>
    app!.container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  const run = async () => {
    await act(async () => buttonByText(app!.container, en.admin.simulation.run)!.click());
    await flushAll();
    await flushAll();
  };

  it('shows the form with the defaults and runs nothing until Run', async () => {
    const simulate = vi.spyOn(adminApi, 'simulate').mockResolvedValue(report);
    await mount();
    expect([
      field('seed').value,
      field('lots').value,
      field('studios').value,
      field('releases').value,
    ]).toEqual(['42', '600', '20', '60']);
    expect(simulate).not.toHaveBeenCalled();
    expect(app!.container.querySelectorAll('[data-testid="simulation-scenario"]')).toHaveLength(0);
  });

  it('runs with the typed numbers and draws the assumptions, a table per scenario and the summary', async () => {
    const simulate = vi.spyOn(adminApi, 'simulate').mockResolvedValue(report);
    await mount();
    await typeInto(field('seed'), '7');
    await typeInto(field('lots'), '100');
    await run();
    expect(simulate).toHaveBeenCalledWith({ seed: 7, lots: 100, studios: 20, releases: 60 });
    const text = app!.container.textContent!;
    for (const a of report.assumptions) expect(text).toContain(a);
    expect(text).toContain(report.summary[0]);
    const scenarios = [
      ...app!.container.querySelectorAll<HTMLElement>('[data-testid="simulation-scenario"]'),
    ];
    expect(scenarios).toHaveLength(2);
    const rows = [...scenarios[0]!.querySelectorAll('tbody tr')];
    expect(rows.map((r) => r.querySelector('th,td')!.textContent)).toEqual([
      en.admin.simulation.rules.audit,
      `${en.admin.simulation.rules.flat}${en.admin.simulation.thin}`,
      en.admin.simulation.rules.declining,
    ]);
    const declining = rows[2]!.textContent!;
    expect(declining).toContain(formatMoney(458500, 'EUR', 'en'));
    expect(declining).toContain('108');
    expect(declining).toContain('78.4');
    expect(declining).toContain('0.0900');
    expect(declining).toContain('44.4');
    expect(declining).toContain(formatMoney(44704, 'EUR', 'en'));
    expect(declining).toContain(formatMoney(878, 'EUR', 'en'));
    expect(declining).toContain('12.3');
    const titles = scenarios.map((sc) => sc.querySelector('h3')!.textContent);
    expect(titles[0]).toContain('rights limit 10');
    expect(titles[0]).toContain(`budget per slot ${formatMoney(2500, 'EUR', 'en')}`);
    expect(titles[1]).toContain(`budget per slot ${formatMoney(7500, 'EUR', 'en')}`);
    expect(rows[1]!.textContent).toContain(en.admin.simulation.thin);
    expect(rows[0]!.textContent).not.toContain(en.admin.simulation.thin);
    expect(titles[1]).toContain(`rights limit ${en.admin.simulation.noLimit}`);
    expect(text).toContain(en.admin.simulation.cutOff.replace('{{count}}', '30'));
    expect(text).toContain(en.admin.simulation.cliNote);
  });

  it('refuses values out of range with a message and does not call the API', async () => {
    const simulate = vi.spyOn(adminApi, 'simulate').mockResolvedValue(report);
    await mount();
    await typeInto(field('lots'), '49');
    await run();
    expect(simulate).not.toHaveBeenCalled();
    expect(app!.container.querySelector('[role="alert"]')!.textContent).toContain(
      'lots 50 to 2000',
    );
    await typeInto(field('lots'), '500');
    await typeInto(field('seed'), '');
    await run();
    expect(simulate).not.toHaveBeenCalled();
  });

  it('shows an API refusal in words from marketErrorMessage', async () => {
    vi.spyOn(adminApi, 'simulate').mockRejectedValue(new ApiError('forbidden', 403, 'FORBIDDEN'));
    await mount();
    await run();
    expect(app!.container.querySelector('[role="alert"]')!.textContent).toBeTruthy();
    expect(app!.container.querySelectorAll('[data-testid="simulation-scenario"]')).toHaveLength(0);
  });
});
