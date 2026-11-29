Synthetic simulation — not market data

# Market simulation: pricing rules

Seed 42, 600 lots, 20 studios, 60 release slots.

## Assumptions

- Synthetic simulation — not market data: every lot, studio and valuation below is generated from the seed; no real business, studio or payment is involved.
- Size: 600 lots, 20 studios, 60 release slots, seed 42; lots are split evenly across the slots in generation order.
- Lot signals: site era score 0-8 (weights 25, 15, 15, 15, 10, 8, 6, 4, 2 %), accessibility violations = floor(8 x log-normal(0.9)) capped at 60, standards score = 100 - 10 x Binomial(10, 0.35), LCP = 1500 + log-normal(0.6) x 2500 ms; each signal is left out as not measured with 10 % probability.
- Audit price: the production formula (priceFromAudit) with floor EUR 15.00, cap EUR 99.00, step EUR 5.00 and weights 35/25/20/20 (site era, accessibility, standards, LCP).
- True value of a lot to an average studio: EUR 60.00 x (0.4 + 1.2 x need) x log-normal(valueSigma), mean-one noise; hidden from studios.
- Studios: valuation multiplier log-normal(0.4) (some studios value leads more), budget per release slot EUR 25.00 x log-normal(0.5) (about EUR 1500.00 a month of 60 slots; the budget of a slot that is not spent is not carried over to the next).
- Contact rights: a bought lot holds one of the studio's rights for 28 release slots (14 days at two release slots a day, as CONTACT_RIGHT_DAYS 14 and LOT_RELEASE_HOURS_UTC 9,17), then frees it; a studio holds at most the rights limit at a time, scenarios use 10 and no limit. Horizon: 60 release slots (30 days).
- Studio uncertainty: a studio sees only the masked listing (the audit band), so its estimate is multiplier x the average true value of the band x log-normal(maskSigma); its realized value of a bought lot is multiplier x true value.
- Behavior: in each slot studios act in a seeded random order and repeatedly buy the listed lot with the highest estimate minus price while that surplus is above zero, the price fits the remaining budget of the slot and the rights limit is not reached.
- Listing: an unsold lot stays listed for 4 release slots and then counts as unsold.
- Pricing rules: audit = the audit price; flat = the mean audit price of the run's lots rounded to the step; declining = the audit price, minus 15 % (rounded to the step, not below the floor) after each slot the lot stays unsold.
- Sensitivity: rights limit in {10, none} x valueSigma in {0.3, 0.6} x maskSigma in {0.2, 0.5} with studio sigma 0.4; all rules run on the same lots, studios, estimates and studio order within a scenario.
- Overpayment: a purchase is overpaid when its price is above the realized value; overpayment is the sum of price minus realized value over those purchases.

## Scenario: valueSigma 0.3, maskSigma 0.2, rights limit 10

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 4865.00 | 154 | 74.3 | 0.1266 | 15.6 | 31.8 | 338.73 | 10.98 | 52.3 |
| flat | 1080.00 | 24 | 96.0 | 1.0000 | 100.0 | 20.8 | 18.29 | 20.28 | 60.0 |
| declining | 7360.00 | 277 | 53.8 | 0.0737 | 8.7 | 17.7 | 242.82 | 18.41 | 52.6 |

## Scenario: valueSigma 0.3, maskSigma 0.5, rights limit 10

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 4925.00 | 157 | 73.8 | 0.1222 | 15.3 | 31.2 | 316.73 | 10.25 | 50.9 |
| flat | 1080.00 | 24 | 96.0 | 1.0000 | 100.0 | 25.0 | 51.82 | 14.84 | 60.0 |
| declining | 7295.00 | 274 | 54.3 | 0.0734 | 8.8 | 17.2 | 272.97 | 17.96 | 52.6 |

## Scenario: valueSigma 0.6, maskSigma 0.2, rights limit 10

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 4925.00 | 156 | 74.0 | 0.1249 | 15.4 | 44.2 | 780.17 | 11.02 | 52.0 |
| flat | 1080.00 | 24 | 96.0 | 1.0000 | 100.0 | 41.7 | 130.61 | 22.56 | 60.0 |
| declining | 7360.00 | 277 | 53.8 | 0.0737 | 8.7 | 32.9 | 839.89 | 17.74 | 52.5 |

## Scenario: valueSigma 0.6, maskSigma 0.5, rights limit 10

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 4925.00 | 157 | 73.8 | 0.1222 | 15.3 | 42.7 | 741.53 | 11.00 | 50.9 |
| flat | 1080.00 | 24 | 96.0 | 1.0000 | 100.0 | 45.8 | 167.04 | 20.35 | 60.0 |
| declining | 7290.00 | 274 | 54.3 | 0.0735 | 8.8 | 32.5 | 879.44 | 17.22 | 52.6 |

## Scenario: valueSigma 0.3, maskSigma 0.2, rights limit none

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 9130.00 | 268 | 55.3 | 0.1689 | 22.0 | 30.2 | 568.32 | 13.59 | 0.0 |
| flat | 2700.00 | 60 | 90.0 | 1.0000 | 100.0 | 21.7 | 96.77 | 23.93 | 0.0 |
| declining | 13920.00 | 440 | 26.7 | 0.1170 | 14.1 | 22.5 | 602.69 | 18.25 | 0.0 |

## Scenario: valueSigma 0.3, maskSigma 0.5, rights limit none

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 8805.00 | 260 | 56.7 | 0.1673 | 22.7 | 30.8 | 553.64 | 13.39 | 0.0 |
| flat | 2700.00 | 60 | 90.0 | 1.0000 | 100.0 | 30.0 | 192.02 | 14.82 | 0.0 |
| declining | 13325.00 | 416 | 30.7 | 0.1179 | 14.4 | 20.7 | 567.36 | 17.66 | 0.0 |

## Scenario: valueSigma 0.6, maskSigma 0.2, rights limit none

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 9210.00 | 270 | 55.0 | 0.1681 | 21.9 | 42.6 | 1471.13 | 13.06 | 0.0 |
| flat | 2700.00 | 60 | 90.0 | 1.0000 | 100.0 | 45.0 | 371.60 | 30.47 | 0.0 |
| declining | 13890.00 | 439 | 26.8 | 0.1175 | 14.1 | 39.2 | 1876.92 | 18.13 | 0.0 |

## Scenario: valueSigma 0.6, maskSigma 0.5, rights limit none

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 8805.00 | 260 | 56.7 | 0.1673 | 22.7 | 44.2 | 1423.24 | 13.26 | 0.0 |
| flat | 2700.00 | 60 | 90.0 | 1.0000 | 100.0 | 51.7 | 428.12 | 21.27 | 0.0 |
| declining | 13340.00 | 416 | 30.7 | 0.1183 | 14.4 | 39.4 | 1765.17 | 17.02 | 0.0 |

## Summary

- valueSigma 0.3, maskSigma 0.2, rights limit 10: highest revenue declining (EUR 7360.00), lowest unsold share declining (53.8 %), lowest overpaid share declining (17.7 %); the rights limit blocked audit 52.3 %, flat 60.0 %, declining 52.6 % of purchase attempts.
- valueSigma 0.3, maskSigma 0.5, rights limit 10: highest revenue declining (EUR 7295.00), lowest unsold share declining (54.3 %), lowest overpaid share declining (17.2 %); the rights limit blocked audit 50.9 %, flat 60.0 %, declining 52.6 % of purchase attempts.
- valueSigma 0.6, maskSigma 0.2, rights limit 10: highest revenue declining (EUR 7360.00), lowest unsold share declining (53.8 %), lowest overpaid share declining (32.9 %); the rights limit blocked audit 52.0 %, flat 60.0 %, declining 52.5 % of purchase attempts.
- valueSigma 0.6, maskSigma 0.5, rights limit 10: highest revenue declining (EUR 7290.00), lowest unsold share declining (54.3 %), lowest overpaid share declining (32.5 %); the rights limit blocked audit 50.9 %, flat 60.0 %, declining 52.6 % of purchase attempts.
- valueSigma 0.3, maskSigma 0.2, rights limit none: highest revenue declining (EUR 13920.00), lowest unsold share declining (26.7 %), lowest overpaid share flat (21.7 %); the rights limit blocked audit 0.0 %, flat 0.0 %, declining 0.0 % of purchase attempts.
- valueSigma 0.3, maskSigma 0.5, rights limit none: highest revenue declining (EUR 13325.00), lowest unsold share declining (30.7 %), lowest overpaid share declining (20.7 %); the rights limit blocked audit 0.0 %, flat 0.0 %, declining 0.0 % of purchase attempts.
- valueSigma 0.6, maskSigma 0.2, rights limit none: highest revenue declining (EUR 13890.00), lowest unsold share declining (26.8 %), lowest overpaid share declining (39.2 %); the rights limit blocked audit 0.0 %, flat 0.0 %, declining 0.0 % of purchase attempts.
- valueSigma 0.6, maskSigma 0.5, rights limit none: highest revenue declining (EUR 13340.00), lowest unsold share declining (30.7 %), lowest overpaid share declining (39.4 %); the rights limit blocked audit 0.0 %, flat 0.0 %, declining 0.0 % of purchase attempts.
