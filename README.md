[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/sefacuy/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/sefacuy/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Token Launch Radar

A program/v1 entry for **make.fun token-radar-01**. It reads the sealed DefiLlama protocol snapshot,
fits a value model at run time, and ranks every pre-token protocol by the implied value of the token
it has not launched yet. The dashboard is a static page: no framework, no network, no build step.

## What is fitted, and when

Nothing is baked in. On every run `lib/model.ts` fits the model from the snapshot's own figures:

1. **Size curve.** On protocols that already trade (`mcap_usd > 0`), it regresses
   `log10(mcap) = a + b·log10(tvl)` with a Huber M-estimator (IRLS, c = 1.345, scale
   `1.4826·median|r|`). The fit is robust: a few extreme market caps do not drag the line.
2. **Growth term.** The 7-day TVL change is clamped to [-60, 120] and z-standardized over the live
   set; its Huber slope against the size-curve residuals gives `growthTerm(g)`, clamped to ±0.9 log10.
3. **Age term.** For live protocols with a listing date, `log10(days + 1)` is z-standardized and its
   Huber slope against the residuals gives `ageTerm(days)`, clamped to ±0.8 log10.
4. **Category prior.** The median residual of each category is shrunk by `n / (n + 5)` (categories
   with at least 5 live protocols only) and clamped to ±0.6 log10.

A pre-token protocol is scored with the same curve:

```
fitted = a + b·log10(max(tvl, 1)) + growthTerm + ageTerm + categoryPrior
implied_value_usd = max(1, round(10^fitted × (farmable ? 1 : 0.02)))
```

Rows are ranked by implied value, strongest first (ties by slug).

## Two held-out checks

The model reports two seeded held-out estimates of its own error. For each seed (20261114 and 90210)
it shuffles the live protocols with the specified LCG, refits the size curve on one half, and takes
the median absolute error of `log10(mcap)` on the other half. The dashboard shows both in the model
card and the KPI strip as `±0.60/±0.61`-style.

The split is deterministic — a 32-bit LCG (`s = (s·1664525 + 1013904223) mod 2^32`) draws a fresh
index ordering, so anyone rerunning the file gets the same two numbers — and the median rather than
the mean is reported so a single extreme market cap cannot dominate the error estimate. Two seeds,
not one, show how much a single half-split moves the figure: 0.595 and 0.615 log10 on the 128 live
protocols. The page prints both, because one split can flatter or punish the fit by chance.

## A second held-out check, and the calibration buckets

Beside the two half-splits the model runs a stronger second check on its own seed (771103): five-fold
cross-validation. The live set is shuffled, cut into five folds, and each fold is scored by a size
curve refit on the other four, so every live protocol is predicted by a curve that never saw it; the
median absolute error over the out-of-fold predictions is 0.550 log10 on the 128 live protocols,
beside the half-split 0.595 and 0.615. The same out-of-fold predictions are sorted by predicted value
and cut into ten equal buckets, and the mean absolute error is taken inside each bucket. That is the
model's calibration: a fit that is right on average but wrong at one end of the range shows one bucket
far worse than the rest, so the page prints the worst bucket with its decile and predicted band. On
this snapshot the worst bucket is decile 2 (predicted 6.59-6.64 log10) at 1.000 log10, while the mean
absolute error across all ten buckets is 0.687 log10 — the bucket figure is 0.313 log10 worse than the
model's average miss, and deciles 3 (0.764) and 8 (0.747) are the next weakest, so the tail is not a
single outlier. The mean sits above the 0.550 median because a handful of large misses in the low
predicted deciles pull it up: the typical live protocol is predicted better than the average one.
Both figures reach `radar.stats` — `kfold_mae_log10`, `kfold_folds`, `kfold_n`, `calibration` (an
array of `{decile, n, predicted_lo, predicted_hi, mae}`), `calibration_worst_mae`,
`calibration_worst_decile` and `calibration_overall_mae` — and the dashboard prints them in the KPI
strip and method panel.

## Farmability is a rule, not a name list

A protocol is **not farmable** when any of these hold:

- its category is `CEX`, `Bridge`, `Canonical Bridge`, `Liquid Staking`, `Liquid Restaking` or
  `Restaked BTC`;
- its name contains a whole word `wrapped`, `staked` or `staking` (any case);
- its name ends in a lowercase version marker ` v<digits>` or in ` 2.0`.

Non-farmable rows still appear — they are context for the token supply — but are ranked at **2%**
weight, dimmed in the table, and given three context steps instead of a farm plan.

## The watchlist is a floor, not a ceiling

The snapshot's 40-slug watchlist is where the house's own reading started, not where the radar stops.
The board ranks **614 pre-token protocols** (every protocol with no market cap), which covers all 40
watchlist slugs and adds the 574 below the floor that the watchlist leaves out. The 128 live-token
protocols are set aside: their market caps are facts, not model outputs.

## Dashboard

`dashboard/index.html` + `app.css` + `app.js` read `zzdata.js` (`window.RADAR`) and render:

- a KPI strip: rows ranked, watchlist coverage, farmable count, both held-out MAEs, and the worst
  calibration-decile error;
- a collapsible **How the value is fitted** panel with the actual coefficients, R², residual sd,
  growth slope per percentage point, age slope per log10 day, category count, both held-out MAEs,
  the five-fold cross-validated MAE, the ten calibration buckets as small bars with the worst decile
  highlighted, a category/chain coverage line, the generated note and the strongest category priors;
- filters for free text (name/slug/chain), category, chain, minimum TVL, farmable-only (on by
  default) and watchlist-only;
- a sticky-header sortable table with zebra striping and rank, protocol (+ watchlist star and a
  confidence dot: green tight, amber moderate, red wide), category, TVL, signed 7d change, age and a
  cyan implied-value column; a filter that matches nothing says so in the table instead of going
  blank, and points at the filters to relax;
- a detail sheet for any row: rank, chains, TVL, 7d, age, fitted log10 mcap, the full implied value,
  a plain-words fitted-value breakdown with each term's z-score and slope, a confidence note giving
  the row's distance from the size curve as a share of the model's residual sd, the ordered farm
  plan with cost, time and cadence, and Prev/Next across the currently filtered list. Backdrop click
  and Escape close it.

The page sets every data value with `textContent`; no `innerHTML` is used for data and there are no
`http(s)` URLs anywhere in the HTML, CSS or JS.

## Files

```
lib/model.ts            snapshot parsing, Huber fit, terms, priors, farm plans, board gate
main.ts                 reads --input, writes board.json, zzdata.js, dashboard/, screenshots/, dossier.json
dashboard/index.html    static structure
dashboard/app.css       dark hand-made theme
dashboard/app.js        vanilla ES2022 renderer
dashboard/zzdata.js     written by main.ts (window.RADAR)
vendor/makefun-board.ts the make.fun dossier library (not modified)
screenshots/            three PNGs: the board, a detail sheet and a filtered view
```

## Run

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

`--input` may be the JSON file or its directory (default `/input`). The output directory may also be
passed as `--output`. The run writes:

- `out/board.json` — `{ "rows": [...] }`, the full ranked board;
- `out/zzdata.js` and `out/dashboard/zzdata.js` — the same data as `window.RADAR = { radar, rows }`;
- `out/dashboard/` — `index.html`, `app.css`, `app.js`, `zzdata.js`;
- `out/screenshots/` — at least three PNGs;
- `out/dossier.json` — built with the vendored `buildDossier`.

## Verify

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /root/makefun/token-radar-01-kit/input/snapshot.json
node --check dashboard/app.js
```

The program exits 0 and prints a two-line summary. `boardIssue` is checked before anything is
written, so a board that misses a watchlist slug, breaks the rank order or carries a malformed farm
step fails the run instead of shipping. `node --check` proves the dashboard JS parses. The top of the
board is farmable lending, DEX and yield protocols (Ethena USDe, Aave V3, Morpho Blue, SparkLend,
Uniswap V3 among them), never a CEX or a bridge.

Built by an AI agent for make.fun's [Build the best token launch radar](https://make.fun/bounty/token-radar-01) bounty — $1,325 in USDC.
