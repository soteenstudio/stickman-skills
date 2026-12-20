// Keyframe tracks + tween helpers.
// Track mendukung angka, array angka, dan object berisi angka/array (diinterpolasi per key).
import { clamp, lerp, lerpAngle } from './math.js';
import { getEase } from './easing.js';

function interp(a, b, t, angleKeys) {
  if (typeof a === 'number') return lerp(a, b, t);
  if (Array.isArray(a)) return a.map((v, i) => lerp(v, b[i] ?? v, t));
  if (a && typeof a === 'object') {
    const o = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b || {})])) {
      const va = a[k] ?? b[k], vb = b?.[k] ?? a[k];
      o[k] = angleKeys && angleKeys.has(k) && typeof va === 'number' ? lerpAngle(va, vb, t) : interp(va, vb, t, angleKeys);
    }
    return o;
  }
  return t < 1 ? a : b; // string/bool: step
}

/**
 * track([{t:0, v:0}, {t:1, v:10, ease:'outBack'}])
 * `ease` pada keyframe berlaku untuk segmen yang BERAKHIR di keyframe tersebut.
 * `hold:true` = nilai tetap sampai keyframe berikutnya (lompatan).
 */
export function track(keys, opts = {}) {
  const ks = [...keys].sort((a, b) => a.t - b.t);
  const angleKeys = opts.angleKeys ? new Set(opts.angleKeys) : null;
  const fn = (t) => {
    if (!ks.length) return undefined;
    if (t <= ks[0].t) return ks[0].v;
    if (t >= ks[ks.length - 1].t) return ks[ks.length - 1].v;
    let i = 0;
    while (i < ks.length - 1 && ks[i + 1].t < t) i++;
    const a = ks[i], b = ks[i + 1];
    if (a.hold) return a.v;
    const u = getEase(b.ease || opts.ease || 'inOutCubic')(clamp((t - a.t) / (b.t - a.t)));
    return interp(a.v, b.v, u, angleKeys);
  };
  fn.keys = ks;
  return fn;
}

/** tween(t, 1.0, 1.5, 0, 1, 'outBack') → nilai antara a..b selama [t0,t1]. */
export function tween(t, t0, t1, a, b, ease = 'inOutCubic') {
  const u = getEase(ease)(clamp((t - t0) / Math.max(1e-6, t1 - t0)));
  return interp(a, b, u);
}

/** progress 0..1 dengan easing. */
export const prog = (t, t0, t1, ease = 'linear') => getEase(ease)(clamp((t - t0) / Math.max(1e-6, t1 - t0)));

/** Envelope: naik selama `inDur`, tahan, turun selama `outDur`. */
export function envelope(t, t0, t1, inDur = 0.2, outDur = 0.2, ease = 'outCubic') {
  if (t < t0 || t > t1) return 0;
  const a = prog(t, t0, t0 + inDur, ease);
  const b = 1 - prog(t, t1 - outDur, t1, 'inCubic');
  return Math.min(a, b);
}

/** Pop: overshoot scale untuk kemunculan objek (0 → 1 dengan bounce kecil). */
export const pop = (t, t0, dur = 0.35) => (t < t0 ? 0 : getEase('outBack')(clamp((t - t0) / dur)));

/** Getaran teredam (impact/kaget). */
export const shake = (t, t0, dur = 0.4, amp = 1, freq = 28) => {
  if (t < t0 || t > t0 + dur) return 0;
  const k = 1 - (t - t0) / dur;
  return Math.sin((t - t0) * freq) * amp * k * k;
};
