// Keyframed 3D camera built around "shots".
// A key is either an ORBIT (target + yaw/pitch/dist) or an EXPLICIT pose
// (pos + target). Interpolating orbit keys produces curved, cinematic arcs -
// the backbone of the "change angle inside one environment" style.

import { v3, lerp, lerpAngle, deg, fbm1, clamp } from '../lib/num.js';
import { getEase } from '../lib/curves.js';

export function createCamera3D(world, opts: any = {}) {
  const cam: any = {
    keys: [],
    // Subtle always-on drift so no frame looks frozen.
    handheld: { amp: 0.025, rot: 0.35, freq: 0.32, ...(opts.handheld || {}) },
    shakes: [],
    defaults: { fov: 45, roll: 0, ...(opts.defaults || {}) },
  };

  /** Resolve any target spec into a world point at time t. */
  const resolveTarget = (tgt, t) => {
    if (!tgt) return [0, 1, 0];
    if (Array.isArray(tgt)) return tgt;
    if (tgt.kind === 'character') return world.worldPos(tgt, [0, tgt.height * 0.72, 0]);
    if (typeof tgt === 'string' || tgt.type) return world.worldPos(tgt, [0, 0, 0]);
    return world.worldPos(tgt.obj, tgt.offset || [0, 0, 0]);
  };

  const insertKey = (key) => {
    cam.keys.push(key);
    cam.keys.sort((a, b) => a.t - b.t);
    return cam;
  };

  /**
   * Orbit shot.
   *  yaw   degrees around the target (0 = camera on +Z, 90 = +X)
   *  pitch degrees above the target (positive looks down)
   *  ease  shapes the segment ENDING at this key (default 'camera')
   */
  cam.shot = (t, s) => insertKey({ t, kind: 'orbit', ease: 'camera', ...cam.defaults, ...s });

  /** Explicit camera pose at t: { pos, target, fov, roll, ease }. */
  cam.at = (t, s) => insertKey({ t, kind: 'pos', ease: 'camera', ...cam.defaults, ...s });

  /** Freeze the last key before t for `dur` seconds (a very short beat, handheld still on). */
  cam.hold = (t, dur) => {
    const last = [...cam.keys].reverse().find((k) => k.t <= t);
    if (last) insertKey({ ...last, t: t + dur, ease: 'linear' });
    return cam;
  };

  /** Add a camera shake (impacts, surprises). */
  cam.shake = (t0, dur = 0.4, amp = 0.06, freq = 26) => {
    cam.shakes.push({ t0, dur, amp, freq });
    return cam;
  };

  /** Convert a key into a concrete pose. */
  const keyToPose = (k, t) => {
    const target = resolveTarget(k.target, t);
    if (k.kind === 'pos') return { pos: k.pos, target, fov: k.fov, roll: k.roll };
    const yaw = deg(k.yaw ?? 0);
    const pitch = deg(k.pitch ?? 10);
    const dist = k.dist ?? 4;
    const cp = Math.cos(pitch);
    return {
      pos: [
        target[0] + Math.sin(yaw) * cp * dist,
        target[1] + Math.sin(pitch) * dist,
        target[2] + Math.cos(yaw) * cp * dist,
      ],
      target,
      fov: k.fov,
      roll: k.roll,
    };
  };

  /** Interpolate the two neighbouring keys at time t. */
  const sampleKeys = (t) => {
    const ks = cam.keys;
    if (!ks.length) return { pos: [0, 1.6, 6], target: [0, 1, 0], fov: 45, roll: 0 };
    if (t <= ks[0].t) return keyToPose(ks[0], t);
    if (t >= ks[ks.length - 1].t) return keyToPose(ks[ks.length - 1], t);

    let i = 0;
    while (ks[i + 1].t < t) i++;
    const a = ks[i], b = ks[i + 1];
    const u = getEase(b.ease || 'camera')(clamp((t - a.t) / (b.t - a.t)));

    if (a.kind === 'orbit' && b.kind === 'orbit') {
      // Interpolate in orbit space: angle shortest-path, distance in log
      // space so push-ins feel uniform.
      const k = {
        kind: 'orbit',
        target: v3.lerp(resolveTarget(a.target, t), resolveTarget(b.target, t), u),
        yaw: (lerpAngle(deg(a.yaw ?? 0), deg(b.yaw ?? 0), u) * 180) / Math.PI,
        pitch: lerp(a.pitch ?? 10, b.pitch ?? 10, u),
        dist: Math.exp(lerp(Math.log(a.dist ?? 4), Math.log(b.dist ?? 4), u)),
      };
      const pose = keyToPose(k, t);
      return { ...pose, fov: lerp(a.fov, b.fov, u), roll: lerp(a.roll || 0, b.roll || 0, u) };
    }
    const pa = keyToPose(a, t), pb = keyToPose(b, t);
    return {
      pos: v3.lerp(pa.pos, pb.pos, u),
      target: v3.lerp(pa.target, pb.target, u),
      fov: lerp(pa.fov, pb.fov, u),
      roll: lerp(pa.roll || 0, pb.roll || 0, u),
    };
  };

  cam.sample = (t) => {
    const pose = { ...sampleKeys(t) };

    // Handheld drift: low-frequency FBM on position, aim and roll.
    const h = cam.handheld;
    if (h && h.amp) {
      const f = h.freq;
      pose.pos = v3.add(pose.pos, [
        fbm1(t * f, 1) * h.amp,
        fbm1(t * f, 2) * h.amp * 0.7,
        fbm1(t * f, 3) * h.amp,
      ]);
      pose.target = v3.add(pose.target, [
        fbm1(t * f, 4) * h.amp * 0.6,
        fbm1(t * f, 5) * h.amp * 0.4,
        0,
      ]);
      pose.roll = (pose.roll || 0) + fbm1(t * f * 0.8, 6) * h.rot;
    }

    // Impact shakes decay quadratically.
    for (const s of cam.shakes) {
      if (t < s.t0 || t > s.t0 + s.dur) continue;
      const k = 1 - (t - s.t0) / s.dur;
      const e = k * k * s.amp;
      pose.pos = v3.add(pose.pos, [
        Math.sin((t - s.t0) * s.freq) * e,
        Math.cos((t - s.t0) * s.freq * 1.3) * e,
        0,
      ]);
      pose.roll += Math.sin((t - s.t0) * s.freq * 0.7) * e * 20;
    }
    return pose;
  };
  return cam;
}

/** Camera basis (forward / right / up) for a pose, including roll. */
export function cameraBasis(pose) {
  const f = v3.norm(v3.sub(pose.target, pose.pos));
  let r = v3.cross(f, [0, 1, 0]);
  if (v3.len(r) < 1e-5) r = [1, 0, 0];
  r = v3.norm(r);
  let u = v3.cross(r, f);

  const roll = deg(pose.roll || 0);
  if (roll) {
    const c = Math.cos(roll), s = Math.sin(roll);
    [r, u] = [
      v3.add(v3.mul(r, c), v3.mul(u, s)),
      v3.sub(v3.mul(u, c), v3.mul(r, s)),
    ];
  }
  return { f, r, u };
}
