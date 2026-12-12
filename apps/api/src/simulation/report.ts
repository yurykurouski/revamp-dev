import {
  SIMULATION_RULES,
  type ISimulationParams,
  type ISimulationReport,
  type ISimulationScenario,
  type SimulationRuleName,
} from '@revamp/shared-types';
import { DEFAULT_LOT_PRICE_SETTINGS, type LotPriceSettings } from '@revamp/validation';
import { generateLots, BASE_VALUE_CENTS, type SimBand, type SimLot } from './lots.js';
import { listingCutOffCount, runMarket, type MarketInputs } from './market.js';
import { computeMetrics, THIN_MIN_HHI, THIN_MIN_SALES, type RuleMetrics } from './metrics.js';
import { DECLINE_PER_SLOT, flatPrice, type PricingRule } from './pricing.js';
import { logNormal, mulberry32, shuffle } from './random.js';
import { BUDGET_LEVELS_CENTS, generateStudios, RIGHTS_LIMIT, type SimStudio } from './studios.js';

export const RULES = SIMULATION_RULES;
export type RuleName = SimulationRuleName;

export const MAX_LISTED_RELEASES = 4;
export const STUDIO_SIGMA = 0.4;
/** Sensitivity grid, in this order */
export const VALUE_SIGMAS = [0.3, 0.6] as const;
export const MASK_SIGMAS = [0.2, 0.5] as const;
/** Rights limit axis: 10 at a time, and no limit */
export const RIGHTS_LIMITS: readonly (number | null)[] = [RIGHTS_LIMIT, null];
/** 14 days (CONTACT_RIGHT_DAYS) at two release slots a day (LOT_RELEASE_HOURS_UTC 9 and 17) */
export const RIGHT_HOLD_RELEASES = 28;

export type SimulationParams = ISimulationParams;

export const DEFAULT_SIMULATION_PARAMS: SimulationParams = {
  seed: 42,
  lots: 600,
  studios: 20,
  releases: 60,
};

export type ScenarioResult = ISimulationScenario;
export type SimulationReport = ISimulationReport;

export interface BuiltScenario {
  lots: SimLot[];
  studios: SimStudio[];
  market: MarketInputs;
}

const BANDS: SimBand[] = ['A', 'B', 'C', 'D', 'none'];

/** Lots, studios, estimates and studio order of one scenario; built once and shared by every rule */
export function buildScenario(
  params: SimulationParams,
  valueSigma: number,
  maskSigma: number,
  rightsLimit: number | null,
  meanBudgetCents: number,
  settings: LotPriceSettings,
): BuiltScenario {
  const rng = mulberry32(params.seed);
  const lots = generateLots(rng, params.lots, valueSigma, settings);
  const studios = generateStudios(rng, params.studios, STUDIO_SIGMA, meanBudgetCents);

  // studios have learned the average true value of each band, and see only the band
  const bandMean = new Map<SimBand, number>();
  for (const band of BANDS) {
    const inBand = lots.filter((l) => l.band === band);
    if (inBand.length > 0)
      bandMean.set(band, inBand.reduce((a, l) => a + l.trueValueCents, 0) / inBand.length);
  }
  const estimates = studios.map((s) =>
    lots.map((l) => s.valuationMultiplier * bandMean.get(l.band)! * logNormal(rng, maskSigma)),
  );
  const realized = studios.map((s) => lots.map((l) => s.valuationMultiplier * l.trueValueCents));
  const studioIds = studios.map((s) => s.index);
  const orders = Array.from({ length: params.releases }, () => shuffle(rng, studioIds));

  return {
    lots,
    studios,
    market: {
      auditPricesCents: lots.map((l) => l.auditPriceCents),
      estimates,
      realized,
      budgetsCents: studios.map((s) => s.budgetPerReleaseCents),
      rightsLimit,
      rightHoldReleases: RIGHT_HOLD_RELEASES,
      orders,
      releases: params.releases,
      maxListedReleases: MAX_LISTED_RELEASES,
    },
  };
}

export function runRules(
  built: BuiltScenario,
  settings: LotPriceSettings,
): Record<RuleName, RuleMetrics> {
  const rules: Record<RuleName, PricingRule> = {
    audit: { kind: 'audit' },
    flat: { kind: 'flat', priceCents: flatPrice(built.market.auditPricesCents, settings) },
    declining: { kind: 'declining' },
  };
  const out = {} as Record<RuleName, RuleMetrics>;
  for (const name of RULES) {
    const result = runMarket(built.market, rules[name], settings);
    out[name] = computeMetrics({
      lotCount: built.lots.length,
      studioCount: built.studios.length,
      ...result,
    });
  }
  return out;
}

const eur = (c: number): string => (c / 100).toFixed(2);
const pct = (v: number): string => (v * 100).toFixed(1);

const scenarioName = (
  valueSigma: number,
  maskSigma: number,
  rightsLimit: number | null,
  budgetCents: number,
  currency: string,
): string =>
  `valueSigma ${valueSigma.toFixed(1)}, maskSigma ${maskSigma.toFixed(1)}, rights limit ${rightsLimit ?? 'none'}, budget ${currency} ${(budgetCents / 100).toFixed(2)} per slot`;

interface BudgetStats {
  meanBudgetCents: number;
  actualMeanCents: number;
  maxBudgetCents: number;
  aboveMaxShare: number;
  atOrBelowMeanShare: number;
}

function assumptionsFor(
  params: SimulationParams,
  s: LotPriceSettings,
  budgets: BudgetStats[],
): string[] {
  return [
    'Synthetic simulation — not market data: every lot, studio and valuation below is generated from the seed; no real business, studio or payment is involved.',
    `Size: ${params.lots} lots, ${params.studios} studios, ${params.releases} release slots, seed ${params.seed}; lots are split evenly across the slots in generation order.`,
    'Lot signals: site era score 0-8 (weights 25, 15, 15, 15, 10, 8, 6, 4, 2 %), accessibility violations = floor(8 x log-normal(0.9)) capped at 60, standards score = 100 - 10 x Binomial(10, 0.35), LCP = 1500 + log-normal(0.6) x 2500 ms; each signal is left out as not measured with 10 % probability.',
    `Audit price: the production formula (priceFromAudit) with floor ${s.currency} ${eur(s.floorCents)}, cap ${s.currency} ${eur(s.capCents)}, step ${s.currency} ${eur(s.stepCents)} and weights ${s.weights.siteEra}/${s.weights.accessibility}/${s.weights.standards}/${s.weights.lcp} (site era, accessibility, standards, LCP).`,
    `A lot with no measured signal at all (about 0.01 % of lots) is priced at the floor and listed in band "none" (production lists none; the simulation keeps it so every lot has a price); its true value is taken at need 0.5, and studios learned the average of the band "none" like any other band.`,
    `True value of a lot to an average studio: ${s.currency} ${eur(BASE_VALUE_CENTS)} x (0.4 + 1.2 x need) x log-normal(valueSigma), mean-one noise; hidden from studios.`,
    `Studios: valuation multiplier log-normal(${STUDIO_SIGMA}) (some studios value leads more), mean budget per release slot ${BUDGET_LEVELS_CENTS.map((c) => `${s.currency} ${eur(c)}`).join(' and ')} (scenario axis; the lower level is about ${s.currency} 1500.00 a month of 60 slots) x log-normal(0.5) spread; the budget of a slot that is not spent is not carried over to the next.`,
    ...budgets.map(
      (b) =>
        `Budget level ${eur(b.meanBudgetCents)} per slot: ${pct(b.aboveMaxShare)} % of lots have an audit price above the largest studio budget per slot (${eur(b.maxBudgetCents)}), ${pct(b.atOrBelowMeanShare)} % are priced at or below the mean studio budget (${eur(b.actualMeanCents)}).`,
    ),
    `Contact rights: a bought lot holds one of the studio's rights for ${RIGHT_HOLD_RELEASES} release slots (14 days at two release slots a day, as CONTACT_RIGHT_DAYS 14 and LOT_RELEASE_HOURS_UTC 9,17), then frees it; a studio holds at most the rights limit at a time, scenarios use ${RIGHTS_LIMITS.map((l) => l ?? 'no limit').join(' and ')}. Horizon: ${params.releases} release slots (${(params.releases / 2).toFixed(0)} days).`,
    'Studio uncertainty: a studio sees only the masked listing (the audit band), so its estimate is multiplier x the average true value of the band x log-normal(maskSigma); its realized value of a bought lot is multiplier x true value.',
    'Behavior: in each slot studios act in a seeded random order and repeatedly buy the listed lot with the highest estimate minus price while that surplus is above zero, the price fits the remaining budget of the slot and the rights limit is not reached.',
    `Listing: an unsold lot stays listed for ${MAX_LISTED_RELEASES} release slots and then counts as unsold. Lots released in the last ${MAX_LISTED_RELEASES - 1} slots of the horizon are cut off by the horizon before their window ends: they can sell but are not counted as unsold, the unsold share is over the other lots, and each scenario reports how many were cut off (listingCutOff).`,
    `Pricing rules: audit = the audit price; flat = the mean audit price of the run's lots rounded to the step; declining = the audit price, minus ${Math.round(DECLINE_PER_SLOT * 100)} % (rounded to the step, not below the floor) after each slot the lot stays unsold.`,
    `Sensitivity: rights limit in {${RIGHTS_LIMITS.map((l) => l ?? 'none').join(', ')}} x mean budget in {${BUDGET_LEVELS_CENTS.map((c) => eur(c)).join(', ')}} x valueSigma in {${VALUE_SIGMAS.join(', ')}} x maskSigma in {${MASK_SIGMAS.join(', ')}} with studio sigma ${STUDIO_SIGMA}; all rules run on the same lots, studios, estimates and studio order within a scenario.`,
    `Thin results: a rule row with fewer than ${THIN_MIN_SALES} sales or a single buyer (HHI at least ${THIN_MIN_HHI}) is flagged "thin: few sales/one buyer" and left out of the highest/lowest sentences of the summary.`,
    'Overpayment: a purchase is overpaid when its price is above the realized value; overpayment is the sum of price minus realized value over those purchases.',
  ];
}

/** The rule with the best value among the rows that are not thin; undefined when every row is thin */
function best(
  results: Record<RuleName, RuleMetrics>,
  pick: (m: RuleMetrics) => number,
  higher: boolean,
): RuleName | undefined {
  let winner: RuleName | undefined;
  for (const name of RULES) {
    if (results[name].thin) continue;
    if (winner === undefined) winner = name;
    else if (
      higher
        ? pick(results[name]) > pick(results[winner])
        : pick(results[name]) < pick(results[winner])
    )
      winner = name;
  }
  return winner;
}

/** One deterministic summary sentence per scenario; thin rows never win and are named */
export function summaryLine(s: ISimulationScenario, currency: string): string {
  const rev = best(s.results, (m) => m.revenueCents, true);
  const unsold = best(s.results, (m) => m.unsoldShare, false);
  const over = best(s.results, (m) => m.overpaidShare, false);
  const thin = RULES.filter((r) => s.results[r].thin);
  const cap = RULES.map((r) => `${r} ${pct(s.results[r].capBoundShare)} %`).join(', ');
  const verdict =
    rev === undefined || unsold === undefined || over === undefined
      ? 'no comparable result (every rule row is thin)'
      : `highest revenue ${rev} (${currency} ${(s.results[rev].revenueCents / 100).toFixed(2)}), lowest unsold share ${unsold} (${pct(s.results[unsold].unsoldShare)} %), lowest overpaid share ${over} (${pct(s.results[over].overpaidShare)} %)`;
  const thinNote =
    thin.length > 0 && thin.length < RULES.length
      ? ` Thin: few sales/one buyer, not compared: ${thin.join(', ')}.`
      : '';
  return `${s.name}: ${verdict}; the rights limit cut short ${cap} of the buying turns.${thinNote}`;
}

export function runSimulation(
  params: SimulationParams = DEFAULT_SIMULATION_PARAMS,
  settings: LotPriceSettings = DEFAULT_LOT_PRICE_SETTINGS,
): SimulationReport {
  const scenarios: ScenarioResult[] = [];
  const budgets: BudgetStats[] = [];
  for (const rightsLimit of RIGHTS_LIMITS) {
    for (const meanBudgetCents of BUDGET_LEVELS_CENTS) {
      for (const valueSigma of VALUE_SIGMAS) {
        for (const maskSigma of MASK_SIGMAS) {
          const built = buildScenario(
            params,
            valueSigma,
            maskSigma,
            rightsLimit,
            meanBudgetCents,
            settings,
          );
          if (!budgets.some((x) => x.meanBudgetCents === meanBudgetCents)) {
            const prices = built.market.auditPricesCents;
            const b = built.market.budgetsCents;
            const actualMean = b.reduce((x, y) => x + y, 0) / b.length;
            const max = Math.max(...b);
            budgets.push({
              meanBudgetCents,
              actualMeanCents: Math.round(actualMean),
              maxBudgetCents: max,
              aboveMaxShare: prices.filter((p) => p > max).length / prices.length,
              atOrBelowMeanShare: prices.filter((p) => p <= actualMean).length / prices.length,
            });
          }
          scenarios.push({
            name: scenarioName(
              valueSigma,
              maskSigma,
              rightsLimit,
              meanBudgetCents,
              settings.currency,
            ),
            valueSigma,
            maskSigma,
            rightsLimit,
            meanBudgetCents,
            listingCutOff: listingCutOffCount(params.lots, params.releases, MAX_LISTED_RELEASES),
            results: runRules(built, settings),
          });
        }
      }
    }
  }
  const summary = scenarios.map((s) => summaryLine(s, settings.currency));
  return {
    params,
    currency: settings.currency,
    assumptions: assumptionsFor(params, settings, budgets),
    scenarios,
    summary,
  };
}

export function renderMarkdown(report: SimulationReport): string {
  const lines: string[] = [
    'Synthetic simulation — not market data',
    '',
    '# Market simulation: pricing rules',
    '',
  ];
  const p = report.params;
  lines.push(
    `Seed ${p.seed}, ${p.lots} lots, ${p.studios} studios, ${p.releases} release slots.`,
    '',
  );
  lines.push('## Assumptions', '');
  for (const a of report.assumptions) lines.push(`- ${a}`);
  lines.push('');
  for (const s of report.scenarios) {
    lines.push(`## Scenario: ${s.name}`, '');
    lines.push(
      `| rule | revenue ${report.currency} | sold | unsold % | HHI | top buyer % | overpaid % | overpayment ${report.currency} | mean surplus ${report.currency} | cap-cut turns % |`,
      '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    );
    for (const rule of RULES) {
      const m = s.results[rule];
      const label = m.thin ? `${rule} (thin: few sales/one buyer)` : rule;
      lines.push(
        `| ${label} | ${eur(m.revenueCents)} | ${m.soldCount} | ${pct(m.unsoldShare)} | ${m.buyerHHI.toFixed(4)} | ${pct(m.topBuyerShare)} | ${pct(m.overpaidShare)} | ${eur(m.overpaymentCents)} | ${eur(m.meanSurplusCents)} | ${pct(m.capBoundShare)} |`,
      );
    }
    lines.push('');
  }
  lines.push('## Summary', '');
  for (const s of report.summary) lines.push(`- ${s}`);
  lines.push('');
  return lines.join('\n');
}
