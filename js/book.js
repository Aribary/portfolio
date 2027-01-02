// Mock-book engine: turns position rules + daily marks into P&L.
// Pure functions, no DOM, so the same file runs in the browser and in Node (for tests).
//
// Conventions
// - Marks are [isoDate, level] pairs sorted by date. Levels are bp for spreads, price for equities.
// - P&L is price/spread P&L only: no carry, coupons, dividends, funding or costs.

/** First mark on or after `date` (or null). */
export function markOnOrAfter(points, date) {
  for (const p of points) if (p[0] >= date) return p;
  return null;
}

/** Marks strictly after `date`, plus the entry mark itself. */
function fromEntry(points, date) {
  return points.filter((p) => p[0] >= date);
}

/**
 * Spread trade that profits when the spread tightens (e.g. long OAT / short Bund, or long a corporate bond).
 * Rules applied on daily closes:
 * - take-profit orders rest at their levels and fill there once a close is at or through them
 * - the stop closes what is left at that day's close once a close is at or through the stop
 * - the time stop closes what is left at the first close on or after its date
 */
export function runSpread(pos, points) {
  const entryLevel = pos.entry.level ?? markOnOrAfter(points, pos.entry.date)?.[1];
  if (entryLevel == null) return emptyResult(pos, 'Waiting for the first mark');
  const dv01 = pos.dv01; // € per bp at full size
  const tps = (pos.takeProfits || []).map((t) => ({ ...t, done: false })).sort((a, b) => b.level - a.level);
  let open = 1; // fraction of the position still open
  let realised = 0;
  const events = [{ date: pos.entry.date, type: 'entry', level: entryLevel, text: `Entered at ${fmtLevel(pos, entryLevel)}` }];
  const curve = [];
  let status = 'Open';

  for (const [date, level] of fromEntry(points, pos.entry.date)) {
    if (open > 0) {
      for (const tp of tps) {
        if (!tp.done && level <= tp.level) {
          const frac = Math.min(tp.fraction, open);
          realised += frac * dv01 * (entryLevel - tp.level);
          open -= frac;
          tp.done = true;
          events.push({ date, type: 'tp', level: tp.level, text: `Took profit on ${pct(frac)} at ${fmtLevel(pos, tp.level)}` });
        }
      }
      if (open > 1e-9 && pos.stop != null && level >= pos.stop) {
        realised += open * dv01 * (entryLevel - level);
        events.push({ date, type: 'stop', level, text: `Stopped out of ${pct(open)} at ${fmtLevel(pos, level)}` });
        open = 0;
        status = 'Stopped';
      }
      if (open > 1e-9 && pos.timeStop && date >= pos.timeStop) {
        realised += open * dv01 * (entryLevel - level);
        events.push({ date, type: 'time', level, text: `Time stop: closed ${pct(open)} at ${fmtLevel(pos, level)}` });
        open = 0;
        status = 'Closed';
      }
    }
    const unrealised = open * dv01 * (entryLevel - level);
    curve.push([date, realised + unrealised]);
  }
  if (open <= 1e-9 && status === 'Open') status = 'Closed at target';
  else if (open < 1 - 1e-9 && open > 1e-9) status = 'Partly closed';
  if (!curve.length) status = 'Awaiting marks';

  const after = fromEntry(points, pos.entry.date);
  const last = after.length ? after[after.length - 1] : null;
  const pnl = curve.length ? curve[curve.length - 1][1] : 0;
  return {
    id: pos.id,
    entryLevel,
    last,
    change: last ? last[1] - entryLevel : 0, // bp; negative = tighter = good
    pnl,
    open,
    status,
    events,
    curve,
    riskToStop: pos.stop != null ? dv01 * (pos.stop - entryLevel) : null,
  };
}

/**
 * € notional for an equity or strategy position. Either fixed (`notional`) or
 * risk-sized (`sizing`): big enough to lose `sizing.risk` at the pitch's own downside,
 * given as a price (`downside`, e.g. a bear-case target) or a fractional loss (`drawdown`).
 */
export function sizeNotional(pos, entryLevel) {
  const s = pos.sizing;
  if (!s) return { notional: pos.notional, risk: null };
  const loss = s.drawdown != null ? s.drawdown : Math.abs(entryLevel - s.downside) / entryLevel;
  return { notional: s.risk / loss, risk: s.risk, loss };
}

/** Long (or short) equity or strategy NAV, sized by `sizeNotional`. */
export function runEquity(pos, points) {
  const entryMark = pos.entry.level != null ? [pos.entry.date, pos.entry.level] : markOnOrAfter(points, pos.entry.date);
  if (!entryMark) return emptyResult(pos, 'Waiting for the first close');
  const entryLevel = entryMark[1];
  const sign = pos.direction === 'short' ? -1 : 1;
  const { notional, risk } = sizeNotional(pos, entryLevel);
  const shares = notional / entryLevel;
  const after = fromEntry(points, pos.entry.date);
  const curve = after.map(([d, px]) => [d, sign * shares * (px - entryLevel)]);
  const last = after.length ? after[after.length - 1] : null;
  return {
    id: pos.id,
    entryLevel,
    last,
    change: last ? last[1] / entryLevel - 1 : 0, // fraction
    pnl: curve.length ? curve[curve.length - 1][1] : 0,
    open: 1,
    status: 'Open',
    events: [{ date: entryMark[0], type: 'entry', level: entryLevel, text: pos.kind === 'strategy' ? `Started at NAV ${fmtLevel(pos, entryLevel)}` : `Bought at ${fmtLevel(pos, entryLevel)}` }],
    curve,
    shares,
    notional,
    riskToStop: risk,
  };
}

function emptyResult(pos, status) {
  return { id: pos.id, entryLevel: null, last: null, change: 0, pnl: 0, open: 1, status, events: [], curve: [] };
}

/** Runs every position and adds book totals. `series` maps id → marks. */
export function runBook(config, series) {
  const results = config.positions.map((pos) => {
    const pts = mergeMarks(series[pos.id]?.points || [], pos.marks || []);
    const r = pos.kind === 'spread' ? runSpread(pos, pts) : runEquity(pos, pts);
    r.source = series[pos.id]?.source || (pos.marks?.length ? 'Manual marks' : '—');
    r.points = pts;
    return r;
  });

  // Total P&L curve on the union of dates, carrying each position's last value forward.
  const dates = [...new Set(results.flatMap((r) => r.curve.map((c) => c[0])))].sort();
  const totalCurve = dates.map((d) => {
    let sum = 0;
    for (const r of results) {
      let v = 0;
      for (const [cd, cv] of r.curve) {
        if (cd <= d) v = cv;
        else break;
      }
      sum += v;
    }
    return [d, sum];
  });
  const total = results.reduce((a, r) => a + r.pnl, 0);
  return { results, totalCurve, total, returnOnCapital: config.capital ? total / config.capital : null };
}

/** Automatic marks win over manual ones on the same date. */
export function mergeMarks(auto, manual) {
  const m = new Map(manual.map((p) => [p[0], p[1]]));
  for (const p of auto) m.set(p[0], p[1]);
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

export function fmtLevel(pos, v) {
  if (v == null) return '—';
  if (pos.kind === 'strategy') return v.toFixed(2);
  return pos.kind === 'equity' ? `€${v.toFixed(2)}` : `${v.toFixed(1)}bp`;
}
const pct = (f) => `${Math.round(f * 100)}%`;
