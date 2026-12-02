/**
 * pharmaco.js — the time course of fentanyl effect, and the measurable signs derived from it.
 *
 * STRUCTURE
 *  1. plasma: three-exponential disposition after an IV bolus — a ~1 min distribution phase,
 *     a ~15 min redistribution phase, and a 3–4 h terminal phase.
 *  2. two effect compartments, because the published landmarks require two different lags:
 *       ke0_cns   t½ ≈ 3 min  -> analgesia/sedation/respiration peak at ~4–5 min
 *       ke0_pupil t½ ≈ 11 min -> maximal miosis at ~8 min, response outlasting one hour
 *     (Pupil hysteresis relative to analgesia is a measured property, not a fudge.)
 *  3. Emax/Hill models mapping effect-site concentration to pupil diameter, respiratory rate,
 *     SpO2 and sedation.
 *  4. an irreversible branch: accumulated anoxia. An untreated respiratory arrest does not
 *     resolve when the drug redistributes — the person is already dead. Modelling recovery
 *     would be the single most dangerous inaccuracy this tool could contain.
 *
 * CALIBRATION TARGETS (see the "science & sources" sheet for citations)
 *   onset of effect        1–2 min after IV administration
 *   peak effect            ~5 min
 *   maximal miosis         ~8 min, response > 1 h              Asbury, Anaesthesia 1986
 *   pupil 4.2 -> 2.6 mm    at 20 min, opioid-naive             van Lemmen et al., Anesthesiology
 *   pupil 3.5 -> 2.2 mm    at 30 min, daily opioid users       van Lemmen et al.
 *   >=35% pupil reduction                                      Asbury 1986
 *   subjective high        1–2 h                               Ciccarone/Ondocsin/Mars 2017
 *   terminal half-life     3–4 h; withdrawal from ~6 h
 *
 * Everything is normalised. Ce = 1.0 means "the exposure modelled as a high, non-medical
 * dose". There are no masses or doses anywhere in this project, by design.
 */

const LN2 = Math.LN2;

// Fractional amplitudes / half-lives (min) of plasma concentration after a unit bolus.
// Fentanyl's fall from peak is dominated by distribution, hence the large first coefficient.
const PHASES = [
  { a: 0.60, t: 1.3 },
  { a: 0.29, t: 24 },
  { a: 0.11, t: 235 },
];

const KE0_CNS = LN2 / 3.0; // /min
const KE0_PUPIL = LN2 / 4.5;

/** Effect-site concentration for a unit bolus, analytic convolution per phase. */
function ceRaw(t, ke0) {
  if (t <= 0) return 0;
  let ce = 0;
  for (const p of PHASES) {
    const k = LN2 / p.t;
    ce += Math.abs(k - ke0) < 1e-9
      ? p.a * ke0 * t * Math.exp(-k * t)
      : (p.a * ke0 * (Math.exp(-k * t) - Math.exp(-ke0 * t))) / (ke0 - k);
  }
  return ce;
}

// normalise each compartment to its own peak so scenario scales are interpretable
function peakOf(ke0) {
  let m = 0;
  for (let t = 0; t <= 90; t += 0.01) m = Math.max(m, ceRaw(t, ke0));
  return m;
}
const PEAK_CNS = peakOf(KE0_CNS);
const PEAK_PUPIL = peakOf(KE0_PUPIL);

export const SCENARIOS = {
  clinical: {
    label: 'clinical analgesic dose',
    scale: 0.5,
    tolerance: 0,
    blurb:
      'A titrated analgesic dose given under monitoring — fentanyl as it is actually used in medicine. Pupils constrict to pinpoint, the world dims and softens, breathing slows but stays adequate. This is the therapeutic window, and it is narrow.',
  },
  recreational: {
    label: 'high, non-medical dose',
    scale: 1.0,
    tolerance: 0,
    blurb:
      'The exposure people describe as "the rush": no gradual climb, straight into warmth, heaviness and nodding, with a high of roughly 1–2 hours. Breathing is dangerously slow throughout. In a person without tolerance, this is already an overdose in all but luck.',
  },
  overdose: {
    label: 'overdose trajectory',
    scale: 1.7,
    tolerance: 0,
    blurb:
      'Respiratory arrest. Consciousness ends before the person can register that anything is wrong — overdose is silent, with no struggle and no warning. Past roughly four minutes of anoxia the damage stops being reversible. Switch on naloxone early and watch the difference.',
  },
  tolerant: {
    label: 'daily user (tolerant)',
    scale: 1.65,
    tolerance: 0.5,
    blurb:
      'Sustained µ-opioid exposure shifts the curve for euphoria, sedation and respiratory depression — the same exposure that would arrest a naive person leaves this one upright. Tolerance to miosis is far less complete, which is why pinpoint pupils remain a reliable sign, and baseline pupil size is already small.',
  },
};

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const hill = (x, ec50, n) => (x <= 0 ? 0 : x ** n / (x ** n + ec50 ** n));

/** Naloxone: competitive displacement; onset minutes, t½ ~35 min — shorter than fentanyl. */
function naloxoneBlock(t, tGiven) {
  if (tGiven == null || t < tGiven) return 0;
  const dt = t - tGiven;
  return 0.93 * (1 - Math.exp(-dt / 1.3)) * Math.exp((-LN2 * dt) / 35);
}

/** Instantaneous physiology, with no history. `dayness` is 0 at night, 1 in daylight. */
function core(t, scn, naloxoneAt, dayness = 0) {
  const S = SCENARIOS[scn] ?? SCENARIOS.recreational;
  const block = naloxoneBlock(t, naloxoneAt);
  const avail = 1 - block;

  const ce = (ceRaw(t, KE0_CNS) / PEAK_CNS) * S.scale * avail;
  const cePup = (ceRaw(t, KE0_PUPIL) / PEAK_PUPIL) * S.scale * avail;

  // tolerance right-shifts CNS endpoints strongly, miosis only slightly
  const cns = ce * (1 - S.tolerance);
  const mio = cePup * (1 - S.tolerance * 0.22);

  // Ambient light sets where the pupil starts, and that decides how much the drug can
  // take. A dark-adapted pupil has 4-7 mm to lose; a daylight pupil is already near its
  // floor at 2-3 mm. Same miosis, very different cost. (It is also why clinical
  // pupillometry is specified under controlled illumination.)
  const pupil0 = lerp(S.tolerance > 0 ? 3.5 : 4.2, S.tolerance > 0 ? 2.5 : 2.9, dayness);
  const pupilMin = lerp(S.tolerance > 0 ? 1.8 : 1.9, S.tolerance > 0 ? 1.45 : 1.55, dayness);
  const pupil = lerp(pupil0, pupilMin, hill(mio, 0.36, 1.35));

  // retinal illuminance scales with pupil AREA, measured against this ambient's baseline
  const lightFraction = (pupil / pupil0) ** 2;

  const respDrive = hill(cns, 0.62, 1.9);
  let resp = lerp(14, 5.5, respDrive);
  let apnoea = 0;
  if (cns > 1.08) {
    apnoea = clamp((cns - 1.08) / 0.32);
    resp *= 1 - apnoea * 0.95;
  }

  const spo2 = clamp(98 - 8 * respDrive - 36 * apnoea, 35, 99);
  const sedation = clamp(hill(cns, 0.5, 2.1) * 1.03);

  return {
    t, ce, cePup, pupil, pupil0, pupilMin, lightFraction, resp, apnoea, spo2, sedation,
    dayness,
    naloxone: block,
    hypoxia: clamp((95 - spo2) / 22),
    // the threshold where vision itself starts to fail, not merely where a monitor alarms
    hypoxiaVis: clamp((88 - spo2) / 17),
    euphoria: clamp(hill(ce * (1 - S.tolerance * 0.75), 0.33, 2.2) * (1 - sedation * 0.3)),
    rush: t > 0 ? clamp(Math.exp(-(((t - 1.2) / 1.1) ** 2)) * clamp(ce / 0.45)) : 0,
    withdrawal: clamp((t - 330) / 150) * (scn === 'tolerant' ? 1 : 0.5),
  };
}

/**
 * Accumulated anoxia, integrated from t=0. Severe hypoxaemia (SpO2 < ~70%) is counted
 * because that is where cerebral oxygen delivery fails. Thresholds are the resuscitation
 * consensus ones: injury from ~4 min, death typically beyond ~6–8 min.
 */
function anoxicMinutes(t, scn, naloxoneAt) {
  const step = 0.2;
  let acc = 0;
  for (let x = 0; x < t; x += step) {
    const c = core(x, scn, naloxoneAt);
    if (c.spo2 < 70) acc += step * clamp((70 - c.spo2) / 18, 0.2, 1);
    if (acc > 12) break;
  }
  return acc;
}

/**
 * @param {number} t minutes since administration
 * @param {string} scn scenario key
 * @param {number|null} naloxoneAt minutes, or null
 */
export function state(t, scn = 'recreational', naloxoneAt = null, dayness = 0) {
  const s = core(t, scn, naloxoneAt, dayness);
  s.scenario = scn;
  s.anoxic = anoxicMinutes(t, scn, naloxoneAt);
  s.injury = s.anoxic > 2.5; // hypoxic-ischaemic brain injury territory
  s.dead = s.anoxic > 5; // untreated arrest does not "wear off" with the drug
  if (s.dead) s.hypoxiaVis = 1;

  if (s.dead) {
    // the curve keeps falling, but the person does not come back with it
    s.resp = 0; s.apnoea = 1; s.spo2 = 0; s.sedation = 1; s.hypoxia = 1;
    s.euphoria = 0; s.rush = 0; s.pupil = 5.6; s.lightFraction = 0; s.hypoxiaVis = 1; // fixed, dilated pupils
    s.pupil0 = 5.6; s.pupilMin = 1.5;
  }
  return s;
}

export function phaseName(s) {
  if (s.dead) return 'no spontaneous circulation — this is where the curve ends';
  if (s.t <= 0.01) return '— baseline, before administration —';
  if (s.apnoea > 0.25) return `respiratory arrest — ${s.anoxic.toFixed(1)} min without oxygen`;
  if (s.injury) return 'survived the arrest — with hypoxic brain injury';
  if (s.naloxone > 0.3) return 'naloxone on board — reversal, and withdrawal with it';
  if (s.rush > 0.45) return 'onset / “rush” — 1–2 minutes in';
  if (s.t < 11 && s.ce > 0.3) return 'peak effect (~5 min) · maximal miosis (~8 min)';
  if (s.sedation > 0.55) return 'plateau — sedation, “nodding”, lost time';
  if (s.ce > 0.2) return 'plateau — the 1–2 hour high';
  if (s.withdrawal > 0.25) return 'offset — withdrawal begins hours later';
  if (s.cePup > 0.05) return 'offset — miosis outlasts the high (t½ ≈ 3–4 h tail)';
  return 'after effect — drug still measurable, effect largely gone';
}

export function sedationLabel(s) {
  if (s.dead) return 'dead';
  if (s.apnoea > 0.25) return 'unresponsive, not breathing';
  if (s.sedation > 0.9) return 'unrousable';
  if (s.sedation > 0.72) return 'nodding — rousable only by shaking';
  if (s.sedation > 0.45) return 'heavy-lidded, drifting out';
  if (s.sedation > 0.22) return 'drowsy, slowed';
  if (s.sedation > 0.08) return 'relaxed';
  return 'awake, alert';
}

/** Observations for the side panel, each tied to its mechanism. */
export function notes(s) {
  const n = [];
  if (s.dead) {
    n.push(['outcome', 'Anoxia passed the point of reversal. The drug level is still falling exactly as the curve says — that is the point: the pharmacology recovers, the person does not.']);
    n.push(['what changes this', 'Naloxone within the first minutes, by a bystander. Not being alone. Never testing a new batch alone. Fixed, dilated pupils here are a post-arrest sign, not an opioid one.']);
    return n;
  }
  if (s.t <= 0.01) {
    n.push(['baseline', 'Normal 4.2 mm pupil, 14 breaths a minute. Press start for real time, or drag the slider to travel the curve.']);
    return n;
  }
  if (s.rush > 0.3) n.push(['rush', 'Described as a head rush — warmth and heaviness arriving within seconds, with none of the gradual climb of heroin. The abruptness is the hazard: there is no interval in which to notice you have taken too much.']);
  if (s.pupil < s.pupil0 - 0.25) n.push(['miosis', `Pupil ${s.pupil.toFixed(1)} mm, down from ${s.pupil0.toFixed(1)} mm, admitting ${Math.round(s.lightFraction * 100)}% of baseline light. The dimming you are looking at is optics, not mood.`]);
  if (s.dayness > 0.5 && s.cePup > 0.2) n.push(['daylight', 'The same constriction costs far less vision here. A daylight pupil already sits near its floor, so the drug removes a smaller share of a vastly larger light flux and adaptation absorbs most of the rest. Switch to night to see the identical dose with no headroom left.']);
  if (s.ce > 0.22) n.push(['accommodation', 'Blurred vision and sluggish focus — a labelled effect of every fentanyl product. Small print stops resolving; the edges of the field go before the centre.']);
  if (s.sedation > 0.42) n.push(['nodding', 'Eyelids and head fall, then recover. The clock on the wall keeps running: users describe surfacing to find an hour gone.']);
  if (s.resp < 10.5) n.push(['respiration', `Breathing ${s.resp.toFixed(1)}/min. Rate collapses long before the person feels that anything is wrong — this is the mechanism that kills, and it is painless.`]);
  if (s.apnoea > 0.25) n.push(['apnoea', `Breaths have stopped; ${s.anoxic.toFixed(1)} min of anoxia accumulated. Injury begins around four. Naloxone and rescue breathing are the only interventions that exist.`]);
  if (s.hypoxia > 0.25 && s.hypoxiaVis < 0.12) n.push(['hypoxaemia', `SpO₂ ${Math.round(s.spo2)}%. Below normal and falling with every slowed breath, but the person still looks, to a bystander, like someone dozing off.`]);
  if (s.hypoxiaVis > 0.12) n.push(['hypoxia', `SpO₂ ${Math.round(s.spo2)}%. Red-green discrimination fails first, then the rod-rich periphery closes in toward grey-out. To anyone watching, the lips and fingertips are turning blue-grey.`]);
  if (s.injury) n.push(['injury', 'Oxygen is back but the deficit was paid. Survived opioid overdose commonly leaves memory, attention and movement disorders — the outcome the statistics do not count.']);
  if (s.naloxone > 0.25) n.push(['naloxone', 'Displaced from the µ-receptor: pupils spring open, breathing returns, and precipitated withdrawal with it. It is gone in 30–40 minutes — faster than the fentanyl it displaced, so the person can re-sedate.']);
  if (s.withdrawal > 0.2) n.push(['withdrawal', 'The other end of the curve: aching, sweating, restlessness, dilated pupils, reported from ~6 h. This is what drives the next dose, and why a short-acting drug restructures a day.']);
  if (!n.length) n.push(['residual', 'Still measurable in plasma, effect largely gone. Tolerance, however, is already changed.']);
  return n;
}

/** Sparkline samples of the CNS effect-site curve. */
export function curve(scn, tMax = 240, n = 240, naloxoneAt = null) {
  const out = [];
  for (let i = 0; i <= n; i++) out.push(core((i / n) * tMax, scn, naloxoneAt).ce);
  return out;
}
