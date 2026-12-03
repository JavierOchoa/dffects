import * as THREE from 'three';
import { createWorld } from './scene.js';
import { eyeFragment, eyeUniforms, eyeVertex } from './shaders.js';
import { DRUGS, DRUG_ORDER } from './drugs/index.js';

// ---------------------------------------------------------------------------
// renderer: scene -> linear HDR target -> "eye" pass -> screen
// ---------------------------------------------------------------------------
const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.NoToneMapping; // the eye pass owns tone mapping
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// one frame spans several passes (reflection + shadow maps + scene + eye), so let the
// stats accumulate across all of them rather than resetting per render() call
renderer.info.autoReset = false;

const world = createWorld(renderer);

// Dev hooks for tools/: fly the camera to inspect lighting, read per-frame cost.
// See tools/debugcam.mjs. Harmless in production, and worth the two lines.
window.__world = world;
window.__renderer = renderer;

const rt = new THREE.WebGLRenderTarget(1, 1, {
  type: THREE.HalfFloatType,
  colorSpace: THREE.LinearSRGBColorSpace,
  samples: 4,
});

const uniforms = eyeUniforms();
uniforms.tDiffuse.value = rt.texture;
const eyeScene = new THREE.Scene();
const eyeCam = new THREE.Camera();
eyeScene.add(new THREE.Mesh(
  new THREE.PlaneGeometry(2, 2),
  new THREE.ShaderMaterial({ uniforms, vertexShader: eyeVertex, fragmentShader: eyeFragment, depthTest: false }),
));

function resize() {
  const w = innerWidth, h = innerHeight;
  const dpr = Math.min(devicePixelRatio, 2);
  renderer.setSize(w, h, false);
  rt.setSize(Math.floor(w * dpr), Math.floor(h * dpr));
  uniforms.uRes.value = [Math.floor(w * dpr), Math.floor(h * dpr)];
  world.camera.aspect = w / h;
  world.camera.updateProjectionMatrix();
  world.setSize(Math.floor(w * dpr), Math.floor(h * dpr));
}
addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------------------
// simulation clock
// ---------------------------------------------------------------------------
const sim = {
  t: 0, // minutes since administration
  speed: 1, // × real time
  playing: false,
  drug: 'fentanyl',
  scenario: DRUGS.fentanyl.defaultScenario,
  toggleAt: null, // naloxone, or whatever the loaded drug's antidote is
  daylight: 0, // target
  dayness: 0, // eased, drives both the scene and the pupil baseline
};

const drug = () => DRUGS[sim.drug];
const tMax = () => drug().tMax(sim.scenario);

// Shared body state. The *targets* come from the loaded drug; the smoothing and the blink
// machine live here so every module animates consistently.
const view = {
  lid: 0.04, lidBase: 0.04, droop: 0, fade: 0, sway: 1, roll: 0,
  blinkAt: -9, blinkDur: 0.16, nextBlink: 2,
  lapse: null,
  mem: {}, // per-drug scratch space for stochastic episodes
};

const smooth = (cur, target, dt, rate) => cur + (target - cur) * (1 - Math.exp(-rate * dt));

function updateView(dt, s) {
  const wall = performance.now() / 1000;
  const b = drug().behaviour(s, { dt, simT: sim.t, mem: view.mem });

  // Spontaneous blinks: a normal blink is ~0.15 s. Opioid sedation lengthens the closed
  // phase and spaces them out; cannabis dries the eye and makes them more frequent.
  // Animated analytically so it never leaves the lid half-shut.
  if (wall > view.nextBlink) {
    view.blinkAt = wall;
    view.blinkDur = b.blinkDur ?? 0.16;
    view.nextBlink = wall + (b.blinkEvery ?? 3) + Math.random() * 4;
  }
  const bp = (wall - view.blinkAt) / view.blinkDur;
  const blinking = bp >= 0 && bp <= 1 ? Math.sin(bp * Math.PI) ** 0.6 : 0;

  // the droop component is smoothed; the blink is not, so it stays crisp
  view.lidBase = smooth(view.lidBase, b.lid, dt, 3.2);
  view.lid = Math.max(blinking, view.lidBase);
  view.droop = smooth(view.droop, b.droop, dt, 1.4);
  view.fade = smooth(view.fade, b.fade, dt, b.urgent ? 1.8 : 1.0);
  view.sway = smooth(view.sway, b.sway, dt, 0.8);
  view.roll = smooth(view.roll, b.roll, dt, 1.0);
  view.lapse = b.lapse ?? null;
}

const RAW_OVERRIDE = {
  uBlur: 0, uGlow: 0, uLight: 1, uLid: 0, uFade: 0,
  uVignette: 0, uGrain: 0, uWarm: 0, uDesat: 0, uDouble: 0, uPulse: 0,
};

function applyOptics(s) {
  const o = drug().optics(s, { dayness: sim.dayness });
  for (const [k, v] of Object.entries(o)) if (uniforms[k]) uniforms[k].value = v;
  uniforms.uLid.value = view.lid;
  uniforms.uFade.value = view.fade;
  if (window.__raw) for (const [k, v] of Object.entries(RAW_OVERRIDE)) uniforms[k].value = v;
}

// ---------------------------------------------------------------------------
// instruments
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const els = {
  phase: $('phase'), clock: $('vClock'), speed: $('vSpeed'),
  vitals: $('vitalsList'), notes: $('noteList'), notesHead: $('notesHead'),
  time: $('time'), play: $('playBtn'), curve: $('curve'),
  cap: $('caption'), capTitle: $('capTitle'), capSub: $('capSub'),
  scenarioSeg: $('scenarioSeg'), drugSeg: $('drugSeg'),
  toggleWrap: $('toggleWrap'), toggleBox: $('toggleBox'), toggleLabel: $('toggleLabel'),
  ticks: $('ticks'), brandDrug: $('brandDrug'),
};

/** The caption names what the image cannot show — a blackout, or a dropped thread. */
function updateCaption(s) {
  const c = drug().caption(s, view);
  els.cap.hidden = !c;
  els.cap.dataset.alarm = c?.alarm ? '1' : '0';
  if (c) { els.capTitle.textContent = c.title; els.capSub.textContent = c.sub; }
}

let vitalKeys = '';
function renderVitals(list) {
  const keys = list.map((v) => v.key).join(',');
  if (keys !== vitalKeys) {
    vitalKeys = keys;
    els.vitals.innerHTML = list.map((v) => `
      <div class="vital" data-k="${v.key}">
        <label>${v.label}</label>
        <strong class="${v.wide ? 'wide' : ''}"><span data-f="value"></span>${v.unit ? ` ${v.unit}` : ''}</strong>
        <div class="bar"><i data-f="bar"></i></div>
        <small data-f="note"></small>
      </div>`).join('');
  }
  for (const v of list) {
    const el = els.vitals.querySelector(`[data-k="${v.key}"]`);
    if (!el) continue;
    el.querySelector('[data-f="value"]').textContent = v.value;
    const bar = el.querySelector('[data-f="bar"]');
    bar.style.width = pct(v.fill);
    bar.dataset.alarm = v.alarm ? '1' : '0';
    el.querySelector('[data-f="note"]').textContent = v.note ?? '';
  }
}

let cached = { key: null, pts: null };
function drawCurve() {
  const g = els.curve.getContext('2d');
  const W = els.curve.width, H = els.curve.height;
  const key = `${sim.drug}|${sim.scenario}|${sim.toggleAt}`;
  if (cached.key !== key) {
    cached = { key, pts: drug().curve(sim.scenario, tMax(), 240, sim.toggleAt) };
  }
  const pts = cached.pts;
  const top = drug().curveMax;
  g.clearRect(0, 0, W, H);
  const yOf = (v) => H - 4 - Math.min(1, v / top) * (H - 12);
  g.strokeStyle = 'rgba(255,255,255,.10)';
  g.beginPath(); g.moveTo(0, yOf(1)); g.lineTo(W, yOf(1)); g.stroke();
  g.beginPath();
  pts.forEach((v, i) => { const x = (i / (pts.length - 1)) * W; i ? g.lineTo(x, yOf(v)) : g.moveTo(x, yOf(v)); });
  g.lineTo(W, H); g.lineTo(0, H); g.closePath();
  const grd = g.createLinearGradient(0, 0, 0, H);
  grd.addColorStop(0, 'rgba(127,211,255,.45)');
  grd.addColorStop(1, 'rgba(127,211,255,.02)');
  g.fillStyle = grd; g.fill();
  g.strokeStyle = '#7fd3ff'; g.lineWidth = 1.4;
  g.beginPath();
  pts.forEach((v, i) => { const x = (i / (pts.length - 1)) * W; i ? g.lineTo(x, yOf(v)) : g.moveTo(x, yOf(v)); });
  g.stroke();
  const px = (sim.t / tMax()) * W;
  g.strokeStyle = '#ff6b5a'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(px, 0); g.lineTo(px, H); g.stroke();
}

const fmt = (m) => {
  const h = Math.floor(m / 60), mm = Math.floor(m % 60), s = Math.floor((m % 1) * 60);
  return h ? `${h}:${String(mm).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${String(mm).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};
const pct = (v) => `${Math.max(0, Math.min(100, (v || 0) * 100)).toFixed(0)}%`;

let hudAccum = 0;
function updateHud(s, dt) {
  hudAccum += dt;
  if (hudAccum < 0.1) return;
  hudAccum = 0;

  const d = drug();
  els.clock.textContent = fmt(sim.t);
  const c = d.caption(s, view);
  els.phase.textContent = d.phase(s);
  els.phase.dataset.alarm = c?.alarm ? '1' : '0';

  renderVitals(d.vitals(s));

  els.notes.innerHTML = d.notes(s)
    .slice(0, 5)
    .map(([k, v]) => `<li><b>${k}</b>${v}</li>`)
    .join('');

  els.time.value = String(sim.t);
  updateCaption(s);
  drawCurve();
}

// ---------------------------------------------------------------------------
// controls
// ---------------------------------------------------------------------------
function buildTicks() {
  const d = drug();
  const ticks = d.ticksFor ? d.ticksFor(sim.scenario) : d.ticks;
  els.ticks.innerHTML = ticks.map(([at, label]) => `<span style="left:${at}%">${label}</span>`).join('');
}

function selectScenario(key, { reset = true } = {}) {
  const d = drug();
  sim.scenario = key;
  els.scenarioSeg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.scn === key));
  els.notesHead.textContent = `what you are seeing — ${d.scenarios[key].label}`;
  document.querySelector('#notes .blurb')?.remove();
  const p = document.createElement('p');
  p.className = 'blurb';
  p.textContent = d.scenarios[key].blurb;
  $('notes').insertBefore(p, els.notes);
  els.time.max = String(tMax());
  buildTicks();
  if (reset) { sim.t = Math.min(sim.t, tMax()); }
  view.mem = {};
  cached.key = null;
}

function selectDrug(id) {
  sim.drug = id;
  const d = drug();
  els.drugSeg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.drug === id));
  els.brandDrug.textContent = `/ ${d.label}`;

  els.scenarioSeg.innerHTML = Object.entries(d.scenarios)
    .map(([k, v]) => `<button data-scn="${k}">${v.label}</button>`).join('');
  els.scenarioSeg.querySelectorAll('button').forEach((b) => {
    b.onclick = () => selectScenario(b.dataset.scn);
  });

  // the antidote control only exists for drugs that have one
  els.toggleWrap.hidden = !d.toggle;
  if (d.toggle) { els.toggleLabel.textContent = d.toggle.label; els.toggleBox.checked = false; }
  sim.toggleAt = null;

  sim.t = 0;
  sim.playing = false;
  els.play.textContent = '▶ start';
  vitalKeys = '';
  // do not inherit the previous drug's posture: a body mid-nod should not carry over
  Object.assign(view, { lid: 0.04, lidBase: 0.04, droop: 0, fade: 0, sway: 1, roll: 0, lapse: null });
  selectScenario(d.defaultScenario);
}

els.play.onclick = () => {
  sim.playing = !sim.playing;
  if (sim.playing && sim.t >= tMax() - 0.01) sim.t = 0;
  els.play.textContent = sim.playing ? '❚❚ pause' : sim.t > 0 ? '▶ resume' : '▶ start';
};
els.time.oninput = () => {
  sim.t = parseFloat(els.time.value);
  view.mem = {};
};
document.querySelectorAll('.speeds button').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('.speeds button').forEach((x) => x.classList.remove('on'));
    b.classList.add('on');
    sim.speed = +b.dataset.s;
    els.speed.textContent = sim.speed === 1 ? '1× real time' : `${sim.speed}× fast-forward`;
  };
});
document.querySelectorAll('#ambientSeg button').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('#ambientSeg button').forEach((x) => x.classList.remove('on'));
    b.classList.add('on');
    sim.daylight = +b.dataset.amb;
  };
});
els.drugSeg.innerHTML = DRUG_ORDER
  .map((id) => `<button data-drug="${id}">${DRUGS[id].label}</button>`).join('');
els.drugSeg.querySelectorAll('button').forEach((b) => {
  b.onclick = () => selectDrug(b.dataset.drug);
});

els.toggleBox.onchange = (e) => { sim.toggleAt = e.target.checked ? sim.t : null; cached.key = null; };
$('infoBtn').onclick = () => { $('sheet').hidden = false; sim.playing = false; els.play.textContent = '▶ resume'; };
$('sheetClose').onclick = () => { $('sheet').hidden = true; };
addEventListener('keydown', (e) => {
  if (e.code === 'Space') { e.preventDefault(); els.play.click(); }
  if (e.key === 'ArrowRight') sim.t = Math.min(tMax(), sim.t + (e.shiftKey ? 10 : 1));
  if (e.key === 'ArrowLeft') sim.t = Math.max(0, sim.t - (e.shiftKey ? 10 : 1));
  if (e.key === 'Escape') $('sheet').hidden = true;
});
selectDrug('fentanyl');

// The sheet is one click away rather than forced open — people can look at the thing
// first and find out where the numbers came from when they want to.

// ---------------------------------------------------------------------------
// loop
// ---------------------------------------------------------------------------
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  renderer.info.reset();

  const span = tMax();
  if (sim.playing) {
    sim.t = Math.min(span, sim.t + (dt / 60) * sim.speed);
    if (sim.t >= span) { sim.playing = false; els.play.textContent = '▶ restart'; }
  }

  // ease the ambient change rather than snapping: the point of the toggle is the
  // comparison, and a cross-fade lets you watch the same pupil mean two different things
  sim.dayness = smooth(sim.dayness, sim.daylight, dt, 1.8);
  world.setDayness(sim.dayness);

  const s = drug().state(sim.t, {
    scenario: sim.scenario, toggleAt: sim.toggleAt, dayness: sim.dayness,
  });
  updateView(dt, s);
  applyOptics(s);
  uniforms.uTime.value = now / 1000;
  // the scene wants a breathing rate; drugs that do not model one pulse with the heart
  world.update(dt, sim.t, { resp: s.resp ?? s.hr ?? 14, sedation: s.sedation ?? 0 }, view);
  window.__dbg = {
    t: sim.t,
    light: +uniforms.uLight.value.toFixed(3),
    blur: +uniforms.uBlur.value.toFixed(2),
    glow: +uniforms.uGlow.value.toFixed(2),
    lid: +uniforms.uLid.value.toFixed(2),
    fade: +uniforms.uFade.value.toFixed(2),
    vig: +uniforms.uVignette.value.toFixed(2),
  };
  updateHud(s, dt);

  renderer.setRenderTarget(rt);
  renderer.render(world.scene, world.camera);
  renderer.setRenderTarget(null);
  renderer.render(eyeScene, eyeCam);

  window.__dayness = sim.dayness;
  window.__rinfo = {
    calls: renderer.info.render.calls,
    tris: renderer.info.render.triangles,
    progs: renderer.info.programs?.length,
    tex: renderer.info.memory.textures,
  };
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
