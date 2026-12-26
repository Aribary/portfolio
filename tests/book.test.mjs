// Run: node tests/book.test.mjs
import assert from 'node:assert/strict';
import { runSpread, runEquity, runBook } from '../js/book.js';

const base = { id: 't', kind: 'spread', entry: { date: '2026-12-10', level: 132 }, dv01: 1000,
  takeProfits: [{ level: 116, fraction: 0.5 }, { level: 106, fraction: 0.5 }], stop: 142, timeStop: '2027-03-05' };

// Tightens through both targets: 0.5×16 + 0.5×26 = 21bp → €21,000, as in the pitch.
let r = runSpread(base, [['2026-12-10', 132], ['2027-01-15', 115], ['2027-02-10', 104], ['2027-02-20', 120]]);
assert.equal(r.pnl, 21000); assert.equal(r.status, 'Closed at target'); assert.equal(r.open, 0);

// Widens through the stop: closes at the close (145), so −13bp → −€13,000.
r = runSpread(base, [['2026-12-10', 132], ['2026-12-12', 138], ['2026-12-15', 145], ['2026-12-20', 160]]);
assert.equal(r.pnl, -13000); assert.equal(r.status, 'Stopped');

// Half off at TP1, then the time stop closes the rest at 120: 8,000 + 0.5×12×1000 = 14,000.
r = runSpread(base, [['2026-12-10', 132], ['2027-01-20', 116], ['2027-03-05', 120]]);
assert.equal(r.pnl, 14000); assert.equal(r.status, 'Closed');

// Still open, marked to market.
r = runSpread(base, [['2026-12-10', 132], ['2026-12-21', 128.5]]);
assert.equal(r.pnl, 3500); assert.equal(r.status, 'Open');

// Equity: €10,000 at 40 → 44 = +€1,000, +10%.
const eq = { id: 'e', kind: 'equity', direction: 'long', entry: { date: '2026-12-10' }, notional: 10000 };
const e = runEquity(eq, [['2026-12-09', 39], ['2026-12-10', 40], ['2026-12-21', 44]]);
assert.equal(Math.round(e.pnl), 1000); assert.equal(Math.round(e.change * 100), 10); assert.equal(e.entryLevel, 40);

// Book total carries values forward across dates.
const book = runBook({ capital: 100000, positions: [base, eq] }, {
  t: { points: [['2026-12-10', 132], ['2026-12-21', 128.5]] },
  e: { points: [['2026-12-10', 40], ['2026-12-15', 44]] },
});
assert.equal(Math.round(book.total), 4500);
assert.deepEqual(book.totalCurve.at(-1), ['2026-12-21', 4500]);
console.log('book engine: all checks passed');

// Marks only from before the entry: nothing to report yet.
const early = runSpread(base, [['2026-12-03', 131.8]]);
assert.equal(early.status, 'Awaiting marks'); assert.equal(early.last, null); assert.equal(early.pnl, 0);
console.log('awaiting-marks case passed');

// ---- FMAS strategy ----
import { maxSharpe, matchRegime, runStrategy, weekEnds } from '../scripts/fmas.mjs';

// Optimiser: one asset clearly dominates → all-in; two identical uncorrelated assets → split.
let opt = maxSharpe({ mu: [0.1, 0.0, 0.0], cov: [[0.04, 0, 0], [0, 0.04, 0], [0, 0, 0.04]] });
assert.deepEqual(opt.w, [1, 0, 0]);
opt = maxSharpe({ mu: [0.1, 0.1, -0.05], cov: [[0.04, 0, 0], [0, 0.04, 0], [0, 0, 0.04]] });
assert.deepEqual(opt.w, [0.5, 0.5, 0]);

// Regime match: band first, widened to the nearest minObs when sparse.
const fake = Array.from({ length: 100 }, (_, i) => ({ prevRatio: 0.7 + i * 0.01, r: {} }));
assert.equal(matchRegime(fake, 1.0, { tolerance: 0.055, minObs: 5 }).length, 11);
assert.equal(matchRegime(fake, 3.0, { tolerance: 0.05, minObs: 5 }).length, 5);

// Week ends handle short weeks.
assert.deepEqual(weekEnds(['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-28', '2026-12-29']), [2, 4]);

// No lookahead: changing prices after a signal date must not change that date's weights.
const mk = (n, bump) => Array.from({ length: n }, (_, i) => {
  const d = new Date(Date.UTC(2020, 0, 6) + i * 864e5);
  return { d, i };
}).filter(({ d }) => d.getUTCDay() % 6 !== 0).map(({ d, i }) => ({
  date: d.toISOString().slice(0, 10),
  ratio: 0.8 + 0.2 * Math.sin(i / 7),
  px: { SPY: 100 * Math.exp(0.0004 * i + 0.01 * Math.sin(i)), TLT: 100 * Math.exp(0.0001 * i + 0.005 * Math.cos(i / 3)), GLD: 100 * Math.exp(0.0002 * i + (bump && i > 300 ? 0.2 : 0) + 0.008 * Math.sin(i / 5)) },
}));
const a = runStrategy(mk(420, false), '2020-09-01');
const b = runStrategy(mk(420, true), '2020-09-01');
const cutoff = mk(420, false).find((_, i, arr) => i > 0 && arr[i].date && Date.parse(arr[i].date) >= Date.UTC(2020, 0, 6) + 300 * 864e5).date;
for (const r of a.rebalances.filter((r) => r.signal < cutoff)) {
  const other = b.rebalances.find((x) => x.signal === r.signal);
  assert.deepEqual(other.weights, r.weights, 'weights before the change must not move: ' + r.signal);
}
assert.ok(a.points[0][1] < 100 && a.points[0][1] > 99.9, 'first trade pays costs');
console.log('fmas strategy: all checks passed');

// ---- Risk sizing ----
import { sizeNotional } from '../js/book.js';
// €10k at a bear case of 23 from 38: loss is 15/38 of notional → notional 25,333.
let sz = sizeNotional({ sizing: { risk: 10000, downside: 23 } }, 38);
assert.equal(Math.round(sz.notional), 25333);
// €10k at a 25% drawdown → €40,000.
sz = sizeNotional({ sizing: { risk: 10000, drawdown: 0.25 } }, 100);
assert.equal(sz.notional, 40000);
// Fixed notional still works.
assert.equal(sizeNotional({ notional: 5000 }, 50).notional, 5000);
// A risk-sized equity at its downside loses exactly the risk budget.
const rs = runEquity({ id: 'x', kind: 'equity', direction: 'long', entry: { date: '2026-01-01' }, sizing: { risk: 10000, downside: 23 } }, [['2026-01-01', 38], ['2026-02-01', 23]]);
assert.equal(Math.round(rs.pnl), -10000);
console.log('risk sizing: all checks passed');
