/**
 * drugs/fentanyl.js — the fentanyl module.
 *
 * The pharmacology lives in ../pharmaco.js; this file is the view layer that binds it to
 * the renderer: which instruments to show, how the body behaves, and which shader uniform
 * each physiological quantity drives.
 */
import { SCENARIOS, curve, notes, phaseName, sedationLabel, state } from '../pharmaco.js';

export default {
  id: 'fentanyl',
  label: 'fentanyl',
  sublabel: 'intravenous',

  tMax: () => 240,
  curveMax: 1.6,
  ticks: [[0, '0'], [12.5, '30m'], [25, '1h'], [50, '2h'], [75, '3h'], [100, '4h']],

  scenarios: SCENARIOS,
  defaultScenario: 'clinical',
  toggle: { id: 'naloxone', label: 'naloxone given at current time' },

  state: (t, { scenario, toggleAt, dayness }) => state(t, scenario, toggleAt, dayness),
  curve: (scenario, tMax, n, toggleAt) => curve(scenario, tMax, n, toggleAt),
  phase: phaseName,
  notes,

  vitals: (s) => [
    {
      key: 'pupil',
      label: 'pupil diameter',
      value: s.pupil.toFixed(1),
      unit: 'mm',
      fill: (s.pupil0 - s.pupil) / Math.max(0.1, s.pupil0 - s.pupilMin),
      note: `admitting ${Math.round(s.lightFraction * 100)}% of baseline light`,
    },
    {
      key: 'resp',
      label: 'respiratory rate',
      value: s.resp.toFixed(1),
      unit: '/min',
      fill: 1 - s.resp / 16,
      alarm: s.resp < 8,
      note: s.apnoea > 0.25 ? 'APNOEA — breaths have stopped'
        : s.resp < 8 ? 'dangerously slow, shallow'
          : s.resp < 11 ? 'slow' : 'regular',
    },
    {
      key: 'spo2',
      label: 'SpO₂ (blood oxygen)',
      value: Math.round(s.spo2),
      unit: '%',
      fill: (99 - s.spo2) / 40,
      alarm: s.spo2 < 90,
      note: s.spo2 > 94 ? 'normal' : s.spo2 > 89 ? 'mild hypoxaemia'
        : s.spo2 > 80 ? 'hypoxaemia — colour vision failing'
          : 'severe hypoxia — grey-out, cyanosis',
    },
    {
      key: 'sed',
      label: 'sedation / responsiveness',
      value: sedationLabel(s),
      wide: true,
      fill: s.sedation,
      note: 'MOAA/S-like scale',
    },
  ],

  caption: (s, view) => {
    if (s.dead) {
      return {
        title: 'no spontaneous circulation',
        sub: 'The drug level is still falling exactly as the curve predicts. That is the whole point: the pharmacology recovers, the person does not. Scrub back and give naloxone in the first minutes.',
        alarm: true,
      };
    }
    if (s.apnoea > 0.25) {
      return {
        title: 'unconscious · not breathing',
        sub: `${s.anoxic.toFixed(1)} minutes without oxygen. No struggle, no sound, no warning — this is what an overdose actually looks like from inside and outside.`,
        alarm: true,
      };
    }
    if (view.fade > 0.62) {
      return {
        title: 'nodded out',
        sub: 'Still breathing. Time keeps passing unobserved — look at the wall clock when the lids come back up.',
      };
    }
    return null;
  },

  optics: (s, { dayness }) => ({
    // retinal illuminance: pupil AREA, the single largest visual change
    uLight: s.lightFraction * (1 - 0.25 * s.hypoxia),
    // ...but how much of that loss is *felt* depends on how much adaptive headroom the
    // ambient light leaves. Daylight absorbs most of it; night has none to give.
    uAdapt: 0.62 - 0.4 * dayness,

    // accommodation + convergence failure ("blurred vision" is on every fentanyl label)
    uBlur: 5.5 * Math.min(1, s.ce * 0.5 + s.sedation * 0.75) + 2.5 * s.hypoxiaVis,
    uDouble: Math.max(0, s.sedation - 0.3) * 1.1,

    // veiling glare: small pupil + tear film + half-closed lid smears every light source
    uGlow: 0.015 + 0.4 * Math.min(1, s.sedation + s.ce * 0.35),

    // colour: subjective warmth, then hypoxic loss (red-green first)
    uWarm: Math.min(0.75, s.euphoria * 0.5 + s.rush * 0.45),
    uRedLoss: Math.max(s.hypoxiaVis, 0.5 * s.hypoxia),
    uDesat: 0.1 * s.sedation + 0.5 * s.hypoxiaVis + 0.3 * s.withdrawal,

    // field: peripheral (rod-rich) sensitivity falls faster than central under hypoxia
    uVignette: 0.14 + 0.74 * s.hypoxiaVis + 0.2 * s.sedation,

    // quantal noise is a scotopic phenomenon: a daylit retina is not photon-starved
    uGrain: (0.3 * (1 - s.lightFraction) + 0.6 * s.hypoxiaVis) * (1 - 0.8 * dayness),
    uPulse: s.hypoxia,
    uPulseHz: 0.9,
  }),

  /**
   * Pose targets. "Nodding" is the signature of the opioid plateau: micro-sleeps with loss
   * of head control, scheduled in simulated time so they thin out as the drug wears off.
   */
  behaviour: (s, { simT, mem }) => {
    if (mem.nodUntil === undefined) { mem.nodUntil = -1; mem.nodDepth = 0; mem.nextCheck = 0; }
    if (simT > mem.nextCheck) {
      mem.nextCheck = simT + 0.5;
      const p = Math.max(0, s.sedation - 0.42) * 0.9; // per half-simulated-minute
      if (Math.random() < p) {
        mem.nodDepth = Math.min(1, 0.45 + s.sedation * 0.7);
        mem.nodUntil = simT + 0.25 + Math.random() * (1 + 14 * s.sedation);
      }
    }
    const nodding = simT < mem.nodUntil ? mem.nodDepth : 0;
    const out = Math.max(s.apnoea > 0.25 || s.dead ? 1 : 0, s.sedation > 0.93 ? 1 : 0);

    return {
      lid: Math.min(1, Math.max(out, nodding, 0.04 + s.sedation * 0.42)),
      droop: Math.max(nodding * 0.9, out, Math.max(0, s.sedation - 0.3) * 0.5),
      fade: Math.max(out * 0.98, nodding * 0.85, s.sedation > 0.8 ? 0.2 : 0),
      sway: 1 + s.sedation * 7 + s.rush * 4,
      roll: (nodding ? 0.09 : 0) + s.sedation * 0.03,
      blinkDur: 0.15 + 0.75 * s.sedation,
      blinkEvery: 2.5 + 5 * s.sedation,
      urgent: !!nodding || !!out,
    };
  },
};
