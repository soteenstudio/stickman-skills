// Keyframed 3D camera built around "shots".
// A key is either an ORBIT (target + yaw/pitch/dist) or an EXPLICIT pose
// (pos + target). Interpolating orbit keys produces curved, cinematic arcs -
// the backbone of the "change angle inside one environment" style.

import { v3, lerp, lerpAngle, deg, fbm1, clamp } from '../lib/num.js';
import { getEase } from '../lib/curves.js';

/**
 * Camera quality policy. A shot may never cut a subject at the frame edge,
 * jump-zoom, or land in one frame - `cam.audit()` checks all of it.
 */
export const CAMERA_POLICY = {
  safe: { x: 0.06, top: 0.07, bottom: 0.10 },
  minSegment: 0.24, // s between two camera keys
  maxDistRatio: 2.2, // dolly/zoom factor inside one segment
  maxFovDelta: 14, // degrees inside one segment
  maxYawStep: 150, // degrees
  maxPitchStep: 45, // degrees
  maxTargetJump: 2.0, // m between two unrelated targets
  smoothEases: ['camera', 'cameraSmooth', 'smooth', 'inOutSine', 'inOutCubic', 'inOutQuart', 'outCubic', 'outQuart'],
};

/** Distance at which a subject of `height` fits with `margin` (vertical + horizontal). */
export function fitDistance(height, fovDeg = 45, margin = 0.08,
  opts: { targetFrac?: number; aspect?: number; halfWidth?: number } = {}) {
  const tan = Math.tan(deg(Math.max(10, Math.min(120, fovDeg))) / 2);
  const m = Math.max(0, Math.min(0.45, margin));
  const frac = Math.max(0.05, Math.min(0.95, opts.targetFrac ?? 0.5));
  const h = Math.max(0.05, height);
  const vertical = h * Math.max(frac, 1 - frac) / (tan * (1 - m));
  const aspect = Math.max(0.2, opts.aspect ?? 9 / 16);
  const horizontal = h * (opts.halfWidth ?? 0.3) / (tan * aspect * (1 - m));
  return Math.max(vertical, horizontal) * 1.03; // 3% breathing room against float rounding
}

/**
 * Project a subject (feet position + height) into camera NDC.
 * x/y = center, top/bottom = vertical extent, halfX = horizontal half extent.
 */
export function projectSubject(pose, subject, aspect = 9 / 16) {
  const { f, r, u } = cameraBasis(pose);
  const h = Math.max(0.01, subject.height ?? 1.7);
  const center = [subject.pos[0], subject.pos[1] + h * 0.5, subject.pos[2]];
  const d = v3.sub(center, pose.pos);
  const z = v3.dot(d, f);
  if (z <= 0.05) return { behind: true, z, x: 0, y: 0, top: Infinity, bottom: -Infinity, halfX: Infinity };

  const tan = Math.tan(deg(pose.fov ?? 45) / 2);
  const x = v3.dot(d, r) / (z * tan * aspect);
  const y = v3.dot(d, u) / (z * tan);
  const half = h / 2 / (z * tan);
  const halfX = h * 0.3 / (z * tan * aspect); // visible ink is ~0.6 x height wide
  return { behind: false, z, x, y, top: y + half, bottom: y - half, halfX };
}

/**
 * Framing issues for one camera pose and a list of visible subjects.
 * `opts.primary` (Set of ids) marks the character(s) the shot is aimed at:
 * their clip is an error, while a secondary character that merely crosses the
 * edge is a warning. A subject completely outside the frame is ignored -
 * being off-stage is not a framing bug.
 */
export function frameIssues(pose, subjects, aspect = 9 / 16, margin = CAMERA_POLICY.safe, opts: any = {}) {
  const issues = [];
  const primary = opts.primary ?? new Set();
  for (const s of subjects) {
    const p = projectSubject(pose, s, aspect);
    const id = s.id ?? 'subject';
    const isPrimary = s.role === 'primary' || primary.has(id);
    if (p.behind) {
      if (isPrimary) {
        issues.push({ severity: 'error', code: 'frame.behind', text: id, at: pose.t,
          message: 'subjek di belakang kamera - tidak terlihat sama sekali' });
      }
      continue;
    }

    // Fully outside the frame (or almost touching the lens): intentional
    // off-stage, not a clipping bug. Only the primary subject is forced.
    const outsideX = p.x < -1 || p.x > 1;
    const outsideY = p.y < -1 || p.y > 1;
    if (!isPrimary && (p.z < 0.25 || outsideX || outsideY)) continue;

    const severity = isPrimary ? 'error' : 'warn';
    if (p.top > 1 - margin.top) {
      issues.push({ severity, code: 'frame.clip.top', text: id, at: pose.t,
        message: `kepala terpotong atas (${(p.top * 100).toFixed(0)}% > ${((1 - margin.top) * 100).toFixed(0)}%)` });
    }
    // A close-up legitimately cuts the body at the bottom; a mostly-in-frame
    // subject with the feet just below the margin is a real framing mistake.
    const bodySpan = p.top - p.bottom;
    if (bodySpan < (opts.maxBodySpan ?? 2.4) && p.bottom < -1 + margin.bottom) {
      issues.push({ severity, code: 'frame.clip.bottom', text: id, at: pose.t,
        message: `kaki/tubuh terpotong bawah (${(p.bottom * 100).toFixed(0)}% < ${((-1 + margin.bottom) * 100).toFixed(0)}%)` });
    }
    if (p.x - p.halfX < -1 + margin.x || p.x + p.halfX > 1 - margin.x) {
      issues.push({ severity, code: 'frame.clip.side', text: id, at: pose.t,
        message: 'tubuh terpotong tepi kiri/kanan' });
    }
  }
  return issues;
}

export function createCamera3D(world, opts: any = {}) {
  const cam: any = {
    keys: [],
    aspect: opts.aspect ?? 9 / 16,
    policy: { ...CAMERA_POLICY, ...(opts.policy || {}) },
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

  /** Run fn with every character object placed at its state at time t. */
  const withWorldAt = (t, fn) => {
    const saved = [];
    for (const o of world.objects ?? []) {
      if (o.type !== 'character' || !o.ch) continue;
      saved.push([o, o.pos]);
      o.pos = o.ch.state(t).pos;
    }
    try { return fn(); }
    finally { for (const [o, p] of saved) o.pos = p; }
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

  /**
   * Orbit shot that FITS the subject inside the safe margins.
   *   cam.fit(t, { target: hero, fit: hero, yaw, pitch, fov })
   * `fit` may be a character, a world height (number) or omitted (target).
   * The distance is derived, never guessed, so heads/feet cannot be cut.
   * By default a character target is recentred on the body middle; use
   * `center: false` to keep the chest aim (fit is then bottom-margin driven).
   */
  cam.fit = (t, s: any = {}) => {
    const fov = s.fov ?? cam.defaults.fov ?? 45;
    const subject = s.fit ?? s.target;
    const height = typeof subject === 'number' ? subject : subject?.height ?? subject?.ch?.height ?? 1.7;
    const margin = s.margin !== undefined
      ? Number(s.margin)
      : Math.max(cam.policy.safe.top, cam.policy.safe.bottom, cam.policy.safe.x);

    const center = s.center !== false;
    let target = s.target;
    if (center) {
      const ch = target && typeof target === 'object' && target.kind === 'character'
        ? target
        : typeof target === 'string' ? world.get(target) : null;
      if (ch && ch.kind === 'character') target = { obj: ch, offset: [0, height * 0.5, 0] };
    }

    const { fit, margin: _m, center: _c, ...rest } = s;
    void fit; void _m; void _c;
    return cam.shot(t, {
      ...rest, target, fov,
      dist: fitDistance(height, fov, margin, {
        targetFrac: center ? 0.5 : 0.72,
        aspect: cam.aspect,
      }),
    });
  };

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
    if (b.cut && t < b.t) return keyToPose(a, t); // hard cut: hold A until B starts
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
    const pose = { ...sampleKeys(t), t };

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
  /**
   * Audit of the camera plan: pacing, zoom/FOV jumps, target jumps and live
   * framing of every visible character at each key and midpoint.
   * Returns { ok, issues[] } - `ok` is false when a subject is cut.
   */
  cam.audit = (opts: any = {}) => {
    const policy = { ...cam.policy, ...(opts.policy || {}) };
    const issues = [];
    const keys = cam.keys;
    const duration = opts.duration ?? (keys.length ? keys[keys.length - 1].t : 0);
    const shortAngle = (a, b) => Math.abs(((b - a + 540) % 360) - 180);

    for (let i = 1; i < keys.length; i++) {
      const a = keys[i - 1], b = keys[i];
      if (b.cut) continue; // a hard cut has no interpolation to audit
      const dt = b.t - a.t;
      const at = b.t;
      if (dt < policy.minSegment) {
        issues.push({ severity: 'error', code: 'camera.segment.short', text: `${a.t.toFixed(2)}→${b.t.toFixed(2)}`, at,
          message: `segmen kamera ${dt.toFixed(2)}s < ${policy.minSegment}s - gerak terasa menyentak` });
      }
      const ease = b.ease || 'camera';
      if (ease === 'linear') {
        issues.push({ severity: 'warn', code: 'camera.ease.linear', text: String(at), at, message: 'ease linear - gunakan cameraSmooth / inOutSine' });
      }
      if (ease === 'whip' && dt > 0.6) {
        issues.push({ severity: 'warn', code: 'camera.ease.whip', text: String(at), at, message: 'whip untuk transisi, bukan gerak kamera panjang' });
      }

      if (a.kind === 'orbit' && b.kind === 'orbit') {
        const d0 = Math.max(0.05, a.dist ?? 4), d1 = Math.max(0.05, b.dist ?? 4);
        const ratio = Math.max(d0, d1) / Math.min(d0, d1);
        if (ratio > policy.maxDistRatio) {
          issues.push({ severity: 'warn', code: 'camera.zoom.fast', text: `${d0}→${d1}`, at, message: `zoom ${ratio.toFixed(1)}x dalam ${dt.toFixed(2)}s - pecah jadi 2 kunci` });
        }
        const df = Math.abs((a.fov ?? 45) - (b.fov ?? 45));
        if (df > policy.maxFovDelta) {
          issues.push({ severity: 'warn', code: 'camera.fov.fast', text: `${df}°`, at, message: 'perubahan FOV terlalu besar dalam satu segmen' });
        }
        const dy = shortAngle(a.yaw ?? 0, b.yaw ?? 0);
        if (dy > policy.maxYawStep) {
          issues.push({ severity: 'warn', code: 'camera.yaw.fast', text: `${dy.toFixed(0)}°`, at, message: 'orbit yaw terlalu jauh dalam satu segmen' });
        }
        const dp = Math.abs((a.pitch ?? 10) - (b.pitch ?? 10));
        if (dp > policy.maxPitchStep) {
          issues.push({ severity: 'warn', code: 'camera.pitch.fast', text: `${dp.toFixed(0)}°`, at, message: 'perubahan pitch terlalu besar dalam satu segmen' });
        }
      }
      if (a.kind !== b.kind) {
        issues.push({ severity: 'info', code: 'camera.mix', text: `${a.kind}→${b.kind}`, at, message: 'campur orbit dan pose eksplisit - cek lintasan di stills' });
      }

      const pa = withWorldAt(a.t, () => resolveTarget(a.target, a.t));
      const pb = withWorldAt(b.t, () => resolveTarget(b.target, b.t));
      const jump = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
      if (jump > policy.maxTargetJump) {
        issues.push({ severity: 'warn', code: 'camera.target.jump', text: `${jump.toFixed(1)}m`, at, message: 'target kamera melompat - gunakan kunci perantara' });
      }
    }

    if (keys.length && keys[0].t > 0.5) {
      issues.push({ severity: 'warn', code: 'camera.starts.late', text: String(keys[0].t), at: keys[0].t, message: 'kunci kamera pertama terlambat - frame awal statis' });
    }
    if (keys.length && duration > keys[keys.length - 1].t + 0.5) {
      issues.push({ severity: 'warn', code: 'camera.ends.early', text: String(keys[keys.length - 1].t), at: duration, message: 'kamera berhenti jauh sebelum adegan selesai' });
    }

    // Live framing at every key and segment midpoint.
    const samples = new Set<number>();
    for (let i = 0; i < keys.length; i++) {
      samples.add(keys[i].t);
      if (i + 1 < keys.length) samples.add((keys[i].t + keys[i + 1].t) / 2);
    }
    if (!keys.length) samples.add(0);
    const margin = { ...cam.policy.safe, ...(opts.margin || {}) };

    const markTarget = (tgt, set) => {
      if (!tgt) return;
      if (typeof tgt === 'string') {
        const o = world.get(tgt);
        if (o?.type === 'character') set.add(o.ch.id);
      } else if (tgt.kind === 'character') set.add(tgt.id);
      else if (tgt.obj) markTarget(tgt.obj, set);
    };

    for (const t of [...samples].sort((x, y) => x - y)) {
      if (t < 0 || (duration && t > duration)) continue;
      const pose = withWorldAt(t, () => cam.sample(t));

      // Characters the shot is aimed at: their clipping is an error.
      const primary = new Set<string>();
      let ki = 0;
      while (ki + 1 < keys.length && keys[ki + 1].t <= t) ki++;
      markTarget(keys[ki]?.target, primary);
      // Between two keys the camera is heading to the next target too -
      // unless the next key is a hard cut (the frame still holds the old shot).
      if (ki + 1 < keys.length && !keys[ki + 1].cut && t > keys[ki].t + 1e-6 && t < keys[ki + 1].t - 1e-6) {
        markTarget(keys[ki + 1]?.target, primary);
      }

      const subjects = [];
      for (const o of world.objects ?? []) {
        if (o.type !== 'character' || !o.ch) continue;
        const st = o.ch.state(t);
        if (st.visible === false) continue;
        subjects.push({ id: o.ch.id, pos: st.pos, height: o.ch.height * (st.scale || 1) });
      }
      issues.push(...frameIssues(pose, subjects, cam.aspect, margin, { primary }));
    }

    const seen = new Set();
    const unique = issues.filter((q) => {
      const k = `${q.code}|${q.text}|${q.at !== undefined ? q.at.toFixed(2) : ''}`;
      if (seen.has(k)) return false;
      seen.add(k); return true;
    });
    return { ok: !unique.some((q) => q.severity === 'error'), issues: unique };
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
