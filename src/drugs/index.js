/**
 * drugs/index.js — the registry.
 *
 * Each module owns its own pharmacology, instruments, body behaviour and uniform mapping,
 * so adding a drug means adding a file here rather than editing the renderer. The shared
 * parts — the scene, the eye pass, the clock and the blink machine — know nothing about
 * which drug is loaded.
 */
import cannabis from './cannabis.js';
import fentanyl from './fentanyl.js';

export const DRUGS = { fentanyl, cannabis };
export const DRUG_ORDER = ['fentanyl', 'cannabis'];
