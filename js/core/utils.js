// js/core/utils.js — math helpers, seeded noise, canvas texture utility.
// Shared contract per SPEC.md. All other modules import these exact names.
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Basic math helpers
// ---------------------------------------------------------------------------

/** Clamp v into the inclusive range [a, b]. */
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** Linear interpolation between a and b by t (t in [0,1] typically). */
export const lerp = (a, b, t) => a + (b - a) * t;

/** Frame-rate independent exponential damping toward b. */
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));

/** Uniform random float in [a, b). */
export const rand = (a, b) => a + Math.random() * (b - a);

/** Uniform random integer in the inclusive range [a, b]. */
export const randInt = (a, b) => Math.floor(a + Math.random() * (b - a + 1));

/** Pick a random element from a non-empty array. */
export const choice = (arr) => arr[Math.floor(Math.random() * arr.length)];

/** Shortest signed difference from angle a to angle b, wrapped to [-PI, PI]. */
export function angleDiff(a, b) {
  const TAU = Math.PI * 2;
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
}

/** Damp angle a toward angle b along the shortest angular path. */
export function dampAngle(a, b, lambda, dt) {
  return a + angleDiff(a, b) * (1 - Math.exp(-lambda * dt));
}

/** Classic smoothstep: 0 below e0, 1 above e1, smooth in between. */
export function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Cubic ease-out: fast start, gentle settle. */
export function easeOutCubic(t) {
  const u = 1 - t;
  return 1 - u * u * u;
}

/** Cubic ease-in: gentle start, fast finish. */
export function easeInCubic(t) {
  return t * t * t;
}

/** Quadratic ease-in-out. */
export function easeInOutQuad(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

/** Back ease-out with overshoot (slight "pop" past the target). */
export function easeOutBack(t) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const u = t - 1;
  return 1 + c3 * u * u * u + c1 * u * u;
}

// ---------------------------------------------------------------------------
// Seeded PRNG + 2D simplex noise (Stefan Gustavson style)
// ---------------------------------------------------------------------------

/**
 * mulberry32: small, fast, high-quality 32-bit seeded PRNG.
 * Returns a function producing floats in [0, 1).
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Gradient table for 2D simplex noise (8 unit-ish directions, Gustavson style).
const GRAD2 = new Float32Array([
  1, 1, -1, 1, 1, -1, -1, -1,
  1, 0, -1, 0, 1, 0, -1, 0,
]);

// F2/G2 constants for 2D simplex.
const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;

/**
 * createNoise2D(seed = 1)
 * Returns a function noise2D(x, y) -> value in roughly [-1, 1].
 * Implements 2D simplex noise with a permutation table shuffled by a seeded
 * PRNG (mulberry32), following Stefan Gustavson's public-domain reference.
 */
export function createNoise2D(seed = 1) {
  const rng = mulberry32(seed);

  // Build a 0..255 permutation table, Fisher–Yates shuffled with seeded rng.
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }

  // Double the table to avoid index wrapping in the hot path.
  const perm = new Uint8Array(512);
  const permMod8 = new Uint8Array(512);
  for (let i = 0; i < 512; i++) {
    perm[i] = p[i & 255];
    permMod8[i] = perm[i] & 7;
  }

  return function noise2D(xin, yin) {
    // Skew the input space to determine which simplex cell we are in.
    const s = (xin + yin) * F2;
    const i = Math.floor(xin + s);
    const j = Math.floor(yin + s);

    // Unskew back to get the cell origin in (x, y) space.
    const t = (i + j) * G2;
    const x0 = xin - (i - t);
    const y0 = yin - (j - t);

    // Determine which triangle of the cell we are in.
    let i1, j1;
    if (x0 > y0) {
      i1 = 1; j1 = 0;
    } else {
      i1 = 0; j1 = 1;
    }

    // Offsets for the middle and last corner.
    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;

    // Hash coordinates of the three simplex corners.
    const ii = i & 255;
    const jj = j & 255;
    const gi0 = permMod8[ii + perm[jj]] * 2;
    const gi1 = permMod8[ii + i1 + perm[jj + j1]] * 2;
    const gi2 = permMod8[ii + 1 + perm[jj + 1]] * 2;

    // Contribution from each corner: (r^2 * r^2) * dot(grad, offset).
    let n0 = 0;
    let n1 = 0;
    let n2 = 0;

    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 > 0) {
      t0 *= t0;
      n0 = t0 * t0 * (GRAD2[gi0] * x0 + GRAD2[gi0 + 1] * y0);
    }

    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 > 0) {
      t1 *= t1;
      n1 = t1 * t1 * (GRAD2[gi1] * x1 + GRAD2[gi1 + 1] * y1);
    }

    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 > 0) {
      t2 *= t2;
      n2 = t2 * t2 * (GRAD2[gi2] * x2 + GRAD2[gi2 + 1] * y2);
    }

    // Scale to approximately [-1, 1].
    return 70 * (n0 + n1 + n2);
  };
}

/**
 * Fractal Brownian motion built from a createNoise2D-style function.
 * Sums `octaves` layers with increasing frequency (lacunarity) and decreasing
 * amplitude (gain), normalized so the result is in about [-1, 1].
 */
export function fbm2D(noiseFn, x, y, octaves = 4, lacunarity = 2, gain = 0.5) {
  let amp = 1;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noiseFn(x * freq, y * freq);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return norm > 0 ? sum / norm : 0;
}

// ---------------------------------------------------------------------------
// Canvas texture helper
// ---------------------------------------------------------------------------

/**
 * makeCanvasTexture(width, height, drawFn)
 * Creates an offscreen canvas, calls drawFn(ctx2d, w, h) to paint it, and
 * returns a THREE.CanvasTexture configured for game use:
 *   colorSpace = THREE.SRGBColorSpace, wrapS/T = RepeatWrapping, anisotropy = 4.
 */
export function makeCanvasTexture(width, height, drawFn) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx2d = canvas.getContext('2d');
  drawFn(ctx2d, width, height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

// ---------------------------------------------------------------------------
// Vector helpers
// ---------------------------------------------------------------------------

/** Horizontal (XZ-plane) distance between two Vector3s, ignoring y. */
export function horizontalDistance(a, b) {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dz * dz);
}