import * as THREE from '../vendor/three.bundle.js';
import { SPREAD } from './spread-data.js';
import { initUI } from './ui.js';

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isSmall = () => window.innerWidth < 900;

initUI({ reduceMotion });

/* --------------------------------------------------------------------------
   Renderer
   -------------------------------------------------------------------------- */
const canvas = document.getElementById('gl');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
} catch (err) {
  document.documentElement.classList.add('no-webgl');
  console.warn('WebGL unavailable, falling back to static background.', err);
}

if (renderer) {
  // Labels are drawn into canvases, so wait (briefly) for the web fonts first.
  const fontsReady = document.fonts ? document.fonts.ready : Promise.resolve();
  Promise.race([fontsReady, new Promise((r) => setTimeout(r, 2000))]).then(start);
}

function start() {
  const COLORS = {
    bg: new THREE.Color('#060708'),
    accent: new THREE.Color('#ff5a1f'),
    ice: new THREE.Color('#7cf3ff'),
    good: new THREE.Color('#a3ff6b'),
    bad: new THREE.Color('#ff3d5a'),
    ink: new THREE.Color('#ece9e2'),
  };

  renderer.setPixelRatio(Math.min(window.devicePixelRatio, isSmall() ? 1.5 : 1.75));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  // Clear to pure black: through the post-processing chain a dark clear colour
  // comes out lifted to grey, and ACES maps near-black to black anyway.
  renderer.setClearColor(0x000000, 1);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(COLORS.bg, 0.018);

  const camera = new THREE.PerspectiveCamera(window.innerWidth < window.innerHeight ? 60 : 42, window.innerWidth / window.innerHeight, 0.1, 400);
  camera.position.set(0, 8, 30);

  // Image-based lighting for the metal gears.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new THREE.RoomEnvironment(), 0.04).texture;

  scene.add(new THREE.AmbientLight(0xffffff, 0.35));
  const key = new THREE.DirectionalLight(0xffffff, 1.2);
  key.position.set(8, 14, 10);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xff7a3d, 1.2);
  rim.position.set(-10, 4, -8);
  scene.add(rim);

  // Post-processing: subtle bloom on the bright accents.
  const params = new URLSearchParams(location.search);
  let composer = null;
  let bloom = null;
  function buildComposer() {
    composer = new THREE.EffectComposer(renderer);
    composer.addPass(new THREE.RenderPass(scene, camera));
    bloom = new THREE.UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.45, 0.12, 0.92);
    composer.addPass(bloom);
    composer.addPass(new THREE.OutputPass());
  }
  const allowBloom = !params.has('nobloom');
  if (allowBloom && window.innerWidth >= 700) buildComposer();

  /* ------------------------------------------------------------------------
     Helpers
     ------------------------------------------------------------------------ */
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const smooth = (t) => t * t * (3 - 2 * t);
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);

  function makeLabel(text, { color = '#ece9e2', size = 1, bg = null, weight = 500 } = {}) {
    const pad = 18;
    const fontPx = 64;
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.font = `${weight} ${fontPx}px "JetBrains Mono", monospace`;
    const w = Math.ceil(ctx.measureText(text).width) + pad * 2;
    const h = fontPx + pad * 2;
    c.width = w;
    c.height = h;
    ctx.font = `${weight} ${fontPx}px "JetBrains Mono", monospace`;
    if (bg) {
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.roundRect(0, 0, w, h, 16);
      ctx.fill();
    }
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, pad, h / 2 + 4);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, fog: false });
    const s = new THREE.Sprite(mat);
    s.renderOrder = 10;
    const scale = 0.0052 * size;
    s.scale.set(w * scale, h * scale, 1);
    s.userData.baseOpacity = 1;
    return s;
  }

  // Every material in a group fades with the group's visibility weight.
  function setGroupOpacity(group, alpha) {
    group.visible = alpha > 0.004;
    if (!group.visible) return;
    group.traverse((o) => {
      const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      for (const m of mats) {
        if (m.uniforms && m.uniforms.uOpacity) {
          m.uniforms.uOpacity.value = alpha * (m.userData.baseOpacity ?? 1);
        } else {
          const base = m.userData.baseOpacity ?? (o.userData.baseOpacity ?? 1);
          m.opacity = alpha * base;
          m.transparent = true;
          m.depthWrite = alpha > 0.98 && m.userData.depthWrite !== false;
        }
      }
    });
  }

  /* ------------------------------------------------------------------------
     Scene 1: market terrain (hero / outro)
     A field of "curves", like stacked yield curves forming a surface.
     ------------------------------------------------------------------------ */
  const terrain = new THREE.Group();
  scene.add(terrain);

  const TW = 70;
  const TD = 44;
  const NX = isSmall() ? 110 : 170;
  const NZ = isSmall() ? 50 : 76;

  const terrainUniforms = {
    uTime: { value: 0 },
    uMouse: { value: new THREE.Vector2(999, 999) },
    uOpacity: { value: 1 },
    uHot: { value: COLORS.accent.clone() },
    uCool: { value: new THREE.Color('#203152') },
    uIce: { value: COLORS.ice.clone() },
    uMood: { value: 0 },
    uPixel: { value: renderer.getPixelRatio() },
  };

  const terrainVert = /* glsl */ `
    uniform float uTime;
    uniform vec2 uMouse;
    uniform float uPixel;
    varying float vH;
    varying float vFog;
    varying float vRipple;

    float field(vec2 p, float t) {
      float h = 0.0;
      h += sin(p.x * 0.16 + t * 0.55) * 1.1;
      h += sin(p.y * 0.23 - t * 0.35 + p.x * 0.05) * 0.9;
      h += sin((p.x + p.y) * 0.09 + t * 0.25) * 1.6;
      h += sin(p.x * 0.47 - p.y * 0.31 + t * 0.9) * 0.25;
      // a ridge that drifts across the field, like a spread blowing out
      float ridge = exp(-pow((p.x - sin(t * 0.18) * 14.0) * 0.12, 2.0));
      h += ridge * 2.4 * (0.6 + 0.4 * sin(p.y * 0.2 + t * 0.6));
      return h;
    }

    void main() {
      vec3 pos = position;
      float t = uTime;
      float h = field(pos.xz, t);
      float d = distance(pos.xz, uMouse);
      float ripple = exp(-d * d * 0.012) * sin(d * 0.9 - t * 4.0);
      h += ripple * 1.6;
      pos.y += h;
      vH = h;
      vRipple = abs(ripple);
      vec4 mv = modelViewMatrix * vec4(pos, 1.0);
      vFog = smoothstep(18.0, 70.0, -mv.z);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = (2.2 + vRipple * 3.0) * uPixel * (24.0 / -mv.z);
    }
  `;

  const terrainFragPoints = /* glsl */ `
    uniform float uOpacity;
    uniform vec3 uHot;
    uniform vec3 uCool;
    uniform vec3 uIce;
    uniform float uMood;
    varying float vH;
    varying float vFog;
    varying float vRipple;
    void main() {
      vec2 c = gl_PointCoord - 0.5;
      float r = length(c);
      if (r > 0.5) discard;
      float k = smoothstep(-1.5, 3.8, vH);
      vec3 col = mix(uCool, mix(uIce, uHot, uMood), k);
      col = mix(col, uHot * 1.6, vRipple * 0.8);
      float a = (1.0 - smoothstep(0.25, 0.5, r)) * (1.0 - vFog) * uOpacity * (0.35 + k * 0.85);
      gl_FragColor = vec4(col * (0.7 + k * 0.9), a);
    }
  `;

  const terrainFragLines = /* glsl */ `
    uniform float uOpacity;
    uniform vec3 uHot;
    uniform vec3 uCool;
    uniform vec3 uIce;
    uniform float uMood;
    varying float vH;
    varying float vFog;
    varying float vRipple;
    void main() {
      float k = smoothstep(-1.5, 3.8, vH);
      vec3 col = mix(uCool, mix(uIce, uHot, uMood), k);
      col = mix(col, uHot * 1.4, vRipple * 0.6);
      float a = (1.0 - vFog) * uOpacity * (0.08 + k * 0.32);
      gl_FragColor = vec4(col, a);
    }
  `;

  {
    // Points on a grid
    const count = NX * NZ;
    const pts = new Float32Array(count * 3);
    let n = 0;
    for (let j = 0; j < NZ; j++) {
      for (let i = 0; i < NX; i++) {
        pts[n++] = (i / (NX - 1) - 0.5) * TW;
        pts[n++] = 0;
        pts[n++] = (j / (NZ - 1) - 0.5) * TD;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    const m = new THREE.ShaderMaterial({
      uniforms: terrainUniforms,
      vertexShader: terrainVert,
      fragmentShader: terrainFragPoints,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    terrain.add(new THREE.Points(g, m));

    // Each row as a curve (every other row, to keep it airy)
    const segs = [];
    for (let j = 0; j < NZ; j += 2) {
      for (let i = 0; i < NX - 1; i++) {
        const x0 = (i / (NX - 1) - 0.5) * TW;
        const x1 = ((i + 1) / (NX - 1) - 0.5) * TW;
        const z = (j / (NZ - 1) - 0.5) * TD;
        segs.push(x0, 0, z, x1, 0, z);
      }
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
    const lm = new THREE.ShaderMaterial({
      uniforms: terrainUniforms,
      vertexShader: terrainVert,
      fragmentShader: terrainFragLines,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    terrain.add(new THREE.LineSegments(lg, lm));
  }

  /* ------------------------------------------------------------------------
     Scene 2: OAT–Bund spread history as a 3D bar field + trade ladder
     ------------------------------------------------------------------------ */
  const spread = new THREE.Group();
  scene.add(spread);

  const N = SPREAD.length;
  const CW = 40; // chart width
  const step = CW / N;
  const Y = 0.05; // world units per bp
  const xOf = (i) => -CW / 2 + step * (i + 0.5);
  const maxBp = 160;

  const barGeo = new THREE.BoxGeometry(step * 0.72, 1, 0.9);
  barGeo.translate(0, 0.5, 0);
  const barMat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.1, transparent: true });
  // Brighten the instance colours so the high bars catch the bloom.
  barMat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * 0.55;'
    );
  };
  const bars = new THREE.InstancedMesh(barGeo, barMat, N);
  const lowC = new THREE.Color('#1b2a4a');
  const midC = new THREE.Color('#3f8fb0');
  const hiC = COLORS.accent.clone();
  const tmpC = new THREE.Color();
  for (let i = 0; i < N; i++) {
    const v = SPREAD[i][1];
    const t = clamp((v - 20) / (maxBp - 20));
    if (t < 0.45) tmpC.copy(lowC).lerp(midC, t / 0.45);
    else tmpC.copy(midC).lerp(hiC, (t - 0.45) / 0.55);
    bars.setColorAt(i, tmpC);
  }
  bars.instanceColor.needsUpdate = true;
  spread.add(bars);

  const dummy = new THREE.Object3D();
  let barsGrow = 0;
  let barsGrowStarted = false;
  function updateBars() {
    for (let i = 0; i < N; i++) {
      const delay = (i / N) * 0.55;
      const g = easeOut(clamp((barsGrow - delay) / 0.45));
      const h = Math.max(0.001, SPREAD[i][1] * Y * g);
      dummy.position.set(xOf(i), 0, 0);
      dummy.scale.set(1, h, 1);
      dummy.updateMatrix();
      bars.setMatrixAt(i, dummy.matrix);
    }
    bars.instanceMatrix.needsUpdate = true;
  }
  updateBars();

  // Floor and axis
  {
    const floorMat = new THREE.LineBasicMaterial({ color: 0x2a2d33, transparent: true });
    const pts = [];
    for (let k = 0; k <= 8; k++) {
      const z = -2 + k * 0.5;
      pts.push(-CW / 2 - 1, 0, z, CW / 2 + 3, 0, z);
    }
    for (let i = 0; i <= 17; i++) {
      const x = -CW / 2 + (CW / 17) * i;
      pts.push(x, 0, -2, x, 0, 2);
    }
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    spread.add(new THREE.LineSegments(fg, floorMat));

    // horizontal guide lines at 50 / 100 / 150bp on the back wall
    const gpts = [];
    for (const bp of [50, 100, 150]) gpts.push(-CW / 2, bp * Y, -0.6, CW / 2, bp * Y, -0.6);
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(gpts, 3));
    const gm = new THREE.LineDashedMaterial({ color: 0x3a3d44, dashSize: 0.3, gapSize: 0.25, transparent: true });
    const gl = new THREE.LineSegments(gg, gm);
    gl.computeLineDistances();
    spread.add(gl);
    for (const bp of [50, 100, 150]) {
      const l = makeLabel(`${bp}bp`, { color: '#6b6e75', size: 0.9 });
      l.position.set(-CW / 2 - 1.0, bp * Y, -0.6);
      spread.add(l);
    }

    // Year ticks
    SPREAD.forEach(([d], i) => {
      const [yr, mo] = d.split('-');
      if (mo === '01' && Number(yr) % 2 === 0) {
        const l = makeLabel(yr, { color: '#7d7f84', size: 0.95 });
        l.position.set(xOf(i), -0.4, 1.2);
        spread.add(l);
      }
    });

    // Events
    const peak11 = SPREAD.findIndex(([d]) => d === '2011-11');
    const ev1 = makeLabel('EURO CRISIS · 154bp', { color: '#ece9e2', size: 1.05 });
    ev1.position.set(xOf(peak11) + 0.6, 154 * Y + 0.7, 0);
    spread.add(ev1);
    const snap = SPREAD.findIndex(([d]) => d === '2024-06');
    const ev2 = makeLabel('↑ JUN 24 SNAP ELECTION', { color: '#7cf3ff', size: 0.85, bg: 'rgba(6,7,8,0.8)' });
    ev2.position.set(xOf(snap), 24 * Y, 1.2);
    spread.add(ev2);
  }

  // Trade ladder: translucent planes at the key levels over 2024–26
  const ladder = new THREE.Group();
  spread.add(ladder);
  const ladderStart = SPREAD.findIndex(([d]) => d === '2024-01');
  const lx0 = xOf(ladderStart) - step;
  const lx1 = xOf(N - 1) + step * 7;
  const LEVELS = [
    { bp: 142, text: 'STOP 142', color: COLORS.bad },
    { bp: 132, text: 'ENTRY ~132 · NOW 131.8', color: COLORS.accent },
    { bp: 116, text: 'TP1 116', color: COLORS.good },
    { bp: 106, text: 'TP2 106', color: COLORS.good },
    { bp: 100, text: 'FAIR VALUE ≈100', color: COLORS.ice },
  ];
  LEVELS.forEach((L, k) => {
    const w = lx1 - lx0;
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(w, 1.8),
      new THREE.MeshBasicMaterial({ color: L.color, transparent: true, side: THREE.DoubleSide, depthWrite: false })
    );
    plane.material.userData.baseOpacity = 0.05;
    plane.material.userData.depthWrite = false;
    plane.rotation.x = -Math.PI / 2;
    plane.position.set((lx0 + lx1) / 2, L.bp * Y, 0);
    ladder.add(plane);

    const edge = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(lx0, 0, 0.9), new THREE.Vector3(lx1, 0, 0.9)]),
      new THREE.LineBasicMaterial({ color: L.color.clone().multiplyScalar(1.6), transparent: true })
    );
    edge.position.y = L.bp * Y;
    ladder.add(edge);

    const label = makeLabel(L.text, {
      color: '#' + L.color.getHexString(),
      size: 1.15,
      bg: 'rgba(6,7,8,0.75)',
    });
    label.position.set(lx0 - 0.3 - label.scale.x / 2, L.bp * Y + (k === 4 ? -0.2 : k === 3 ? 0.06 : k === 2 ? 0.1 : 0), 0.9);
    ladder.add(label);
  });

  // "Now" marker: 131.8bp daily close on 3 Dec 2026
  const nowX = xOf(N - 1) + step * 3;
  const nowDot = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 24, 16),
    new THREE.MeshBasicMaterial({ color: COLORS.accent.clone().multiplyScalar(2.2), transparent: true })
  );
  nowDot.position.set(nowX, 131.8 * Y, 0);
  spread.add(nowDot);
  const nowRing = new THREE.Mesh(
    new THREE.RingGeometry(0.3, 0.36, 48),
    new THREE.MeshBasicMaterial({ color: COLORS.accent, transparent: true, side: THREE.DoubleSide, depthWrite: false })
  );
  nowRing.position.copy(nowDot.position);
  spread.add(nowRing);

  // Daily peak: 174bp on 22 Oct 2026
  const pkIdx = SPREAD.findIndex(([d]) => d === '2026-10');
  const pkDot = new THREE.Mesh(
    new THREE.SphereGeometry(0.16, 20, 12),
    new THREE.MeshBasicMaterial({ color: COLORS.bad.clone().multiplyScalar(1.8), transparent: true })
  );
  pkDot.position.set(xOf(pkIdx), 174 * Y, 0);
  spread.add(pkDot);
  const pkLine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(xOf(pkIdx), SPREAD[pkIdx][1] * Y, 0), new THREE.Vector3(xOf(pkIdx), 174 * Y, 0)]),
    new THREE.LineDashedMaterial({ color: COLORS.bad, dashSize: 0.12, gapSize: 0.1, transparent: true })
  );
  pkLine.computeLineDistances();
  spread.add(pkLine);
  const pkLbl = makeLabel('22 OCT DAILY PEAK · 174', { color: '#ff3d5a', size: 1.0 });
  pkLbl.position.set(xOf(pkIdx) - 2.6, 174 * Y + 0.1, 0);
  spread.add(pkLbl);

  /* ------------------------------------------------------------------------
     Scene 3: RENK, a working planetary gear set
     ------------------------------------------------------------------------ */
  const gears = new THREE.Group();
  scene.add(gears);
  const gearRig = new THREE.Group();
  gears.add(gearRig);

  const ZS = 18;
  const ZP = 9;
  const ZR = ZS + 2 * ZP; // 36; (ZS + ZR) / 3 = 18, so three planets fit evenly
  const MOD = 0.22;
  const TH = 0.9;
  const rS = (MOD * ZS) / 2;
  const rP = (MOD * ZP) / 2;
  const rR = (MOD * ZR) / 2;
  const centre = rS + rP;

  // One tooth per pitch: tooth centred at 0.25 of the pitch, gap at 0.75.
  function toothPath(z, rRoot, rTip) {
    const p = (Math.PI * 2) / z;
    const pts = [];
    for (let i = 0; i < z; i++) {
      const a = i * p;
      const prof = [
        [rRoot, -0.04],
        [rTip, 0.11],
        [rTip, 0.25],
        [rTip, 0.39],
        [rRoot, 0.54],
        [rRoot, 0.75],
      ];
      for (const [r, f] of prof) pts.push(new THREE.Vector2(Math.cos(a + f * p) * r, Math.sin(a + f * p) * r));
    }
    return pts;
  }

  function circlePath(r) {
    const path = new THREE.Path();
    path.absarc(0, 0, r, 0, Math.PI * 2, false);
    return path;
  }

  const extrudeOpts = { depth: TH, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.03, bevelSegments: 2, curveSegments: 48 };

  function externalGear(z, holeR, extraHoles = 0) {
    const shape = new THREE.Shape(toothPath(z, (MOD * z) / 2 - 1.25 * MOD, (MOD * z) / 2 + MOD));
    shape.holes.push(circlePath(holeR));
    if (extraHoles) {
      const rr = ((MOD * z) / 2 - 1.25 * MOD + holeR) / 2;
      const hr = (((MOD * z) / 2 - 1.25 * MOD - holeR) / 2) * 0.55;
      for (let k = 0; k < extraHoles; k++) {
        const a = (k / extraHoles) * Math.PI * 2;
        const h = new THREE.Path();
        h.absarc(Math.cos(a) * rr, Math.sin(a) * rr, hr, 0, Math.PI * 2, true);
        shape.holes.push(h);
      }
    }
    const g = new THREE.ExtrudeGeometry(shape, extrudeOpts);
    g.translate(0, 0, -TH / 2);
    return g;
  }

  function ringGear(z, outerR) {
    const shape = new THREE.Shape();
    shape.absarc(0, 0, outerR, 0, Math.PI * 2, false);
    const r = (MOD * z) / 2;
    const hole = new THREE.Path(toothPath(z, r + 1.25 * MOD, r - MOD));
    shape.holes.push(hole);
    const g = new THREE.ExtrudeGeometry(shape, extrudeOpts);
    g.translate(0, 0, -TH / 2);
    return g;
  }

  const matSun = new THREE.MeshStandardMaterial({ color: '#ff5a1f', metalness: 0.8, roughness: 0.32, envMap: envTex, envMapIntensity: 0.75, transparent: true });
  const matPlanet = new THREE.MeshStandardMaterial({ color: '#9aa0a9', metalness: 1, roughness: 0.42, envMap: envTex, envMapIntensity: 0.45, transparent: true });
  const matRing = new THREE.MeshStandardMaterial({ color: '#30343b', metalness: 0.95, roughness: 0.42, envMap: envTex, envMapIntensity: 0.45, transparent: true });
  const matCarrier = new THREE.MeshStandardMaterial({ color: '#23262c', metalness: 0.9, roughness: 0.4, envMap: envTex, transparent: true });
  const matGlow = new THREE.MeshBasicMaterial({ color: COLORS.accent.clone().multiplyScalar(2.4), transparent: true });

  const sun = new THREE.Mesh(externalGear(ZS, 0.42, 6), matSun);
  const ring = new THREE.Mesh(ringGear(ZR, rR + 0.95), matRing);
  const planets = [0, 1, 2].map(() => new THREE.Mesh(externalGear(ZP, 0.22), matPlanet));

  // Shaft through the sun
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 5.5, 40), matCarrier);
  shaft.rotation.x = Math.PI / 2;
  const shaftGlow = new THREE.Mesh(new THREE.TorusGeometry(0.44, 0.03, 8, 64), matGlow);

  // Carrier plate behind the planets, with pins
  const carrier = new THREE.Group();
  const carrierPlate = new THREE.Mesh(
    (() => {
      const s = new THREE.Shape();
      s.absarc(0, 0, centre + rP * 0.55, 0, Math.PI * 2, false);
      s.holes.push(circlePath(0.5));
      const g = new THREE.ExtrudeGeometry(s, { depth: 0.22, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 2, curveSegments: 64 });
      g.translate(0, 0, -0.11);
      return g;
    })(),
    matCarrier
  );
  carrier.add(carrierPlate);
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2;
    const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 1.5, 24), matPlanet);
    pin.rotation.x = Math.PI / 2;
    pin.position.set(Math.cos(a) * centre, Math.sin(a) * centre, 0.6);
    carrier.add(pin);
  }

  // Bolt circle on the ring housing, with glowing ticks
  const bolts = new THREE.Group();
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    const b = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.2, 12), k % 6 === 0 ? matGlow : matPlanet);
    b.rotation.x = Math.PI / 2;
    b.position.set(Math.cos(a) * (rR + 0.55), Math.sin(a) * (rR + 0.55), TH / 2 + 0.06);
    bolts.add(b);
  }
  ring.add(bolts);

  gearRig.add(ring, sun, carrier, shaft, shaftGlow, ...planets);

  // Planet and ring phases are solved each frame so the teeth always mesh.
  const pS = (Math.PI * 2) / ZS;
  const pP = (Math.PI * 2) / ZP;
  const pR = (Math.PI * 2) / ZR;
  const frac = (x) => x - Math.floor(x);
  function planetPhase(theta, phiS) {
    const uS = frac((theta - phiS) / pS - 0.25);
    const uP = frac(0.5 - uS);
    return theta + Math.PI - pP * (uP + 0.25);
  }
  {
    const phiP0 = planetPhase(0, 0);
    const vP = frac((0 - phiP0) / pP - 0.25);
    const vR = frac(vP - 0.5);
    ring.rotation.z = 0 - pR * (vR + 0.25);
  }
  let phiSun = 0;

  // "Installed base": a slow cloud of particles orbiting the gearbox (Thesis 1)
  const fleetCount = isSmall() ? 2200 : 5000;
  const fleetGeo = new THREE.BufferGeometry();
  {
    const p = new Float32Array(fleetCount * 3);
    const seed = new Float32Array(fleetCount);
    for (let i = 0; i < fleetCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = rR + 1.6 + Math.pow(Math.random(), 0.6) * 5.5;
      p[i * 3] = Math.cos(a) * r;
      p[i * 3 + 1] = Math.sin(a) * r;
      p[i * 3 + 2] = (Math.random() - 0.5) * 2.4 * (1 + (r - rR) * 0.15);
      seed[i] = Math.random();
    }
    fleetGeo.setAttribute('position', new THREE.BufferAttribute(p, 3));
    fleetGeo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
  }
  const fleetUniforms = { uTime: { value: 0 }, uOpacity: { value: 1 }, uBoost: { value: 0 }, uPixel: { value: renderer.getPixelRatio() } };
  const fleetMat = new THREE.ShaderMaterial({
    uniforms: fleetUniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uTime; uniform float uBoost; uniform float uPixel;
      attribute float seed;
      varying float vS;
      void main() {
        vec3 p = position;
        float r = length(p.xy);
        float a = atan(p.y, p.x) + uTime * (0.05 + 0.25 / r);
        p.xy = vec2(cos(a), sin(a)) * r;
        p.z += sin(uTime * 0.6 + seed * 6.28) * 0.15;
        vS = seed;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = (1.2 + seed * 1.8 + uBoost * 1.4) * uPixel * (14.0 / -mv.z);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity; uniform float uBoost;
      varying float vS;
      void main() {
        float r = length(gl_PointCoord - 0.5);
        if (r > 0.5) discard;
        vec3 c = mix(vec3(0.49, 0.95, 1.0), vec3(1.0, 0.35, 0.12), step(0.86, vS));
        float a = (1.0 - smoothstep(0.1, 0.5, r)) * uOpacity * (0.25 + uBoost * 0.55);
        gl_FragColor = vec4(c, a);
      }
    `,
  });
  const fleet = new THREE.Points(fleetGeo, fleetMat);
  gears.add(fleet);

  // Gear-specific labels
  const gearLbl = makeLabel('UTILISATION ~40%', { color: '#ff5a1f', size: 1.1, bg: 'rgba(6,7,8,0.7)' });
  gearLbl.position.set(0, -rR - 1.6, 0);
  gears.add(gearLbl);
  let gearLblText = '';
  function setGearLabel(text) {
    if (text === gearLblText) return;
    gearLblText = text;
    const fresh = makeLabel(text, { color: '#ff5a1f', size: 1.1, bg: 'rgba(6,7,8,0.7)' });
    gearLbl.material.map.dispose();
    gearLbl.material.map = fresh.material.map;
    gearLbl.scale.copy(fresh.scale);
    gearLbl.material.needsUpdate = true;
  }

  /* ------------------------------------------------------------------------
     Scroll → scene weights, camera keyframes
     ------------------------------------------------------------------------ */
  const sections = [...document.querySelectorAll('[data-scene]')];
  const mineCard = document.querySelector('.card.mine');
  const utilFill = document.getElementById('utilFill');
  const utilVal = document.getElementById('utilVal');

  const state = {
    w: { terrain: 1, spread: 0, gears: 0, terrain2: 0 },
    p: { spread: 0, gears: 0 },
    util: 0,
  };
  const smoothState = { w: { ...state.w }, p: { ...state.p }, util: 0 };

  function readScroll() {
    const vh = window.innerHeight;
    const mid = vh / 2;
    const w = { terrain: 0, spread: 0, gears: 0, terrain2: 0 };
    for (const el of sections) {
      const r = el.getBoundingClientRect();
      const d = mid < r.top ? r.top - mid : mid > r.bottom ? mid - r.bottom : 0;
      const weight = clamp(1 - d / (vh * 0.45));
      const name = el.dataset.scene;
      w[name] = Math.max(w[name], weight);
      if (name === 'spread' || name === 'gears') {
        state.p[name] = clamp((mid - r.top) / r.height);
      }
    }
    // Normalise so overlapping scenes crossfade rather than stack.
    const sum = Object.values(w).reduce((a, b) => a + b, 0) || 1;
    for (const k in w) state.w[k] = w[k] / sum;

    if (mineCard) {
      const r = mineCard.getBoundingClientRect();
      state.util = clamp((vh * 0.85 - r.top) / (r.height * 0.9));
    }
  }
  window.addEventListener('scroll', readScroll, { passive: true });
  readScroll();

  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  function sampleKeys(keys, p) {
    // keys: [{ at, pos, tgt }]
    if (p <= keys[0].at) return keys[0];
    for (let i = 0; i < keys.length - 1; i++) {
      const a = keys[i];
      const b = keys[i + 1];
      if (p <= b.at) {
        const t = smooth((p - a.at) / (b.at - a.at));
        return { pos: a.pos.clone().lerp(b.pos, t), tgt: a.tgt.clone().lerp(b.tgt, t), shift: lerp(a.shift ?? 0, b.shift ?? 0, t) };
      }
    }
    return keys[keys.length - 1];
  }

  const shiftAmt = () => (isSmall() ? 0 : 0.14);

  const VIEWS = {
    terrain: () => ({ pos: V(0, 9.5, 27), tgt: V(0, 1.5, 0), shift: 0 }),
    terrain2: () => ({ pos: V(0, 24, 18), tgt: V(0, 0, -2), shift: 0 }),
    spread: (p) =>
      sampleKeys(
        [
          { at: 0.0, pos: V(-2, 9, 34), tgt: V(1, 3.5, 0), shift: shiftAmt() },
          { at: 0.16, pos: V(1, 7.5, 34), tgt: V(4, 3.8, 0), shift: shiftAmt() },
          { at: 0.34, pos: V(7, 6.5, 27), tgt: V(8, 4.4, 0), shift: shiftAmt() },
          { at: 0.55, pos: V(9, 7.5, 24), tgt: V(13, 5.4, 0), shift: shiftAmt() },
          { at: 0.78, pos: V(16, 6.5, 22), tgt: V(14, 5.8, 0), shift: shiftAmt() },
          { at: 1.0, pos: V(7, 12, 29), tgt: V(11, 5.0, 0), shift: shiftAmt() },
        ],
        p
      ),
    gears: (p) =>
      sampleKeys(
        [
          { at: 0.0, pos: V(-5, 3, 21), tgt: V(0, 0, 0), shift: -shiftAmt() },
          { at: 0.2, pos: V(-10, 6, 16), tgt: V(0, 0, 0), shift: -shiftAmt() },
          { at: 0.42, pos: V(-4, 1.5, 18), tgt: V(0, 0, 0), shift: -shiftAmt() },
          { at: 0.6, pos: V(-2, 0.5, 15), tgt: V(0, 0, 0), shift: -shiftAmt() },
          { at: 0.8, pos: V(-10, 7, 13), tgt: V(0, 0, 0), shift: -shiftAmt() },
          { at: 1.0, pos: V(-5, 10, 18), tgt: V(0, 0, 0), shift: -shiftAmt() },
        ],
        p
      ),
  };

  // Place each scene in its own area of world space so the camera can travel.
  // All scenes share the origin, so the camera never crosses empty space.
  // Outgoing scenes sink while incoming ones rise (see the loop).
  const OFFSETS = { terrain: V(0, 0, 0), terrain2: V(0, 0, 0), spread: V(0, 0, 0), gears: V(0, 0, 0) };

  /* ------------------------------------------------------------------------
     Pointer
     ------------------------------------------------------------------------ */
  const pointer = { x: 0, y: 0, sx: 0, sy: 0, ndc: new THREE.Vector2(9, 9) };
  window.addEventListener('pointermove', (e) => {
    pointer.x = e.clientX / window.innerWidth - 0.5;
    pointer.y = e.clientY / window.innerHeight - 0.5;
    pointer.ndc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  });
  const raycaster = new THREE.Raycaster();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hit = new THREE.Vector3();

  /* ------------------------------------------------------------------------
     Resize
     ------------------------------------------------------------------------ */
  function resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, isSmall() ? 1.5 : 1.75));
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.fov = camera.aspect < 1 ? 60 : 42; // portrait screens need a wider lens
    camera.updateProjectionMatrix();
    terrainUniforms.uPixel.value = renderer.getPixelRatio();
    fleetUniforms.uPixel.value = renderer.getPixelRatio();
    if (allowBloom && w >= 700 && !composer) buildComposer();
    if (composer) {
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
    }
    readScroll();
  }
  window.addEventListener('resize', resize);

  /* ------------------------------------------------------------------------
     Loop
     ------------------------------------------------------------------------ */
  const clock = new THREE.Clock();
  const camPos = new THREE.Vector3().copy(camera.position);
  const camTgt = new THREE.Vector3(0, 1.5, 0);
  let shift = 0;
  let first = true;
  const timeScale = reduceMotion ? 0.25 : 1;
  let t = 0;

  function frame() {
    const dt = Math.min(clock.getDelta(), 0.05);
    t += dt * timeScale;

    // Ease scroll-driven state
    const k = first ? 1 : 1 - Math.pow(0.0015, dt);
    for (const n in state.w) smoothState.w[n] = lerp(smoothState.w[n], state.w[n], k);
    for (const n in state.p) smoothState.p[n] = lerp(smoothState.p[n], state.p[n], k);
    smoothState.util = lerp(smoothState.util, state.util, k);
    pointer.sx = lerp(pointer.sx, pointer.x, 1 - Math.pow(0.02, dt));
    pointer.sy = lerp(pointer.sy, pointer.y, 1 - Math.pow(0.02, dt));

    // Blend camera across views by weight
    const blendPos = new THREE.Vector3();
    const blendTgt = new THREE.Vector3();
    let blendShift = 0;
    let wsum = 0;
    for (const name of Object.keys(VIEWS)) {
      const wv = smoothState.w[name];
      if (wv < 0.001) continue;
      const v = VIEWS[name](smoothState.p[name] ?? 0);
      blendPos.addScaledVector(v.pos.clone().add(OFFSETS[name]), wv);
      blendTgt.addScaledVector(v.tgt.clone().add(OFFSETS[name]), wv);
      blendShift += (v.shift ?? 0) * wv;
      wsum += wv;
    }
    if (wsum > 0) {
      blendPos.multiplyScalar(1 / wsum);
      blendTgt.multiplyScalar(1 / wsum);
      blendShift /= wsum;
    }
    const ck = first ? 1 : 1 - Math.pow(0.004, dt);
    camPos.lerp(blendPos, ck);
    camTgt.lerp(blendTgt, ck);
    shift = lerp(shift, blendShift, ck);

    const par = reduceMotion ? 0 : 1;
    camera.position.set(camPos.x + pointer.sx * 2.2 * par, camPos.y - pointer.sy * 1.4 * par, camPos.z);
    camera.lookAt(camTgt);
    const W = window.innerWidth;
    const H = window.innerHeight;
    if (Math.abs(shift) > 0.001) camera.setViewOffset(W, H, -shift * W, 0, W, H);
    else camera.clearViewOffset();

    // Visibility
    const wTerrain = smoothState.w.terrain + smoothState.w.terrain2;
    const aT = clamp(wTerrain * 1.3 - 0.15);
    const aS = clamp(smoothState.w.spread * 1.3 - 0.15);
    const aG = clamp(smoothState.w.gears * 1.3 - 0.15);
    setGroupOpacity(terrain, aT);
    setGroupOpacity(spread, aS);
    setGroupOpacity(gears, aG);
    terrain.position.y = -(1 - smooth(aT)) * 7;
    spread.position.y = -(1 - smooth(aS)) * 6;
    gears.position.y = -(1 - smooth(aG)) * 6;
    gears.scale.setScalar(0.75 + 0.25 * smooth(aG));
    scene.fog.density = lerp(0.006, 0.02, clamp(wTerrain));

    // Terrain
    if (terrain.visible) {
      terrainUniforms.uTime.value = t;
      terrainUniforms.uMood.value = lerp(terrainUniforms.uMood.value, smoothState.w.terrain2 > smoothState.w.terrain ? 0.35 : 1, 0.03);
      raycaster.setFromCamera(pointer.ndc, camera);
      if (raycaster.ray.intersectPlane(groundPlane, hit)) terrainUniforms.uMouse.value.set(hit.x, hit.z);
    }

    // Spread chart
    if (spread.visible) {
      if (!barsGrowStarted && smoothState.w.spread > 0.2) barsGrowStarted = true;
      if (barsGrowStarted && barsGrow < 1) {
        barsGrow = Math.min(1, barsGrow + dt * (reduceMotion ? 4 : 0.55));
        updateBars();
      }
      const ladderIn = clamp((smoothState.p.spread - 0.4) / 0.15);
      setGroupOpacity(ladder, aS * ladderIn);
      ladder.position.y = (1 - easeOut(ladderIn)) * 1.5;
      const pulse = 1 + Math.sin(t * 3) * 0.25;
      nowRing.scale.setScalar(pulse);
      nowRing.lookAt(camera.position);
      nowRing.material.opacity *= 1.2 - (pulse - 0.75);
    }

    // Gears
    if (gears.visible) {
      const p = smoothState.p.gears;
      // exploded → assembled as Thesis 1 hands over to Thesis 2
      const assemble = smooth(clamp((p - 0.12) / 0.4));
      const ex = 1 - assemble;
      sun.position.z = ex * 3.2;
      shaft.position.z = ex * 3.2;
      shaftGlow.position.z = ex * 3.2 + 2.75;
      planets.forEach((pl, i) => (pl.position.z = ex * (1.6 + i * 0.25)));
      carrier.position.z = -ex * 2.6 - 0.65;
      ring.position.z = -ex * 1.0;

      const util = smoothState.util;
      const speed = 0.35 + util * 1.6;
      phiSun += dt * timeScale * speed;
      const carrierAngle = (phiSun * ZS) / (ZS + ZR);
      sun.rotation.z = phiSun;
      carrier.rotation.z = carrierAngle;
      planets.forEach((pl, i) => {
        const theta = carrierAngle + (i / 3) * Math.PI * 2;
        pl.position.x = Math.cos(theta) * centre;
        pl.position.y = Math.sin(theta) * centre;
        pl.rotation.z = planetPhase(theta, phiSun);
      });

      gearRig.rotation.y = Math.sin(t * 0.2) * 0.12 + (p - 0.5) * 0.5;
      gearRig.rotation.x = -0.18 + Math.sin(t * 0.15) * 0.05;

      fleetUniforms.uTime.value = t;
      const thesis1 = clamp(1 - Math.abs(p - 0.42) / 0.18);
      fleetUniforms.uBoost.value = lerp(fleetUniforms.uBoost.value, thesis1, 0.05);

      const pct = Math.round(39 + util * 61);
      setGearLabel(util < 0.02 ? 'ONE SHIFT · 700 UNITS' : util > 0.98 ? 'THREE SHIFTS · 1,800+ UNITS' : `UTILISATION ~${pct}%`);
      gearLbl.material.opacity *= clamp((p - 0.38) / 0.1);
    }

    // Drive the HTML utilisation meter from the same value as the 3D gearbox
    if (utilFill) {
      const pct = Math.round(39 + smoothState.util * 61);
      utilFill.style.width = pct + '%';
      utilVal.textContent = `~${pct}%`;
    }

    if (composer) {
      bloom.strength = lerp(0.4, 0.6, clamp(smoothState.w.spread + smoothState.w.gears));
      composer.render();
    } else {
      renderer.render(scene, camera);
    }
    first = false;
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
