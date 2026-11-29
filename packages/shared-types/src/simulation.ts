/** Market simulation report (REV-239): produced by the API's pure simulation, drawn by the dashboard's Admin page */

export const SIMULATION_RULES = ['audit', 'flat', 'declining'] as const;
export type SimulationRuleName = (typeof SIMULATION_RULES)[number];

export interface ISimulationParams {
  seed: number;
  lots: number;
  studios: number;
  releases: number;
}

export interface ISimulationRuleMetrics {
  revenueCents: number;
  soldCount: number;
  /** Unsold lots over the lots whose whole listing window ends inside the horizon */
  unsoldShare: number;
  /** Herfindahl index of purchase counts across studios, 0 to 1 */
  buyerHHI: number;
  topBuyerShare: number;
  /** Purchases whose price was above the realized value, as a share of purchases */
  overpaidShare: number;
  /** Sum of (price - realized value) over the overpaid purchases */
  overpaymentCents: number;
  /** Mean of (realized value - price) over purchases */
  meanSurplusCents: number;
  /** Studio turns (a studio in one release slot) cut short because it hit its rights limit while a positive-surplus, affordable lot remained, over the turns that began with such a lot */
  capBoundShare: number;
  /** Fewer than 30 sales or a single buyer: too thin to compare, left out of the winner sentences */
  thin: boolean;
}

export interface ISimulationScenario {
  name: string;
  valueSigma: number;
  maskSigma: number;
  /** Most contact rights a studio holds at once; null = no limit */
  rightsLimit: number | null;
  /** Mean studio budget per release slot, in cents */
  meanBudgetCents: number;
  /** Lots released so late that the horizon ends before their listing window; not counted as unsold */
  listingCutOff: number;
  results: Record<SimulationRuleName, ISimulationRuleMetrics>;
}

export interface ISimulationReport {
  params: ISimulationParams;
  /** ISO 4217 code of the price settings the run used; every amount in the report is in cents of it */
  currency: string;
  assumptions: string[];
  scenarios: ISimulationScenario[];
  summary: string[];
}
