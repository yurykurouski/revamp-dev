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
import { computeMetrics, type RuleMetrics } from './metrics.js';
import { DECLINE_PER_SLOT, flatPrice, type PricingRule } from './pricing.js';
import { logNormal, mulberry32, shuffle } from './random.js';
import { BUDGET_PER_RELEASE_CENTS, generateStudios, RIGHTS_LIMIT, type SimStudio } from './studios.js';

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

export const DEFAULT_SIMULATION_PARAMS: SimulationParams = { seed: 42, lots: 600, studios: 20, releases: 60 };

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
  settings: LotPriceSettings,
): BuiltScenario {
  const rng = mulberry32(params.seed);
  const lots = generateLots(rng, params.lots, valueSigma, settings);
  const studios = generateStudios(rng, params.studios, STUDIO_SIGMA);

  // studios have learned the average true value of each band, and see only the band
  const bandMean = new Map<SimBand, number>();
  for (const band of BANDS) {
    const inBand = lots.filter((l) => l.band === band);
    if (inBand.length > 0) bandMean.set(band, inBand.reduce((a, l) => a + l.trueValueCents, 0) / inBand.length);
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

export function runRules(built: BuiltScenario, settings: LotPriceSettings): Record<RuleName, RuleMetrics> {
  const rules: Record<RuleName, PricingRule> = {
    audit: { kind: 'audit' },
    flat: { kind: 'flat', priceCents: flatPrice(built.market.auditPricesCents, settings) },
    declining: { kind: 'declining' },
  };
  const out = {} as Record<RuleName, RuleMetrics>;
  for (const name of RULES) {
    const result = runMarket(built.market, rules[name], settings);
    out[name] = computeMetrics({ lotCount: built.lots.length, studioCount: built.studios.length, ...result });
  }
  return out;
}

const scenarioName = (valueSigma: number, maskSigma: number, rightsLimit: number | null): string =>
  `valueSigma ${valueSigma.toFixed(1)}, maskSigma ${maskSigma.toFixed(1)}, rights limit ${rightsLimit ?? 'none'}`;

function assumptionsFor(params: SimulationParams, s: LotPriceSettings): string[] {
  const eur = (c: number): string => (c / 100).toFixed(2);
  return [
    'Synthetic simulation — not market data: every lot, studio and valuation below is generated from the seed; no real business, studio or payment is involved.',
    `Size: ${params.lots} lots, ${params.studios} studios, ${params.releases} release slots, seed ${params.seed}; lots are split evenly across the slots in generation order.`,
    'Lot signals: site era score 0-8 (weights 25, 15, 15, 15, 10, 8, 6, 4, 2 %), accessibility violations = floor(8 x log-normal(0.9)) capped at 60, standards score = 100 - 10 x Binomial(10, 0.35), LCP = 1500 + log-normal(0.6) x 2500 ms; each signal is left out as not measured with 10 % probability.',
    `Audit price: the production formula (priceFromAudit) with floor ${s.currency} ${eur(s.floorCents)}, cap ${s.currency} ${eur(s.capCents)}, step ${s.currency} ${eur(s.stepCents)} and weights ${s.weights.siteEra}/${s.weights.accessibility}/${s.weights.standards}/${s.weights.lcp} (site era, accessibility, standards, LCP).`,
    `A lot with no measured signal at all (about 0.01 % of lots) is priced at the floor and listed in band "none" (production lists none; the simulation keeps it so every lot has a price); its true value is taken at need 0.5, and studios learned the average of the band "none" like any other band.`,
    `True value of a lot to an average studio: ${s.currency} ${eur(BASE_VALUE_CENTS)} x (0.4 + 1.2 x need) x log-normal(valueSigma), mean-one noise; hidden from studios.`,
    `Studios: valuation multiplier log-normal(${STUDIO_SIGMA}) (some studios value leads more), budget per release slot ${s.currency} ${eur(BUDGET_PER_RELEASE_CENTS)} x log-normal(0.5) (about ${s.currency} ${eur(BUDGET_PER_RELEASE_CENTS * 60)} a month of 60 slots; the budget of a slot that is not spent is not carried over to the next).`,
    `Contact rights: a bought lot holds one of the studio's rights for ${RIGHT_HOLD_RELEASES} release slots (14 days at two release slots a day, as CONTACT_RIGHT_DAYS 14 and LOT_RELEASE_HOURS_UTC 9,17), then frees it; a studio holds at most the rights limit at a time, scenarios use ${RIGHTS_LIMITS.map((l) => l ?? 'no limit').join(' and ')}. Horizon: ${params.releases} release slots (${(params.releases / 2).toFixed(0)} days).`,
    'Studio uncertainty: a studio sees only the masked listing (the audit band), so its estimate is multiplier x the average true value of the band x log-normal(maskSigma); its realized value of a bought lot is multiplier x true value.',
    'Behavior: in each slot studios act in a seeded random order and repeatedly buy the listed lot with the highest estimate minus price while that surplus is above zero, the price fits the remaining budget of the slot and the rights limit is not reached.',
    `Listing: an unsold lot stays listed for ${MAX_LISTED_RELEASES} release slots and then counts as unsold. Lots released in the last ${MAX_LISTED_RELEASES - 1} slots of the horizon are cut off by the horizon before their window ends: they can sell but are not counted as unsold, the unsold share is over the other lots, and each scenario reports how many were cut off (listingCutOff).`,
    `Pricing rules: audit = the audit price; flat = the mean audit price of the run's lots rounded to the step; declining = the audit price, minus ${Math.round(DECLINE_PER_SLOT * 100)} % (rounded to the step, not below the floor) after each slot the lot stays unsold.`,
    `Sensitivity: rights limit in {${RIGHTS_LIMITS.map((l) => l ?? 'none').join(', ')}} x valueSigma in {${VALUE_SIGMAS.join(', ')}} x maskSigma in {${MASK_SIGMAS.join(', ')}} with studio sigma ${STUDIO_SIGMA}; all rules run on the same lots, studios, estimates and studio order within a scenario.`,
    'Overpayment: a purchase is overpaid when its price is above the realized value; overpayment is the sum of price minus realized value over those purchases.',
  ];
}

function best(
  results: Record<RuleName, RuleMetrics>,
  pick: (m: RuleMetrics) => number,
  higher: boolean,
): RuleName {
  let winner: RuleName = RULES[0];
  for (const name of RULES) {
    const a = pick(results[name]);
    const b = pick(results[winner]);
    if (higher ? a > b : a < b) winner = name;
  }
  return winner;
}

export function runSimulation(
  params: SimulationParams = DEFAULT_SIMULATION_PARAMS,
  settings: LotPriceSettings = DEFAULT_LOT_PRICE_SETTINGS,
): SimulationReport {
  const scenarios: ScenarioResult[] = [];
  for (const rightsLimit of RIGHTS_LIMITS) {
    for (const valueSigma of VALUE_SIGMAS) {
      for (const maskSigma of MASK_SIGMAS) {
        const built = buildScenario(params, valueSigma, maskSigma, rightsLimit, settings);
        scenarios.push({
          name: scenarioName(valueSigma, maskSigma, rightsLimit),
          valueSigma,
          maskSigma,
          rightsLimit,
          listingCutOff: listingCutOffCount(params.lots, params.releases, MAX_LISTED_RELEASES),
          results: runRules(built, settings),
        });
      }
    }
  }
  const summary = scenarios.map((s) => {
    const rev = best(s.results, (m) => m.revenueCents, true);
    const unsold = best(s.results, (m) => m.unsoldShare, false);
    const over = best(s.results, (m) => m.overpaidShare, false);
    return `${s.name}: highest revenue ${rev} (${settings.currency} ${(s.results[rev].revenueCents / 100).toFixed(2)}), lowest unsold share ${unsold} (${(s.results[unsold].unsoldShare * 100).toFixed(1)} %), lowest overpaid share ${over} (${(s.results[over].overpaidShare * 100).toFixed(1)} %); the rights limit cut short ${RULES.map((r) => `${r} ${(s.results[r].capBoundShare * 100).toFixed(1)} %`).join(', ')} of the buying turns.`;
  });
  return { params, currency: settings.currency, assumptions: assumptionsFor(params, settings), scenarios, summary };
}

const eur = (c: number): string => (c / 100).toFixed(2);
const pct = (v: number): string => (v * 100).toFixed(1);

export function renderMarkdown(report: SimulationReport): string {
  const lines: string[] = ['Synthetic simulation — not market data', '', '# Market simulation: pricing rules', ''];
  const p = report.params;
  lines.push(`Seed ${p.seed}, ${p.lots} lots, ${p.studios} studios, ${p.releases} release slots.`, '');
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
      lines.push(
        `| ${rule} | ${eur(m.revenueCents)} | ${m.soldCount} | ${pct(m.unsoldShare)} | ${m.buyerHHI.toFixed(4)} | ${pct(m.topBuyerShare)} | ${pct(m.overpaidShare)} | ${eur(m.overpaymentCents)} | ${eur(m.meanSurplusCents)} | ${pct(m.capBoundShare)} |`,
      );
    }
    lines.push('');
  }
  lines.push('## Summary', '');
  for (const s of report.summary) lines.push(`- ${s}`);
  lines.push('');
  return lines.join('\n');
}
