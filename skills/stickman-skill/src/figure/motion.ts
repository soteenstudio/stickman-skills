// Character controller: a time-indexed schedule for pose, expression,
// speech, position and facing. Shared verbatim by the 2D and 3D engines.

import { POSES, proceduralPose, blendPose, DEFAULT_STYLE, gaitStride, groundPose } from './figure.js';
import { track } from '../lib/tracks.js';
import { clamp, lerp } from '../lib/num.js';
import { getEase } from '../lib/curves.js';

let _uid = 1;

export function createCharacter(opts: any = {}) {
  const ch: any = {
    kind: 'character',
    id: opts.id || `char${_uid}`,
    seed: opts.seed ?? _uid++,
    style: { ...DEFAULT_STYLE, ...(opts.style || {}) },
    height: opts.height ?? 1.7, // world height (m) in 3D, px in 2D

    actions: [{ t: -1e9, pose: opts.pose || 'idle', blend: 0, speed: opts.speed || 1 }],
    faces: [{ t: -1e9, eyes: 'normal', mouth: 'flat', ...(opts.expr || {}) }],
    talkRanges: [],

    posTrack: null, yawTrack: null, scaleTrack: null, visTrack: null,
    pos: opts.pos || [0, 0, 0],
    yaw: opts.yaw ?? 0, // degrees; 0 faces +Z (toward the default camera)
    hold: opts.hold || null,
    shadow: opts.shadow !== false,
    visible: opts.visible ?? true,
    extra: opts.extra || null, // callback(ctx, joints, t) for custom drawing
    reaches: [], // hand IK targets, see ch.reach()

    // Face direction mode:
    //   'front' (default, reference style) - face always looks forward and the
    //            hair stays put; a back view is a hard cut.
    //   'free'  - gradual turn following the camera angle (profile, 3/4 back).
    facing: opts.facing || 'front',
    // (3D) how far the character board is pulled toward the camera (m);
    // default 0.16 x height.
    boardPull: opts.boardPull,
  };

  // ---------------------------------------------------------------------
  // Hand reaches (IK)
  // ---------------------------------------------------------------------

  /**
   * Reach/touch a world point (IK): pen on paper, door handle, button,
   * object on a table.
   * [{ hand:'R'|'L'|'both', target:[x,y,z]|obj|id|{obj,offset}|(t)=>[x,y,z],
   *    from, to, blend:0.2, grip:0.12 }]
   * The character board is pulled to the target depth so the hand draws in
   * front of the touched surface.
   */
  ch.reach = (list) => {
    ch.reaches.push(...list.map((r) => ({ blend: 0.2, ...r })));
    return ch;
  };

  /** Active reaches at time t, each with a 0..1 easing weight w. */
  ch.reachAt = (t) => {
    const out = [];
    for (const r of ch.reaches) {
      const a = r.from ?? -1e9, b = r.to ?? 1e9;
      if (t < a || t > b) continue;
      const blend = Math.max(1e-3, r.blend);
      const w = Math.min(1, r.from == null ? 1 : (t - a) / blend,
                        r.to == null ? 1 : (b - t) / blend);
      out.push({ ...r, w: getEase('inOutSine')(Math.max(0, w)) });
    }
    return out;
  };

  // ---------------------------------------------------------------------
  // Schedules
  // ---------------------------------------------------------------------

  /** Pose schedule: [{t, pose:'walk', blend:0.25, speed:1.6}] */
  ch.act = (list) => {
    ch.actions.push(...list.map((a) => ({ blend: 0.25, speed: 1, ...a })));
    ch.actions.sort((a, b) => a.t - b.t);
    return ch;
  };

  /** Expression schedule: [{t, eyes, mouth, brows, look:[x,y], blend}] - omitted keys inherit. */
  ch.face = (list) => {
    ch.faces.push(...list.map((f) => ({ blend: 0.15, ...f })));
    ch.faces.sort((a, b) => a.t - b.t);
    // Two expression keys closer than 60 ms read as a flicker: keep the last.
    for (let i = ch.faces.length - 1; i > 0; i--) {
      if (ch.faces[i].t - ch.faces[i - 1].t < 0.06) ch.faces.splice(i - 1, 1);
    }
    return ch;
  };

  /** Speech ranges [[t0,t1], ...] - the mouth moves automatically inside them. */
  ch.talk = (ranges) => {
    ch.talkRanges.push(...ranges);
    return ch;
  };

  /** Position keys: [{t, v:[x,y,z], ease}] */
  ch.move = (keys) => {
    ch.posTrack = track([{ t: -1e9, v: ch.pos }, ...keys].sort((a, b) => a.t - b.t));
    return ch;
  };

  /** Facing keys (degrees): [{t, v:90}] */
  ch.turn = (keys) => {
    ch.yawTrack = track([{ t: -1e9, v: ch.yaw }, ...keys]);
    return ch;
  };

  ch.scaleKeys = (keys) => {
    ch.scaleTrack = track(keys);
    return ch;
  };

  /** Visibility keys: [{t, v:true|false}] */
  ch.show = (keys) => {
    ch.visTrack = (t) => {
      let v = ch.visible;
      for (const k of keys) if (t >= k.t) v = k.v;
      return v;
    };
    return ch;
  };

  // ---------------------------------------------------------------------
  // Gait phase from actual travel distance
  // ---------------------------------------------------------------------
  // The planted foot must not slide and the step rhythm must follow the real
  // speed (slow during ease-in/out, stopped when the character stops).
  // If the action never translates (walking in place), phase falls back to
  // time x speed.

  const horiz = (a, b) => (a.length >= 3 ? Math.hypot(b[0] - a[0], b[2] - a[2]) : Math.abs(b[0] - a[0]));
  const DT = 1 / 120;

  const gaitPhase = (act, t, idx) => {
    if (!ch.posTrack || (act.pose !== 'walk' && act.pose !== 'run') || act.t < -1e8) return null;
    if (!act._gait) {
      const tEnd = idx + 1 < ch.actions.length ? ch.actions[idx + 1].t + 1 : act.t + 60;
      act._gait = { cum: [0], t0: act.t, prev: ch.posTrack(act.t), moved: null, tEnd };
    }
    const G = act._gait;

    if (G.moved === null) { // does this action actually translate?
      let total = 0, q = ch.posTrack(G.t0);
      for (let x = G.t0 + 0.05; x <= Math.min(G.tEnd, G.t0 + 30); x += 0.05) {
        const r = ch.posTrack(x);
        total += horiz(q, r);
        q = r;
      }
      G.moved = total > 0.03 * ch.height;
    }
    if (!G.moved) return null;

    const x = Math.max(0, (t - G.t0) / DT), i0 = Math.floor(x);
    while (G.cum.length <= i0 + 1) {
      const k = G.cum.length;
      const r = ch.posTrack(G.t0 + k * DT);
      G.cum.push(G.cum[k - 1] + horiz(G.prev, r));
      G.prev = r;
    }
    const dist = G.cum[i0] + (G.cum[i0 + 1] - G.cum[i0]) * (x - i0);
    const scale = ch.scaleTrack ? ch.scaleTrack(t) : 1;
    return dist / gaitStride(act.pose, ch.height * scale);
  };

  // ---------------------------------------------------------------------
  // Sampling
  // ---------------------------------------------------------------------

  /** Pose at time t, blended with the previous action during its blend window. */
  ch.poseAt = (t) => {
    let i = 0;
    while (i < ch.actions.length - 1 && ch.actions[i + 1].t <= t) i++;
    const cur = ch.actions[i];
    const curPose = typeof cur.pose === 'object'
      ? cur.pose
      : proceduralPose(cur.pose, t, cur.speed, gaitPhase(cur, t, i));

    if (i === 0 || cur.blend <= 0) return curPose;
    const k = clamp((t - cur.t) / cur.blend);
    if (k >= 1) return curPose;

    const prev = ch.actions[i - 1];
    const prevPose = typeof prev.pose === 'object'
      ? prev.pose
      : proceduralPose(prev.pose, t, prev.speed, gaitPhase(prev, t, i - 1));
    const mixed = blendPose(prevPose, curPose, getEase('inOutCubic')(k));

    // When blending into or out of walk/run, keep the lowest sole on the
    // ground so the character neither sinks nor floats.
    const gaitInvolved = ['walk', 'run'].includes(cur.pose) || ['walk', 'run'].includes(prev.pose);
    return gaitInvolved ? groundPose(mixed) : mixed;
  };

  /** Accumulated expression state at time t, blended over `blend` seconds. */
  ch.exprAt = (t) => {
    const faces = ch.faces;
    if (!faces.length || faces[0].t > t) return {};

    // Cumulative inheritance: each key only overrides what it declares.
    const cum = [];
    let acc = {};
    for (const f of faces) {
      const { t: _t, blend: _b, ...rest } = f;
      void _t; void _b;
      acc = { ...acc, ...rest };
      cum.push(acc);
    }

    let i = 0;
    while (i < faces.length - 1 && faces[i + 1].t <= t) i++;
    const cur = cum[i];
    if (i === 0) return { ...cur };

    const k = clamp((t - faces[i].t) / Math.max(0.04, faces[i].blend ?? 0.15));
    if (k >= 1) return { ...cur };

    const e = getEase('inOutSine')(k);
    const prev = cum[i - 1];
    const out = { ...prev };
    for (const key of new Set([...Object.keys(prev), ...Object.keys(cur)])) {
      const a = prev[key], b = cur[key];
      if (Array.isArray(b) && b.every((v) => typeof v === 'number')) {
        const aa = Array.isArray(a) ? a : b.map(() => 0);
        out[key] = b.map((v, j) => lerp(aa[j] ?? 0, v, e));
      } else if (typeof b === 'number') {
        out[key] = lerp(typeof a === 'number' ? a : 0, b, e);
      } else if (b !== undefined) out[key] = e >= 0.5 ? b : a;
      else out[key] = a;
    }
    return out;
  };

  /** Is the character speaking at time t? */
  ch.talkingAt = (t) => ch.talkRanges.some(([a, b]) => t >= a && t <= b);

  /** Full state at time t (consumed by every renderer backend). */
  ch.state = (t) => ({
    pose: ch.poseAt(t),
    expr: ch.exprAt(t),
    talking: ch.talkingAt(t),
    pos: ch.posTrack ? ch.posTrack(t) : ch.pos,
    yaw: ch.yawTrack ? ch.yawTrack(t) : ch.yaw,
    scale: ch.scaleTrack ? ch.scaleTrack(t) : 1,
    visible: ch.visTrack ? ch.visTrack(t) : ch.visible,
    style: ch.style,
    seed: ch.seed,
    t,
    hold: ch.hold,
    reach: ch.reaches.length ? ch.reachAt(t) : null,
  });

  return ch;
}

export { POSES };
