// Keyframe tracks and tween helpers.
// A track can carry numbers, numeric arrays, or objects of numbers/arrays;
// each value is interpolated key by key.

import { clamp, lerp, lerpAngle } from './num.js';
import { getEase } from './curves.js';

/** Recursively blend two keyframe values of the same shape. */
function blend(a, b, t, angleKeys) {
  if (typeof a === 'number') {
    return lerp(a, b, t);
  }
  if (Array.isArray(a)) {
    return a.map((v, i) => lerp(v, b?.[i] ?? v, t));
  }
  if (a && typeof a === 'object') {
    const out: any = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b || {})])) {
      const va = a[k] ?? b[k];
      const vb = b?.[k] ?? a[k];
      out[k] = angleKeys && angleKeys.has(k) && typeof va === 'number'
        ? lerpAngle(va, vb, t)
        : blend(va, vb, t, angleKeys);
    }
    return out;
  }
  // Strings, booleans, nulls: hold the previous value until the segment ends.
  return t < 1 ? a : b;
}

/**
 * Build an interpolated function from keyframes:
 *
 *   track([{ t: 0, v: 0 }, { t: 1, v: 10, ease: 'outBack' }])
 *
 * The `ease` on a keyframe shapes the segment that ENDS at that keyframe.
 * `hold: true` freezes the value until the next keyframe (a hard cut).
 * `opts.angleKeys` lists object keys that must interpolate as angles.
 */
export function track(keys, opts: any = {}) {
  const sorted = [...keys].sort((a, b) => a.t - b.t);
  const angleKeys = opts.angleKeys ? new Set(opts.angleKeys) : null;

  const fn = (t) => {
    if (!sorted.length) return undefined;
    if (t <= sorted[0].t) return sorted[0].v;
    const last = sorted[sorted.length - 1];
    if (t >= last.t) return last.v;

    let i = 0;
    while (i < sorted.length - 2 && sorted[i + 1].t <= t) i++;
    const a = sorted[i], b = sorted[i + 1];
    if (a.hold) return a.v;
    const u = getEase(b.ease || opts.ease || 'inOutCubic')(clamp((t - a.t) / (b.t - a.t)));
    return blend(a.v, b.v, u, angleKeys);
  };
  fn.keys = sorted;
  return fn;
}

/**
 * One-off tween: value between a and b while t travels [t0, t1].
 * `tween(t, 1.0, 1.5, 0, 1, 'outBack')`
 */
export function tween(t, t0, t1, a, b, ease = 'inOutCubic') {
  const u = getEase(ease)(clamp((t - t0) / Math.max(1e-6, t1 - t0)));
  return blend(a, b, u, null);
}

/** Eased progress 0..1 across [t0, t1]. */
export const prog = (t, t0, t1, ease = 'linear') =>
  getEase(ease)(clamp((t - t0) / Math.max(1e-6, t1 - t0)));

/** Fade in over `inDur`, hold, fade out over `outDur` inside [t0, t1]. */
export function envelope(t, t0, t1, inDur = 0.2, outDur = 0.2, ease = 'outCubic') {
  if (t < t0 || t > t1) return 0;
  const rising = prog(t, t0, t0 + inDur, ease);
  const falling = 1 - prog(t, t1 - outDur, t1, 'inCubic');
  return Math.min(rising, falling);
}

/** Overshooting scale-in used when an object appears (0 -> 1 with a bounce). */
export const pop = (t, t0, dur = 0.35) =>
  t < t0 ? 0 : getEase('outBack')(clamp((t - t0) / dur));

/** Damped oscillation for impacts and surprises. */
export const shake = (t, t0, dur = 0.4, amp = 1, freq = 28) => {
  if (t < t0 || t > t0 + dur) return 0;
  const decay = 1 - (t - t0) / dur;
  return Math.sin((t - t0) * freq) * amp * decay * decay;
};

/**
 * Overlapping action / follow-through: a delayed, damped copy of another
 * track. Hair, a held prop, a head tilt or a secondary limb follows the body
 * instead of snapping with it.
 *
 *   const headTilt = follow((t) => hero.state(t).pose.headTilt, { delay: 0.06, damp: 0.35 });
 */
export function follow(source, opts: any = {}) {
  const delay = opts.delay ?? 0.08;
  const damp = opts.damp ?? 0.3;
  return (t) => {
    const now = source(t);
    const past = source(Math.max(0, t - delay));
    return typeof now === 'number' ? now + (past - now) * damp : blend(now, past, damp, opts.angleKeys);
  };
}