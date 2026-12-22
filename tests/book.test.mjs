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
