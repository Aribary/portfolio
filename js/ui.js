// DOM-side interactions: loader, reveals, counters, magnetic buttons,
// 3D tilt cards, cursor glow, nav state and the progress rail.

export function initUI({ reduceMotion }) {
  loader();
  reveals();
  if (!reduceMotion) {
    magnetic();
    tilt();
    cursorGlow();
  }
  navAndRail();
}

function loader() {
  const el = document.getElementById('loader');
  const count = document.getElementById('loaderCount');
  if (!el) return;
  const t0 = performance.now();
  const minMs = 900;
  let fontsReady = false;
  const fontTimeout = new Promise((r) => setTimeout(r, 2500));
  Promise.race([document.fonts ? document.fonts.ready : Promise.resolve(), fontTimeout]).then(() => (fontsReady = true));

  function step(now) {
    const p = Math.min(1, (now - t0) / minMs);
    const shown = fontsReady ? p : Math.min(p, 0.9);
    count.textContent = String(Math.round(shown * 100)).padStart(3, '0');
    if (shown >= 1) {
      el.classList.add('done');
      document.body.classList.add('is-loaded');
      document.querySelectorAll('.hero .reveal').forEach((r, i) => setTimeout(() => r.classList.add('in'), 500 + i * 120));
      return;
    }
    requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

function reveals() {
  const items = document.querySelectorAll('.reveal:not(.hero .reveal)');
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add('in');
        e.target.querySelectorAll('[data-count]').forEach(countUp);
        if (e.target.hasAttribute('data-count')) countUp(e.target);
        io.unobserve(e.target);
      }
    },
    { threshold: 0.18, rootMargin: '0px 0px -8% 0px' }
  );
  items.forEach((el) => io.observe(el));
}

function countUp(el) {
  if (el.dataset.counted) return;
  el.dataset.counted = '1';
  const target = parseFloat(el.dataset.count);
  const decimals = parseInt(el.dataset.decimals || '0', 10);
  const sep = el.dataset.sep === '1';
  const dur = 1400;
  const t0 = performance.now();
  const fmt = (v) => {
    const s = v.toFixed(decimals);
    return sep ? Number(s).toLocaleString('en-GB', { minimumFractionDigits: decimals }) : s;
  };
  function step(now) {
    const p = Math.min(1, (now - t0) / dur);
    const e = 1 - Math.pow(1 - p, 4);
    el.textContent = fmt(target * e);
    if (p < 1) requestAnimationFrame(step);
    else el.textContent = fmt(target) + (sep ? '+' : '');
  }
  requestAnimationFrame(step);
}

function magnetic() {
  document.querySelectorAll('.magnetic').forEach((btn) => {
    btn.addEventListener('pointermove', (e) => {
      const r = btn.getBoundingClientRect();
      const x = e.clientX - (r.left + r.width / 2);
      const y = e.clientY - (r.top + r.height / 2);
      btn.style.setProperty('--mx', `${x * 0.25}px`);
      btn.style.setProperty('--my', `${y * 0.35}px`);
    });
    btn.addEventListener('pointerleave', () => {
      btn.style.setProperty('--mx', '0px');
      btn.style.setProperty('--my', '0px');
    });
  });
}

function tilt() {
  document.querySelectorAll('.tilt').forEach((card) => {
    card.addEventListener('pointerenter', () => card.classList.add('hovering'));
    card.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const r = card.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width;
      const py = (e.clientY - r.top) / r.height;
      card.style.setProperty('--ry', `${(px - 0.5) * 14}deg`);
      card.style.setProperty('--rx', `${(0.5 - py) * 12}deg`);
      card.style.setProperty('--gx', `${px * 100}%`);
      card.style.setProperty('--gy', `${py * 100}%`);
    });
    card.addEventListener('pointerleave', () => {
      card.classList.remove('hovering');
      card.style.setProperty('--rx', '0deg');
      card.style.setProperty('--ry', '0deg');
    });
  });
}

function cursorGlow() {
  const g = document.querySelector('.cursor-glow');
  if (!g) return;
  let x = -999;
  let y = -999;
  let cx = x;
  let cy = y;
  window.addEventListener('pointermove', (e) => {
    x = e.clientX;
    y = e.clientY;
    if (cx === -999) {
      cx = x;
      cy = y;
    }
  });
  (function loop() {
    cx += (x - cx) * 0.12;
    cy += (y - cy) * 0.12;
    g.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;
    requestAnimationFrame(loop);
  })();
}

function navAndRail() {
  const fill = document.getElementById('railFill');
  const label = document.getElementById('railLabel');
  const labelled = [...document.querySelectorAll('[data-label]')];
  const navLinks = [...document.querySelectorAll('[data-nav]')];
  let ticking = false;

  function update() {
    ticking = false;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const p = max > 0 ? window.scrollY / max : 0;
    if (fill) fill.style.height = `${p * 100}%`;

    const mid = window.innerHeight / 2;
    let current = labelled[0];
    for (const s of labelled) {
      const r = s.getBoundingClientRect();
      if (r.top <= mid && r.bottom > mid) current = s;
    }
    if (label && current && label.textContent !== current.dataset.label) label.textContent = current.dataset.label;
    const id = current && current.id ? current.id : current && current.closest('section[id]')?.id;
    navLinks.forEach((a) => a.classList.toggle('active', a.dataset.nav === id));
  }
  window.addEventListener(
    'scroll',
    () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(update);
      }
    },
    { passive: true }
  );
  update();
}
