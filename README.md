# dffects

A side project: I wanted to know what the research actually says a drug does to your
vision, so I built a thing that renders it. Every visual channel is wired to a published
measurement rather than to vibes.

Two modules so far: **fentanyl** and **cannabis**.

<sub>If someone may be overdosing — unresponsive, slow or stopped breathing, gurgling or
snoring sounds, blue-grey lips, pinpoint pupils — call emergency services, give naloxone if
you have it, and stay with them; it wears off before fentanyl does.
[SAMHSA 1-800-662-4357](https://www.samhsa.gov/find-help/helplines/national-helpline) ·
[free naloxone by mail](https://nextdistro.org/naloxone) ·
[UK: FRANK 0300 123 6600](https://talktofrank.com/)</sub>

```bash
npm install
npm run dev     # http://localhost:5173
npm run build   # static site in dist/
```

## What you are looking at

A street bench at night. The scene never changes — the drug changes the observer. Four
things in the scene are deliberate probes:

| Probe | What it reveals |
| --- | --- |
| The pharmacy sign, with small print | accommodation failure — when text stops resolving |
| The wall clock | time lost during a "nod"; it keeps running while the screen is black |
| Street lamps and headlights | glare, and how much light a pinpoint pupil admits |
| Cars and a passing pedestrian | motion tracking and peripheral field |

Controls: pick a **drug**, play at **1× real time** or fast-forward 10× / 60× / 300×, scrub
the whole curve, switch **scenario**, toggle **night / daylight**, and — where the drug has
an antidote — give it at any point on the curve.

### The two modules are built differently, on purpose

Fentanyl was unusually easy to render. Its headline effects are *optical* — pupil area,
accommodation, ptosis, hypoxia — and all of them have published numbers in millimetres and
percent, so "render the measurement" works directly.

Cannabis is not like that. Its hallmark effects are cognitive — time distortion, memory
lapses, attentional narrowing, anxiety — and there is no honest way to turn "impaired
delayed verbal recall" into a pixel shader. So that module deliberately leaves the image
nearly alone and puts the effects in the instruments and the clock. Two findings force
that restraint, and both contradict what people expect:

- **Vision is largely intact.** Acuity, refraction, visual fields, binocular fusion and
  colour vision are not significantly altered (Hepler & Frank). Blurring the scene would
  have looked more impressive and been an invention.
- **THC constricts pupils, it does not dilate them.** "THC does not cause mydriasis, but
  rather miosis" (Kleine-Brueggeney et al. 2025). What it really does is dampen the pupil's
  light *reflex* — 23.5 % → 15.0 % relative amplitude — so bright things bloom and linger.

The nicest accident of having both: the **same wall clock** in the **same scene** is read
two opposite ways. Under fentanyl, time vanishes unobserved during a nod. Under cannabis,
time dilates and the clock keeps reading lower than it should.

### Night and daylight are not a skin

The ambient-light toggle is a second axis of the pharmacology, not a theme. Ambient light
sets where the pupil *starts*, and that decides how much the drug has left to take:

| | baseline pupil | at peak effect | light admitted |
| --- | --- | --- | --- |
| Night (scotopic) | 4.2 mm | 2.8 mm | 45 % |
| Daylight (photopic) | 2.9 mm | 2.2 mm | 51 % |

And the fraction understates it. In daylight the eye has enormous adaptive headroom, so
most of even that loss is absorbed — the scene stays legible. At night there is no headroom
left, and the same dose takes the street away. The eye pass models this with an adaptation
exponent (`uAdapt`) that falls with ambient light; photon noise (`uGrain`) is likewise
scaled out in daylight, because quantal noise is a scotopic phenomenon.

This is also why clinical pupillometry is specified under controlled illumination, and why
a roadside pupil check is done with a torch.

## How it is built

- `src/drugs/` — one file per drug, each owning its own pharmacology, instruments, body
  behaviour and uniform mapping. Adding a drug means adding a file; the scene, the eye
  pass, the clock and the blink machine know nothing about which one is loaded.
- `src/pharmaco.js` — the fentanyl model. A three-exponential plasma curve for an IV bolus convolved
  with **two** effect-site compartments (k<sub>e0</sub>), because analgesia/sedation and
  miosis have measurably different lags. Emax/Hill models then map concentration to pupil
  diameter, respiratory rate, SpO₂ and sedation. Pure functions of `(t, scenario,
  naloxoneAt)`, so scrubbing is exact and nothing depends on frame history.
- `src/shaders.js` — the eye. One fullscreen pass; every uniform is one documented
  mechanism (`uLight` is pupil **area**, `uBlur` is accommodation, `uLid` is ptosis,
  `uRedLoss` is hypoxic red-green threshold rise, and so on). The scene is rendered in
  linear light so pupil area can be applied as photons rather than as a brightness slider.
- `src/scene.js` — the world, in three.js.
- `src/textures.js` — every surface, generated on a canvas at startup. Tileable value-noise
  fBm, Sobel-derived normal maps: asphalt, pavement slabs, concrete, puddle masks, ripples,
  window panes. No downloaded assets, so nothing to license and nothing to fetch.
- `src/rain.js` — drizzle in one instanced draw call. The volume follows the observer, and
  each streak is shaded by its distance to the nearest lamps: rain at night is only visible
  where something lights it, and a uniform grey veil reads as fog rather than weather.
- `src/props.js` — street furniture. Bollards, a litter bin, a gully grate, catenary
  cables, cars. These are shadow casters, but mostly they are *scale references*: a kerb
  and a bin are objects whose real size everyone already knows, which is what lets the
  street read as a place instead of as geometry.

`scene.js` exposes `setDayness(0..1)`, cross-faded from `main.js`, which drives the sun,
sky, fog, lamp photocell, headlights, rain and window interiors from a single scalar — so
there is no second lighting rig to keep in sync.
- `src/reflection.js` — planar reflection. three's bundled `Reflector` draws itself with a
  raw `ShaderMaterial`, which would cost the ground all its PBR lighting, shadows and fog;
  this takes only the mirror-camera and oblique-clip maths and hands back a texture, so the
  ground stays an ordinary `MeshStandardMaterial`. `makeWet()` then patches that material:
  water darkens albedo *and* collapses roughness together, which is what reads as wet, with
  a Schlick-weighted reflection on top.
- `src/volumetric.js` — light cones. Shaded by |dot(N, V)|, which approximates the chord a
  view ray travels through the volume, so the beam has a soft body and no hard silhouette.
- `src/main.js` — the clock, the blink/nod state machine, and the instrument panel.

### Why the sober scene is detailed

The piece works by contrast, so polish mostly pays off at baseline and the clinical dose:
the crisper the world starts, the more its degradation registers as loss. The light cones
in particular are not decoration — miosis and the glare term are far more legible against
visible beams than against bare point sources, and the pools of darkness between lamps give
the pupil model somewhere for the scene to actually go. Rain works the same way: the
streaks are fine detail that blur and smear as accommodation fails.

The one thing deliberately **not** added is droplets on the lens. This is an eye, not a
camera, and the whole contract of the eye pass is that every channel maps to a documented
physiological mechanism. Lens artefacts would be the first dishonest pixel in it.

Cost is about 320 draw calls and 31 k triangles per frame across all passes (reflection,
three shadow maps, scene, eye). Measure it yourself with `tools/perf.mjs`.

## Calibration targets

Every number below is a published landmark the model is tuned to hit:

| Landmark | Value | Source |
| --- | --- | --- |
| Onset of effect (IV) | 1–2 min | clinical pharmacology reviews of fentanyl |
| Peak effect | ~5 min | ditto |
| Maximal miosis | ~8 min, response > 1 h | Asbury, *Anaesthesia* 1986 (≥35 % pupil reduction) |
| Pupil, opioid-naive | 4.2 → 2.6 mm at 20 min | van Lemmen et al., *Anesthesiology* |
| Pupil, daily opioid users | 3.5 → 2.2 mm at 30 min | van Lemmen et al. |
| Subjective high | 1–2 h, abrupt "rush", deep nod, lost time | Ciccarone, Ondocsin & Mars, *Int J Drug Policy* 2017; Urmanche et al. 2022; Rigg & Kusiak, *Harm Reduct J* 2023 |
| Terminal half-life | 3–4 h | pharmacokinetic reviews |
| Withdrawal onset | from ~6 h | Ciccarone et al. 2017 (participant reports) |
| Peripheral vision fails before central under hypoxia | −8.3 dB vs −6.1 dB at SaO₂ 64 % | Horng et al. 2008, reviewed in Wang et al. 2023 |
| Red-green discrimination degrades first | thresholds +20–25 % | Connolly & Barbur 2009; Hovis et al. 2012 |
| Naloxone duration | ~30–40 min — shorter than fentanyl | clinical labelling |
| Anoxic injury / death | injury from ~2.5–4 min, death beyond ~5 min | resuscitation consensus |

An untreated respiratory arrest in this model does **not** recover when the drug
redistributes. That would be the most dangerous inaccuracy the tool could contain.

## Cannabis calibration targets

| Landmark | Value | Source |
| --- | --- | --- |
| Plasma THC peaks after smoking | 7–8 min from first puff | Perez-Reyes et al. 1982 |
| Peak high and peak HR come *after* the plasma peak | counter-clockwise hysteresis | Perez-Reyes 1982; Schwope et al. 2012 |
| Peak drug effect | ~10–30 min | Spindle et al. 2018 |
| HR and THC back to baseline | 3–4 h | Spindle et al. 2018 |
| Some subjective and cognitive effects persist | up to ~6 h | Spindle et al. 2018 |
| Heart rate | +32 bpm; >100 bpm in 5 of 6 subjects | Kanakis et al. 1976 |
| Time overestimation, not dose-related, absent in frequent users | d = 0.31–0.63 | Sewell et al. 2012 |
| Pupil | miosis, not mydriasis; light reflex 23.5 % → 15.0 % | Kleine-Brueggeney et al. 2025 |
| Acuity, fields, colour vision | **not** significantly altered | Hepler & Frank |
| Delayed verbal memory and balance impaired; balance recovers | within ~1 h | Bidwell et al. 2020 |
| Heavy users essentially unimpaired on tracking/divided attention | — | Ramaekers et al. 2009 |
| Psychotomimetic response, dose-related, blunted by frequent use | 44.75 % of IV THC infusions | Ganesh et al. 2020 |
| Driving-related skills recover | ~5 h inhaled, longer oral | McCartney et al. 2021 |

One disagreement is left visible rather than tidied away: McCartney's meta-analysis found
no significant effect on time perception as a driving-related skill, while the dedicated
studies find it reliably. The module follows the dedicated studies and says so.

Tolerance is modelled as **selective**, because that is what the data shows: frequent users
lose the time distortion and most of the cognitive impairment, but keep the tachycardia and
the red eye.

## Honest limits

- Perception cannot be rendered. This is a defensible analogy calibrated to numbers, not a
  recording of anyone's experience. I am not a clinician and this has not been reviewed by
  one — it is a hobby project that takes its numbers seriously, nothing more.
- Individual variation dominates reality: tolerance, co-use (benzodiazepines, xylazine,
  alcohol) and batch potency matter more than anything modelled here.
- Euphoria is deliberately under-dramatised. The qualitative literature is ambivalent —
  users frequently describe the fentanyl high as "dirty", "murky" and too short — and
  rendering reward as enticing would make this both a worse education tool and a dishonest
  one.

## Accessibility

The simulation honours the operating system's **reduced-motion** setting
(`prefers-reduced-motion: reduce`), live. With it on, the failing street lamp no longer
flickers (it runs at ~4.9 Hz, inside the 3–30 Hz band associated with photosensitive
seizures), the televisions hold steady, and head sway is damped to a fifth. The drooping
eyelids and nodding are kept: they are slow, single movements rather than flashing or
oscillation, and they are the content of the module rather than decoration on it.

## Contributing

Corrections to the model or the sources are very welcome — please bring a citation.

One ground rule: no dosing, routes or sourcing, and nothing that makes it look fun. The
whole point is that it matches the research, and the research is not flattering.

## Development notes

Screenshot harness (`tools/shot.mjs`, `tools/raw.mjs`) needs puppeteer, installed
separately so it is not a dependency of the site:

```bash
npm i -D puppeteer && npx puppeteer browsers install chrome
npx vite preview --port 4317 &
node tools/shot.mjs http://localhost:4317 '[{"t":8,"scn":"recreational","name":"peak"}]'
```

Screenshots land in `/tmp/dshots`. The other tools:

| Tool | Purpose |
| --- | --- |
| `raw.mjs` | bypasses the eye pass (`window.__raw`) to inspect the undistorted scene |
| `debugcam.mjs` | flies the camera above the street — the only practical way to check shadows and light pools. Pass `day` to switch ambient first |
| `day.mjs` | daylight screenshots, allowing for the cross-fade |
| `compare.mjs` | same dose at night vs in daylight, reporting pupil and admitted light |
| `perf.mjs` | draw calls, triangles and frame cadence |
| `probe.mjs` | asserts HUD state and reports page errors |

These run headless on SwiftShader, so a frame takes ~1 s and anything time-gated needs a
generous wait before you screenshot. The HUD updates on a 0.1 s accumulator, and the
day/night cross-fade eases with a `dt` capped at 0.05 s per frame — at ~1 fps that is ~45 s
of wall clock to go from night to full day. Check `window.__dayness` rather than guessing.
None of this affects the page on a real GPU.
