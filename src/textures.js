/**
 * textures.js — every surface in this project is generated at runtime on a 2D canvas.
 *
 * No downloaded assets: no licences to track, no repo weight, nothing fetched at load.
 * The cost is ~50 ms of startup maths, paid once.
 *
 * All noise is *tileable* (the lattice wraps), so every texture can be repeated across a
 * 200 m road without a visible seam.
 */
import * as THREE from 'three';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smoother = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;

/** Tileable value noise on a `cells × cells` lattice. */
function valueNoise(size, cells, rnd) {
  const g = new Float32Array(cells * cells);
  for (let i = 0; i < g.length; i++) g[i] = rnd();

  const out = new Float32Array(size * size);
  const sc = cells / size;
  for (let y = 0; y < size; y++) {
    const fy = y * sc;
    const y0 = Math.floor(fy);
    const ty = smoother(fy - y0);
    const ya = ((y0 % cells) + cells) % cells;
    const yb = (ya + 1) % cells;
    for (let x = 0; x < size; x++) {
      const fx = x * sc;
      const x0 = Math.floor(fx);
      const tx = smoother(fx - x0);
      const xa = ((x0 % cells) + cells) % cells;
      const xb = (xa + 1) % cells;
      const top = lerp(g[ya * cells + xa], g[ya * cells + xb], tx);
      const bot = lerp(g[yb * cells + xa], g[yb * cells + xb], tx);
      out[y * size + x] = lerp(top, bot, ty);
    }
  }
  return out;
}

/** Fractal sum of tileable value noise, normalised to 0..1. */
function fbm(size, { octaves = 4, cells = 4, gain = 0.5, lacunarity = 2, seed = 1 } = {}) {
  const out = new Float32Array(size * size);
  const rnd = mulberry32(seed);
  let amp = 1;
  let total = 0;
  let c = cells;
  for (let o = 0; o < octaves; o++) {
    const n = valueNoise(size, Math.max(2, Math.round(c)), rnd);
    for (let i = 0; i < out.length; i++) out[i] += n[i] * amp;
    total += amp;
    amp *= gain;
    c *= lacunarity;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

function toTexture(imageData, { srgb = false, repeat = 1 } = {}) {
  const cv = document.createElement('canvas');
  cv.width = imageData.width;
  cv.height = imageData.height;
  cv.getContext('2d').putImageData(imageData, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = 8;
  return t;
}

/** Sobel a height field into a tangent-space normal map. */
function normalMap(height, size, strength, repeat) {
  const img = new ImageData(size, size);
  const d = img.data;
  const at = (x, y) =>
    height[(((y % size) + size) % size) * size + (((x % size) + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const len = Math.hypot(-dx, -dy, 1);
      const i = (y * size + x) * 4;
      d[i] = ((-dx / len) * 0.5 + 0.5) * 255;
      d[i + 1] = ((-dy / len) * 0.5 + 0.5) * 255;
      d[i + 2] = (1 / len) * 0.5 * 255 + 127.5;
      d[i + 3] = 255;
    }
  }
  return toTexture(img, { repeat });
}

/** Pack a single 0..1 field into a greyscale texture (roughness, masks). */
function grey(field, size, repeat, lo = 0, hi = 1) {
  const img = new ImageData(size, size);
  const d = img.data;
  for (let i = 0; i < field.length; i++) {
    const v = clamp01(lo + field[i] * (hi - lo)) * 255;
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
    d[i * 4 + 3] = 255;
  }
  return toTexture(img, { repeat });
}

// ---------------------------------------------------------------------------
// surfaces
// ---------------------------------------------------------------------------

/** Worn asphalt: fine aggregate over broad patches of older/newer surfacing. */
export function asphalt(size = 512, repeat = 14) {
  const grain = fbm(size, { cells: 72, octaves: 4, seed: 11 });
  const patch = fbm(size, { cells: 4, octaves: 4, seed: 12 });
  const crack = fbm(size, { cells: 13, octaves: 3, seed: 13 });

  const img = new ImageData(size, size);
  const d = img.data;
  const h = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const g = grain[i];
    const p = patch[i];
    // thin dark fissures where the mid-frequency noise crosses a ridge
    const fissure = 1 - clamp01(Math.abs(crack[i] - 0.5) * 14);
    // real asphalt sits around 0.10-0.15 albedo: dark, but a long way from black
    let v = 0.085 + g * 0.09 + (p - 0.5) * 0.055;
    // bright stones in the aggregate
    if (g > 0.80) v += (g - 0.80) * 1.1;
    v *= 1 - fissure * 0.5;
    h[i] = g * 0.75 + (1 - fissure) * 0.25;
    const i4 = i * 4;
    d[i4] = clamp01(v * 1.02) * 255;
    d[i4 + 1] = clamp01(v * 1.0) * 255;
    d[i4 + 2] = clamp01(v * 1.08) * 255;
    d[i4 + 3] = 255;
  }

  const rough = new Float32Array(size * size);
  for (let i = 0; i < rough.length; i++) rough[i] = clamp01(0.72 + (grain[i] - 0.5) * 0.4 - patch[i] * 0.12);

  return {
    map: toTexture(img, { srgb: true, repeat }),
    normalMap: normalMap(h, size, 2.2, repeat),
    roughnessMap: grey(rough, size, repeat),
  };
}

/** Pavement: cast concrete slabs with recessed seams and stained surfaces. */
export function pavement(size = 512, repeat = 26) {
  const grain = fbm(size, { cells: 56, octaves: 4, seed: 21 });
  const stain = fbm(size, { cells: 3, octaves: 4, seed: 22 });
  const SLABS = 3;
  const cell = size / SLABS;

  const img = new ImageData(size, size);
  const d = img.data;
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      // distance to the nearest slab seam, in pixels
      const sx = Math.min(x % cell, cell - (x % cell));
      const sy = Math.min(y % cell, cell - (y % cell));
      const seam = 1 - clamp01(Math.min(sx, sy) / 4.5);

      // weathered concrete, a little under 0.2 albedo
      let v = 0.15 + grain[i] * 0.075 + (stain[i] - 0.5) * 0.07;
      v *= 1 - seam * 0.6;
      h[i] = grain[i] * 0.4 + (1 - seam) * 0.6;

      const i4 = i * 4;
      d[i4] = clamp01(v * 1.04) * 255;
      d[i4 + 1] = clamp01(v * 1.02) * 255;
      d[i4 + 2] = clamp01(v) * 255;
      d[i4 + 3] = 255;
    }
  }

  const rough = new Float32Array(size * size);
  for (let i = 0; i < rough.length; i++) rough[i] = clamp01(0.8 + (grain[i] - 0.5) * 0.25);

  return {
    map: toTexture(img, { srgb: true, repeat }),
    normalMap: normalMap(h, size, 2.6, repeat),
    roughnessMap: grey(rough, size, repeat),
  };
}

/** Building concrete: panel joints and vertical rain-grime streaks. */
export function concreteWall(size = 512, repeat = 3) {
  const grain = fbm(size, { cells: 40, octaves: 4, seed: 31 });
  const blotch = fbm(size, { cells: 5, octaves: 4, seed: 32 });
  const streakSeed = fbm(size, { cells: 36, octaves: 2, seed: 33 });

  const img = new ImageData(size, size);
  const d = img.data;
  const h = new Float32Array(size * size);
  const panel = size / 2;
  for (let y = 0; y < size; y++) {
    const down = y / size; // grime accumulates downward
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const jx = Math.min(x % panel, panel - (x % panel));
      const jy = Math.min(y % panel, panel - (y % panel));
      const joint = 1 - clamp01(Math.min(jx, jy) / 3);

      // streaks: a per-column intensity smeared vertically
      const col = streakSeed[(y % 8) * size + x];
      const streak = clamp01((col - 0.62) * 3) * down * 0.5;

      let v = 0.17 + grain[i] * 0.07 + (blotch[i] - 0.5) * 0.07;
      v *= 1 - streak;
      v *= 1 - joint * 0.5;
      h[i] = grain[i] * 0.3 + (1 - joint) * 0.7;

      const i4 = i * 4;
      d[i4] = clamp01(v) * 255;
      d[i4 + 1] = clamp01(v * 1.01) * 255;
      d[i4 + 2] = clamp01(v * 1.1) * 255;
      d[i4 + 3] = 255;
    }
  }

  return {
    map: toTexture(img, { srgb: true, repeat }),
    normalMap: normalMap(h, size, 1.6, repeat),
  };
}

/**
 * Where the road holds water. Low-frequency, hard-thresholded: real puddles have
 * definite edges, which is what makes the reflection read as water rather than gloss.
 */
export function puddleMask(size = 256) {
  const broad = fbm(size, { cells: 4, octaves: 4, seed: 41 });
  const edge = fbm(size, { cells: 20, octaves: 3, seed: 42 });
  const out = new Float32Array(size * size);
  for (let i = 0; i < out.length; i++) {
    const v = broad[i] + (edge[i] - 0.5) * 0.14;
    // Water pools in hollows: a minority of the surface, with definite edges.
    const t = clamp01((v - 0.55) / 0.11);
    out[i] = t * t * (3 - 2 * t);
  }
  return grey(out, size, 1);
}

/** Scrolled twice at different rates to animate the water surface. */
export function rippleNormal(size = 256) {
  return normalMap(fbm(size, { cells: 9, octaves: 3, seed: 51 }), size, 1.1, 1);
}

/**
 * A lit window seen from the street. Not a flat rectangle of colour: a room has a bright
 * ceiling, a falloff toward the floor, a frame, and usually something standing in it. At
 * this distance that silhouette is the entire difference between "building" and "box".
 */
export function windowPane(size = 64) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d');

  // interior: brightest near the ceiling, falling off downward
  const grd = g.createLinearGradient(0, 0, 0, size);
  grd.addColorStop(0, '#fffaf0');
  grd.addColorStop(0.45, '#ffeccd');
  grd.addColorStop(1, '#6d5436');
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);

  // something in the room, blocking part of the light
  const rnd = mulberry32(size * 7 + 3);
  g.fillStyle = 'rgba(30,20,12,0.55)';
  const bw = size * (0.18 + rnd() * 0.3);
  g.fillRect(size * (0.1 + rnd() * 0.5), size * (0.45 + rnd() * 0.3), bw, size);

  // frame and mullion
  g.strokeStyle = '#14100c';
  g.lineWidth = Math.max(2, size * 0.075);
  g.strokeRect(0, 0, size, size);
  g.lineWidth = Math.max(1, size * 0.035);
  g.beginPath();
  g.moveTo(size * 0.5, 0);
  g.lineTo(size * 0.5, size);
  g.moveTo(0, size * 0.42);
  g.lineTo(size, size * 0.42);
  g.stroke();

  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
