# BUILD SPEC — Token Launch Radar (make.fun token-radar-01)

Build a program/v1 entry. Node 22, TypeScript run natively (`node main.ts`), standard library only.
The repo layout is fixed. `vendor/makefun-board.ts` and `LICENSE` already exist — DO NOT MODIFY THEM.

Read the sealed snapshot at `<kit>/input/snapshot.json` (path passed with --input; default /input/snapshot.json).
It has: as_of (YYYY-MM-DD), floor_usd (50000000), protocols (758 objects: slug, name, category|null, chains[],
tvl_usd, change_7d|null, mcap_usd|null, listed_at|null, gecko_id|null, symbol|null), watchlist (40 slugs).

## Files to write

### lib/model.ts
Export: Snapshot/SnapshotProtocol interfaces, parseSnapshot(text) (validate shape; throw on bad JSON),
huberFit(xs, ys) (Huber M-estimator, IRLS, c=1.345, init a=median(y), b=0, up to 40 iters, scale s=1.4826*median|resid|,
weights w=min(1, c*s/|r|), weighted least squares closed form, stop when delta<1e-10; return [a,b]),
buildRadar(snapshot) -> {board, radar}, boardIssue(board, snapshot) -> string|null, and types BoardRow/Radar/FitStats.

Model pipeline (fit everything at run time from the snapshot; never special-case a name):
1. live = protocols with mcap_usd>0 and tvl_usd>0; pre = protocols with mcap_usd===null.
2. Size curve on live: log10 mcap = a + b*log10 tvl via huberFit. resid = y - fit.
3. Growth term: z-standardize change_7d (clamped [-60,120]) over live, huberFit(z, resid) -> gaZ.
   growthTerm(g) = clamp(gaZ * clamp((clamp(g,-60,120)-mean)/sd, -3, 3), -0.9, 0.9).
4. Age term: over live with listed_at, x=log10(days+1) z-standardized, huberFit -> aaZ.
   ageTerm(days) = clamp(aaZ * ((log10(days+1)-mean)/sd), -0.8, 0.8). days = as_of - listed_at, >=0.
5. Category prior: median resid per category over live; keep categories with n>=5; shrink: prior * n/(n+5); clamp +-0.6.
6. Held-out validation x2 (seeds 20261114 and 90210; LCG rand: s=(s*1664525+1013904223)>>>0):
   shuffle live indices, train=half, refit size curve on train, median |err| on test half. Store [mae1, mae2].
7. Farmability rule (a rule, not a name list): NOT farmable if category in {CEX, Bridge, Canonical Bridge,
   Liquid Staking, Liquid Restaking, Restaked BTC} OR name matches /\b(wrapped|staked|staking)\b/i
   OR name ends with " v<digits>" or " 2.0".
8. Every pre-token protocol is scored:
   fitted = a + b*log10(max(tvl,1)) + growthTerm + ageTerm + catPrior;
   implied_value_usd = max(1, round(10^fitted * (farmable ? 1 : 0.02)));
   rank by implied desc (tie: slug asc), rank = 1..N.
9. Farm plan per row: 4-6 strings, each 20-600 chars, concrete, with budgets scaled to TVL
   (>=1e9: $500-$2,000; >=1e8: $200-$800; else $50-$300) and the row's own 7d change and age.
   Category-specific steps (Lending/CDP: supply+borrow with health factor; Dexs: swap weekly + LP;
   Liquid/Yield: deposit + compound cadence; else: core product usage + weekly consistency),
   an age-signal step ("has run N days/years without a token"), and an exit step.
   Non-farmable rows (context): 3 steps saying it is a CEX/bridge/wrapped product ranked at 2% weight,
   no farming advised, look at farmable rows instead.

board rows carry extra keys: category, chains, tvl_usd, change_7d, age_days, farmable, on_watchlist, fitted_log10_mcap.

boardIssue checks: 100..4000 rows; watchlist all covered; ranks 1..N in order; implied non-increasing;
not all implied equal; farm_steps 3..12 strings 20..600 chars; implied positive safe integers.

radar object: {board, as_of, floor_usd, stats:{n_live, size_intercept, size_slope, size_r2, resid_sd,
growth_slope (per pct point = gaZ/sd), age_slope (per log10 day = aaZ/sd), n_age, categories_used,
holdout_mae_log10:[m1,m2]}, watchlist_size, early_size, live_size, generated_note}.

### main.ts
Read --input (default /input), MAKEFUN_OUTPUT_DIR or --output (default /output):
write /output/board.json = JSON.stringify({rows: board})+\n;
payload = `window.RADAR = ${JSON.stringify({radar, rows: board})};\n`
  -> write to out/zzdata.js AND out/dashboard/zzdata.js (mkdir -p);
copy dashboard/* and screenshots/* into out/dashboard and out/screenshots (skip dotfiles; regular files only;
exit 1 if fewer than 3 screenshots);
write /output/dossier.json with buildDossier(out, {text_max_bytes: 65536, screenshots: {max: 4, max_bytes: 524288},
dashboard: {max_files: 400, max_bytes: 4194304}}) from ./vendor/makefun-board.ts (read its exports first).
Print a 2-line summary.

### dashboard/index.html
Static page, no framework, NO http(s) URLs anywhere in attributes/CSS/JS imports. Structure:
header.top (brand .brand with .logo + h1 "Token Launch Radar" + p.sub; .kpis div);
details.method#method (empty, JS fills); section.filters with #q (search), #cat (select, option "All categories"),
#chain (select), #farmOnly + #wlOnly checkboxes, #minTvl select (0/1e7/5e7/2.5e8/1e9);
.tablewrap > table#board thead th[data-k=rank|name|category|tvl_usd|change_7d|age_days|implied_value_usd] + tbody#rows;
div.modal.hidden#modal > div.sheet#sheet; footer.foot#foot.
<script src="zzdata.js"></script> then <script src="app.js"></script>.

### dashboard/app.css
Dark hand-made theme: bg #0b0f16, panels #111927, cyan accent #35d6e8, amber #f2b23e, green/red for 7d.
KPI cards, collapsible method panel (summary arrow rotate on [open]), filter bar, sticky-header table with
hover rows, chips, cyan implied-value column, pill buttons, modal sheet with backdrop blur. ~300 lines.
Classes used by JS: .kpi .kpi-label .kpi-value, .model-card .model-equation .model-list .prior-list .model-note,
.chip .chip.cat .chip.chain, .btn, .wl-star, td.up td.down, tr.dim, td.implied, .modal.hidden, .sheet, .farm-plan.

### dashboard/app.js (vanilla ES2022, event delegation, document fragments, textContent for all data — never innerHTML with data)
- KPIs: rows ranked, watchlist covered, farmable count, held-out MAE avg ("±0.55 log10" style).
- #method: summary "How the value is fitted"; body model card with ACTUAL stats: equation with coefficients,
  R2, resid sd, growth slope per pct, age slope per log10 day over n_age, categories_used, both held-out MAEs,
  radar.generated_note. Category priors: top 6 by |prior| + "+ N more categories fitted (all shown in board.json)".
- Populate #cat/#chain from rows. Filters: #q matches name/slug/chains; #farmOnly default checked; #wlOnly;
  #minTvl. Re-render on input/change.
- Table: sortable th[data-k] with arrows; columns rank / name(+★ if on_watchlist, tr.dim when !farmable) /
  category / TVL ($1.2B/$340M) / 7d (signed, td.up green td.down red with ▲▼) / age (3.2y or 245d) /
  implied value (cyan, $208M style) / "Farm plan" button (data-act="open").
- Modal: fill #sheet on click — name, Rank #N, category, chains chips, TVL, 7d, age, fitted_log10_mcap,
  full implied value + "$208M approximately", "Fitted-value breakdown" list in plain words (size curve value,
  growth adds X log10, age adds, category prior, residual), "Farm plan" ordered list with cost/time in <strong>,
  Prev/Next across the FILTERED list (data-act prev/next, disabled at ends), Close (data-act="close").
  Close on backdrop click and Escape. IMPORTANT: the sheet must render fully on the FIRST click.
- #foot: "Snapshot as of <as_of> · <early_size> pre-token protocols ranked · <live_size> live-token protocols
  set aside · watchlist floor $50M".

### README.md
Explain: fitted at run time, size curve + growth/age/category terms, two held-out MAEs, farmability rule,
watchlist floor not ceiling (614 ranked, 40 watchlist), dashboard features, run command.

## Verify before finishing
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot path>
- exits 0, prints summary; out holds board.json, dossier.json, dashboard/{index.html,app.css,app.js,zzdata.js},
  screenshots/ (3 images).
- Run node --check on dashboard/app.js.
- Print top-10 board rows (rank, name, implied) — the top of the board must be farmable lending/dex/yield
  protocols (Aave V3, Morpho Blue, Ethena USDe, SparkLend, Uniswap V3 are expected near the top), NOT CEXes or bridges.
