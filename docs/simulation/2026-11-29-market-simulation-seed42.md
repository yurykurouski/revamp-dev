Synthetic simulation — not market data

# Market simulation: pricing rules

Seed 42, 600 lots, 20 studios, 60 release slots.

## Assumptions

- Synthetic simulation — not market data: every lot, studio and valuation below is generated from the seed; no real business, studio or payment is involved.
- Size: 600 lots, 20 studios, 60 release slots, seed 42; lots are split evenly across the slots in generation order.
- Lot signals: site era score 0-8 (weights 25, 15, 15, 15, 10, 8, 6, 4, 2 %), accessibility violations = floor(8 x log-normal(0.9)) capped at 60, standards score = 100 - 10 x Binomial(10, 0.35), LCP = 1500 + log-normal(0.6) x 2500 ms; each signal is left out as not measured with 10 % probability.
- Audit price: the production formula (priceFromAudit) with floor EUR 15.00, cap EUR 99.00, step EUR 5.00 and weights 35/25/20/20 (site era, accessibility, standards, LCP).
- A lot with no measured signal at all (about 0.01 % of lots) is priced at the floor and listed in band "none" (production lists none; the simulation keeps it so every lot has a price); its true value is taken at need 0.5, and studios learned the average of the band "none" like any other band.
- True value of a lot to an average studio: EUR 60.00 x (0.4 + 1.2 x need) x log-normal(valueSigma), mean-one noise; hidden from studios.
- Studios: valuation multiplier log-normal(0.4) (some studios value leads more), mean budget per release slot EUR 25.00 and EUR 75.00 (scenario axis; the lower level is about EUR 1500.00 a month of 60 slots) x log-normal(0.5) spread; the budget of a slot that is not spent is not carried over to the next.
- Budget level 25.00 per slot: 42.3 % of lots have an audit price above the largest studio budget per slot (47.25), 2.7 % are priced at or below the mean studio budget (24.85).
- Budget level 75.00 per slot: 0.0 % of lots have an audit price above the largest studio budget per slot (141.75), 95.8 % are priced at or below the mean studio budget (74.54).
- Contact rights: a bought lot holds one of the studio's rights for 28 release slots (14 days at two release slots a day, as CONTACT_RIGHT_DAYS 14 and LOT_RELEASE_HOURS_UTC 9,17), then frees it; a studio holds at most the rights limit at a time, scenarios use 10 and no limit. Horizon: 60 release slots (30 days).
- Studio uncertainty: a studio sees only the masked listing (the audit band), so its estimate is multiplier x the average true value of the band x log-normal(maskSigma); its realized value of a bought lot is multiplier x true value.
- Behavior: in each slot studios act in a seeded random order and repeatedly buy the listed lot with the highest estimate minus price while that surplus is above zero, the price fits the remaining budget of the slot and the rights limit is not reached.
- Listing: an unsold lot stays listed for 4 release slots and then counts as unsold. Lots released in the last 3 slots of the horizon are cut off by the horizon before their window ends: they can sell but are not counted as unsold, the unsold share is over the other lots, and each scenario reports how many were cut off (listingCutOff).
- Pricing rules: audit = the audit price; flat = the mean audit price of the run's lots rounded to the step; declining = the audit price, minus 15 % (rounded to the step, not below the floor) after each slot the lot stays unsold.
- Sensitivity: rights limit in {10, none} x mean budget in {25.00, 75.00} x valueSigma in {0.3, 0.6} x maskSigma in {0.2, 0.5} with studio sigma 0.4; all rules run on the same lots, studios, estimates and studio order within a scenario.
- Thin results: a rule row with fewer than 30 sales or a single buyer (HHI at least 0.99) is flagged "thin: few sales/one buyer" and left out of the highest/lowest sentences of the summary.
- Overpayment: a purchase is overpaid when its price is above the realized value; overpayment is the sum of price minus realized value over those purchases.

## Scenario: valueSigma 0.3, maskSigma 0.2, rights limit 10, budget EUR 25.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 4865.00 | 154 | 74.7 | 0.1266 | 15.6 | 31.8 | 338.73 | 10.98 | 52.5 |
| flat (thin: few sales/one buyer) | 1080.00 | 24 | 96.0 | 1.0000 | 100.0 | 20.8 | 18.29 | 20.28 | 60.0 |
| declining | 7360.00 | 277 | 52.5 | 0.0737 | 8.7 | 17.7 | 242.82 | 18.41 | 52.9 |

## Scenario: valueSigma 0.3, maskSigma 0.5, rights limit 10, budget EUR 25.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 4925.00 | 157 | 74.6 | 0.1222 | 15.3 | 31.2 | 316.73 | 10.25 | 50.9 |
| flat (thin: few sales/one buyer) | 1080.00 | 24 | 96.0 | 1.0000 | 100.0 | 25.0 | 51.82 | 14.84 | 60.0 |
| declining | 7295.00 | 274 | 53.3 | 0.0734 | 8.8 | 17.2 | 272.97 | 17.96 | 53.2 |

## Scenario: valueSigma 0.6, maskSigma 0.2, rights limit 10, budget EUR 25.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 4925.00 | 156 | 74.4 | 0.1249 | 15.4 | 44.2 | 780.17 | 11.02 | 52.2 |
| flat (thin: few sales/one buyer) | 1080.00 | 24 | 96.0 | 1.0000 | 100.0 | 41.7 | 130.61 | 22.56 | 60.0 |
| declining | 7360.00 | 277 | 52.5 | 0.0737 | 8.7 | 32.9 | 839.89 | 17.74 | 52.8 |

## Scenario: valueSigma 0.6, maskSigma 0.5, rights limit 10, budget EUR 25.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 4925.00 | 157 | 74.6 | 0.1222 | 15.3 | 42.7 | 741.53 | 11.00 | 50.9 |
| flat (thin: few sales/one buyer) | 1080.00 | 24 | 96.0 | 1.0000 | 100.0 | 45.8 | 167.04 | 20.35 | 60.0 |
| declining | 7290.00 | 274 | 53.3 | 0.0735 | 8.8 | 32.5 | 879.44 | 17.22 | 53.2 |

## Scenario: valueSigma 0.3, maskSigma 0.2, rights limit 10, budget EUR 75.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 17370.00 | 403 | 33.2 | 0.0536 | 7.0 | 44.2 | 1771.50 | 11.59 | 63.4 |
| flat | 15840.00 | 352 | 41.6 | 0.0634 | 8.0 | 39.8 | 1406.49 | 11.79 | 63.1 |
| declining | 16485.00 | 436 | 25.8 | 0.0506 | 6.2 | 31.6 | 1125.28 | 15.56 | 74.6 |

## Scenario: valueSigma 0.3, maskSigma 0.5, rights limit 10, budget EUR 75.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 18355.00 | 420 | 30.0 | 0.0521 | 6.2 | 46.4 | 2376.02 | 8.91 | 67.9 |
| flat | 16065.00 | 357 | 40.4 | 0.0629 | 7.3 | 45.7 | 2010.28 | 8.52 | 66.8 |
| declining | 17480.00 | 439 | 26.1 | 0.0504 | 5.9 | 35.8 | 1727.96 | 13.53 | 72.7 |

## Scenario: valueSigma 0.6, maskSigma 0.2, rights limit 10, budget EUR 75.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 17509.00 | 403 | 33.3 | 0.0536 | 7.0 | 51.6 | 3509.37 | 11.45 | 63.3 |
| flat | 15840.00 | 352 | 41.6 | 0.0634 | 8.0 | 49.7 | 2999.78 | 11.19 | 63.0 |
| declining | 16440.00 | 436 | 25.8 | 0.0506 | 6.2 | 43.8 | 2578.12 | 13.79 | 74.9 |

## Scenario: valueSigma 0.6, maskSigma 0.5, rights limit 10, budget EUR 75.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 18350.00 | 420 | 30.0 | 0.0521 | 6.2 | 53.8 | 4142.40 | 8.25 | 67.5 |
| flat | 16065.00 | 357 | 40.4 | 0.0629 | 7.3 | 53.2 | 3500.48 | 7.80 | 66.8 |
| declining | 17395.00 | 439 | 26.1 | 0.0504 | 5.9 | 45.8 | 3168.93 | 13.33 | 73.0 |

## Scenario: valueSigma 0.3, maskSigma 0.2, rights limit none, budget EUR 25.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 9130.00 | 268 | 55.4 | 0.1689 | 22.0 | 30.2 | 568.32 | 13.59 | 0.0 |
| flat (thin: few sales/one buyer) | 2700.00 | 60 | 89.6 | 1.0000 | 100.0 | 21.7 | 96.77 | 23.93 | 0.0 |
| declining | 13920.00 | 440 | 24.4 | 0.1170 | 14.1 | 22.5 | 602.69 | 18.25 | 0.0 |

## Scenario: valueSigma 0.3, maskSigma 0.5, rights limit none, budget EUR 25.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 8805.00 | 260 | 56.8 | 0.1673 | 22.7 | 30.8 | 553.64 | 13.39 | 0.0 |
| flat (thin: few sales/one buyer) | 2700.00 | 60 | 89.6 | 1.0000 | 100.0 | 30.0 | 192.02 | 14.82 | 0.0 |
| declining | 13325.00 | 416 | 28.9 | 0.1179 | 14.4 | 20.7 | 567.36 | 17.66 | 0.0 |

## Scenario: valueSigma 0.6, maskSigma 0.2, rights limit none, budget EUR 25.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 9210.00 | 270 | 55.1 | 0.1681 | 21.9 | 42.6 | 1471.13 | 13.06 | 0.0 |
| flat (thin: few sales/one buyer) | 2700.00 | 60 | 89.6 | 1.0000 | 100.0 | 45.0 | 371.60 | 30.47 | 0.0 |
| declining | 13890.00 | 439 | 24.6 | 0.1175 | 14.1 | 39.2 | 1876.92 | 18.13 | 0.0 |

## Scenario: valueSigma 0.6, maskSigma 0.5, rights limit none, budget EUR 25.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 8805.00 | 260 | 56.8 | 0.1673 | 22.7 | 44.2 | 1423.24 | 13.26 | 0.0 |
| flat (thin: few sales/one buyer) | 2700.00 | 60 | 89.6 | 1.0000 | 100.0 | 51.7 | 428.12 | 21.27 | 0.0 |
| declining | 13340.00 | 416 | 28.9 | 0.1183 | 14.4 | 39.4 | 1765.17 | 17.02 | 0.0 |

## Scenario: valueSigma 0.3, maskSigma 0.2, rights limit none, budget EUR 75.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 27633.00 | 599 | 0.2 | 0.0802 | 15.2 | 34.4 | 2018.44 | 17.43 | 0.0 |
| flat | 26910.00 | 598 | 0.4 | 0.0920 | 18.1 | 33.6 | 2078.34 | 16.31 | 0.0 |
| declining | 27628.00 | 600 | 0.0 | 0.0792 | 15.0 | 34.7 | 2022.99 | 17.38 | 0.0 |

## Scenario: valueSigma 0.3, maskSigma 0.5, rights limit none, budget EUR 75.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 27623.00 | 599 | 0.2 | 0.0677 | 13.4 | 39.6 | 2788.51 | 13.53 | 0.0 |
| flat | 26955.00 | 599 | 0.2 | 0.0747 | 13.4 | 42.2 | 3059.26 | 11.85 | 0.0 |
| declining | 27643.00 | 600 | 0.0 | 0.0680 | 13.7 | 39.5 | 2804.59 | 13.68 | 0.0 |

## Scenario: valueSigma 0.6, maskSigma 0.2, rights limit none, budget EUR 75.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 27708.00 | 600 | 0.0 | 0.0796 | 15.0 | 47.5 | 4691.81 | 17.37 | 0.0 |
| flat | 26910.00 | 598 | 0.4 | 0.0919 | 17.7 | 45.6 | 4695.48 | 16.15 | 0.0 |
| declining | 27638.00 | 600 | 0.0 | 0.0787 | 14.8 | 47.8 | 4705.02 | 17.24 | 0.0 |

## Scenario: valueSigma 0.6, maskSigma 0.5, rights limit none, budget EUR 75.00 per slot

| rule | revenue EUR | sold | unsold % | HHI | top buyer % | overpaid % | overpayment EUR | mean surplus EUR | cap-cut turns % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit | 27708.00 | 600 | 0.0 | 0.0680 | 13.5 | 49.3 | 5391.40 | 13.52 | 0.0 |
| flat | 26955.00 | 599 | 0.2 | 0.0745 | 13.2 | 51.7 | 5508.15 | 11.72 | 0.0 |
| declining | 27643.00 | 600 | 0.0 | 0.0683 | 13.8 | 49.3 | 5377.57 | 13.73 | 0.0 |

## Summary

- valueSigma 0.3, maskSigma 0.2, rights limit 10, budget EUR 25.00 per slot: highest revenue declining (EUR 7360.00), lowest unsold share declining (52.5 %), lowest overpaid share declining (17.7 %); the rights limit cut short audit 52.5 %, flat 60.0 %, declining 52.9 % of the buying turns. Thin: few sales/one buyer, not compared: flat.
- valueSigma 0.3, maskSigma 0.5, rights limit 10, budget EUR 25.00 per slot: highest revenue declining (EUR 7295.00), lowest unsold share declining (53.3 %), lowest overpaid share declining (17.2 %); the rights limit cut short audit 50.9 %, flat 60.0 %, declining 53.2 % of the buying turns. Thin: few sales/one buyer, not compared: flat.
- valueSigma 0.6, maskSigma 0.2, rights limit 10, budget EUR 25.00 per slot: highest revenue declining (EUR 7360.00), lowest unsold share declining (52.5 %), lowest overpaid share declining (32.9 %); the rights limit cut short audit 52.2 %, flat 60.0 %, declining 52.8 % of the buying turns. Thin: few sales/one buyer, not compared: flat.
- valueSigma 0.6, maskSigma 0.5, rights limit 10, budget EUR 25.00 per slot: highest revenue declining (EUR 7290.00), lowest unsold share declining (53.3 %), lowest overpaid share declining (32.5 %); the rights limit cut short audit 50.9 %, flat 60.0 %, declining 53.2 % of the buying turns. Thin: few sales/one buyer, not compared: flat.
- valueSigma 0.3, maskSigma 0.2, rights limit 10, budget EUR 75.00 per slot: highest revenue audit (EUR 17370.00), lowest unsold share declining (25.8 %), lowest overpaid share declining (31.6 %); the rights limit cut short audit 63.4 %, flat 63.1 %, declining 74.6 % of the buying turns.
- valueSigma 0.3, maskSigma 0.5, rights limit 10, budget EUR 75.00 per slot: highest revenue audit (EUR 18355.00), lowest unsold share declining (26.1 %), lowest overpaid share declining (35.8 %); the rights limit cut short audit 67.9 %, flat 66.8 %, declining 72.7 % of the buying turns.
- valueSigma 0.6, maskSigma 0.2, rights limit 10, budget EUR 75.00 per slot: highest revenue audit (EUR 17509.00), lowest unsold share declining (25.8 %), lowest overpaid share declining (43.8 %); the rights limit cut short audit 63.3 %, flat 63.0 %, declining 74.9 % of the buying turns.
- valueSigma 0.6, maskSigma 0.5, rights limit 10, budget EUR 75.00 per slot: highest revenue audit (EUR 18350.00), lowest unsold share declining (26.1 %), lowest overpaid share declining (45.8 %); the rights limit cut short audit 67.5 %, flat 66.8 %, declining 73.0 % of the buying turns.
- valueSigma 0.3, maskSigma 0.2, rights limit none, budget EUR 25.00 per slot: highest revenue declining (EUR 13920.00), lowest unsold share declining (24.4 %), lowest overpaid share declining (22.5 %); the rights limit cut short audit 0.0 %, flat 0.0 %, declining 0.0 % of the buying turns. Thin: few sales/one buyer, not compared: flat.
- valueSigma 0.3, maskSigma 0.5, rights limit none, budget EUR 25.00 per slot: highest revenue declining (EUR 13325.00), lowest unsold share declining (28.9 %), lowest overpaid share declining (20.7 %); the rights limit cut short audit 0.0 %, flat 0.0 %, declining 0.0 % of the buying turns. Thin: few sales/one buyer, not compared: flat.
- valueSigma 0.6, maskSigma 0.2, rights limit none, budget EUR 25.00 per slot: highest revenue declining (EUR 13890.00), lowest unsold share declining (24.6 %), lowest overpaid share declining (39.2 %); the rights limit cut short audit 0.0 %, flat 0.0 %, declining 0.0 % of the buying turns. Thin: few sales/one buyer, not compared: flat.
- valueSigma 0.6, maskSigma 0.5, rights limit none, budget EUR 25.00 per slot: highest revenue declining (EUR 13340.00), lowest unsold share declining (28.9 %), lowest overpaid share declining (39.4 %); the rights limit cut short audit 0.0 %, flat 0.0 %, declining 0.0 % of the buying turns. Thin: few sales/one buyer, not compared: flat.
- valueSigma 0.3, maskSigma 0.2, rights limit none, budget EUR 75.00 per slot: highest revenue audit (EUR 27633.00), lowest unsold share declining (0.0 %), lowest overpaid share flat (33.6 %); the rights limit cut short audit 0.0 %, flat 0.0 %, declining 0.0 % of the buying turns.
- valueSigma 0.3, maskSigma 0.5, rights limit none, budget EUR 75.00 per slot: highest revenue declining (EUR 27643.00), lowest unsold share declining (0.0 %), lowest overpaid share declining (39.5 %); the rights limit cut short audit 0.0 %, flat 0.0 %, declining 0.0 % of the buying turns.
- valueSigma 0.6, maskSigma 0.2, rights limit none, budget EUR 75.00 per slot: highest revenue audit (EUR 27708.00), lowest unsold share audit (0.0 %), lowest overpaid share flat (45.6 %); the rights limit cut short audit 0.0 %, flat 0.0 %, declining 0.0 % of the buying turns.
- valueSigma 0.6, maskSigma 0.5, rights limit none, budget EUR 75.00 per slot: highest revenue audit (EUR 27708.00), lowest unsold share audit (0.0 %), lowest overpaid share audit (49.3 %); the rights limit cut short audit 0.0 %, flat 0.0 %, declining 0.0 % of the buying turns.
