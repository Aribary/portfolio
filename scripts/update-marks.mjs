#!/usr/bin/env node
// Fetches daily marks for the mock book and writes data/marks.json.
// Run: node scripts/update-marks.mjs   (Node 18+; no dependencies)
//
// Sources
//   yahoo         Yahoo Finance chart API, daily close                     (equities)
//   yahoo-spread  two yields from Yahoo, long minus short, in bp           (government bond spreads)
//                 Yahoo only serves the latest close for these, so history builds up one
//                 mark per run: new marks are merged into the stored ones, never replace them
//   fmas          the FMAS regime-adaptive SPY/TLT/GLD strategy, recomputed from full
//                 Yahoo history each run (see scripts/fmas.mjs)
//
// A failed source never wipes data: the previous points for that position are kept.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { runStrategy, ASSETS } from './fmas.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const positionsPath = path.join(root, 'data', 'positions.json');
const marksPath = path.join(root, 'data', 'marks.json');
const UA = 'Mozilla/5.0 (portfolio mock-book updater)';

const config = JSON.parse(await readFile(positionsPath, 'utf8'));
let previous = { series: {} };
try {
  previous = JSON.parse(await readFile(marksPath, 'utf8'));
} catch {
  /* first run */
}

const series = {};
let failures = 0;
for (const pos of config.positions) {
  const src = pos.source || { type: 'manual' };
  const start = shiftDate(pos.entry.date, -10);
  try {
    let points;
    let extra = {};
    if (src.type === 'yahoo') points = await yahooCloses(src.symbol, start);
    else if (src.type === 'yahoo-spread') points = await yahooSpread(src.long, src.short, start);
    else if (src.type === 'fmas') ({ points, ...extra } = await fmas(src, pos));
    else continue;
    if (!points.length) throw new Error('no data returned');
    // Merge with stored marks (new values win), except for the recomputed strategy.
    const kept = src.type === 'fmas' ? [] : previous.series?.[pos.id]?.points || [];
    series[pos.id] = { source: src.label || src.type, points: dedupe([...kept, ...points]), ...extra };
    console.log(`✓ ${pos.id}: ${points.length} marks, last ${points.at(-1).join(' ')}`);
  } catch (err) {
    failures++;
    console.warn(`✗ ${pos.id}: ${err.message}. Keeping previous marks.`);
    if (previous.series?.[pos.id]) series[pos.id] = previous.series[pos.id];
  }
}

// Keep the old timestamp when nothing changed, so the workflow makes no empty commits.
const unchanged = JSON.stringify(series) === JSON.stringify(previous.series || {});
const out = { updated: unchanged && previous.updated ? previous.updated : new Date().toISOString(), series };
if (unchanged) console.log('No new marks.');
// One mark per line keeps the daily commits small and readable.
const body = Object.entries(series)
  .map(([id, { source, points, ...extra }]) => {
    const more = Object.entries(extra).map(([k, v]) => `   ${JSON.stringify(k)}: ${Array.isArray(v) ? '[\n' + v.map((x) => '    ' + JSON.stringify(x)).join(',\n') + '\n   ]' : JSON.stringify(v)},\n`).join('');
    return `  ${JSON.stringify(id)}: {\n   "source": ${JSON.stringify(source)},\n${more}   "points": [\n${points.map((p) => '    ' + JSON.stringify(p)).join(',\n')}\n   ]\n  }`;
  })
  .join(',\n');
await writeFile(marksPath, `{\n "updated": ${JSON.stringify(out.updated)},\n "series": {\n${body}\n }\n}\n`);
console.log(`Wrote ${path.relative(root, marksPath)}${failures ? ` (${failures} source(s) failed)` : ''}`);

// ---------------------------------------------------------------------------

async function get(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' } });
    if (res.ok) return res.text();
    if (i === tries - 1) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
  }
}

async function yahooCloses(symbol, startDate, { adjusted = false } = {}) {
  const p1 = Math.floor(Date.parse(startDate + 'T00:00:00Z') / 1000);
  const p2 = Math.floor(Date.now() / 1000) + 86400;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${p1}&period2=${p2}&interval=1d`;
  const json = JSON.parse(await get(url));
  const r = json.chart?.result?.[0];
  if (!r) throw new Error(json.chart?.error?.description || 'bad response');
  const tz = r.meta?.gmtoffset ?? 0;
  const closes = adjusted ? r.indicators.adjclose?.[0]?.adjclose || r.indicators.quote[0].close : r.indicators.quote[0].close;
  const pts = [];
  r.timestamp.forEach((t, i) => {
    const c = closes[i];
    if (c == null) return;
    const d = new Date((t + tz) * 1000).toISOString().slice(0, 10);
    pts.push([d, round(c, adjusted ? 4 : 3)]);
  });
  // Use only closes: drop today's bar while the market is open, and fill a
  // finished session whose bar Yahoo left empty from the quote header.
  const lastTrade = r.meta?.regularMarketTime;
  const period = r.meta?.currentTradingPeriod?.regular;
  if (lastTrade) {
    const tradeDay = new Date((lastTrade + tz) * 1000).toISOString().slice(0, 10);
    // currentTradingPeriod describes the latest session (it can be today's, not yet open).
    const periodDay = period ? new Date((period.start + tz) * 1000).toISOString().slice(0, 10) : null;
    const sessionOver = !period || tradeDay !== periodDay || Date.now() / 1000 >= period.end;
    if (!sessionOver) {
      if (pts.length && pts.at(-1)[0] === tradeDay) pts.pop();
    } else if (r.meta.regularMarketPrice != null && !pts.some((p) => p[0] === tradeDay)) {
      // Safe for total-return series too: on the newest day the adjusted close equals the close.
      pts.push([tradeDay, round(r.meta.regularMarketPrice, 3)]);
    }
  }
  return dedupe(pts);
}

async function yahooSpread(longSym, shortSym, startDate) {
  const [a, b] = await Promise.all([yahooCloses(longSym, startDate), yahooCloses(shortSym, startDate)]);
  const bm = new Map(b);
  return a.filter(([d]) => bm.has(d)).map(([d, ya]) => [d, round((ya - bm.get(d)) * 100, 1)]);
}

async function fmas(src, pos) {
  // Full history: total-return closes for the assets, plain closes for the two VIX indices.
  const [assets, vix, vix3m] = await Promise.all([
    Promise.all(ASSETS.map((a) => yahooCloses(a, '1990-01-01', { adjusted: true }))),
    yahooCloses('^VIX', '1990-01-01'),
    yahooCloses('^VIX3M', '1990-01-01'),
  ]);
  const maps = assets.map((pts) => new Map(pts));
  const v1 = new Map(vix);
  const v3 = new Map(vix3m);
  const rows = assets[0]
    .map(([d]) => d)
    .filter((d) => maps.every((m) => m.has(d)) && v1.has(d) && v3.has(d))
    .map((d) => ({ date: d, px: Object.fromEntries(ASSETS.map((a, k) => [a, maps[k].get(d)])), ratio: v1.get(d) / v3.get(d) }));
  const res = runStrategy(rows, src.startSignal);
  const last = rows.at(-1);
  console.log(`  fmas: ${rows.length} days from ${rows[0].date}, ${res.rebalances.length} rebalances, VIX/VIX3M ${last.ratio.toFixed(3)} on ${last.date}`);
  return {
    points: res.points,
    current: { weights: res.current, ratio: Math.round(last.ratio * 1e4) / 1e4, asOf: last.date },
    rebalances: res.rebalances.map((r) => [r.signal, r.ratio, r.weights.SPY, r.weights.TLT, r.weights.GLD, r.obs]),
  };
}

function dedupe(pts) {
  const m = new Map(pts.map((p) => [p[0], p[1]]));
  return [...m.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1));
}
function shiftDate(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function round(v, n) {
  const k = 10 ** n;
  return Math.round(v * k) / k;
}
