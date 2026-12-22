#!/usr/bin/env node
// Fetches daily marks for the mock book and writes data/marks.json.
// Run: node scripts/update-marks.mjs   (Node 18+; no dependencies)
//
// Sources
//   yahoo         Yahoo Finance chart API, daily close              (equities)
//   stooq-spread  Stooq daily CSV for two yields, spread in bp       (government bond spreads)
//   manual        no fetch; marks live in data/positions.json
//
// A failed source never wipes data: the previous points for that position are kept.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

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
    if (src.type === 'yahoo') points = await yahooCloses(src.symbol, start);
    else if (src.type === 'stooq-spread') points = await stooqSpread(src.long, src.short, start);
    else continue;
    if (!points.length) throw new Error('no data returned');
    series[pos.id] = { source: src.label || src.type, points };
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
  .map(([id, s]) => `  ${JSON.stringify(id)}: {\n   "source": ${JSON.stringify(s.source)},\n   "points": [\n${s.points.map((p) => '    ' + JSON.stringify(p)).join(',\n')}\n   ]\n  }`)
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

async function yahooCloses(symbol, startDate) {
  const p1 = Math.floor(Date.parse(startDate + 'T00:00:00Z') / 1000);
  const p2 = Math.floor(Date.now() / 1000) + 86400;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${p1}&period2=${p2}&interval=1d`;
  const json = JSON.parse(await get(url));
  const r = json.chart?.result?.[0];
  if (!r) throw new Error(json.chart?.error?.description || 'bad response');
  const tz = r.meta?.gmtoffset ?? 0;
  const closes = r.indicators.quote[0].close;
  const pts = [];
  r.timestamp.forEach((t, i) => {
    const c = closes[i];
    if (c == null) return;
    const d = new Date((t + tz) * 1000).toISOString().slice(0, 10);
    pts.push([d, round(c, 3)]);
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
      pts.push([tradeDay, round(r.meta.regularMarketPrice, 3)]);
    }
  }
  return dedupe(pts);
}

async function stooqYields(symbol, startDate) {
  const d1 = startDate.replaceAll('-', '');
  const url = `https://stooq.com/q/d/l/?s=${encodeURIComponent(symbol)}&d1=${d1}&i=d`;
  const csv = await get(url);
  const lines = csv.trim().split(/\r?\n/);
  if (!/^Date,/i.test(lines[0] || '')) throw new Error(`unexpected reply from Stooq for ${symbol}: ${(lines[0] || '').slice(0, 60)}`);
  const m = new Map();
  for (const line of lines.slice(1)) {
    const [date, , , , close] = line.split(',');
    const v = parseFloat(close);
    if (date && Number.isFinite(v)) m.set(date, v);
  }
  return m;
}

async function stooqSpread(longSym, shortSym, startDate) {
  const [a, b] = await Promise.all([stooqYields(longSym, startDate), stooqYields(shortSym, startDate)]);
  const pts = [];
  for (const [d, ya] of a) if (b.has(d)) pts.push([d, round((ya - b.get(d)) * 100, 1)]);
  return pts.sort((x, y) => (x[0] < y[0] ? -1 : 1));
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
