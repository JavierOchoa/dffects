/**
 * shaders.js — the "eye". A single fullscreen pass that turns physiological state into image.
 *
 * Each uniform is one documented mechanism. Nothing invents imagery: opioids are not
 * hallucinogens. What changes is light admitted (pupil area), focus (accommodation),
 * eyelid position (ptosis), cortical arousal (nodding) and, in overdose, retinal oxygen.
 */

export const eyeUniforms = () => ({
  tDiffuse: { value: null },
  uRes: { value: [1, 1] },
  uTime: { value: 0 },

  uLight: { value: 1 }, // retinal illuminance fraction  <- pupil AREA
  uAdapt: { value: 0.62 }, // compressive response exponent; lower = more adaptation headroom
  uBlur: { value: 0 }, // accommodation failure (px at 1080p)
  uGlow: { value: 0 }, // veiling glare around light sources
  uDesat: { value: 0 }, // general colour loss (sedation + hypoxia)
  uRedLoss: { value: 0 }, // red-green threshold rise (hypoxia, Connolly & Barbur 2009)
  uWarm: { value: 0 }, // subjective warmth / "blanket"
  uVignette: { value: 0 }, // peripheral sensitivity loss (rod-rich field fails first)
  uLid: { value: 0 }, // ptosis, 0 open .. 1 closed
  uFade: { value: 0 }, // micro-sleep / loss of consciousness
  uDouble: { value: 0 }, // convergence failure -> diplopia
  uGrain: { value: 0 }, // quantal noise at low retinal illuminance
  uPulse: { value: 0 }, // phosphene throb
  uPulseHz: { value: 0.9 }, // ...at the modelled heart or breath rate
});

export const eyeVertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export const eyeFragment = /* glsl */ `
  precision highp float;
  varying vec2 vUv;

  uniform sampler2D tDiffuse;
  uniform vec2 uRes;
  uniform float uTime, uLight, uAdapt, uBlur, uGlow, uDesat, uRedLoss, uWarm,
                uVignette, uLid, uFade, uDouble, uGrain, uPulse, uPulseHz;

  const float TAU = 6.2831853;

  float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

  // ACES-approx filmic curve (Narkowicz) + sRGB transfer. The scene is rendered in linear
  // light so that pupil area can be applied as real photons, not as a brightness slider.
  vec3 tonemap(vec3 x) {
    x = max(vec3(0.0), x);
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }
  vec3 encodeSRGB(vec3 c) {
    return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055,
               step(0.0031308, c));
  }

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  // Spiral-tap blur. Radius grows toward the periphery: central (cone-rich, foveal) vision
  // holds focus longest, so the edges of the field go first.
  vec3 sampleEye(vec2 uv, float radiusPx, float taps) {
    vec2 texel = 1.0 / uRes;
    if (radiusPx < 0.4) return texture2D(tDiffuse, uv).rgb;
    vec3 sum = texture2D(tDiffuse, uv).rgb;
    float w = 1.0;
    float a0 = hash(uv * uRes) * TAU;
    for (float i = 1.0; i <= 24.0; i += 1.0) {
      if (i > taps) break;
      float a = a0 + i * 2.39996;            // golden-angle spiral
      float r = radiusPx * sqrt(i / taps);
      vec2 o = vec2(cos(a), sin(a)) * r * texel;
      float wi = 1.0 - 0.45 * (i / taps);
      sum += texture2D(tDiffuse, uv + o).rgb * wi;
      w += wi;
    }
    return sum / w;
  }

  void main() {
    vec2 uv = vUv;
    vec2 c = uv - 0.5;
    float r = length(c * vec2(uRes.x / uRes.y, 1.0)) / 0.72;

    // --- convergence failure: the two eyes stop agreeing ----------------------
    vec2 off = vec2(0.0035, 0.0012) * uDouble * (0.8 + 0.2 * sin(uTime * 0.6));

    // --- accommodation: blur, worse off-axis ---------------------------------
    float scale = uRes.y / 1080.0;
    float radius = uBlur * scale * (1.0 + 1.9 * r * r);
    float taps = clamp(radius * 1.6, 6.0, 24.0);

    vec3 col = sampleEye(uv, radius, taps);
    if (uDouble > 0.001) {
      vec3 b = sampleEye(uv + off, radius, taps);
      col = mix(col, b, 0.5 * clamp(uDouble, 0.0, 1.0));
    }

    // --- veiling glare: a sedated, watery eye smears bright sources ----------
    if (uGlow > 0.001) {
      vec3 wide = sampleEye(uv, (10.0 + 46.0 * uGlow) * scale, 20.0);
      float bright = smoothstep(0.52, 1.0, luma(wide));
      col += wide * bright * uGlow * 1.25;
    }

    // --- retinal illuminance: pupil area, the dominant visual change ---------
    // Not a linear dimming: the visual system adapts, so we apply a compressive
    // response (Stevens-like) rather than multiplying through. How compressive depends
    // on ambient light -- in daylight there is enormous headroom and adaptation absorbs
    // most of the loss; at night there is none left to give.
    float light = clamp(uLight, 0.02, 1.0);
    float gain = pow(light, uAdapt);
    col *= gain;
    // loss of contrast, lifted blacks: scattered light inside a sedated eye
    col = mix(col, vec3(luma(col)), 0.10 * (1.0 - light));
    col += vec3(0.012, 0.012, 0.018) * (1.0 - light);

    // --- colour: warmth, then hypoxic desaturation with red-green failing first
    float l = luma(col);
    if (uWarm > 0.001) {
      col = mix(col, col * vec3(1.14, 1.0, 0.82) + vec3(0.03, 0.012, 0.0), uWarm);
    }
    if (uRedLoss > 0.001) {
      // raise red-green discrimination threshold: collapse R and G toward their mean
      float rg = (col.r + col.g) * 0.5;
      col.r = mix(col.r, rg, uRedLoss * 0.85);
      col.g = mix(col.g, rg, uRedLoss * 0.55);
      col = mix(col, vec3(l) * vec3(0.86, 0.9, 1.06), uRedLoss * 0.45); // cyanotic cast
    }
    col = mix(col, vec3(l), clamp(uDesat, 0.0, 1.0));

    // --- peripheral field loss: rods fail before cones under hypoxia ---------
    float vig = 1.0 - clamp(uVignette, 0.0, 1.0) * smoothstep(0.12, 1.25, r);
    col *= vig;

    // --- phosphene throb, at the modelled rate --------------------------------
    // Driven by respiration under hypoxia, and by heart rate where tachycardia is the
    // dominant sensation. Peripheral, because that is where a pulse is actually seen.
    col *= 1.0 + uPulse * 0.1 * sin(uTime * TAU * uPulseHz) * smoothstep(0.2, 1.0, r);

    // scene is linear up to here; everything below is display-referred
    col = tonemap(col * 1.15);

    // --- quantal noise: a dark-adapted, hypoxic retina is a noisy sensor -----
    if (uGrain > 0.001) {
      float n = hash(uv * uRes + fract(uTime) * 1337.0) - 0.5;
      // photon noise scales with sqrt(signal): black stays black, midtones get noisy
      col += n * uGrain * 0.11 * sqrt(max(luma(col), 0.0));
    }

    // --- eyelids: ptosis. Curved, soft-edged, upper lid dominant -------------
    float x = uv.x - 0.5;
    float curve = 0.055 * (1.0 - cos(clamp(x * 2.4, -1.57, 1.57)));
    float top = 1.09 - uLid * 1.15 + curve;
    float bot = -0.07 + uLid * 0.32 - curve * 0.5;
    float lidMask = smoothstep(top, top - 0.05, uv.y) * smoothstep(bot, bot + 0.04, uv.y);
    // the lid occludes rather than shades: near-black, with a faint warm rim of lit lashes
    col = mix(vec3(0.0), col, lidMask);
    col += vec3(0.09, 0.04, 0.022) * uLid * (1.0 - lidMask) * smoothstep(0.0, 0.3, lidMask) * 2.0;

    // --- loss of consciousness ----------------------------------------------
    col *= (1.0 - clamp(uFade, 0.0, 1.0));

    gl_FragColor = vec4(encodeSRGB(clamp(col, 0.0, 1.0)), 1.0);
  }
`;
