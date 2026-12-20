// Kamera 3D berbasis keyframe "shot".
// Setiap key bisa berupa ORBIT (target + yaw/pitch/dist) atau EKSPLISIT (pos + target).
// Interpolasi orbit menghasilkan gerakan melengkung (arc) yang terasa sinematik — inti gaya "pindah angle di lingkungan yang sama".
import { v3, lerp, lerpAngle, deg, fbm1, clamp } from '../core/math.js';
import { getEase } from '../core/easing.js';

export function createCamera3D(world, opts = {}) {
  const cam = {
    keys: [],
    handheld: { amp: 0.025, rot: 0.35, freq: 0.32, ...(opts.handheld || {}) }, // gerak hidup halus, jangan 0
    shakes: [],
    defaults: { fov: 45, roll: 0, ...(opts.defaults || {}) },
  };

  const resolveTarget = (tgt, t) => {
    if (!tgt) return [0, 1, 0];
    if (Array.isArray(tgt)) return tgt;
    if (tgt.kind === 'character') return world.worldPos(tgt, [0, tgt.height * 0.72, 0]); // setinggi dada/kepala
    if (typeof tgt === 'string' || tgt.type) return world.worldPos(tgt, [0, 0, 0]);
    // {obj, offset}
    return world.worldPos(tgt.obj, tgt.offset || [0, 0, 0]);
  };

  /**
   * shot(t, {target, yaw, pitch, dist, fov, roll, ease})
   *  yaw: derajat mengelilingi target (0 = kamera di +Z target, 90 = di +X)
   *  pitch: derajat ke atas (positif = kamera lebih tinggi, melihat ke bawah)
   *  ease: easing segmen yang BERAKHIR di key ini (default 'camera')
   */
  cam.shot = (t, s) => { cam.keys.push({ t, kind: 'orbit', ease: 'camera', ...cam.defaults, ...s }); cam.keys.sort((a, b) => a.t - b.t); return cam; };
  /** at(t, {pos, target, fov, roll, ease}) — posisi eksplisit. */
  cam.at = (t, s) => { cam.keys.push({ t, kind: 'pos', ease: 'camera', ...cam.defaults, ...s }); cam.keys.sort((a, b) => a.t - b.t); return cam; };
  /** hold(t, dur): tahan key terakhir sebelum t selama dur detik (diam sangat sebentar, tetap ada handheld). */
  cam.hold = (t, dur) => { const k = [...cam.keys].reverse().find((k) => k.t <= t); if (k) cam.keys.push({ ...k, t: t + dur, ease: 'linear' }); cam.keys.sort((a, b) => a.t - b.t); return cam; };
  /** Guncangan kamera (impact). */
  cam.shake = (t0, dur = 0.4, amp = 0.06, freq = 26) => { cam.shakes.push({ t0, dur, amp, freq }); return cam; };

  const keyToPose = (k, t) => {
    const target = resolveTarget(k.target, t);
    if (k.kind === 'pos') return { pos: k.pos, target, fov: k.fov, roll: k.roll };
    const y = deg(k.yaw ?? 0), p = deg(k.pitch ?? 10), d = k.dist ?? 4;
    const pos = [target[0] + Math.sin(y) * Math.cos(p) * d, target[1] + Math.sin(p) * d, target[2] + Math.cos(y) * Math.cos(p) * d];
    return { pos, target, fov: k.fov, roll: k.roll };
  };

  cam.sample = (t) => {
    const ks = cam.keys;
    let pose;
    if (!ks.length) pose = { pos: [0, 1.6, 6], target: [0, 1, 0], fov: 45, roll: 0 };
    else if (t <= ks[0].t) pose = keyToPose(ks[0], t);
    else if (t >= ks[ks.length - 1].t) pose = keyToPose(ks[ks.length - 1], t);
    else {
      let i = 0; while (ks[i + 1].t < t) i++;
      const a = ks[i], b = ks[i + 1];
      const u = getEase(b.ease || 'camera')(clamp((t - a.t) / (b.t - a.t)));
      if (a.kind === 'orbit' && b.kind === 'orbit') {
        const ta = resolveTarget(a.target, t), tb = resolveTarget(b.target, t);
        const k = {
          kind: 'orbit', target: v3.lerp(ta, tb, u),
          yaw: (lerpAngle(deg(a.yaw ?? 0), deg(b.yaw ?? 0), u) * 180) / Math.PI,
          pitch: lerp(a.pitch ?? 10, b.pitch ?? 10, u),
          dist: Math.exp(lerp(Math.log(a.dist ?? 4), Math.log(b.dist ?? 4), u)),
        };
        pose = { ...keyToPose(k, t), fov: lerp(a.fov, b.fov, u), roll: lerp(a.roll || 0, b.roll || 0, u) };
      } else {
        const pa = keyToPose(a, t), pb = keyToPose(b, t);
        pose = { pos: v3.lerp(pa.pos, pb.pos, u), target: v3.lerp(pa.target, pb.target, u), fov: lerp(pa.fov, pb.fov, u), roll: lerp(pa.roll || 0, pb.roll || 0, u) };
      }
    }
    // handheld drift
    const h = cam.handheld;
    if (h && h.amp) {
      const f = h.freq;
      pose.pos = v3.add(pose.pos, [fbm1(t * f, 1) * h.amp, fbm1(t * f, 2) * h.amp * 0.7, fbm1(t * f, 3) * h.amp]);
      pose.target = v3.add(pose.target, [fbm1(t * f, 4) * h.amp * 0.6, fbm1(t * f, 5) * h.amp * 0.4, 0]);
      pose.roll = (pose.roll || 0) + fbm1(t * f * 0.8, 6) * h.rot;
    }
    for (const s of cam.shakes) {
      if (t >= s.t0 && t <= s.t0 + s.dur) {
        const k = 1 - (t - s.t0) / s.dur, e = k * k * s.amp;
        pose.pos = v3.add(pose.pos, [Math.sin((t - s.t0) * s.freq) * e, Math.cos((t - s.t0) * s.freq * 1.3) * e, 0]);
        pose.roll += Math.sin((t - s.t0) * s.freq * 0.7) * e * 20;
      }
    }
    return pose;
  };
  return cam;
}

/** Basis kamera (forward/right/up) dari pose. */
export function cameraBasis(pose) {
  const f = v3.norm(v3.sub(pose.target, pose.pos));
  let r = v3.cross(f, [0, 1, 0]);
  if (v3.len(r) < 1e-5) r = [1, 0, 0];
  r = v3.norm(r);
  let u = v3.cross(r, f);
  const roll = deg(pose.roll || 0);
  if (roll) {
    const c = Math.cos(roll), s = Math.sin(roll);
    const r2 = v3.add(v3.mul(r, c), v3.mul(u, s)), u2 = v3.sub(v3.mul(u, c), v3.mul(r, s));
    r = r2; u = u2;
  }
  return { f, r, u };
}
