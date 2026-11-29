Synthetic simulation — not market data

# Market simulation: pricing rules

Seed 42, 500 lots, 12 studios, 20 release slots.

## Assumptions

- Synthetic simulation — not market data: every lot, studio and valuation below is generated from the seed; no real business, studio or payment is involved.
- Size: 500 lots, 12 studios, 20 release slots, seed 42; lots are split evenly across the slots in generation order.
- Lot signals: site era score 0-8 (weights 25, 15, 15, 15, 10, 8, 6, 4, 2 %), accessibility violations = floor(8 x log-normal(0.9)) capped at 60, standards score = 100 - 10 x Binomial(10, 0.35), LCP = 1500 + log-normal(0.6) x 2500 ms; each signal is left out as not measured with 10 % probability.
- Audit price: the production formula (priceFromAudit) with floor EUR 15.00, cap EUR 99.00, step EUR 5.00 and weights 35/25/20/20 (site era, accessibility, standards, LCP).
- True value of a lot to an average studio: EUR 60.00 x (0.4 + 1.2 x need) x log-normal(valueSigma), mean-one noise; hidden from studios.
- Studios: valuation multiplier log-normal(0.4) (some studios value leads more), budget per release slot EUR 100 x log-normal(0.5), at most 10 contact rights held.
- Studio uncertainty: a studio sees only the masked listing (the audit band), so its estimate is multiplier x the average true value of the band x log-normal(maskSigma); its realized value of a bought lot is multiplier x true value.
- Behavior: in each slot studios act in a seeded random order and repeatedly buy the listed lot with the highest estimate minus price while that surplus is above zero, the price fits the remaining budget of the slot and the rights limit is not reached.
- Listing: an unsold lot stays listed for 4 release slots and then counts as unsold.
- Pricing rules: audit = the audit price; flat = the mean audit price of the run's lots rounded to the step; declining = the audit price, minus 15 % (rounded to the step, not below the floor) after each slot the lot stays unsold.
- Sensitivity: valueSigma in {0.3, 0.6} x maskSigma in {0.2, 0.5} with studio sigma 0.4; all rules run on the same lots, studios, estimates and studio order within a scenario.
- Overpayment: a purchase is overpaid when its price is above the realized value; overpayment is the sum of price minus realized value over those purchases.

## Scenario: valueSigma 0.3, maskSigma 0.2

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 4385.00 | 108 | 78.4 | 0.0900 | 9.3 | 44.4 | 447.04 | 8.78 |
| flat | 4500.00 | 100 | 80.0 | 0.1000 | 10.0 | 38.0 | 440.97 | 15.27 |
| declining | 4585.00 | 120 | 76.0 | 0.0833 | 8.3 | 36.7 | 382.24 | 11.18 |

## Scenario: valueSigma 0.3, maskSigma 0.5

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 4835.00 | 111 | 77.8 | 0.0894 | 9.0 | 49.5 | 788.19 | 4.52 |
| flat | 4500.00 | 100 | 80.0 | 0.1000 | 10.0 | 44.0 | 647.26 | 12.54 |
| declining | 4935.00 | 120 | 76.0 | 0.0833 | 8.3 | 40.8 | 667.47 | 7.30 |

## Scenario: valueSigma 0.6, maskSigma 0.2

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 4385.00 | 108 | 78.4 | 0.0900 | 9.3 | 49.1 | 803.71 | 9.89 |
| flat | 4500.00 | 100 | 80.0 | 0.1000 | 10.0 | 45.0 | 798.23 | 17.94 |
| declining | 4605.00 | 120 | 76.0 | 0.0833 | 8.3 | 47.5 | 839.90 | 10.50 |

## Scenario: valueSigma 0.6, maskSigma 0.5

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 4929.00 | 111 | 77.8 | 0.0894 | 9.0 | 58.6 | 1297.88 | 1.46 |
| flat | 4500.00 | 100 | 80.0 | 0.1000 | 10.0 | 51.0 | 993.36 | 14.69 |
| declining | 4974.00 | 120 | 76.0 | 0.0833 | 8.3 | 50.0 | 1149.49 | 5.76 |

## Summary

- valueSigma 0.3, maskSigma 0.2: highest revenue declining (EUR 4585.00), lowest unsold share declining (76.0 %), lowest overpaid share declining (36.7 %).
- valueSigma 0.3, maskSigma 0.5: highest revenue declining (EUR 4935.00), lowest unsold share declining (76.0 %), lowest overpaid share declining (40.8 %).
- valueSigma 0.6, maskSigma 0.2: highest revenue declining (EUR 4605.00), lowest unsold share declining (76.0 %), lowest overpaid share flat (45.0 %).
- valueSigma 0.6, maskSigma 0.5: highest revenue declining (EUR 4974.00), lowest unsold share declining (76.0 %), lowest overpaid share declining (50.0 %).
