// The token radar's model: one sealed snapshot in, one ranked board out.
//
// Every figure is fitted at run time from the snapshot itself. There is no name list: the same
// huber-regressed size curve and the same growth, age and category terms score every protocol.
//
//   log10(mcap) = a + b*log10(tvl) + growthTerm + ageTerm + categoryPrior
//
// The size curve is fitted on the protocols that already trade (mcap_usd > 0). Growth and age are
// fitted as robust slopes on that curve's residuals, and the category prior is the shrunk median
// residual of each category. A protocol with no token yet is scored with the same curve; protocols
// that are exchanges, bridges or wrapped/staked products are ranked at 2% weight because they are
// context for the supply of tokens, not launch candidates.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** A category's shrunk median residual, with the number of live protocols behind it. */
export interface CategoryPrior {
  category: string;
  prior: number;
  n: number;
}

/** The fitted model's figures, as the dashboard states them. */
export interface FitStats {
  n_live: number;
  size_intercept: number;
  size_slope: number;
  size_r2: number;
  resid_sd: number;
  growth_slope: number;
  age_slope: number;
  n_age: number;
  categories_used: number;
  holdout_mae_log10: [number, number];
  growth_mean: number;
  growth_sd: number;
  age_mean: number;
  age_sd: number;
}

/** One row of board.json: one pre-token protocol, its fit and its farm plan. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  farmable: boolean;
  on_watchlist: boolean;
  fitted_log10_mcap: number;
  /** How far the fitted value sits from the size curve alone: tight, moderate or wide. */
  confidence: 'tight' | 'moderate' | 'wide';
  /** The absolute log10 gap between the fitted value and the size curve alone. */
  confidence_gap: number;
  implied_value_usd: number;
  farm_steps: string[];
}

/** Everything the dashboard needs: the ranked board and the model's own statistics. */
export interface Radar {
  board: BoardRow[];
  as_of: string;
  floor_usd: number;
  stats: FitStats;
  watchlist_size: number;
  early_size: number;
  live_size: number;
  generated_note: string;
  category_priors: CategoryPrior[];
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** The median of a list of numbers, 0 when empty. */
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

/** The population standard deviation about `mu`. */
function stdev(values: number[], mu: number): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += (v - mu) ** 2;
  return Math.sqrt(sum / values.length);
}

/** Weighted least squares for y = a + b*x, closed form; [0, 0] when the weights are all zero. */
function weightedLeastSquares(xs: number[], ys: number[], ws: number[]): [number, number] {
  let sw = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < xs.length; i++) {
    const w = ws[i]!;
    sw += w;
    sx += w * xs[i]!;
    sy += w * ys[i]!;
  }
  if (sw <= 0) return [0, 0];
  const xBar = sx / sw;
  const yBar = sy / sw;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < xs.length; i++) {
    const w = ws[i]!;
    const dx = xs[i]! - xBar;
    sxx += w * dx * dx;
    sxy += w * dx * (ys[i]! - yBar);
  }
  if (sxx <= 0) return [yBar, 0];
  const b = sxy / sxx;
  return [yBar - b * xBar, b];
}

/**
 * Huber's M-estimator for y = a + b*x by iteratively reweighted least squares. It starts at the
 * median of y with a flat line, scales the residuals by 1.4826*median|r|, weights each point by
 * min(1, c*s/|r|), refits the closed-form weighted least squares, and stops when the fit stops
 * moving or after 40 iterations. Returns [a, b].
 */
export function huberFit(xs: number[], ys: number[], c = 1.345): [number, number] {
  if (xs.length === 0 || xs.length !== ys.length) return [0, 0];
  let a = median(ys);
  let b = 0;
  for (let iter = 0; iter < 40; iter++) {
    const resid = ys.map((y, i) => y - (a + b * xs[i]!));
    const s = 1.4826 * median(resid.map((r) => Math.abs(r)));
    const weights = resid.map((r) => {
      const ar = Math.abs(r);
      if (ar === 0 || !(s > 0)) return 1;
      return Math.min(1, (c * s) / ar);
    });
    const [nextA, nextB] = weightedLeastSquares(xs, ys, weights);
    const delta = Math.max(Math.abs(nextA - a), Math.abs(nextB - b));
    a = nextA;
    b = nextB;
    if (delta < 1e-10) break;
  }
  return [a, b];
}

/** A whole day count from `asOf` back to `listedAt`, clamped at zero; null when either date is bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The categories whose products are a venue or a derivative, never a launch candidate. */
const NOT_FARMABLE_CATEGORIES = new Set([
  'CEX',
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
]);

/** Whether a protocol is a launch candidate a farmer could actually use. A rule, not a name list. */
export function isFarmable(p: SnapshotProtocol): boolean {
  if (p.category !== null && NOT_FARMABLE_CATEGORIES.has(p.category)) return false;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return false;
  if (/\sv\d+$/.test(p.name)) return false;
  if (/\s2\.0$/.test(p.name)) return false;
  return true;
}

/** The budget band and a concrete amount inside it, scaled to the protocol's TVL. */
function budgetFor(tvl: number): { lo: number; hi: number; budget: number } {
  if (tvl >= 1e9) {
    const budget = clamp(Math.round((tvl / 1e9) * 250 / 50) * 50, 500, 2000);
    return { lo: 500, hi: 2000, budget };
  }
  if (tvl >= 1e8) {
    const budget = clamp(Math.round((tvl / 1e8) * 50 / 25) * 25, 200, 800);
    return { lo: 200, hi: 800, budget };
  }
  const budget = clamp(Math.round((tvl / 1e7) * 10 / 10) * 10, 50, 300);
  return { lo: 50, hi: 300, budget };
}

const usd = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`;

/**
 * The gas a single step should budget, in whole dollars, derived from the protocol's TVL: a busier,
 * larger venue carries dearer blocks. $2 at $1M TVL, $5 at $100M, $8 at $10B, capped at $18.
 */
function gasUsd(tvl: number): number {
  const log = Math.log10(Math.max(tvl, 1e6));
  return Math.round(clamp(2 + (log - 6) * 1.5, 2, 18));
}

/**
 * One farm step as a string inside the gate's 20..600 character window. The cost is a whole-dollar
 * estimate derived from the row's TVL (position plus gas), and the time carries both a duration and
 * a cadence so each step says how often it repeats.
 */
function step(text: string, costUsd: number, minutes: number, cadence: string): string {
  const cost = costUsd <= 0 ? 'nothing at risk' : `about ${usd(costUsd)}`;
  const time = minutes <= 0 ? 'no time' : `about ${minutes} min`;
  let s = `${text} Cost: ${cost}. Time: ${time}, ${cadence}.`;
  if (s.length > 600) s = `${s.slice(0, 597)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The 7d move in words, so every plan carries the row's own change. */
function changeText(change: number | null): string {
  if (change === null) return 'no 7-day figure on record';
  return `${change >= 0 ? '+' : ''}${change.toFixed(1)}%`;
}

/** The age in words, so every plan carries how long the protocol has run without a token. */
function ageText(days: number | null): string {
  if (days === null) return 'an unrecorded span';
  return days >= 365 ? `${(days / 365).toFixed(1)} years` : `${days} days`;
}

/**
 * A protocol's farm plan. A farmable row gets 4-6 concrete steps: a wallet, the category's own
 * actions (supply and borrow, swap and LP, deposit and compound, or core usage and weekly activity),
 * the row's 7d move, the age signal and an exit. A non-farmable row gets three context steps that
 * say why it is ranked at 2% weight and where to look instead.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, farmable: boolean): string[] {
  if (!farmable) {
    const why = p.category !== null && NOT_FARMABLE_CATEGORIES.has(p.category)
      ? `a ${p.category} product`
      : /\b(wrapped|staked|staking)\b/i.test(p.name)
        ? 'a wrapped or staked product'
        : 'a versioned pool of another protocol';
    return [
      step(
        `${p.name} is ${why}, not a launch candidate: its TVL is context only and the model ranks it at 2% weight.`,
        0,
        0,
        'no position to hold',
      ),
      step(
        `No farming position is advised: a CEX, bridge or wrapped asset is a venue or a derivative, not a protocol expected to issue its own token.`,
        0,
        0,
        'no action',
      ),
      step(
        `Spend the time on the farmable rows instead, starting with the lending, DEX and yield protocols at the top of this board.`,
        0,
        5,
        'once, at reading time',
      ),
    ];
  }

  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const band = budgetFor(p.tvl_usd);
  const gas = gasUsd(p.tvl_usd);
  const name = p.name;
  const category = (p.category ?? '').toLowerCase();
  const steps: string[] = [];

  steps.push(
    step(
      `Use a fresh wallet that holds only the funds you plan to farm, keep its seed phrase offline, and give ${name} a ${usd(band.budget)} budget inside this size band of ${usd(band.lo)}-${usd(band.hi)}.`,
      gas,
      10,
      'one-off setup',
    ),
  );

  if (category.includes('lending') || category.includes('cdp') || category.includes('collateral')) {
    steps.push(
      step(
        `Supply exactly ${usd(band.budget)} of USDC to ${name} on ${chain} as collateral, then confirm the receipt token in the wallet.`,
        band.budget + gas,
        15,
        'one-off',
      ),
    );
    steps.push(
      step(
        `Borrow no more than ${usd(Math.round(band.budget / 2))} against that collateral, keep the health factor above 1.5 and re-check it every week.`,
        gas,
        10,
        'weekly review',
      ),
    );
  } else if (category.includes('dex')) {
    steps.push(
      step(
        `Swap at least ${usd(band.lo)} through ${name} on ${chain} every week so the wallet keeps recurring on-chain volume.`,
        band.lo + gas,
        10,
        'every week',
      ),
    );
    steps.push(
      step(
        `Add ${usd(band.budget)} of liquidity to ${name}'s deepest pool on ${chain} and leave the LP position open.`,
        band.budget + gas,
        20,
        'one-off',
      ),
    );
  } else if (category.includes('liquid') || category.includes('yield') || category.includes('staking') || category.includes('restak')) {
    steps.push(
      step(
        `Deposit ${usd(band.budget)} of the relevant staking or yield asset into ${name} on ${chain} and keep the receipt token.`,
        band.budget + gas,
        15,
        'one-off',
      ),
    );
    steps.push(
      step(
        `Compound the rewards back into ${name} once a month so the position keeps compounding.`,
        gas,
        10,
        'every month',
      ),
    );
  } else {
    steps.push(
      step(
        `Use ${name}'s core product on ${chain} with a ${usd(band.budget)} position and leave it open.`,
        band.budget + gas,
        15,
        'one-off',
      ),
    );
    steps.push(
      step(
        `Repeat one qualifying action through ${name} every week so the activity lands in more than one snapshot.`,
        gas,
        10,
        'every week',
      ),
    );
  }

  steps.push(
    step(
      `TVL moved ${changeText(p.change_7d)} over the last 7 days; size the position so a repeat of that move cannot force an exit.`,
      0,
      5,
      'each snapshot',
    ),
  );
  steps.push(
    step(
      `${name} has run ${ageText(age)} without a token; keep the position live across at least one more monthly snapshot.`,
      0,
      5,
      'monthly check-in',
    ),
  );
  steps.push(
    step(
      `Before withdrawing, open ${name}'s own site for any points or claim page, never pay to claim, then unwind and log the exit.`,
      gas,
      15,
      'on exit',
    ),
  );
  return steps;
}

/** The live-token protocols: mcap and TVL both positive. */
function liveProtocols(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
}

/**
 * Build the ranked board and the radar's statistics from a snapshot. Everything is fitted here,
 * at run time: the log-log size curve, the growth and age slopes, the category priors and two
 * seeded held-out error estimates.
 */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const live = liveProtocols(snapshot);
  const pre = snapshot.protocols.filter((p) => p.mcap_usd === null);
  const watch = new Set(snapshot.watchlist);

  const lx = live.map((p) => Math.log10(p.tvl_usd));
  const ly = live.map((p) => Math.log10(p.mcap_usd as number));
  const [a, b] = huberFit(lx, ly);
  const resid = ly.map((y, i) => y - (a + b * lx[i]!));

  const yBar = mean(ly);
  const ssRes = resid.reduce((s, r) => s + r * r, 0);
  const ssTot = ly.reduce((s, y) => s + (y - yBar) ** 2, 0);
  const sizeR2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;
  const residMean = mean(resid);
  const residSd = stdev(resid, residMean);

  const growthValues = live.map((p) => clamp(finite(p.change_7d, 0), -60, 120));
  const growthMean = mean(growthValues);
  const growthSd = stdev(growthValues, growthMean);
  const growthZ = growthValues.map((g) => (growthSd > 0 ? (g - growthMean) / growthSd : 0));
  const [, growthSlopeFit] = huberFit(growthZ, resid);

  const agePairs = live
    .map((p, i) => ({ i, days: ageDays(snapshot.as_of, p.listed_at) }))
    .filter((o): o is { i: number; days: number } => o.days !== null);
  const ageXs = agePairs.map((o) => Math.log10(o.days + 1));
  const ageMean = mean(ageXs);
  const ageSd = stdev(ageXs, ageMean);
  const ageZ = ageXs.map((x) => (ageSd > 0 ? (x - ageMean) / ageSd : 0));
  const [, ageSlopeFit] = huberFit(ageZ, agePairs.map((o) => resid[o.i]!));

  const byCategory = new Map<string, number[]>();
  live.forEach((p, i) => {
    if (p.category === null) return;
    const list = byCategory.get(p.category);
    if (list === undefined) byCategory.set(p.category, [resid[i]!]);
    else list.push(resid[i]!);
  });
  const priors = new Map<string, CategoryPrior>();
  for (const [category, values] of byCategory) {
    if (values.length < 5) continue;
    const shrunk = clamp(median(values) * (values.length / (values.length + 5)), -0.6, 0.6);
    priors.set(category, { category, prior: shrunk, n: values.length });
  }

  const growthSlope = growthSd > 0 ? growthSlopeFit / growthSd : 0;
  const ageSlope = ageSd > 0 ? ageSlopeFit / ageSd : 0;
  const growthTerm = (change: number | null): number => {
    if (growthSd <= 0) return 0;
    const z = clamp((clamp(finite(change, 0), -60, 120) - growthMean) / growthSd, -3, 3);
    return clamp(growthSlopeFit * z, -0.9, 0.9);
  };
  const ageTerm = (age: number | null): number => {
    if (age === null || ageSd <= 0) return 0;
    return clamp(ageSlopeFit * ((Math.log10(age + 1) - ageMean) / ageSd), -0.8, 0.8);
  };

  const holdoutMae = (seed: number): number => {
    if (live.length < 4) return 0;
    let s = seed >>> 0;
    const indices = live.map((_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const j = s % (i + 1);
      const tmp = indices[i]!;
      indices[i] = indices[j]!;
      indices[j] = tmp;
    }
    const half = Math.floor(indices.length / 2);
    const train = indices.slice(0, half);
    const test = indices.slice(half);
    if (train.length < 2 || test.length === 0) return 0;
    const [ca, cb] = huberFit(
      train.map((i) => lx[i]!),
      train.map((i) => ly[i]!),
    );
    return median(test.map((i) => Math.abs(ly[i]! - (ca + cb * lx[i]!))));
  };
  const holdout: [number, number] = [holdoutMae(20261114), holdoutMae(90210)];

  const scored = pre.map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const logTvl = Math.log10(Math.max(p.tvl_usd, 1));
    const sizeValue = a + b * logTvl;
    const fitted =
      sizeValue +
      growthTerm(p.change_7d) +
      ageTerm(age) +
      (priors.get(p.category ?? '')?.prior ?? 0);
    const farmable = isFarmable(p);
    const implied = Math.max(1, Math.round(10 ** fitted * (farmable ? 1 : 0.02)));
    // The size curve carries a residual sd; a fitted value within a tenth of that sd leans on the
    // curve alone, within a third of it leans on the growth, age and category terms a little, and
    // beyond that leans on them for most of its value, which is the thinner evidence.
    const gap = Math.abs(fitted - sizeValue);
    const scale = residSd > 0 ? residSd : 0.5;
    const confidence: BoardRow['confidence'] = gap <= 0.1 * scale ? 'tight' : gap <= 0.3 * scale ? 'moderate' : 'wide';
    return { p, age, fitted, farmable, implied, gap, confidence };
  });
  scored.sort((x, y) => y.implied - x.implied || (x.p.slug < y.p.slug ? -1 : x.p.slug > y.p.slug ? 1 : 0));

  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    age_days: s.age,
    farmable: s.farmable,
    on_watchlist: watch.has(s.p.slug),
    fitted_log10_mcap: Math.round(s.fitted * 1e4) / 1e4,
    confidence: s.confidence,
    confidence_gap: Math.round(s.gap * 1e4) / 1e4,
    implied_value_usd: s.implied,
    farm_steps: farmSteps(s.p, s.age, s.farmable),
  }));

  const maes = holdout.map((m) => m.toFixed(2)).join(' and ');
  const generatedNote =
    `Fitted at run time on ${snapshot.as_of} from ${live.length} live-token protocols: a log-log size curve ` +
    `with growth, age and category terms; ${board.length} pre-token protocols ranked and ${snapshot.watchlist.length} ` +
    `watchlist slugs covered. Two seeded held-out fits put the median error at ${maes} log10.`;

  const radar: Radar = {
    board,
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    stats: {
      n_live: live.length,
      size_intercept: a,
      size_slope: b,
      size_r2: sizeR2,
      resid_sd: residSd,
      growth_slope: growthSlope,
      age_slope: ageSlope,
      n_age: agePairs.length,
      categories_used: priors.size,
      holdout_mae_log10: holdout,
      growth_mean: growthMean,
      growth_sd: growthSd,
      age_mean: ageMean,
      age_sd: ageSd,
    },
    watchlist_size: snapshot.watchlist.length,
    early_size: board.length,
    live_size: live.length,
    generated_note: generatedNote,
    category_priors: [...priors.values()].sort((x, y) => Math.abs(y.prior) - Math.abs(x.prior)),
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape this model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new Error('snapshot.json has no as_of date');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) {
    throw new Error('snapshot.json has no floor_usd');
  }
  if (!Array.isArray(o.protocols)) throw new Error('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) {
    throw new Error('snapshot.json has no watchlist of slugs');
  }
  const protocols = o.protocols.map((value, index) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error(`snapshot.json's protocol ${index} is not an object`);
    }
    const p = value as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string') {
      throw new Error(`snapshot.json's protocol ${index} has no slug or name`);
    }
    if (typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new Error(`snapshot.json's protocol ${index} has no TVL`);
    }
    if (p.category !== null && p.category !== undefined && typeof p.category !== 'string') {
      throw new Error(`snapshot.json's protocol ${index} has a bad category`);
    }
    if (!Array.isArray(p.chains) || p.chains.some((c) => typeof c !== 'string')) {
      throw new Error(`snapshot.json's protocol ${index} has a bad chains list`);
    }
    const nullableNumber = (key: string): number | null => {
      const v = p[key];
      if (v === null || v === undefined) return null;
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`snapshot.json's protocol ${index} has a bad ${key}`);
      return v;
    };
    const nullableString = (key: string): string | null => {
      const v = p[key];
      if (v === null || v === undefined) return null;
      if (typeof v !== 'string') throw new Error(`snapshot.json's protocol ${index} has a bad ${key}`);
      return v;
    };
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: p.chains as string[],
      tvl_usd: p.tvl_usd,
      change_7d: nullableNumber('change_7d'),
      mcap_usd: nullableNumber('mcap_usd'),
      listed_at: nullableString('listed_at'),
      gecko_id: nullableString('gecko_id'),
      symbol: nullableString('symbol'),
    } satisfies SnapshotProtocol;
  });
  return {
    as_of: o.as_of,
    source: typeof o.source === 'string' ? o.source : '',
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null when it is: coverage, ranks, order and plans. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board has ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((slug) => !slugs.has(slug));
  if (missing.length > 0) {
    return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  }
  for (let i = 0; i < board.length; i++) {
    if (board[i]!.rank !== i + 1) return `rank ${i + 1} is ${board[i]!.rank}`;
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `row ${i + 1} outranks row ${i} on implied value`;
    }
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the implied value ${board[0]!.implied_value_usd}`;
  }
  for (const row of board) {
    const steps = row.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${row.slug} has ${steps.length} farm steps`;
    for (const text of steps) {
      if (typeof text !== 'string' || text.length < 20 || text.length > 600) {
        return `${row.slug} has a farm step of ${typeof text === 'string' ? text.length : 'non-string'} characters`;
      }
    }
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0) {
      return `${row.slug} has implied value ${row.implied_value_usd}`;
    }
    if (row.confidence !== 'tight' && row.confidence !== 'moderate' && row.confidence !== 'wide') {
      return `${row.slug} has confidence ${String(row.confidence)}`;
    }
    if (!Number.isFinite(row.confidence_gap) || row.confidence_gap < 0) {
      return `${row.slug} has a confidence gap of ${String(row.confidence_gap)}`;
    }
  }
  return null;
}