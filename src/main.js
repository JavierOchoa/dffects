import * as THREE from 'three';
import { createWorld } from './scene.js';
import { eyeFragment, eyeUniforms, eyeVertex } from './shaders.js';
import { SCENARIOS, curve, notes, phaseName, sedationLabel, state } from './pharmaco.js';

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
  tMax: 240,
  speed: 1, // × real time
  playing: false,
  scenario: 'clinical',
  naloxoneAt: null,
  daylight: 0, // target
  dayness: 0, // eased, drives both the scene and the pupil baseline
};

// nodding / blink state machine. Episodes are scheduled in SIMULATED time (so they thin out
// correctly as the drug wears off) but animated in WALL time (so fast-forward stays legible).
const eye = {
  lid: 0.04, lidBase: 0.04, droop: 0, fade: 0, sway: 1, roll: 0,
  blinkAt: -9, blinkDur: 0.16, nextBlink: 2,
  nodUntil: -1, nodDepth: 0, nextNodCheck: 0,
};

const smooth = (cur, target, dt, rate) => cur + (target - cur) * (1 - Math.exp(-rate * dt));

function updateEye(dt, s) {
  const wall = performance.now() / 1000;

  // spontaneous blinks: a normal blink is ~0.15 s; opioid sedation lengthens the closed
  // phase and spaces blinks out. Animated analytically so it never leaves the lid half-shut.
  if (wall > eye.nextBlink) {
    eye.blinkAt = wall;
    eye.blinkDur = 0.15 + 0.75 * s.sedation;
    eye.nextBlink = wall + 2.5 + Math.random() * 4 + 5 * s.sedation;
  }
  const bp = (wall - eye.blinkAt) / eye.blinkDur;
  const blinking = bp >= 0 && bp <= 1 ? Math.sin(bp * Math.PI) ** 0.6 : 0;

  // "nodding": micro-sleeps with loss of head control, the signature of the opioid plateau
  if (sim.t > eye.nextNodCheck) {
    eye.nextNodCheck = sim.t + 0.5;
    const p = Math.max(0, s.sedation - 0.42) * 0.9; // per half-simulated-minute
    if (Math.random() < p) {
      eye.nodDepth = Math.min(1, 0.45 + s.sedation * 0.7);
      eye.nodUntil = sim.t + 0.25 + Math.random() * (1 + 14 * s.sedation); // sim minutes
    }
  }
  const nodding = sim.t < eye.nodUntil ? eye.nodDepth : 0;

  // unresponsive / arrested: lids closed, consciousness gone
  const out = Math.max(s.apnoea > 0.25 || s.dead ? 1 : 0, s.sedation > 0.93 ? 1 : 0);

  const droopTarget = Math.max(nodding * 0.9, out, Math.max(0, s.sedation - 0.3) * 0.5);
  const fadeTarget = Math.max(out * 0.98, nodding * 0.85, s.sedation > 0.8 ? 0.2 : 0);

  // the droop component is smoothed; the blink is not, so it stays crisp
  const droopLid = Math.min(1, Math.max(out, nodding, 0.04 + s.sedation * 0.42));
  eye.lidBase = smooth(eye.lidBase, droopLid, dt, 3.2);
  eye.lid = Math.max(blinking, eye.lidBase);
  eye.droop = smooth(eye.droop, droopTarget, dt, 1.4);
  eye.fade = smooth(eye.fade, fadeTarget, dt, nodding || out ? 1.8 : 1.0);
  eye.sway = smooth(eye.sway, 1 + s.sedation * 7 + s.rush * 4, dt, 0.8);
  eye.roll = smooth(eye.roll, (nodding ? 0.09 : 0) + s.sedation * 0.03, dt, 1.0);
}

function applyOptics(s) {
  // retinal illuminance: pupil AREA, the single largest visual change
  uniforms.uLight.value = s.lightFraction * (1 - 0.25 * s.hypoxia);
  // ...but how much of that loss is *felt* depends on how much adaptive headroom the
  // ambient light leaves. Daylight absorbs most of it; night has none to give.
  uniforms.uAdapt.value = 0.62 - 0.4 * sim.dayness;

  // accommodation + convergence failure (labelled "blurred vision" for every fentanyl product)
  uniforms.uBlur.value = 5.5 * Math.min(1, s.ce * 0.5 + s.sedation * 0.75) + 2.5 * s.hypoxiaVis;
  uniforms.uDouble.value = Math.max(0, s.sedation - 0.3) * 1.1;

  // veiling glare: small pupil + tear film + half-closed lid smears every light source
  uniforms.uGlow.value = 0.015 + 0.4 * Math.min(1, s.sedation + s.ce * 0.35);

  // colour: subjective warmth, then hypoxic loss (red-green first)
  uniforms.uWarm.value = Math.min(0.75, s.euphoria * 0.5 + s.rush * 0.45);
  uniforms.uRedLoss.value = Math.max(s.hypoxiaVis, 0.5 * s.hypoxia);
  uniforms.uDesat.value = 0.1 * s.sedation + 0.5 * s.hypoxiaVis + 0.3 * s.withdrawal;

  // field: peripheral (rod-rich) sensitivity falls faster than central under hypoxia
  uniforms.uVignette.value = 0.14 + 0.74 * s.hypoxiaVis + 0.2 * s.sedation;

  // quantal noise is a scotopic phenomenon: a daylit retina is not photon-starved
  uniforms.uGrain.value = (0.3 * (1 - s.lightFraction) + 0.6 * s.hypoxiaVis) * (1 - 0.8 * sim.dayness);
  uniforms.uPulse.value = s.hypoxia;
  uniforms.uLid.value = eye.lid;
  uniforms.uFade.value = eye.fade;
}

// ---------------------------------------------------------------------------
// instruments
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const els = {
  phase: $('phase'), clock: $('vClock'), speed: $('vSpeed'),
  pupil: $('vPupil'), bPupil: $('bPupil'),
  resp: $('vResp'), bResp: $('bResp'), respNote: $('vRespNote'),
  spo2: $('vSpo2'), bSpo2: $('bSpo2'), spo2Note: $('vSpo2Note'),
  sed: $('vSed'), bSed: $('bSed'), sedNote: $('vSedNote'),
  notes: $('noteList'), time: $('time'), play: $('playBtn'), curve: $('curve'),
  cap: $('caption'), capTitle: $('capTitle'), capSub: $('capSub'),
};

/** The screen goes black when the observer does. Say why, or it reads as a bug. */
function updateCaption(s) {
  let title = null, sub = '', alarm = '0';
  if (s.dead) {
    title = 'no spontaneous circulation';
    sub = 'The drug level is still falling exactly as the curve predicts. That is the whole point: the pharmacology recovers, the person does not. Scrub back and give naloxone in the first minutes.';
    alarm = '1';
  } else if (s.apnoea > 0.25) {
    title = 'unconscious · not breathing';
    sub = `${s.anoxic.toFixed(1)} minutes without oxygen. No struggle, no sound, no warning — this is what an overdose actually looks like from inside and outside.`;
    alarm = '1';
  } else if (eye.fade > 0.62) {
    title = 'nodded out';
    sub = 'Still breathing. Time keeps passing unobserved — look at the wall clock when the lids come back up.';
  }
  els.cap.hidden = title === null;
  els.cap.dataset.alarm = alarm;
  if (title) { els.capTitle.textContent = title; els.capSub.textContent = sub; }
}

let cached = { scn: null, nal: null, pts: null };
function drawCurve() {
  const g = els.curve.getContext('2d');
  const W = els.curve.width, H = els.curve.height;
  if (cached.scn !== sim.scenario || cached.nal !== sim.naloxoneAt) {
    cached = { scn: sim.scenario, nal: sim.naloxoneAt, pts: curve(sim.scenario, sim.tMax, 240, sim.naloxoneAt) };
  }
  const pts = cached.pts;
  g.clearRect(0, 0, W, H);
  const yOf = (v) => H - 4 - Math.min(1, v / 1.6) * (H - 12);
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
  const px = (sim.t / sim.tMax) * W;
  g.strokeStyle = '#ff6b5a'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(px, 0); g.lineTo(px, H); g.stroke();
}

const fmt = (m) => {
  const h = Math.floor(m / 60), mm = Math.floor(m % 60), s = Math.floor((m % 1) * 60);
  return h ? `${h}:${String(mm).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${String(mm).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};
const pct = (v) => `${Math.max(0, Math.min(100, v * 100)).toFixed(0)}%`;

let hudAccum = 0;
function updateHud(s, dt) {
  hudAccum += dt;
  if (hudAccum < 0.1) return;
  hudAccum = 0;

  els.clock.textContent = fmt(sim.t);
  els.phase.textContent = phaseName(s);
  els.phase.dataset.alarm = s.apnoea > 0.25 || s.dead ? '1' : '0';

  els.pupil.textContent = s.pupil.toFixed(1);
  // fraction of the constriction available in *this* lighting, so the bar still reads
  // 0-100 % when daylight has already shrunk the baseline
  els.bPupil.style.width = pct((s.pupil0 - s.pupil) / Math.max(0.1, s.pupil0 - s.pupilMin));
  els.pupil.parentElement.nextElementSibling.nextElementSibling.textContent =
    `admitting ${Math.round(s.lightFraction * 100)}% of baseline light`;

  els.resp.textContent = s.resp.toFixed(1);
  els.bResp.style.width = pct(1 - s.resp / 16);
  els.respNote.textContent = s.apnoea > 0.25 ? 'APNOEA — breaths have stopped'
    : s.resp < 8 ? 'dangerously slow, shallow' : s.resp < 11 ? 'slow' : 'regular';
  els.bResp.dataset.alarm = s.resp < 8 ? '1' : '0';

  els.spo2.textContent = Math.round(s.spo2);
  els.bSpo2.style.width = pct((99 - s.spo2) / 40);
  els.spo2Note.textContent = s.spo2 > 94 ? 'normal' : s.spo2 > 89 ? 'mild hypoxaemia'
    : s.spo2 > 80 ? 'hypoxaemia — colour vision failing' : 'severe hypoxia — grey-out, cyanosis';
  els.bSpo2.dataset.alarm = s.spo2 < 90 ? '1' : '0';

  els.sed.textContent = sedationLabel(s);
  els.bSed.style.width = pct(s.sedation);
  els.sedNote.textContent = eye.fade > 0.5 && s.apnoea < 0.25 ? 'nodded out — time is passing unobserved' : 'MOAA/S-like scale';

  els.notes.innerHTML = notes(s)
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
els.play.onclick = () => {
  sim.playing = !sim.playing;
  if (sim.playing && sim.t >= sim.tMax - 0.01) sim.t = 0;
  els.play.textContent = sim.playing ? '❚❚ pause' : sim.t > 0 ? '▶ resume' : '▶ start';
};
els.time.oninput = () => {
  sim.t = parseFloat(els.time.value);
  eye.nodUntil = -1;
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
document.querySelectorAll('#scenarioSeg button').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('#scenarioSeg button').forEach((x) => x.classList.remove('on'));
    b.classList.add('on');
    sim.scenario = b.dataset.scn;
    document.querySelector('#notes h4').textContent = `what you are seeing — ${SCENARIOS[sim.scenario].label}`;
    document.querySelector('#notes .blurb')?.remove();
    const p = document.createElement('p');
    p.className = 'blurb';
    p.textContent = SCENARIOS[sim.scenario].blurb;
    $('notes').insertBefore(p, els.notes);
  };
});
$('naloxone').onchange = (e) => { sim.naloxoneAt = e.target.checked ? sim.t : null; };
$('infoBtn').onclick = () => { $('sheet').hidden = false; sim.playing = false; els.play.textContent = '▶ resume'; };
$('sheetClose').onclick = () => { $('sheet').hidden = true; };
addEventListener('keydown', (e) => {
  if (e.code === 'Space') { e.preventDefault(); els.play.click(); }
  if (e.key === 'ArrowRight') sim.t = Math.min(sim.tMax, sim.t + (e.shiftKey ? 10 : 1));
  if (e.key === 'ArrowLeft') sim.t = Math.max(0, sim.t - (e.shiftKey ? 10 : 1));
  if (e.key === 'Escape') $('sheet').hidden = true;
});
document.querySelector('#scenarioSeg button.on').click();

// The framing comes before the simulation: on a first visit, open the sources sheet so
// nobody meets this as entertainment.
if (!localStorage.getItem('dffects.seen')) {
  $('sheet').hidden = false;
  localStorage.setItem('dffects.seen', '1');
}

// ---------------------------------------------------------------------------
// loop
// ---------------------------------------------------------------------------
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  renderer.info.reset();

  if (sim.playing) {
    sim.t = Math.min(sim.tMax, sim.t + (dt / 60) * sim.speed);
    if (sim.t >= sim.tMax) { sim.playing = false; els.play.textContent = '▶ restart'; }
  }

  // ease the ambient change rather than snapping: the point of the toggle is the
  // comparison, and a cross-fade lets you watch the same pupil mean two different things
  sim.dayness = smooth(sim.dayness, sim.daylight, dt, 1.8);
  world.setDayness(sim.dayness);

  const s = state(sim.t, sim.scenario, sim.naloxoneAt, sim.dayness);
  updateEye(dt, s);
  applyOptics(s);
  uniforms.uTime.value = now / 1000;
  world.update(dt, sim.t, s, eye);
  if (window.__raw) { uniforms.uBlur.value = 0; uniforms.uGlow.value = 0; uniforms.uLight.value = 1; uniforms.uLid.value = 0; uniforms.uFade.value = 0; uniforms.uVignette.value = 0; uniforms.uGrain.value = 0; uniforms.uWarm.value = 0; uniforms.uDesat.value = 0; uniforms.uDouble.value = 0; }
  window.__dbg = { t: sim.t, light: +uniforms.uLight.value.toFixed(3), blur: +uniforms.uBlur.value.toFixed(2), glow: +uniforms.uGlow.value.toFixed(2), lid: +uniforms.uLid.value.toFixed(2), fade: +uniforms.uFade.value.toFixed(2), vig: +uniforms.uVignette.value.toFixed(2) };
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
