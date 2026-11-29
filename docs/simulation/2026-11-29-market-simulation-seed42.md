Synthetic simulation — not market data

# Market simulation: pricing rules

Seed 42, 600 lots, 20 studios, 60 release slots.

## Assumptions

- Synthetic simulation — not market data: every lot, studio and valuation below is generated from the seed; no real business, studio or payment is involved.
- Size: 600 lots, 20 studios, 60 release slots, seed 42; lots are split evenly across the slots in generation order.
- Lot signals: site era score 0-8 (weights 25, 15, 15, 15, 10, 8, 6, 4, 2 %), accessibility violations = floor(8 x log-normal(0.9)) capped at 60, standards score = 100 - 10 x Binomial(10, 0.35), LCP = 1500 + log-normal(0.6) x 2500 ms; each signal is left out as not measured with 10 % probability.
- Audit price: the production formula (priceFromAudit) with floor EUR 15.00, cap EUR 99.00, step EUR 5.00 and weights 35/25/20/20 (site era, accessibility, standards, LCP).
- True value of a lot to an average studio: EUR 60.00 x (0.4 + 1.2 x need) x log-normal(valueSigma), mean-one noise; hidden from studios.
- Studios: valuation multiplier log-normal(0.4) (some studios value leads more), budget per release slot EUR 100 x log-normal(0.5).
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
| audit | 17810.00 | 409 | 31.8 | 0.0535 | 6.4 | 39.4 | 1632.01 | 11.21 | 60.4 |
| flat | 17640.00 | 392 | 34.7 | 0.0565 | 6.9 | 38.8 | 1557.57 | 12.17 | 58.6 |
| declining | 17170.00 | 438 | 27.0 | 0.0504 | 5.9 | 32.0 | 1224.46 | 15.22 | 64.1 |

## Scenario: valueSigma 0.3, maskSigma 0.5, rights limit 10

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 19134.00 | 425 | 29.2 | 0.0516 | 5.9 | 45.6 | 2309.14 | 9.20 | 62.6 |
| flat | 17955.00 | 399 | 33.5 | 0.0558 | 6.3 | 44.6 | 2257.07 | 9.91 | 61.6 |
| declining | 17944.00 | 440 | 26.7 | 0.0503 | 5.7 | 38.4 | 1706.82 | 13.37 | 64.1 |

## Scenario: valueSigma 0.6, maskSigma 0.2, rights limit 10

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 17968.00 | 409 | 31.8 | 0.0534 | 6.4 | 49.4 | 3374.13 | 10.80 | 60.1 |
| flat | 17640.00 | 392 | 34.7 | 0.0565 | 6.9 | 49.2 | 3215.56 | 12.04 | 58.5 |
| declining | 17204.00 | 438 | 27.0 | 0.0504 | 5.9 | 44.3 | 2828.16 | 14.05 | 64.0 |

## Scenario: valueSigma 0.6, maskSigma 0.5, rights limit 10

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 19079.00 | 424 | 29.3 | 0.0516 | 6.1 | 52.1 | 4046.63 | 8.61 | 62.6 |
| flat | 17955.00 | 399 | 33.5 | 0.0558 | 6.3 | 54.1 | 3867.00 | 9.68 | 61.6 |
| declining | 17929.00 | 439 | 26.8 | 0.0503 | 5.9 | 47.4 | 3359.21 | 12.56 | 63.9 |

## Scenario: valueSigma 0.3, maskSigma 0.2, rights limit none

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 27708.00 | 600 | 0.0 | 0.0731 | 14.7 | 33.5 | 1885.48 | 17.25 | 0.0 |
| flat | 27000.00 | 600 | 0.0 | 0.0849 | 19.2 | 32.5 | 1975.08 | 17.10 | 0.0 |
| declining | 27698.00 | 600 | 0.0 | 0.0731 | 14.7 | 33.5 | 1885.48 | 17.27 | 0.0 |

## Scenario: valueSigma 0.3, maskSigma 0.5, rights limit none

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 27708.00 | 600 | 0.0 | 0.0631 | 12.7 | 37.5 | 2511.10 | 13.88 | 0.0 |
| flat | 27000.00 | 600 | 0.0 | 0.0670 | 13.7 | 38.2 | 2885.06 | 12.58 | 0.0 |
| declining | 27708.00 | 600 | 0.0 | 0.0631 | 12.7 | 37.5 | 2511.10 | 13.88 | 0.0 |

## Scenario: valueSigma 0.6, maskSigma 0.2, rights limit none

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 27708.00 | 600 | 0.0 | 0.0728 | 15.0 | 45.5 | 4502.25 | 16.95 | 0.0 |
| flat | 27000.00 | 600 | 0.0 | 0.0841 | 18.8 | 45.0 | 4574.71 | 16.60 | 0.0 |
| declining | 27698.00 | 600 | 0.0 | 0.0728 | 15.0 | 45.5 | 4502.25 | 16.97 | 0.0 |

## Scenario: valueSigma 0.6, maskSigma 0.5, rights limit none

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-bound % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 27708.00 | 600 | 0.0 | 0.0633 | 12.7 | 47.2 | 4964.15 | 13.07 | 0.0 |
| flat | 27000.00 | 600 | 0.0 | 0.0664 | 13.3 | 50.2 | 5309.15 | 12.10 | 0.0 |
| declining | 27708.00 | 600 | 0.0 | 0.0633 | 12.7 | 47.2 | 4964.15 | 13.07 | 0.0 |

## Summary

- valueSigma 0.3, maskSigma 0.2, rights limit 10: highest revenue audit (EUR 17810.00), lowest unsold share declining (27.0 %), lowest overpaid share declining (32.0 %); the rights limit blocked audit 60.4 %, flat 58.6 %, declining 64.1 % of purchase attempts.
- valueSigma 0.3, maskSigma 0.5, rights limit 10: highest revenue audit (EUR 19134.00), lowest unsold share declining (26.7 %), lowest overpaid share declining (38.4 %); the rights limit blocked audit 62.6 %, flat 61.6 %, declining 64.1 % of purchase attempts.
- valueSigma 0.6, maskSigma 0.2, rights limit 10: highest revenue audit (EUR 17968.00), lowest unsold share declining (27.0 %), lowest overpaid share declining (44.3 %); the rights limit blocked audit 60.1 %, flat 58.5 %, declining 64.0 % of purchase attempts.
- valueSigma 0.6, maskSigma 0.5, rights limit 10: highest revenue audit (EUR 19079.00), lowest unsold share declining (26.8 %), lowest overpaid share declining (47.4 %); the rights limit blocked audit 62.6 %, flat 61.6 %, declining 63.9 % of purchase attempts.
- valueSigma 0.3, maskSigma 0.2, rights limit none: highest revenue audit (EUR 27708.00), lowest unsold share audit (0.0 %), lowest overpaid share flat (32.5 %); the rights limit blocked audit 0.0 %, flat 0.0 %, declining 0.0 % of purchase attempts.
- valueSigma 0.3, maskSigma 0.5, rights limit none: highest revenue audit (EUR 27708.00), lowest unsold share audit (0.0 %), lowest overpaid share audit (37.5 %); the rights limit blocked audit 0.0 %, flat 0.0 %, declining 0.0 % of purchase attempts.
- valueSigma 0.6, maskSigma 0.2, rights limit none: highest revenue audit (EUR 27708.00), lowest unsold share audit (0.0 %), lowest overpaid share flat (45.0 %); the rights limit blocked audit 0.0 %, flat 0.0 %, declining 0.0 % of purchase attempts.
- valueSigma 0.6, maskSigma 0.5, rights limit none: highest revenue audit (EUR 27708.00), lowest unsold share audit (0.0 %), lowest overpaid share audit (47.2 %); the rights limit blocked audit 0.0 %, flat 0.0 %, declining 0.0 % of purchase attempts.
