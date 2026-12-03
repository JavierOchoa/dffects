/**
 * drugs/cannabis.js — THC, smoked and oral.
 *
 * This module is built differently from the fentanyl one, and the difference is the point.
 *
 * Fentanyl's headline effects are *optical*: pupil area, accommodation, ptosis, hypoxia.
 * They have published numbers in millimetres and percent, so "render the measurement"
 * works directly. Cannabis is not like that. Its hallmark effects are cognitive — time
 * distortion, memory lapses, attentional narrowing, anxiety — and there is no honest way
 * to turn "impaired delayed verbal recall" into a pixel shader.
 *
 * So this module deliberately leaves the image nearly alone and puts the effects in the
 * instruments and the clock. Two specific findings force that restraint:
 *
 *   - Hepler & Frank (JAMA 1971; Hepler 1972/73): central visual acuity, refraction,
 *     peripheral visual fields, binocular fusion and colour vision are NOT significantly
 *     altered by smoked cannabis. Blurring the scene would be inventing an effect.
 *   - Kleine-Brueggeney et al. (2025): "THC does not cause mydriasis, but rather miosis."
 *     The popular image of the stoned dilated pupil is simply wrong; what THC does is
 *     dampen the pupillary light *reflex* (relative amplitude 23.5% -> 15.0% at 20 min),
 *     which shows up as light sensitivity and bloom around bright sources, not as dilation.
 *
 * What is left to render honestly: a slightly dimmer and glarier scene, a pounding pulse,
 * postural sway, and a clock that no longer agrees with you.
 *
 * CALIBRATION TARGETS
 *   smoked: plasma THC peaks 7-8 min from first puff        Perez-Reyes et al. 1982
 *   peak subjective high and peak HR come *after* plasma     Perez-Reyes 1982; Schwope 2012
 *     peak -- counter-clockwise hysteresis
 *   peak drug effect ~10-30 min; HR and THC back to          Spindle et al., JAMA Netw Open 2018
 *     baseline by 3-4 h; some subjective and cognitive
 *     effects persist to ~6 h
 *   heart rate +32 bpm, >100 bpm in 5/6 subjects             Kanakis et al., Circulation 1976
 *   time overestimation, internal clock runs fast,           Sewell et al. 2012
 *     NOT dose-related, absent in frequent users
 *   delayed verbal memory and postural balance impaired;     Bidwell et al., JAMA Psych 2020
 *     balance normalises within ~1 h
 *   occasional users impaired on tracking/divided            Ramaekers et al. 2009
 *     attention; heavy users essentially not
 *   driving-related skills recover ~5 h after inhaling,      McCartney et al. 2021
 *     longer for oral
 *   psychotomimetic response in 44.75% of IV THC             Ganesh et al. 2020
 *     infusions, dose-related, blunted by frequent use
 *
 * As with fentanyl there are no masses or doses anywhere: scenarios are qualitative.
 */

const LN2 = Math.LN2;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const hill = (x, ec50, n) => (x <= 0 ? 0 : x ** n / (x ** n + ec50 ** n));

// Disposition after absorption: rapid distribution into tissue, then a long low tail as
// THC comes back out of fat. Fractions and half-lives in minutes.
const PHASES = [
  { a: 0.55, t: 7 },
  { a: 0.32, t: 40 },
  { a: 0.13, t: 300 },
];

const KE0 = LN2 / 10; // effect-site lag; puts peak effect ~25 min after smoking

/** Bateman: first-order absorption into a multi-exponential disposition. */
function plasma(t, ka, lag) {
  const u = t - lag;
  if (u <= 0) return 0;
  let c = 0;
  for (const p of PHASES) {
    const k = LN2 / p.t;
    c += Math.abs(ka - k) < 1e-9
      ? p.a * k * u * Math.exp(-k * u)
      : (p.a * ka * (Math.exp(-k * u) - Math.exp(-ka * u))) / (ka - k);
  }
  return c;
}

export const SCENARIOS = {
  light: {
    label: 'a few puffs',
    route: 'smoked',
    scale: 0.38,
    tolerance: 0,
    anxiogenic: 0.22,
    blurb:
      'Enough to be unmistakably present and not much more. Heart rate climbs, the clock starts drifting, and it is mostly over within a couple of hours. Note how little the picture changes — that is the finding, not a shortcut.',
  },
  typical: {
    label: 'a typical session',
    route: 'smoked',
    scale: 0.74,
    tolerance: 0,
    anxiogenic: 0.38,
    blurb:
      'The common case. Peak at twenty-odd minutes, a clear hour, then a long taper. Time runs ahead of the clock, short-term memory starts dropping things, and balance is measurably worse for about an hour — while visual acuity and colour vision stay essentially intact.',
  },
  strong: {
    label: 'high-potency concentrate',
    route: 'smoked',
    scale: 1.05,
    tolerance: 0,
    anxiogenic: 0.85,
    blurb:
      'Where the unpleasant end of the distribution lives. In controlled IV studies about 45% of THC exposures produced clinically meaningful psychotomimetic symptoms, dose-related: anxiety, racing heart, disordered thinking, a sense that something is wrong. This is the experience people describe as a bad time rather than a good one.',
  },
  edible: {
    label: 'oral / edible',
    route: 'oral',
    scale: 0.95,
    tolerance: 0,
    anxiogenic: 0.78,
    blurb:
      'A completely different curve, and the reason overconsumption is an oral problem. Nothing happens for half an hour or more, so people take more; then it arrives slowly, peaks after a couple of hours, and lasts most of the day. First-pass metabolism also converts much of it to 11-OH-THC, which is more potent than THC itself.',
  },
  tolerant: {
    label: 'daily user (tolerant)',
    route: 'smoked',
    scale: 0.95,
    tolerance: 0.72,
    anxiogenic: 0.10,
    blurb:
      'Tolerance here is strikingly selective. Frequent users show no time distortion at all (Sewell 2012), essentially no impairment on tracking and divided attention (Ramaekers 2009), and a blunted psychotomimetic response (Ganesh 2020) — yet heart rate still rises and the eyes still redden. The physical signs persist long after the cognitive ones stop appearing.',
  },
};

// ---------------------------------------------------------------------------
// Effect-site curve, precomputed per scenario.
//
// The absorption shapes differ too much between smoked and oral for one tidy analytic
// convolution, so the effect compartment is integrated once onto a fine grid and then
// interpolated. state() stays a pure function of t, so scrubbing is still exact.
// ---------------------------------------------------------------------------
/**
 * Strict lookup. An earlier version fell back to a default scenario, which silently hid a
 * caller passing the wrong argument shape -- every scenario rendered the same physiology
 * and nothing complained. Fail loudly instead.
 */
function scenario(key) {
  const S = SCENARIOS[key];
  if (!S) throw new TypeError(`cannabis: unknown scenario ${JSON.stringify(key)}`);
  return S;
}

const STEP = 0.25; // minutes
const tables = new Map();

function tableFor(key) {
  if (tables.has(key)) return tables.get(key);
  const S = scenario(key);
  const oral = S.route === 'oral';
  const ka = oral ? LN2 / 55 : LN2 / 1.0;
  const lag = oral ? 18 : 0; // gastric emptying
  const tMax = oral ? 600 : 360;

  const n = Math.ceil(tMax / STEP) + 1;
  const ce = new Float64Array(n);
  let acc = 0;
  for (let i = 1; i < n; i++) {
    const t = i * STEP;
    acc += KE0 * (plasma(t, ka, lag) - acc) * STEP;
    ce[i] = acc;
  }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, ce[i]);
  for (let i = 0; i < n; i++) ce[i] /= peak || 1; // normalise this scenario's own peak to 1

  const tbl = { ce, tMax, n };
  tables.set(key, tbl);
  return tbl;
}

function ceAt(key, t) {
  const { ce, n } = tableFor(key);
  if (t <= 0) return 0;
  const x = t / STEP;
  const i = Math.floor(x);
  if (i >= n - 1) return ce[n - 1];
  return lerp(ce[i], ce[i + 1], x - i);
}

// ---------------------------------------------------------------------------

/**
 * @param {number} t minutes since administration
 * @param {string} scn scenario key
 * @param {number} dayness 0 night, 1 daylight
 */
export function state(t, scn = 'typical', dayness = 0) {
  const S = scenario(scn);
  const raw = ceAt(scn, t) * S.scale;

  // Tolerance is selective, so it is applied per-endpoint rather than globally. The
  // cognitive and psychotomimetic endpoints are heavily blunted; heart rate and the eye
  // signs much less so. This asymmetry is the most interesting thing in the module.
  const cog = raw * (1 - S.tolerance);
  const auto = raw * (1 - S.tolerance * 0.45);

  const high = clamp(hill(cog, 0.42, 1.7) * 1.02);
  const intensity = clamp(hill(raw, 0.42, 1.7) * 1.02); // felt dose, before tolerance

  // --- cardiovascular: the most robust physical sign -------------------------
  const hrPeak = lerp(14, 42, S.scale) * (1 - S.tolerance * 0.55);
  const hr = 68 + hrPeak * hill(auto, 0.38, 1.6);

  // --- the eye ---------------------------------------------------------------
  // Miosis, and a mild one: roughly 0.7 mm at full effect against fentanyl's 2.3 mm.
  const pupil0 = lerp(4.2, 2.9, dayness);
  const pupilMin = lerp(3.45, 2.52, dayness);
  const pupil = lerp(pupil0, pupilMin, hill(auto, 0.4, 1.4));
  const lightFraction = (pupil / pupil0) ** 2;

  // Dampened pupillary light reflex: relative amplitude 23.5% -> 15.0% (Kleine-Brueggeney).
  // This, not dilation, is why bright things feel harsher.
  const reflex = lerp(23.5, 15.0, hill(auto, 0.4, 1.5));
  const redEye = clamp(hill(auto, 0.3, 1.5) * 1.05);
  const dryEye = clamp(hill(auto, 0.35, 1.5));

  // --- time ------------------------------------------------------------------
  // Overestimation: the internal clock runs fast, so a given interval feels longer.
  // Sewell found this is NOT dose-related above threshold, and is absent in frequent
  // users -- so it saturates early and tolerance nearly abolishes it.
  const timeRatio = 1 + 0.28 * hill(cog, 0.35, 2.4) * (1 - S.tolerance * 0.95);

  // --- cognition -------------------------------------------------------------
  const memory = clamp(hill(cog, 0.42, 1.7));
  const attention = clamp(hill(cog, 0.52, 1.9));

  // Postural sway peaks early and normalises within about an hour, well before the rest.
  const sway = clamp(hill(cog, 0.48, 1.8) * (t < 45 ? 1 : Math.exp(-(t - 45) / 28)));

  // --- the unpleasant end ----------------------------------------------------
  // Anxiety lags the high slightly and outlasts it: the high recedes and leaves the
  // racing heart and the dread behind, which is what makes a bad one feel so long.
  const lagged = ceAt(scn, Math.max(0, t - 6)) * S.scale;
  const anxDrive = lagged * S.anxiogenic * (1 - S.tolerance * 0.9);
  const anxiety = clamp(hill(anxDrive, 0.42, 2.2));
  const dissociation = clamp(hill(anxDrive, 0.62, 2.4));

  return {
    t,
    scenario: scn,
    route: S.route,
    ce: raw,
    high,
    intensity,
    hr,
    pupil,
    pupil0,
    pupilMin,
    lightFraction,
    reflex,
    redEye,
    dryEye,
    timeRatio,
    feltMinutes: t * timeRatio,
    memory,
    attention,
    sway,
    anxiety,
    dissociation,
    dayness,
    tolerance: S.tolerance,
  };
}

const sc = (k) => SCENARIOS[k] ?? SCENARIOS.typical; // UI-only, pre-selection safe

export function phaseName(s) {
  if (s.t <= 0.01) return '— baseline, before use —';
  if (s.route === 'oral' && s.t < 20 && s.high < 0.08) return 'oral: nothing yet — this is where people take more';
  if (s.anxiety > 0.62) return 'the unpleasant end — anxiety, racing heart';
  if (s.high > 0.55 && s.t < 45) return 'peak effect (~20–30 min after smoking)';
  if (s.high > 0.5) return 'plateau';
  if (s.high > 0.18) return 'coming down — cognition lags the feeling';
  if (s.intensity > 0.05) return 'residual — measurable, mostly over';
  return 'after effect';
}

export function notes(s) {
  const n = [];
  if (s.t <= 0.01) {
    n.push(['baseline', 'Resting heart rate, normal pupil. Press start for real time, or drag the slider.']);
    return n;
  }
  if (s.route === 'oral' && s.high < 0.1 && s.t < 45) {
    n.push(['the oral trap', 'Nothing is happening yet, and it will not for a while. This gap is why overconsumption is overwhelmingly an edible problem: the feedback that tells you to stop arrives after the decision to take more.']);
  }
  if (s.hr > 82) {
    n.push(['tachycardia', `Heart rate ${Math.round(s.hr)} bpm, up from 68. The most reliable physical sign there is, and the one tolerance spares the longest. You can feel this one from the inside.`]);
  }
  if (s.timeRatio > 1.06) {
    n.push(['time dilation', `The internal clock is running fast: ${Math.round(s.t)} real minutes feel like about ${Math.round(s.feltMinutes)}. Watch the wall clock — it will keep reading lower than it should. This is the exact inverse of the opioid nod, where time vanishes instead of stretching.`]);
  }
  if (s.pupil < s.pupil0 - 0.12) {
    n.push(['miosis, not mydriasis', `Pupil ${s.pupil.toFixed(1)} mm, down from ${s.pupil0.toFixed(1)}. Everyone expects cannabis to blow the pupils wide; the controlled data says the opposite, and the change is small either way. The red eye is the visible sign, and that is conjunctival blood vessels, not the pupil.`]);
  }
  if (s.reflex < 21) {
    n.push(['light reflex', `Pupillary light reflex dampened to ${s.reflex.toFixed(1)}% relative amplitude, from 23.5%. The pupil is slower to defend against bright sources, so lamps and headlights bloom and linger. This is the one genuinely optical change on screen.`]);
  }
  if (s.memory > 0.3) {
    n.push(['memory', 'Delayed verbal recall is measurably impaired. There is no honest way to draw this, so the screen will not try — but the captions will tell you when a thread has been dropped.']);
  }
  if (s.sway > 0.3) {
    n.push(['balance', 'Postural sway is up, worse with the eyes closed, where proprioception has to carry it alone. It settles back within about an hour — sooner than the rest.']);
  }
  if (s.anxiety > 0.35) {
    n.push(['anxiety', 'The racing heart arrives first and the interpretation follows it. In controlled studies roughly 45% of THC exposures produced clinically meaningful psychotomimetic symptoms, and the rate rises with dose. Nothing here is dangerous to the body — it just does not feel that way from inside.']);
  }
  if (s.tolerance > 0.5 && s.hr > 78) {
    n.push(['selective tolerance', 'Note what has and has not gone. No time distortion, little cognitive impairment — but the heart rate still climbs and the eyes still redden. Tolerance is not uniform across effects.']);
  }
  if (!n.length) n.push(['residual', 'Largely over. Driving-related skills take roughly five hours to recover after inhaling, and longer after an edible.']);
  return n;
}

export default {
  id: 'cannabis',
  label: 'cannabis',
  sublabel: 'THC',

  tMax: (scn) => (sc(scn).route === 'oral' ? 600 : 360),
  curveMax: 1.1,
  ticksFor: (scn) => (sc(scn).route === 'oral'
    ? [[0, '0'], [10, '1h'], [30, '3h'], [50, '5h'], [70, '7h'], [100, '10h']]
    : [[0, '0'], [8.3, '30m'], [16.7, '1h'], [33.3, '2h'], [66.7, '4h'], [100, '6h']]),

  scenarios: SCENARIOS,
  defaultScenario: 'typical',
  toggle: null, // there is no antidote, and implying one would be a lie

  state: (t, { scenario: scn, dayness }) => state(t, scn, dayness),
  curve: (scn, tMax, n) => {
    const out = [];
    for (let i = 0; i <= n; i++) out.push(ceAt(scn, (i / n) * tMax) * sc(scn).scale);
    return out;
  },
  phase: phaseName,
  notes,

  vitals: (s) => [
    {
      key: 'hr',
      label: 'heart rate',
      value: Math.round(s.hr),
      unit: 'bpm',
      fill: (s.hr - 68) / 45,
      alarm: s.hr > 100,
      note: s.hr > 100 ? 'tachycardia — uncomfortable, not dangerous in a healthy heart'
        : s.hr > 84 ? 'elevated' : 'near resting',
    },
    {
      key: 'time',
      label: 'subjective time',
      value: `×${s.timeRatio.toFixed(2)}`,
      wide: true,
      fill: (s.timeRatio - 1) / 0.5,
      note: s.timeRatio > 1.05
        ? `${Math.round(s.t)} min feels like ${Math.round(s.feltMinutes)}`
        : 'clock and felt time agree',
    },
    {
      key: 'pupil',
      label: 'pupil diameter',
      value: s.pupil.toFixed(1),
      unit: 'mm',
      fill: (s.pupil0 - s.pupil) / Math.max(0.1, s.pupil0 - s.pupilMin),
      note: `light reflex ${s.reflex.toFixed(1)}% · red eye ${Math.round(s.redEye * 100)}%`,
    },
    {
      key: 'cog',
      label: 'memory / attention',
      value: s.memory > 0.62 ? 'dropping threads'
        : s.memory > 0.35 ? 'slipping'
          : s.memory > 0.14 ? 'slightly off' : 'intact',
      wide: true,
      fill: Math.max(s.memory, s.attention),
      note: s.tolerance > 0.5 ? 'largely spared by tolerance' : 'delayed recall, divided attention',
    },
    {
      key: 'anx',
      label: 'anxiety',
      value: s.anxiety > 0.62 ? 'high' : s.anxiety > 0.3 ? 'rising' : s.anxiety > 0.1 ? 'mild' : 'none',
      wide: true,
      fill: s.anxiety,
      alarm: s.anxiety > 0.6,
      note: s.anxiety > 0.3 ? 'the part people do not expect' : '—',
    },
  ],

  /**
   * Memory lapses are caption-only, and deliberately so: nothing on screen changes,
   * because nothing about vision changes. Losing the thread is invisible from inside,
   * which is exactly what makes it hard to notice in yourself.
   */
  caption: (s, view) => {
    if (s.anxiety > 0.72) {
      return {
        title: 'this is not pleasant',
        sub: `Heart at ${Math.round(s.hr)}. Nothing here will hurt you — cannabis does not depress breathing, which is why its overdose shape is nothing like the opioid one — but it does not feel that way from inside, and it will take a while to pass.`,
        alarm: true,
      };
    }
    if (view.lapse) {
      return { title: view.lapse, sub: 'Nothing on screen changed. That is the point — the lapse is invisible from inside.' };
    }
    return null;
  },

  optics: (s, { dayness }) => ({
    uLight: s.lightFraction,
    uAdapt: 0.62 - 0.4 * dayness,

    // Essentially none. Acuity, refraction, fields, fusion and colour vision are all
    // preserved (Hepler): adding blur here would be inventing an effect to look impressive.
    uBlur: 0.35 * s.high,
    uDouble: 0,

    // The real optical change: a dampened light reflex means bright sources are defended
    // against more slowly, so they bloom.
    uGlow: 0.015 + 0.5 * hill(s.intensity, 0.4, 1.5) + 0.25 * s.anxiety,

    uWarm: clamp(0.34 * s.high * (1 - s.anxiety * 0.85)),
    uRedLoss: 0, // colour vision is not altered
    uDesat: 0.12 * s.anxiety,

    // Attentional narrowing under anxiety, not a retinal effect — kept modest.
    uVignette: 0.14 + 0.3 * s.anxiety,

    uGrain: 0.05 * (1 - dayness),

    // The pounding pulse, at the actual modelled rate. The most honest sensation here.
    uPulse: clamp(0.22 * hill(s.hr - 68, 16, 1.4) + 0.5 * s.anxiety),
    uPulseHz: s.hr / 60,
  }),

  behaviour: (s, { simT, mem }) => {
    if (mem.nextLapse === undefined) { mem.nextLapse = 6; mem.lapseUntil = -1; mem.text = ''; }
    const LAPSES = [
      'wait — what was I looking at?',
      'lost the thread',
      '…what was I about to do?',
      'how long have I been sitting here?',
    ];
    if (simT > mem.nextLapse) {
      mem.nextLapse = simT + 2.5 + Math.random() * 6;
      if (Math.random() < s.memory * 0.5) {
        mem.text = LAPSES[(Math.random() * LAPSES.length) | 0];
        mem.lapseUntil = simT + 0.5 + Math.random() * 1.2;
      }
    }
    const lapsing = simT < mem.lapseUntil;

    return {
      // No ptosis and no loss of consciousness: this drug does not do that.
      lid: 0.04 + 0.16 * s.high,
      droop: 0.06 * s.high,
      fade: 0,
      // Postural instability, plus the restlessness of a racing heart.
      sway: 1 + s.sway * 5.5 + s.anxiety * 3,
      roll: s.sway * 0.02,
      // Reduced tear secretion -> dry eye -> blinking more often, not less.
      blinkDur: 0.14,
      blinkEvery: 3.6 - 1.7 * s.dryEye,
      lapse: lapsing ? mem.text : null,
    };
  },
};
