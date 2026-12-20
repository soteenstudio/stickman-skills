// Core math helpers - deterministic and dependency-free.
// Every animation is a pure function of time t (never Math.random), so a
// frame-by-frame render always reproduces the same picture.

// ---------------------------------------------------------------------------
// Scalars
// ---------------------------------------------------------------------------

/** Restrict v to [a, b]. */
export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

/** Linear blend from a to b. */
export const lerp = (a, b, t) => a + (b - a) * t;

/** Position of v inside [a, b] as 0..1 (safe when a == b). */
export const invLerp = (a, b, v) => (b === a ? 0 : (v - a) / (b - a));

/** Map v from [a, b] onto [c, d], optionally clamping. */
export const remap = (v, a, b, c, d, doClamp = true) => {
  const t = invLerp(a, b, v);
  return lerp(c, d, doClamp ? clamp(t) : t);
};

/** Degrees to radians. */
export const deg = (d) => (d * Math.PI) / 180;

/** Hermite S-curve between edges a and b. */
export const smoothstep = (a, b, v) => {
  const t = clamp(invLerp(a, b, v));
  return t * t * (3 - 2 * t);
};

/** Shortest-path interpolation between two angles (radians). */
export const lerpAngle = (a, b, t) => {
  const TAU = Math.PI * 2;
  let delta = (b - a) % TAU;
  if (delta > Math.PI) delta -= TAU;
  if (delta < -Math.PI) delta += TAU;
  return a + delta * t;
};

// ---------------------------------------------------------------------------
// Vectors ([x, y, z] tuples)
// ---------------------------------------------------------------------------

export const v3 = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  },
  lerp: (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)],
  rotY: (p, a) => {
    const c = Math.cos(a), s = Math.sin(a);
    return [p[0] * c + p[2] * s, p[1], p[2] * c - p[0] * s];
  },
  rotX: (p, a) => {
    const c = Math.cos(a), s = Math.sin(a);
    return [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c];
  },
  rotZ: (p, a) => {
    const c = Math.cos(a), s = Math.sin(a);
    return [p[0] * c - p[1] * s, p[0] * s + p[1] * c, p[2]];
  },
};

// ---------------------------------------------------------------------------
// Deterministic randomness
// ---------------------------------------------------------------------------

/**
 * Seeded PRNG (splitmix32). Returns a function whose successive calls yield
 * values in [0, 1). Extras: `.range(lo, hi)`, `.int(lo, hi)` (inclusive) and
 * `.pick(array)`.
 */
export function rng(seed = 1) {
  let state = (seed * 0x9e3779b9) >>> 0 || 0x1234567;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let z = Math.imul(state ^ (state >>> 15), 1 | state);
    z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
  next.range = (lo, hi) => lo + (hi - lo) * next();
  next.int = (lo, hi) => Math.min(hi, Math.floor(lo + (hi - lo + 1) * next()));
  next.pick = (arr) => arr[Math.floor(next() * arr.length)];
  return next;
}

/** Hash a lattice point to a value in [-1, 1]. */
function lattice(n, seed) {
  let h = Math.imul(n | 0, 0x27d4eb2d) ^ Math.imul(seed | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 2147483648 - 1;
}

/** Smooth 1D value noise in [-1, 1] - used for handheld drift and idle sway. */
export function noise1(x, seed = 0) {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return lerp(lattice(i, seed), lattice(i + 1, seed), u);
}

/** Three-octave fractal noise built on noise1. */
export const fbm1 = (x, seed = 0) =>
  noise1(x, seed) * 0.6 + noise1(x * 2.13, seed + 7) * 0.3 + noise1(x * 4.37, seed + 13) * 0.1;

// ---------------------------------------------------------------------------
// Color
// ---------------------------------------------------------------------------

/**
 * Parse a color into [r, g, b] (0..255). Accepts arrays, `rgb()/rgba()`
 * strings, `#rgb`, `#rrggbb` and bare hex.
 */
export function hexToRgb(hex) {
  if (Array.isArray(hex)) return hex;
  const str = String(hex).trim();
  const fn = str.match(/^rgba?\(([^)]+)\)/i);
  if (fn) return fn[1].split(',').slice(0, 3).map((v) => parseFloat(v));
  let h = str.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Format [r, g, b] as a CSS color string. */
export const rgbStr = (c, a = 1) =>
  a >= 1
    ? `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`
    : `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

/** Scale a color's brightness: k < 1 darkens toward black, k > 1 lifts toward white. */
export function shade(hex, k) {
  const c = hexToRgb(hex);
  return rgbStr(c.map((v) => (k <= 1 ? v * k : v + (255 - v) * (k - 1))));
}

/** Blend two colors (t = 0 → a, t = 1 → b). */
export function mixColor(a, b, t) {
  const ca = hexToRgb(a), cb = hexToRgb(b);
  return rgbStr([lerp(ca[0], cb[0], t), lerp(ca[1], cb[1], t), lerp(ca[2], cb[2], t)]);
}
