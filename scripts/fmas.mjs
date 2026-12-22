// FMAS regime-adaptive allocation, run forward as a paper strategy.
//
// The rules follow the FMAS pitch (Bloomberg × DBS × Dymon Asia, Jul/Aug 2026):
//   universe     SPY, TLT, GLD (total-return closes)
//   signal       VIX / VIX3M at the close of the last trading day of each week
//   regime match past days whose *previous* close had a ratio within ±0.15 of today's
//                (1-day lag, so a day's return is matched on what was known before it);
//                if fewer than 50 match, the 50 nearest are used
//   estimate     annualised mean and covariance of daily returns on the matched days,
//                using at most the last 25 years and only data known at the signal date
//   weights      long-only maximum-Sharpe portfolio, no per-asset cap
//   costs        4bp on traded notional
// Two choices the pitch material leaves open, made here and stated on the site:
//   - the Sharpe ratio uses a zero risk-free rate
//   - the trade goes through at the close of the next trading day (conservative vs the open)

export const ASSETS = ['SPY', 'TLT', 'GLD'];
export const PARAMS = { tolerance: 0.15, minObs: 50, lookbackYears: 25, costBp: 4, gridStep: 0.01 };

/**
 * rows: [{ date, px: {SPY, TLT, GLD}, ratio }] sorted by date, every field present.
 * Returns daily returns with the previous day's ratio attached.
 */
export function toReturns(rows) {
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = {};
    for (const a of ASSETS) r[a] = rows[i].px[a] / rows[i - 1].px[a] - 1;
    out.push({ date: rows[i].date, prevRatio: rows[i - 1].ratio, r });
  }
  return out;
}

/** Days in `rets` (already restricted to the causal window) that match `ratio`. */
export function matchRegime(rets, ratio, { tolerance, minObs } = PARAMS) {
  const inBand = rets.filter((d) => Math.abs(d.prevRatio - ratio) <= tolerance);
  if (inBand.length >= minObs) return inBand;
  return [...rets].sort((a, b) => Math.abs(a.prevRatio - ratio) - Math.abs(b.prevRatio - ratio)).slice(0, minObs);
}

export function moments(sample) {
  const n = sample.length;
  const k = ASSETS.length;
  const mu = ASSETS.map((a) => sample.reduce((s, d) => s + d.r[a], 0) / n);
  const cov = Array.from({ length: k }, () => Array(k).fill(0));
  for (const d of sample) {
    for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) cov[i][j] += (d.r[ASSETS[i]] - mu[i]) * (d.r[ASSETS[j]] - mu[j]);
  }
  for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) cov[i][j] = (cov[i][j] / (n - 1)) * 252;
  return { mu: mu.map((m) => m * 252), cov, n };
}

/** Long-only max-Sharpe (rf = 0) by exhaustive search over the 3-asset simplex. */
export function maxSharpe({ mu, cov }, step = PARAMS.gridStep) {
  const steps = Math.round(1 / step);
  let best = null;
  for (let i = 0; i <= steps; i++) {
    for (let j = 0; j <= steps - i; j++) {
      const w = [i / steps, j / steps, (steps - i - j) / steps];
      const ret = w[0] * mu[0] + w[1] * mu[1] + w[2] * mu[2];
      let v = 0;
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) v += w[a] * w[b] * cov[a][b];
      const sharpe = v > 0 ? ret / Math.sqrt(v) : -Infinity;
      if (!best || sharpe > best.sharpe + 1e-12) best = { w, sharpe, ret, vol: Math.sqrt(v) };
    }
  }
  return best;
}

/** Index of the last trading day of each ISO week. */
export function weekEnds(dates) {
  const key = (iso) => {
    const d = new Date(iso + 'T12:00:00Z');
    const day = (d.getUTCDay() + 6) % 7; // Mon = 0
    d.setUTCDate(d.getUTCDate() - day);
    return d.toISOString().slice(0, 10);
  };
  const out = [];
  for (let i = 0; i < dates.length; i++) if (i === dates.length - 1 || key(dates[i + 1]) !== key(dates[i])) out.push(i);
  return out;
}

/**
 * Runs the strategy from the first signal on or after `startSignal`.
 * The last week is only a rebalance if the week is finished (a later trading day exists).
 * Returns the NAV path (100 before the first trade) and the rebalance log.
 */
export function runStrategy(rows, startSignal, params = PARAMS) {
  const rets = toReturns(rows);
  const dates = rows.map((r) => r.date);
  const ends = weekEnds(dates).filter((i) => dates[i] >= startSignal && i + 1 < dates.length);
  if (!ends.length) return { points: [], rebalances: [] };

  const rebalances = [];
  const tradeAt = new Map(); // trade-day index → target weights
  for (const i of ends) {
    const T = dates[i];
    const from = new Date(T + 'T00:00:00Z');
    from.setUTCFullYear(from.getUTCFullYear() - params.lookbackYears);
    const lo = from.toISOString().slice(0, 10);
    const window = rets.filter((d) => d.date <= T && d.date > lo);
    const sample = matchRegime(window, rows[i].ratio, params);
    const m = moments(sample);
    const opt = maxSharpe(m, params.gridStep);
    const reb = {
      signal: T,
      trade: dates[i + 1],
      ratio: round(rows[i].ratio, 4),
      obs: m.n,
      weights: Object.fromEntries(ASSETS.map((a, k) => [a, round(opt.w[k], 2)])),
      expRet: round(opt.ret, 4),
      expVol: round(opt.vol, 4),
    };
    rebalances.push(reb);
    tradeAt.set(i + 1, opt.w);
  }

  // NAV: cash until the first trade, then buy-and-hold within each week.
  const first = ends[0] + 1;
  let hold = [0, 0, 0];
  let cash = 100;
  const points = [];
  for (let t = first; t < rows.length; t++) {
    if (t > first) {
      const r = rets[t - 1].r; // return from close t-1 to close t
      hold = hold.map((h, k) => h * (1 + r[ASSETS[k]]));
    }
    if (tradeAt.has(t)) {
      const nav = cash + hold.reduce((a, b) => a + b, 0);
      const w = tradeAt.get(t);
      const traded = w.reduce((s, wk, k) => s + Math.abs(wk * nav - hold[k]), 0);
      const navAfter = nav - (traded * params.costBp) / 1e4;
      hold = w.map((wk) => wk * navAfter);
      cash = 0;
    }
    points.push([dates[t], round(cash + hold.reduce((a, b) => a + b, 0), 4)]);
  }
  const nav = points.at(-1)[1];
  const current = Object.fromEntries(ASSETS.map((a, k) => [a, round(hold[k] / nav, 3)]));
  return { points, rebalances, current };
}

function round(v, n) {
  const k = 10 ** n;
  return Math.round(v * k) / k;
}
