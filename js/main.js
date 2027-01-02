import * as THREE from '../vendor/three.bundle.js';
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
     Scroll → scene weights, camera keyframes
     ------------------------------------------------------------------------ */
  const sections = [...document.querySelectorAll('[data-scene]')];

  const state = { w: { terrain: 1, terrain2: 0 } };
  const smoothState = { w: { ...state.w } };

  function readScroll() {
    const vh = window.innerHeight;
    const mid = vh / 2;
    const w = { terrain: 0, terrain2: 0 };
    for (const el of sections) {
      const r = el.getBoundingClientRect();
      const d = mid < r.top ? r.top - mid : mid > r.bottom ? mid - r.bottom : 0;
      const weight = clamp(1 - d / (vh * 0.45));
      const name = el.dataset.scene;
      if (name in w) w[name] = Math.max(w[name], weight);
    }
    // Normalise so overlapping scenes crossfade rather than stack.
    const sum = Object.values(w).reduce((a, b) => a + b, 0) || 1;
    for (const k in w) state.w[k] = w[k] / sum;
  }
  window.addEventListener('scroll', readScroll, { passive: true });
  readScroll();

  const V = (x, y, z) => new THREE.Vector3(x, y, z);

  const VIEWS = {
    terrain: () => ({ pos: V(0, 9.5, 27), tgt: V(0, 1.5, 0), shift: 0 }),
    terrain2: () => ({ pos: V(0, 24, 18), tgt: V(0, 0, -2), shift: 0 }),
  };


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
      const v = VIEWS[name]();
      blendPos.addScaledVector(v.pos, wv);
      blendTgt.addScaledVector(v.tgt, wv);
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
    setGroupOpacity(terrain, aT);
    terrain.position.y = -(1 - smooth(aT)) * 7;
    scene.fog.density = lerp(0.006, 0.02, clamp(wTerrain));

    // Terrain
    if (terrain.visible) {
      terrainUniforms.uTime.value = t;
      terrainUniforms.uMood.value = lerp(terrainUniforms.uMood.value, smoothState.w.terrain2 > smoothState.w.terrain ? 0.35 : 1, 0.03);
      raycaster.setFromCamera(pointer.ndc, camera);
      if (raycaster.ray.intersectPlane(groundPlane, hit)) terrainUniforms.uMouse.value.set(hit.x, hit.z);
    }

    if (composer) {
      bloom.strength = 0.4;
      composer.render();
    } else {
      renderer.render(scene, camera);
    }
    first = false;
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
