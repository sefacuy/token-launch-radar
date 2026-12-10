// Token Launch Radar — the dashboard. It reads window.RADAR (written by main.ts beside the page)
// and renders the fitted model's own statistics, a filterable board and a per-protocol sheet.
// Vanilla ES2022, event delegation, document fragments, and textContent for every data value.
(() => {
  'use strict';

  const DATA = window.RADAR;
  if (!DATA || !DATA.radar || !Array.isArray(DATA.rows)) return;

  const RADAR = DATA.radar;
  const STATS = RADAR.stats || {};
  const ROWS = DATA.rows;
  const PRIORS = new Map((RADAR.category_priors || []).map((p) => [p.category, p]));

  const rowsEl = document.getElementById('rows');
  const kpisEl = document.getElementById('kpis');
  const methodEl = document.getElementById('method');
  const footEl = document.getElementById('foot');
  const asofEl = document.getElementById('asof');
  const qEl = document.getElementById('q');
  const catEl = document.getElementById('cat');
  const chainEl = document.getElementById('chain');
  const farmEl = document.getElementById('farmOnly');
  const wlEl = document.getElementById('wlOnly');
  const minTvlEl = document.getElementById('minTvl');
  const modalEl = document.getElementById('modal');
  const sheetEl = document.getElementById('sheet');

  const state = {
    q: '',
    cat: 'all',
    chain: 'all',
    farmOnly: true,
    wlOnly: false,
    minTvl: 0,
    sortKey: 'rank',
    sortDir: 1,
    visible: [],
    current: -1,
  };

  const intl = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const signed = (n, digits) => `${n >= 0 ? '+' : ''}${n.toFixed(digits)}`;

  function fmtUsd(n) {
    if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a';
    const abs = Math.abs(n);
    if (abs >= 1e9) {
      const v = (n / 1e9).toFixed(1);
      return `$${v.endsWith('.0') ? v.slice(0, -2) : v}B`;
    }
    if (abs >= 1e6) return `$${Math.round(n / 1e6)}M`;
    if (abs >= 1e3) return `$${Math.round(n / 1e3)}K`;
    return `$${Math.round(n)}`;
  }
  const fmtUsdFull = (n) => `$${intl.format(n)}`;

  function fmtPct(n) {
    if (n === null || n === undefined || !Number.isFinite(n)) return '—';
    return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
  }

  function fmtAge(days) {
    if (days === null || days === undefined) return 'n/a';
    return days >= 365 ? `${(days / 365).toFixed(1)}y` : `${Math.round(days)}d`;
  }

  // How far a row's fitted value sits from the size curve, in the model's own words. The thresholds
  // match lib/model.ts: a tenth of the residual sd is tight, a third is moderate, beyond is wide.
  const CONFIDENCE = {
    tight: {
      label: 'tight',
      note: 'the size curve alone explains the value',
    },
    moderate: {
      label: 'moderate',
      note: 'the growth, age and category terms move it a little off the curve',
    },
    wide: {
      label: 'wide',
      note: 'the growth, age and category terms supply most of the value',
    },
  };

  function confidenceOf(row) {
    const key = row.confidence === 'tight' || row.confidence === 'wide' ? row.confidence : 'moderate';
    const gap = Number(row.confidence_gap);
    return { key, gap: Number.isFinite(gap) ? gap : null, ...CONFIDENCE[key] };
  }

  /** One element with attributes, dataset, text and children. Never sets HTML from data. */
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'dataset') {
          for (const [dk, dv] of Object.entries(value)) {
            if (dv !== null && dv !== undefined) node.dataset[dk] = String(dv);
          }
        } else if (key === 'disabled') node.disabled = Boolean(value);
        else node.setAttribute(key, String(value));
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  // ---------------------------------------------------------------- figures

  function renderKpis() {
    const covered = ROWS.filter((r) => r.on_watchlist).length;
    const farmable = ROWS.filter((r) => r.farmable).length;
    const holdout = Array.isArray(STATS.holdout_mae_log10) ? STATS.holdout_mae_log10 : [];
    const holdoutText = holdout.length >= 2
      ? `±${Number(holdout[0]).toFixed(2)}/±${Number(holdout[1]).toFixed(2)}`
      : 'n/a';
    const worstMae = Number(STATS.calibration_worst_mae);
    const worstDecile = Number(STATS.calibration_worst_decile);
    const worstText = Number.isFinite(worstMae) && worstMae > 0 ? `±${worstMae.toFixed(2)}` : 'n/a';
    const items = [
      ['Rows ranked', String(ROWS.length)],
      ['Watchlist covered', `${covered} / ${RADAR.watchlist_size}`],
      ['Farmable', String(farmable)],
      ['Held-out MAE, 2 seeds', holdoutText],
      [Number.isFinite(worstDecile) && worstDecile > 0 ? `Worst decile error (D${worstDecile})` : 'Worst decile error', worstText],
    ];
    const frag = document.createDocumentFragment();
    for (const [label, value] of items) {
      frag.appendChild(
        el('div', { class: 'kpi' },
          el('span', { class: 'kpi-label', text: label }),
          el('span', { class: 'kpi-value', text: value })),
      );
    }
    kpisEl.textContent = '';
    kpisEl.appendChild(frag);
  }

  function statRow(label, value) {
    return el('div', { class: 'row' }, el('span', { text: label }), el('b', { text: value }));
  }

  function renderMethod() {
    methodEl.textContent = '';
    methodEl.appendChild(el('summary', null, 'How the value is fitted'));

    const equation =
      `log10(mcap) = ${STATS.size_intercept.toFixed(4)} + ${STATS.size_slope.toFixed(4)}·log10(TVL)` +
      ` + growth + age + category prior`;

    const priorSorted = [...(RADAR.category_priors || [])].sort((a, b) => Math.abs(b.prior) - Math.abs(a.prior));
    const top = priorSorted.slice(0, 6);
    const priorList = el('div', { class: 'prior-list' });
    for (const p of top) {
      priorList.appendChild(
        el('span', { class: 'prior-row' },
          el('span', { class: 'chip cat', text: p.category }),
          el('b', { text: signed(p.prior, 3) }),
          el('span', { class: 'muted', text: `n=${p.n}` })),
      );
    }
    if (priorSorted.length > top.length) {
      priorList.appendChild(
        el('p', { class: 'muted', text: `+ ${priorSorted.length - top.length} more categories fitted (all shown in board.json)` }),
      );
    }

    const categories = new Set(ROWS.map((r) => r.category ?? 'Other')).size;
    const chains = new Set(ROWS.flatMap((r) => r.chains || [])).size;

    const buckets = Array.isArray(STATS.calibration) ? STATS.calibration : [];
    const worstBucket = buckets.find((b) => b.decile === STATS.calibration_worst_decile) || null;
    let calibBlock = null;
    if (buckets.length > 0) {
      const peak = buckets.reduce((m, b) => Math.max(m, Number(b.mae) || 0), 0) || 1;
      const calibRows = el('div', { class: 'calib' });
      for (const b of buckets) {
        const mae = Number(b.mae) || 0;
        const width = Math.max(3, Math.round((mae / peak) * 100));
        calibRows.appendChild(
          el('div', { class: `calib-row${b.decile === STATS.calibration_worst_decile ? ' worst' : ''}` },
            el('span', { class: 'calib-label', text: `D${b.decile}` }),
            el('span', { class: 'calib-bar' }, el('span', { class: 'calib-fill', style: `width: ${width}%` })),
            el('span', { class: 'calib-val', text: mae.toFixed(2) })),
        );
      }
      const worstBand = worstBucket === null ? '' : ` (predicted ${worstBucket.predicted_lo.toFixed(2)}-${worstBucket.predicted_hi.toFixed(2)} log10)`;
      const baseline = Number(STATS.calibration_overall_mae);
      const baselineText = Number.isFinite(baseline) && baseline > 0
        ? `${baseline.toFixed(2)} log10 mean across all deciles`
        : `${STATS.kfold_mae_log10.toFixed(2)} log10 median over the out-of-fold predictions`;
      calibBlock = el('div', { class: 'calib-block' },
        el('p', { class: 'calib-title', text: `Calibration: mean absolute error by predicted decile of log10 mcap, out-of-fold over ${STATS.kfold_folds} folds` }),
        calibRows,
        el('p', {
          class: 'model-note',
          text: `The model is weakest in decile ${STATS.calibration_worst_decile}${worstBand}: mean error ${STATS.calibration_worst_mae.toFixed(2)} log10, against ${baselineText}.`,
        }));
    }

    const card = el('div', { class: 'model-card' },
      el('div', { class: 'model-equation', text: equation }),
      el('div', { class: 'model-list' },
        statRow('Size curve R²', STATS.size_r2.toFixed(3)),
        statRow('Residual sd', `${STATS.resid_sd.toFixed(3)} log10`),
        statRow('Growth slope', `${signed(STATS.growth_slope, 4)} log10 per pct point`),
        statRow('Age slope', `${signed(STATS.age_slope, 5)} log10 per log10 day over ${STATS.n_age} protocols`),
        statRow('Categories fitted', String(STATS.categories_used)),
        statRow('Held-out MAE, seed 20261114', `${STATS.holdout_mae_log10[0].toFixed(3)} log10`),
        statRow('Held-out MAE, seed 90210', `${STATS.holdout_mae_log10[1].toFixed(3)} log10`),
        statRow(`Second held-out check, ${STATS.kfold_folds}-fold`, `${STATS.kfold_mae_log10.toFixed(3)} log10 over ${STATS.kfold_n} protocols`),
        statRow('Worst calibration decile', `D${STATS.calibration_worst_decile} at ${STATS.calibration_worst_mae.toFixed(3)} log10`),
        statRow('Board coverage', `${categories} categories · ${chains} chains`)),
      calibBlock,
      priorList,
      el('p', { class: 'model-note', text: RADAR.generated_note }),
    );
    methodEl.appendChild(card);
  }

  // ---------------------------------------------------------------- filters

  function populateSelects() {
    const categories = [...new Set(ROWS.map((r) => r.category ?? 'Other'))].sort((a, b) => a.localeCompare(b));
    for (const c of categories) catEl.appendChild(el('option', { value: c, text: c }));

    const chains = [...new Set(ROWS.flatMap((r) => r.chains || []))].sort((a, b) => a.localeCompare(b));
    for (const c of chains) chainEl.appendChild(el('option', { value: c, text: c }));
  }

  function matches(row) {
    if (state.farmOnly && !row.farmable) return false;
    if (state.wlOnly && !row.on_watchlist) return false;
    if (row.tvl_usd < state.minTvl) return false;
    if (state.cat !== 'all' && (row.category ?? 'Other') !== state.cat) return false;
    if (state.chain !== 'all' && !(row.chains || []).includes(state.chain)) return false;
    const q = state.q.trim().toLowerCase();
    if (q !== '') {
      const hay = [row.name, row.slug, ...(row.chains || [])].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function sortRows(list) {
    const key = state.sortKey;
    const dir = state.sortDir;
    return list.slice().sort((a, b) => {
      let av;
      let bv;
      if (key === 'name') {
        av = a.name.toLowerCase();
        bv = b.name.toLowerCase();
      } else if (key === 'category') {
        av = (a.category ?? '').toLowerCase();
        bv = (b.category ?? '').toLowerCase();
      } else if (key === 'age_days') {
        av = a.age_days === null ? Infinity : a.age_days;
        bv = b.age_days === null ? Infinity : b.age_days;
      } else if (key === 'change_7d') {
        av = a.change_7d === null ? -Infinity : a.change_7d;
        bv = b.change_7d === null ? -Infinity : b.change_7d;
      } else {
        av = a[key];
        bv = b[key];
      }
      if (av < bv) return -dir;
      if (av > bv) return dir;
      return a.rank - b.rank;
    });
  }

  function updateArrows() {
    for (const th of document.querySelectorAll('th[data-k]')) {
      let arrow = th.querySelector('.arrow');
      if (!arrow) {
        arrow = el('span', { class: 'arrow' });
        th.appendChild(arrow);
      }
      arrow.textContent = th.dataset.k === state.sortKey ? (state.sortDir > 0 ? '▲' : '▼') : '';
    }
  }

  function resetFilters() {
    state.q = '';
    state.cat = 'all';
    state.chain = 'all';
    state.farmOnly = true;
    state.wlOnly = false;
    state.minTvl = 0;
    state.sortKey = 'rank';
    state.sortDir = 1;
    qEl.value = '';
    catEl.value = 'all';
    chainEl.value = 'all';
    farmEl.checked = true;
    wlEl.checked = false;
    minTvlEl.value = '0';
    rerender();
  }

  function renderTable() {
    const list = sortRows(ROWS.filter(matches));
    state.visible = list;
    if (list.length === 0) {
      rowsEl.textContent = '';
      rowsEl.appendChild(
        el('tr', { class: 'empty' },
          el('td', { colspan: '8' },
            el('strong', { text: 'No protocols match these filters.' }),
            el('span', { class: 'muted', text: ' Clear the search, pick a different category or chain, lower the minimum TVL, or switch off "Farmable only" to see the context rows.' }),
            el('button', { class: 'btn ghost', type: 'button', dataset: { act: 'reset' }, text: 'Reset all filters' }))),
      );
      updateArrows();
      return;
    }
    const frag = document.createDocumentFragment();
    for (const r of list) {
      const conf = confidenceOf(r);
      const changeCell = r.change_7d === null
        ? el('td', { class: 'num muted', text: '—' })
        : el('td', {
            class: `num ${r.change_7d >= 0 ? 'up' : 'down'}`,
            text: `${r.change_7d >= 0 ? '▲' : '▼'} ${fmtPct(r.change_7d)}`,
          });
      const tr = el('tr', { class: r.farmable ? '' : 'dim' },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null,
          el('span', { class: 'pname', text: r.name }),
          el('span', {
            class: `conf-dot ${conf.key}`,
            title: `Confidence ${conf.label}: the fitted value sits ${conf.gap === null ? 'n/a' : conf.gap.toFixed(2)} log10 from the size curve`,
            'aria-label': `Confidence ${conf.label}`,
          }),
          r.on_watchlist ? el('span', { class: 'wl-star', title: 'On the watchlist', text: '★' }) : null),
        el('td', null, el('span', { class: 'chip cat', text: r.category ?? 'Other' })),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        changeCell,
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num implied', text: fmtUsd(r.implied_value_usd) }),
        el('td', null, el('button', {
          class: 'btn', type: 'button', dataset: { act: 'open', slug: r.slug }, text: 'Farm plan',
        })),
      );
      frag.appendChild(tr);
    }
    rowsEl.textContent = '';
    rowsEl.appendChild(frag);
    updateArrows();
  }

  function renderFoot() {
    footEl.textContent =
      `Snapshot as of ${RADAR.as_of} · ${RADAR.early_size} pre-token protocols ranked · ` +
      `${RADAR.live_size} live-token protocols set aside · watchlist floor ${fmtUsd(RADAR.floor_usd)}`;
  }

  // ---------------------------------------------------------------- detail sheet

  function priorFor(category) {
    return category !== null && PRIORS.has(category) ? PRIORS.get(category) : null;
  }

  function breakdownFor(row) {
    const logTvl = Math.log10(Math.max(row.tvl_usd, 1));
    const sizeValue = STATS.size_intercept + STATS.size_slope * logTvl;
    const change = row.change_7d === null ? 0 : clamp(row.change_7d, -60, 120);
    const growthZ = STATS.growth_sd > 0 ? (change - STATS.growth_mean) / STATS.growth_sd : 0;
    const growthAdd = clamp(STATS.growth_slope * clamp(growthZ, -3, 3), -0.9, 0.9);
    const ageZ = row.age_days === null || STATS.age_sd <= 0
      ? 0
      : (Math.log10(row.age_days + 1) - STATS.age_mean) / STATS.age_sd;
    const ageAdd = row.age_days === null ? 0 : clamp(STATS.age_slope * ageZ, -0.8, 0.8);
    const prior = priorFor(row.category);
    const priorAdd = prior === null ? 0 : prior.prior;
    const total = Number(row.fitted_log10_mcap);
    const residual = total - (sizeValue + growthAdd + ageAdd + priorAdd);
    const scale = STATS.resid_sd > 0 ? STATS.resid_sd : 0.5;
    return { sizeValue, growthAdd, growthZ, ageAdd, ageZ, prior, priorAdd, total, residual, scale };
  }

  function fact(label, value) {
    return el('div', { class: 'fact' }, el('span', { text: label }), el('b', { text: value }));
  }

  function openModal(index) {
    const list = state.visible;
    if (list.length === 0) return;
    const at = clamp(index, 0, list.length - 1);
    state.current = at;
    const row = list[at];
    const b = breakdownFor(row);

    sheetEl.textContent = '';

    const head = el('div', { class: 'sheet-head' },
      el('div', null,
        el('span', { class: 'kicker', text: `Rank #${row.rank} of ${ROWS.length}` }),
        el('h2', { text: row.name }),
        el('p', { class: 'muted', text: row.category ?? 'Uncategorised' })),
      el('button', { class: 'btn ghost', type: 'button', dataset: { act: 'close' }, text: 'Close' }),
    );

    const chips = el('div', { class: 'chips' },
      (row.chains || []).map((c) => el('span', { class: 'chip chain', text: c })));

    const conf = confidenceOf(row);
    const facts = el('div', { class: 'facts' },
      fact('TVL', fmtUsd(row.tvl_usd)),
      fact('7d change', fmtPct(row.change_7d)),
      fact('Age', fmtAge(row.age_days)),
      fact('Fitted log10 mcap', b.total.toFixed(3)),
      fact('Confidence', `${conf.label}${conf.gap === null ? '' : ` (${conf.gap.toFixed(2)} log10)`}`));

    const big = el('div', { class: 'big-implied' },
      el('span', { class: 'muted', text: 'Implied value' }),
      el('b', { text: fmtUsdFull(row.implied_value_usd) }),
      el('span', { class: 'muted', text: `${fmtUsd(row.implied_value_usd)} approximately` }));

    const breakdownRows = el('ul', { class: 'breakdown' },
      el('li', null,
        el('span', { text: `Size curve alone: ${fmtUsd(row.tvl_usd)} of TVL maps to ${b.sizeValue.toFixed(3)} log10 mcap on the fitted line, before any other term.` }),
        el('b', { text: b.sizeValue.toFixed(3) })),
      el('li', null,
        el('span', {
          text: row.change_7d === null
            ? 'Growth term: no 7-day figure on record, so the term adds 0.000 log10.'
            : `Growth term: the ${fmtPct(row.change_7d)} 7-day move is z = ${signed(b.growthZ, 2)}, worth ${signed(b.growthAdd, 3)} log10 at ${signed(STATS.growth_slope, 4)} per pct point.`,
        }),
        el('b', { text: signed(b.growthAdd, 3) })),
      el('li', null,
        el('span', {
          text: row.age_days === null
            ? 'Age term: an unrecorded listing date adds 0.000 log10.'
            : `Age term: ${intl.format(row.age_days)} days without a token is z = ${signed(b.ageZ, 2)}, worth ${signed(b.ageAdd, 3)} log10 at ${signed(STATS.age_slope, 5)} per log10 day.`,
        }),
        el('b', { text: signed(b.ageAdd, 3) })),
      el('li', null,
        el('span', {
          text: b.prior === null
            ? `Category prior: ${row.category ?? 'this category'} has fewer than five live peers, so the prior adds 0.000 log10.`
            : `Category prior: ${b.prior.category} adds ${signed(b.priorAdd, 3)} log10, the shrunk median residual of ${b.prior.n} live protocols.`,
        }),
        el('b', { text: signed(b.priorAdd, 3) })),
      el('li', null,
        el('span', { text: 'Fitted total: the size curve plus the three terms, before the farmability weight.' }),
        el('b', { text: b.total.toFixed(3) })),
    );

    if (Math.abs(b.residual) >= 0.0005) {
      breakdownRows.appendChild(
        el('li', null,
          el('span', { text: 'Rounding drift: what four-decimal rounding leaves after the terms are summed.' }),
          el('b', { text: signed(b.residual, 3) })),
      );
    }

    const confidencePct = conf.gap === null ? null : Math.round((conf.gap / b.scale) * 100);
    const confidenceNote = el('p', { class: 'conf-note' },
      el('span', { class: `conf-dot ${conf.key}` }),
      el('span', {
        text: conf.gap === null
          ? `Confidence ${conf.label}: ${conf.note}.`
          : `Confidence ${conf.label}: the fitted value sits ${conf.gap.toFixed(3)} log10 from the size curve alone, about ${confidencePct}% of the model's ${b.scale.toFixed(3)} log10 residual sd, so ${conf.note}.`,
      }),
    );

    const breakdown = el('section', { class: 'section' },
      el('h3', { text: 'Fitted-value breakdown' }),
      breakdownRows,
      confidenceNote,
      row.farmable
        ? el('p', { class: 'model-note', text: `Sum: ${b.total.toFixed(3)} log10 before the farmability weight, which is 100% for this row.` })
        : el('p', { class: 'model-note', text: `Sum: ${b.total.toFixed(3)} log10, then ranked at 2% weight because this is not a farmable launch candidate.` }),
    );

    const steps = Array.isArray(row.farm_steps) ? row.farm_steps : [];
    const planList = el('ol', { class: 'farm-plan' });
    for (const text of steps) {
      const atCost = text.indexOf(' Cost: ');
      const action = atCost >= 0 ? text.slice(0, atCost) : text;
      const tail = atCost >= 0 ? text.slice(atCost + 7) : '';
      const li = el('li', null, el('span', { class: 'step-text', text: action }));
      if (tail !== '') {
        const strong = `Cost: ${tail.replace(/\s*Time: /, ' · Time: ').replace(/\.\s*$/, '')}`;
        li.appendChild(el('strong', { text: strong }));
      }
      planList.appendChild(li);
    }
    const plan = el('section', { class: 'section' },
      el('h3', { text: 'Farm plan' }),
      planList,
    );

    const nav = el('div', { class: 'sheet-nav' },
      el('button', {
        class: 'btn', type: 'button', dataset: { act: 'prev' }, disabled: at === 0, text: '← Prev',
      }),
      el('button', {
        class: 'btn', type: 'button', dataset: { act: 'next' }, disabled: at === list.length - 1, text: 'Next →',
      }),
      el('button', { class: 'btn ghost', type: 'button', dataset: { act: 'close' }, text: 'Close' }),
      el('span', { class: 'muted', text: `${at + 1} of ${list.length} filtered rows` }),
    );

    sheetEl.appendChild(head);
    sheetEl.appendChild(chips);
    sheetEl.appendChild(facts);
    sheetEl.appendChild(big);
    sheetEl.appendChild(breakdown);
    sheetEl.appendChild(plan);
    sheetEl.appendChild(nav);
    modalEl.classList.remove('hidden');
    sheetEl.scrollTop = 0;
  }

  function closeModal() {
    modalEl.classList.add('hidden');
    sheetEl.textContent = '';
    state.current = -1;
  }

  function openBySlug(slug) {
    const at = state.visible.findIndex((r) => r.slug === slug);
    if (at >= 0) openModal(at);
  }

  // ---------------------------------------------------------------- events

  function rerender() {
    closeModal();
    renderTable();
  }

  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const th = target.closest('th[data-k]');
    if (th) {
      const key = th.dataset.k;
      if (state.sortKey === key) state.sortDir *= -1;
      else {
        state.sortKey = key;
        state.sortDir = key === 'rank' || key === 'name' || key === 'category' ? 1 : -1;
      }
      rerender();
      return;
    }

    const actionEl = target.closest('[data-act]');
    if (actionEl) {
      const act = actionEl.dataset.act;
      if (act === 'open') openBySlug(actionEl.dataset.slug);
      else if (act === 'close') closeModal();
      else if (act === 'reset') resetFilters();
      else if (act === 'prev') openModal(state.current - 1);
      else if (act === 'next') openModal(state.current + 1);
      return;
    }

    if (target === modalEl) closeModal();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !modalEl.classList.contains('hidden')) closeModal();
  });

  qEl.addEventListener('input', () => {
    state.q = qEl.value;
    rerender();
  });
  catEl.addEventListener('change', () => {
    state.cat = catEl.value;
    rerender();
  });
  chainEl.addEventListener('change', () => {
    state.chain = chainEl.value;
    rerender();
  });
  minTvlEl.addEventListener('change', () => {
    state.minTvl = Number(minTvlEl.value);
    rerender();
  });
  farmEl.addEventListener('change', () => {
    state.farmOnly = farmEl.checked;
    rerender();
  });
  wlEl.addEventListener('change', () => {
    state.wlOnly = wlEl.checked;
    rerender();
  });

  // ---------------------------------------------------------------- boot

  asofEl.textContent = RADAR.as_of;
  renderKpis();
  renderMethod();
  populateSelects();
  renderTable();
  renderFoot();
})();