// Renders the mock book: summary, cumulative P&L chart and one card per position.
// Data: data/positions.json (rules, sizes, manual marks) + data/marks.json (daily marks, refreshed by a GitHub Action).
import { runBook, fmtLevel } from './book.js';

const COLORS = { oatbund: '#ff5a1f', renk: '#7cf3ff', fmas: '#ffd166', total: '#ece9e2' };
const colorOf = (id, i) => COLORS[id] || ['#a3ff6b', '#ffd166', '#ff8fab'][i % 3];

const eur = (v, signed = true) => {
  const s = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(Math.abs(v));
  if (!signed) return s;
  return (v > 0.5 ? '+' : v < -0.5 ? '−' : '') + s;
};
const pctS = (f, d = 1) => (f > 0 ? '+' : f < 0 ? '−' : '') + Math.abs(f * 100).toFixed(d) + '%';
const tone = (v) => (v > 0.5 ? 'good' : v < -0.5 ? 'bad' : 'flat');
const fmtDate = (iso, withYear = false) =>
  new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export async function initBook() {
  const root = document.getElementById('book');
  if (!root) return;
  const summary = document.getElementById('bookSummary');
  try {
    const [config, marks] = await Promise.all([
      fetch('data/positions.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject(new Error('positions ' + r.status)))),
      fetch('data/marks.json', { cache: 'no-cache' })
        .then((r) => (r.ok ? r.json() : { series: {} }))
        .catch(() => ({ series: {} })),
    ]);
    const book = runBook(config, marks.series || {});
    renderSummary(config, book, marks);
    renderCards(config, book, marks.series || {});
    renderChart(config, book);
    renderTicker(book);
    document.getElementById('bookFoot').textContent =
      `Marks updated ${marks.updated ? new Date(marks.updated).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '—'}. ` +
      'Price and spread P&L only: no carry, coupons, dividends, funding, hedges or trading costs. Daily closes; a stop fills at the close that breaches it.';
  } catch (err) {
    console.warn('Mock book unavailable:', err);
    summary.innerHTML = '<p class="book-err">The mock book couldn’t load its data. Open the site through a web server (see README).</p>';
  }
}

function renderSummary(config, book, marks) {
  const el = document.getElementById('bookSummary');
  const live = book.results.filter((r) => r.curve.length);
  const best = [...live].sort((a, b) => b.pnl - a.pnl).find((r) => r.pnl > 0.5);
  const bestPos = best && config.positions.find((p) => p.id === best.id);
  const lastDate = book.totalCurve.at(-1)?.[0];
  el.innerHTML = `
    <div class="bs-main">
      <span class="bs-l mono">TOTAL P&amp;L · MOCK €${(config.capital / 1000).toFixed(0)}K BOOK</span>
      <span class="bs-v mono ${tone(book.total)}">${eur(book.total)}</span>
      <span class="bs-s mono ${tone(book.total)}">${book.returnOnCapital != null ? pctS(book.returnOnCapital, 2) + ' on capital' : ''}</span>
    </div>
    <div class="bs-cell"><span class="bs-l mono">POSITIONS</span><b class="mono">${book.results.length}</b><em>${live.length} marked</em></div>
    <div class="bs-cell"><span class="bs-l mono">BEST SO FAR</span><b class="mono">${bestPos ? esc(bestPos.fund) : '—'}</b><em class="${best ? tone(best.pnl) : ''}">${best ? eur(best.pnl) : 'none in profit yet'}</em></div>
    <div class="bs-cell"><span class="bs-l mono">AS OF</span><b class="mono">${lastDate ? fmtDate(lastDate) : '—'}</b><em>last close</em></div>`;
}

const KIND = { spread: 'MACRO RV', equity: 'EQUITY', strategy: 'SYSTEMATIC' };
const ASSET_COL = { SPY: '#7cf3ff', TLT: '#d6c8ff', GLD: '#ffd166' };

function weightsPanel(s) {
  if (!s?.current?.weights) return '';
  const w = s.current.weights;
  const segs = Object.entries(w)
    .map(([a, v]) => `<span style="width:${(v * 100).toFixed(1)}%;background:${ASSET_COL[a] || '#888'}" title="${a} ${(v * 100).toFixed(0)}%"></span>`)
    .join('');
  const keys = Object.entries(w)
    .map(([a, v]) => `<span><i style="background:${ASSET_COL[a] || '#888'}"></i>${a} <b>${(v * 100).toFixed(0)}%</b></span>`)
    .join('');
  const ratio = s.current.ratio;
  const regime = ratio >= 1 ? 'backwardation · stressed' : ratio >= 0.9 ? 'flat curve · cautious' : 'contango · calm';
  const recent = (s.rebalances || []).slice(-6);
  const spark = recent
    .map(([d, r, spy]) => `<span title="${fmtDate(d)}: VIX/VIX3M ${r.toFixed(2)}, SPY ${(spy * 100).toFixed(0)}%"><i style="height:${Math.max(6, spy * 100)}%"></i><em>${fmtDate(d)}</em></span>`)
    .join('');
  return `<div class="wp">
    <div class="wp-top mono"><span>HOLDINGS NOW</span><span>VIX/VIX3M <b class="${ratio >= 1 ? 'bad' : ''}">${ratio.toFixed(2)}</b> · ${regime}</span></div>
    <div class="wp-bar">${segs}</div>
    <div class="wp-keys mono">${keys}</div>
    ${recent.length ? `<div class="wp-hist mono"><p>SPY WEIGHT AT THE LAST ${recent.length} REBALANCES</p><div>${spark}</div></div>` : ''}
  </div>`;
}

function levelBar(pos, r) {
  if (pos.kind === 'strategy') return '';
  const levels = pos.levels || [];
  const vals = [...levels.map((l) => l.level), r.entryLevel, r.last?.[1]].filter((v) => v != null);
  if (vals.length < 2) return '';
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  const pad = (max - min) * 0.08 || 1;
  min -= pad;
  max += pad;
  // Good direction always points right: higher for equities, tighter for spreads.
  const x = (v) => (pos.kind === 'equity' ? (v - min) / (max - min) : (max - v) / (max - min)) * 100;
  const marks = levels
    .map((l) => `<span class="lb-m ${l.tone}" style="left:${x(l.level).toFixed(2)}%"><i></i><em>${esc(l.label)}<br>${esc(fmtLevel(pos, l.level).replace('.0bp', ''))}</em></span>`)
    .join('');
  const cur = r.last ? `<span class="lb-now" style="left:${x(r.last[1]).toFixed(2)}%" title="Last mark"><i></i></span>` : '';
  const ent = r.entryLevel != null ? x(r.entryLevel) : null;
  const span =
    r.last && ent != null
      ? `<span class="lb-run ${tone(r.pnl)}" style="left:${Math.min(ent, x(r.last[1])).toFixed(2)}%;width:${Math.abs(x(r.last[1]) - ent).toFixed(2)}%"></span>`
      : '';
  return `<div class="lb" aria-hidden="true"><div class="lb-track">${span}${marks}${cur}</div><div class="lb-dir mono"><span>${pos.kind === 'equity' ? 'lower' : 'wider'}</span><span>${pos.kind === 'equity' ? 'higher' : 'tighter'} →</span></div></div>`;
}

function renderCards(config, book, series) {
  const grid = document.getElementById('bookGrid');
  grid.innerHTML = book.results
    .map((r, i) => {
      const pos = config.positions[i];
      const col = colorOf(pos.id, i);
      const changeTxt =
        r.last == null
          ? '—'
          : pos.kind !== 'spread'
            ? pctS(r.change)
            : `${r.change > 0 ? '+' : r.change < 0 ? '−' : ''}${Math.abs(r.change).toFixed(1)}bp`;
      const changeTone = r.last == null ? '' : pos.kind !== 'spread' ? tone(r.change * 1e4) : tone(-r.change * 10);
      const held = r.last ? daysBetween(pos.entry.date, r.last[0]) : 0;
      const age = r.last ? daysBetween(r.last[0], new Date().toISOString().slice(0, 10)) : 0;
      const stale = age > 6;
      const events = r.events.map((e) => `<li><span class="mono">${fmtDate(e.date)}</span>${esc(e.text)}</li>`).join('');
      return `
      <article class="pos glass reveal" style="--c:${col}">
        <header class="pos-h">
          <p class="mono pos-k"><i></i>${esc(pos.fund)} · ${KIND[pos.kind] || ''}</p>
          <span class="pill mono ${r.status === 'Open' ? '' : 'alt'}">${esc(r.status)}</span>
        </header>
        <h3>${esc(pos.name)}${pos.ticker ? ` <small class="mono">${esc(pos.ticker)}</small>` : ''}</h3>
        <p class="pos-sum">${esc(pos.summary || '')}</p>
        <div class="pos-nums">
          <div><span class="mono">${pos.kind === 'strategy' ? 'START' : 'ENTRY'} · ${fmtDate(pos.entry.date)}</span><b class="mono">${fmtLevel(pos, r.entryLevel)}</b></div>
          <div><span class="mono">LAST${r.last ? ' · ' + fmtDate(r.last[0]) : ''}</span><b class="mono">${r.last ? fmtLevel(pos, r.last[1]) : '—'}</b></div>
          <div><span class="mono">MOVE</span><b class="mono ${changeTone}">${changeTxt}</b></div>
          <div><span class="mono">P&amp;L</span><b class="mono ${tone(r.pnl)}">${eur(r.pnl)}</b></div>
        </div>
        ${levelBar(pos, r)}${pos.kind === 'strategy' ? weightsPanel(series[pos.id]) : ''}
        <ul class="pos-ev">${events}</ul>
        ${r.status === 'Awaiting marks' ? '<p class="pos-note mono warn">Waiting for the first daily mark on or after the entry date.</p>' : ''}
        <p class="pos-note mono">${esc(pos.sizeNote || '')}${r.riskToStop ? ` Loses ${eur(r.riskToStop, false)} at ${esc(pos.sizing?.label || 'the stop')}.` : ''} ${held ? `Held ${held} days.` : ''}</p>
        <p class="pos-src mono ${stale ? 'warn' : ''}">${stale ? `Last mark is ${age} days old · ` : ''}Source: ${esc(r.source)}</p>
      </article>`;
    })
    .join('');
  // Let the shared reveal animation pick up the new cards.
  const io = new IntersectionObserver(
    (entries) => entries.forEach((e) => e.isIntersecting && (e.target.classList.add('in'), io.unobserve(e.target))),
    { threshold: 0.12 }
  );
  grid.querySelectorAll('.reveal').forEach((el) => io.observe(el));
}

function renderChart(config, book) {
  const svg = document.getElementById('bookChart');
  const tip = document.getElementById('bookTip');
  const legend = document.getElementById('bookLegend');
  const lines = [
    { id: 'total', label: 'Book total', curve: book.totalCurve, color: COLORS.total, w: 2.4 },
    ...book.results.map((r, i) => ({ id: r.id, label: config.positions[i].fund, curve: r.curve, color: colorOf(r.id, i), w: 1.6 })),
  ].filter((l) => l.curve.length);
  legend.innerHTML = lines.map((l) => `<span><i style="background:${l.color}"></i>${esc(l.label)}</span>`).join('');
  if (!book.totalCurve.length) {
    svg.innerHTML = '';
    return;
  }

  const dates = book.totalCurve.map((p) => p[0]);
  const t0 = Date.parse(dates[0]);
  const t1 = Math.max(Date.parse(dates.at(-1)), t0 + 864e5 * 7);
  const all = lines.flatMap((l) => l.curve.map((c) => c[1])).concat(0);
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  const pad = (hi - lo) * 0.12 || 500;
  lo -= pad;
  hi += pad;

  const valueAt = (curve, d) => {
    let v = null;
    for (const [cd, cv] of curve) {
      if (cd <= d) v = cv;
      else break;
    }
    return v;
  };

  function draw() {
    const W = svg.clientWidth || 600;
    const H = svg.clientHeight || 280;
    const m = { l: 64, r: 16, t: 14, b: 28 };
    const X = (d) => m.l + ((Date.parse(d) - t0) / (t1 - t0)) * (W - m.l - m.r);
    const Yv = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

    const ticks = niceTicks(lo, hi, 4);
    const grid = ticks
      .map((v) => `<line x1="${m.l}" x2="${W - m.r}" y1="${Yv(v)}" y2="${Yv(v)}" class="g${v === 0 ? ' z' : ''}"/><text x="${m.l - 8}" y="${Yv(v) + 4}" class="yl">${eur(v)}</text>`)
      .join('');
    // Time-based ticks, spaced so labels never collide.
    const spanDays = (t1 - t0) / 864e5;
    const maxLabels = Math.max(2, Math.floor((W - m.l - m.r) / 70));
    const every = [1, 2, 7, 14, 30, 61, 91].find((k) => spanDays / k <= maxLabels) || 182;
    const xl = [];
    for (let t = t0; t <= t1 + 1; t += every * 864e5) {
      const d = new Date(t).toISOString().slice(0, 10);
      xl.push(`<text x="${X(d)}" y="${H - 8}" class="xl">${fmtDate(d)}</text>`);
    }
    const paths = [...lines.slice(1), lines[0]]
      .map((l) => {
        // Step-after so a position's value holds until its next mark.
        let dstr = '';
        l.curve.forEach(([d, v], i) => {
          const x = X(d);
          const y = Yv(v);
          dstr += i === 0 ? `M${x},${y}` : `H${x}V${y}`;
        });
        const lastX = X(l.id === 'total' ? dates.at(-1) : l.curve.at(-1)[0]);
        dstr += `H${lastX}`;
        const end = l.curve.at(-1);
        return `<path d="${dstr}" stroke="${l.color}" stroke-width="${l.w}" fill="none" ${l.id === 'total' ? '' : 'opacity=".85"'}/>` +
          `<circle cx="${X(end[0])}" cy="${Yv(end[1])}" r="${l.id === 'total' ? 4 : 3}" fill="${l.color}"/>`;
      })
      .join('');
    svg.innerHTML = `${grid}${xl.join('')}${paths}<line class="xh" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" style="opacity:0"/>`;

    const xh = svg.querySelector('.xh');
    svg.onpointermove = (e) => {
      const rect = svg.getBoundingClientRect();
      const px = e.clientX - rect.left;
      // nearest date
      let best = dates[0];
      let bd = Infinity;
      for (const d of dates) {
        const dist = Math.abs(X(d) - px);
        if (dist < bd) {
          bd = dist;
          best = d;
        }
      }
      xh.setAttribute('x1', X(best));
      xh.setAttribute('x2', X(best));
      xh.style.opacity = 1;
      tip.innerHTML =
        `<b>${fmtDate(best, true)}</b>` +
        lines
          .map((l) => {
            const v = valueAt(l.curve, best);
            return v == null ? '' : `<span><i style="background:${l.color}"></i>${esc(l.label)}<em class="${tone(v)}">${eur(v)}</em></span>`;
          })
          .join('');
      tip.style.opacity = 1;
      const tx = Math.min(Math.max(X(best) + 14, 8), W - tip.offsetWidth - 8);
      tip.style.transform = `translate(${tx}px, 10px)`;
    };
    svg.onpointerleave = () => {
      xh.style.opacity = 0;
      tip.style.opacity = 0;
    };
  }
  draw();
  const ro = new ResizeObserver(draw);
  ro.observe(svg);
}

function renderTicker(book) {
  const txt = `${eur(book.total)}${book.returnOnCapital != null ? ' (' + pctS(book.returnOnCapital, 2) + ')' : ''}`;
  document.querySelectorAll('[data-live="book"]').forEach((el) => {
    el.textContent = txt;
    el.className = tone(book.total) === 'bad' ? 'dn' : tone(book.total) === 'good' ? 'up' : '';
  });
}

function niceTicks(lo, hi, n) {
  const span = hi - lo;
  const raw = span / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => span / s <= n) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v / step) * step);
  if (!out.includes(0) && lo < 0 && hi > 0) out.push(0);
  return out.sort((a, b) => a - b);
}

initBook();
