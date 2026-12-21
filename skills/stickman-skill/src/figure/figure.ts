// Stickman character renderer (Canvas 2D).
// Used by the 2D stage, the Lite3D billboard renderer and the Babylon.js
// CanvasTexture backend.
//
// Local units: character height ≈ 1.0, feet at y = 0, canvas y axis points
// down. All pose angles are DEGREES measured from "straight down";
// positive rotates toward screen-right (for a character facing right/front).

import { deg, lerp, noise1, shade } from '../lib/num.js';

// ---------------------------------------------------------------------------
// Proportions & palette
// ---------------------------------------------------------------------------

export const DEFAULT_STYLE = {
  headR: 0.19, // head radius relative to height 1
  torsoLen: 0.29,
  torsoW: 0.2,
  upperArm: 0.15,
  foreArm: 0.15,
  thigh: 0.19,
  shin: 0.18,
  line: '#2a1c12', // warm ink - never pure black
  lineW: 0.05, // CHUNKY limb stroke (modern stickman, not a lidi)
  outlineW: 0.02, // head/body outline - same ink family as limbs
  skin: '#f2c49a', // warm skin tone (head + hands)
  body: 'shirt', // 'shirt' (colored torso) | 'stick' (classic line)
  shirt: '#2fa39a',
  pants: '#2e3440', // thigh overlay so the legs read as an outfit
  shirtShade: true,
  rim: null, // rim-light color (e.g. '#9fc4ff') - optional style unification
  belt: null, // e.g. '#1a1a1a'
  buckle: null, // e.g. '#f2c230'
  hands: 'ball', // 'ball' | 'none'
  handColor: '#f2c49a', // skin, outlined with the ink
  feet: '#3a2a20', // shoes, not bare black ovals
  hat: null, // null | 'cap' | 'beanie' | 'helmet' | 'tophat' | 'headband' | 'bandana'
  hatColor: '#2848a8',
  hatAccent: '#f2c230',
  // Hair is a SOLID mass hugging the skull (not strands). Default 'short':
  // 'short' | 'side' | 'pompadour' | 'curly' | 'spiky' | 'messy' | 'bob' |
  // 'long' | 'bun' | 'buzz' | 'bald' | 'strands' (legacy 3-line style)
  hair: 'short',
  hairColor: '#3b2a1e',
  headShape: 'bean', // 'bean' (slightly boxy, wide cheeks - reference style) | 'round'
  glasses: false,
  beard: null, // null | 'full' | 'stubble' | 'mustache'
  beardColor: '#3a2618',
  cheeks: false,
  badge: null,
  backpack: null,
  scale: 1,
};

// ---------------------------------------------------------------------------
// Pose library
// ---------------------------------------------------------------------------
// A pose is { armR:[shoulder, elbow], armL, legR:[hip, knee], legL,
// lean, headTilt, bodyY, squash }.

const poseOf = (over) => ({
  armR: [14, 8], armL: [-14, -8],
  legR: [5, 0], legL: [-5, 0],
  lean: 0, headTilt: 0, bodyY: 0, squash: 1,
  ...over,
});

export const POSES = {
  idle: poseOf({}),
  stand: poseOf({ armR: [6, 4], armL: [-6, -4], legR: [3, 0], legL: [-3, 0] }),
  point: poseOf({ armR: [92, 0], armL: [-10, -6], headTilt: 4 }),
  pointUp: poseOf({ armR: [165, 0], armL: [-12, -8] }),
  wave: poseOf({ armR: [140, 35], armL: [-12, -8] }),
  cheer: poseOf({ armR: [155, 15], armL: [-155, -15], legR: [12, 0], legL: [-12, 0] }),
  shrug: poseOf({ armR: [55, -115], armL: [-55, 115], headTilt: 8 }),
  think: poseOf({ armR: [25, 150], armL: [-35, -100], headTilt: -8 }),
  handsHips: poseOf({ armR: [45, -95], armL: [-45, 95], legR: [10, 0], legL: [-10, 0] }),
  scared: poseOf({ armR: [130, 70], armL: [-130, -70], legR: [16, -10], legL: [-16, 10], lean: -6, bodyY: 0.02 }),
  surprised: poseOf({ armR: [120, 20], armL: [-120, -20], legR: [8, 0], legL: [-8, 0], bodyY: -0.01 }),
  laugh: poseOf({ armR: [30, 80], armL: [-30, -80], lean: -10, headTilt: -12 }),
  sad: poseOf({ armR: [6, 0], armL: [-6, 0], lean: 8, headTilt: 14, bodyY: 0.01 }),
  carry: poseOf({ armR: [80, 20], armL: [70, 25] }),
  push: poseOf({ armR: [85, -10], armL: [78, -5], legR: [25, 0], legL: [-30, 20], lean: 18 }),
  reach: poseOf({ armR: [100, 0], armL: [-20, -10], lean: 10 }),
  sit: poseOf({ armR: [25, 40], armL: [20, 45], legR: [92, -95], legL: [88, -92], bodyY: 0.17 }),
  crouch: poseOf({ armR: [40, 50], armL: [-30, -40], legR: [70, -130], legL: [-55, 120], bodyY: 0.13 }),
  sneak: poseOf({ armR: [60, 60], armL: [40, 70], legR: [30, -40], legL: [-25, 30], lean: 22, bodyY: 0.05 }),
  facepalm: poseOf({ armR: [150, 150], armL: [-14, -8], headTilt: 15 }),
  angry: poseOf({ armR: [30, 60], armL: [-30, -60], legR: [12, 0], legL: [-12, 0], lean: 6 }),
  holdUp: poseOf({ armR: [125, 40], armL: [-14, -8] }), // lifting an object / ticket
  lieDown: poseOf({ armR: [170, 0], armL: [-170, 0], legR: [2, 0], legL: [-2, 0] }),
};

// ---------------------------------------------------------------------------
// Physics-based gait (walk / run)
// ---------------------------------------------------------------------------
// The planted foot stays still on the ground (no sliding), the swing foot is
// lifted and set down ahead, the hips ride an inverted pendulum (highest when
// the stance leg is vertical), and knee angles come from 2-segment IK.
// Character height = 1. The ideal phase is computed from TRAVEL DISTANCE by
// the controller, so steps always match the character's actual speed.

const THIGH = 0.19, SHIN = 0.18, LEG = THIGH + SHIN;

export const GAIT = {
  walk: { step: 0.30, stance: 0.5, lift: 0.07, reach: 0.985, arm: 22, elbow: 12, lean: 4 },
  run: { step: 0.40, stance: 0.34, lift: 0.17, reach: 0.93, arm: 52, elbow: 85, lean: 13, hop: 0.03 },
};

/** Distance covered by one full gait cycle (both legs) for a character height. */
export function gaitStride(name, height = 1) {
  const g = GAIT[name];
  if (!g) return 0;
  return (name === 'walk' ? 2 * g.step : g.step / g.stance) * height;
}

/** 2-segment leg IK: foot at (fx, fy) relative to the hip → [hipAngle, kneeAngle] degrees. */
function solveLegIK(fx, fy) {
  const d = Math.max(1e-4, Math.min(Math.hypot(fx, fy), LEG * 0.9995));
  const base = Math.atan2(fx, fy);
  const hipOff = Math.acos(Math.max(-1, Math.min(1, (THIGH * THIGH + d * d - SHIN * SHIN) / (2 * THIGH * d))));
  const hipAngle = base + hipOff; // knee forward
  const kx = Math.sin(hipAngle) * THIGH, ky = Math.cos(hipAngle) * THIGH;
  const kneeAngle = Math.atan2(fx - kx, fy - ky) - hipAngle;
  return [(hipAngle * 180) / Math.PI, (kneeAngle * 180) / Math.PI];
}

const smooth01 = (u) => u * u * (3 - 2 * u);

/** Foot position for a leg phase q in [0,1) (0 = touchdown). */
function footSample(g, q) {
  if (q < g.stance) {
    // Stance: slide backwards under the body at constant speed.
    return { x: g.step / 2 - g.step * (q / g.stance), lift: 0, stance: true };
  }
  const u = (q - g.stance) / (1 - g.stance);
  return {
    x: -g.step / 2 + g.step * smooth01(u),
    lift: g.lift * Math.sin(Math.PI * u),
    stance: false,
    u,
  };
}

/** Full gait pose at a cycle phase. */
export function gaitPose(name, phase) {
  const g = GAIT[name];
  const p = ((phase % 1) + 1) % 1;
  const R = footSample(g, p);
  const L = footSample(g, (p + 0.5) % 1);
  const legReach = LEG * g.reach;

  // Hip height: pendulum while a foot is planted, parabola while airborne.
  let hip;
  const planted = [R, L].filter((f) => f.stance);
  if (planted.length) {
    hip = Math.min(...planted.map((f) => Math.sqrt(Math.max(0, legReach * legReach - f.x * f.x))));
  } else {
    const h0 = Math.sqrt(legReach * legReach - (g.step / 2) ** 2);
    const flightQ = ((p % 0.5) - g.stance) / (0.5 - g.stance);
    hip = h0 + (g.hop || 0) * Math.sin(Math.PI * Math.max(0, Math.min(1, flightQ)));
  }

  const half = g.step / 2;
  return poseOf({
    legR: solveLegIK(R.x, hip - R.lift),
    legL: solveLegIK(L.x, hip - L.lift),
    armR: [-(R.x / half) * g.arm, g.elbow],
    armL: [-(L.x / half) * g.arm, name === 'run' ? g.elbow : -g.elbow],
    bodyY: LEG - hip,
    lean: g.lean,
    headTilt: (hip - legReach) * 30,
  });
}

/** Ground-contact correction: shift bodyY so the lowest sole sits exactly on the floor (used while blending to/from walk/run). */
export function groundPose(p) {
  const D = Math.PI / 180;
  const soleDrop = (a) =>
    Math.cos(a[0] * D) * THIGH + Math.cos((a[0] + a[1]) * D) * SHIN; // hip → sole, downward
  const lowest = -LEG + (p.bodyY || 0) + Math.max(soleDrop(p.legR), soleDrop(p.legL));
  return { ...p, bodyY: (p.bodyY || 0) - lowest };
}

/** Time-dependent procedural pose. `phase` (cycle) overrides the gait clock when given. */
export function proceduralPose(name, t, speed = 1, phase = null) {
  const ph = t * speed * Math.PI * 2;

  if (name === 'walk' || name === 'run') return gaitPose(name, phase ?? t * speed);

  if (name === 'talk') {
    return poseOf({
      armR: [28 + Math.sin(ph * 0.7) * 22, 40 + Math.sin(ph * 1.3) * 25],
      armL: [-16, -10],
      headTilt: Math.sin(ph * 0.5) * 4,
    });
  }
  if (name === 'panic') {
    return poseOf({
      armR: [140 + Math.sin(ph * 2.2) * 25, 40],
      armL: [-140 + Math.sin(ph * 2.2 + 1) * 25, -40],
      legR: [Math.sin(ph * 2) * 20, -20],
      legL: [-Math.sin(ph * 2) * 20, 20],
      bodyY: -Math.abs(Math.sin(ph * 2)) * 0.03,
    });
  }
  if (name === 'laughHard') {
    return poseOf({
      armR: [30, 85], armL: [-30, -85],
      lean: -12 + Math.sin(ph * 3) * 5,
      headTilt: -14 + Math.sin(ph * 3) * 6,
      bodyY: Math.abs(Math.sin(ph * 3)) * 0.015,
    });
  }
  if (name === 'drill' || name === 'work') {
    return poseOf({
      armR: [80 + Math.sin(ph * 3) * 8, 10],
      armL: [70 + Math.sin(ph * 3 + 1) * 8, 20],
      lean: 8 + Math.sin(ph * 3) * 2,
    });
  }
  return POSES[name] || POSES.idle;
}

/** Blend two poses key by key. */
export function blendPose(a, b, k) {
  const out: any = {};
  for (const key of Object.keys(a)) {
    const va = a[key], vb = b[key] ?? va;
    out[key] = Array.isArray(va) ? va.map((v, i) => lerp(v, vb[i], k)) : lerp(va, vb, k);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Low-level canvas helpers
// ---------------------------------------------------------------------------

/** Stroke a two-segment chain (hip/shoulder → elbow/knee → end) and return its joints. */
function strokeChain(ctx, x, y, a1, a2, l1, l2) {
  const r1 = deg(a1), r2 = deg(a1 + a2);
  const ex = x + Math.sin(r1) * l1, ey = y + Math.cos(r1) * l1;
  const hx = ex + Math.sin(r2) * l2, hy = ey + Math.cos(r2) * l2;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(ex, ey);
  ctx.lineTo(hx, hy);
  ctx.stroke();
  return { elbow: [ex, ey], end: [hx, hy] };
}

/**
 * Like strokeChain, but the upper and lower segments can go to DIFFERENT
 * contexts (body board vs arm board).
 */
function strokeChainSplit(ctxUpper, ctxLower, x, y, a1, a2, l1, l2, color, width) {
  const r1 = deg(a1), r2 = deg(a1 + a2);
  const ex = x + Math.sin(r1) * l1, ey = y + Math.cos(r1) * l1;
  const hx = ex + Math.sin(r2) * l2, hy = ey + Math.cos(r2) * l2;

  if (ctxUpper === ctxLower) {
    ctxUpper.strokeStyle = color;
    ctxUpper.lineWidth = width;
    ctxUpper.beginPath();
    ctxUpper.moveTo(x, y);
    ctxUpper.lineTo(ex, ey);
    ctxUpper.lineTo(hx, hy);
    ctxUpper.stroke();
  } else {
    ctxUpper.strokeStyle = color;
    ctxUpper.lineWidth = width;
    ctxUpper.beginPath();
    ctxUpper.moveTo(x, y);
    ctxUpper.lineTo(ex, ey);
    ctxUpper.stroke();

    ctxLower.strokeStyle = color;
    ctxLower.lineWidth = width;
    ctxLower.beginPath();
    ctxLower.moveTo(ex, ey);
    ctxLower.lineTo(hx, hy);
    ctxLower.stroke();
  }
  return { elbow: [ex, ey], end: [hx, hy] };
}

/** Rounded rectangle path via arcTo. */
function roundRectPath(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const smoothstep = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// Main renderer
// ---------------------------------------------------------------------------

/**
 * Draw a stickman.
 * @param ctx CanvasRenderingContext2D
 * @param x,y FEET position in pixels
 * @param size character height in pixels
 * @param st state: { pose, style, expr:{eyes,mouth,brows,look}, turn(-1..1),
 *           view:'front'|'back', backK, flip, t, talking, blink, seed,
 *           ik:{R:{p,w},L:{p,w}}, hold, part:'all'|'body'|'arms', rotate }
 * @returns joints in pixels (head, handR, handL, chest, hip, feet, headR)
 */
export function drawStickman(ctx, x, y, size, st: any = {}) {
  const S = { ...DEFAULT_STYLE, ...(st.style || {}) };
  const pose = st.pose || POSES.idle;
  const t = st.t || 0;
  const turn = st.turn || 0;
  const back = st.view === 'back';
  const u = size * (S.scale || 1);

  // part: 'all' (default) | 'body' (no arms/held objects) | 'arms' (arms only)
  const part = st.part || 'all';
  const realCtx = ctx;
  const mask = part === 'all' ? null : maskedContext(realCtx); // forwards transforms, swallows drawing
  if (part === 'arms') ctx = mask;

  ctx.save();
  ctx.translate(x, y);
  if (st.flip) ctx.scale(-1, 1);
  if (st.rotate) ctx.rotate(st.rotate);
  ctx.scale(u, u * (pose.squash || 1));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const legLen = S.thigh + S.shin;
  const bob = pose.bodyY || 0;
  const hipY = -legLen + bob;
  ctx.translate(0, hipY);

  const breath = Math.sin(t * 2.4) * 0.004; // idle breathing
  const lean = deg(pose.lean || 0);

  // --- legs (do not follow the lean) ---
  ctx.strokeStyle = S.line;
  ctx.lineWidth = S.lineW;
  const legGap = 0.045;
  const legR = strokeChain(ctx, legGap, 0, pose.legR[0], pose.legR[1], S.thigh, S.shin);
  const legL = strokeChain(ctx, -legGap, 0, pose.legL[0], pose.legL[1], S.thigh, S.shin);

  // Outfit: color the thigh on top of the ink stroke, leaving the dark
  // outline visible around it (reads as pants/shorts, not bare stick legs).
  if (S.pants) {
    ctx.strokeStyle = S.pants;
    ctx.lineWidth = S.lineW * 0.68;
    for (const [leg, sign] of [[legR, 1], [legL, -1]] as Array<[any, number]>) {
      ctx.beginPath();
      ctx.moveTo(sign * legGap, 0);
      ctx.lineTo(leg.elbow[0], leg.elbow[1]);
      ctx.stroke();
    }
  }

  // feet
  ctx.fillStyle = S.feet;
  for (const [leg, sign] of [[legR, 1], [legL, -1]] as Array<[any, number]>) {
    const fx = leg.end[0] + (turn !== 0 ? Math.sign(turn) * 0.02 : sign * 0.012);
    ctx.beginPath();
    ctx.ellipse(fx, leg.end[1] - 0.005, 0.052, 0.03, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // --- upper body (follows the lean) ---
  ctx.save();
  ctx.rotate(lean);
  const torsoTop = -S.torsoLen + breath;
  const shoulderY = torsoTop + 0.06;
  const shoulderX = S.body === 'shirt' ? S.torsoW * 0.42 : 0;

  // Hand IK targets, in character SCREEN units (height 1, (0,0) = feet,
  // y down, x right) - identical to the joints drawStickman returns.
  const ikIn = { ...(st.ik || {}) };
  const scale = S.scale || 1, squash = pose.squash || 1, flipSign = st.flip ? -1 : 1;

  // 'both' holds automatically feed IK.
  for (const hold of (Array.isArray(st.hold) ? st.hold : st.hold ? [st.hold] : [])) {
    if (hold.hand !== 'both' || hold.ik === false) continue;
    if ((hold.from != null && t < hold.from) || (hold.to != null && t > hold.to)) continue;
    const anchor = holdAnchor(S, turn, st.flip, hold);
    const grip = hold.grip ?? 0.1;
    if (!ikIn.R) ikIn.R = { p: [anchor[0] + flipSign * grip, anchor[1]], w: 1 };
    if (!ikIn.L) ikIn.L = { p: [anchor[0] - flipSign * grip, anchor[1]], w: 1 };
    hold._anchor = anchor;
  }

  // Screen units → upper-body local coordinates (after the lean rotation).
  const toLocal = (p) => {
    const lx = (flipSign * p[0]) / scale;
    const ly = p[1] / (scale * squash) - hipY;
    return [
      lx * Math.cos(lean) + ly * Math.sin(lean),
      -lx * Math.sin(lean) + ly * Math.cos(lean),
    ];
  };

  const drawArm = (side) => {
    let angles = side > 0 ? pose.armR : pose.armL;
    let l1 = S.upperArm, l2 = S.foreArm;

    const ik = ikIn[side > 0 ? 'R' : 'L'];
    if (ik && ik.p && (ik.w ?? 1) > 0) {
      const sol = solveArm(side * shoulderX, shoulderY, toLocal(ik.p), l1, l2, side);
      const w = Math.min(1, ik.w ?? 1);
      angles = [lerpAngle(angles[0], sol.a1, w), lerpAngle(angles[1], sol.a2, w)];
      l1 = lerp(l1, sol.l1, w);
      l2 = lerp(l2, sol.l2, w);
    }

    // Split boards: the UPPER arm belongs to the body board (behind the held
    // object), only the lower arm + hand go on the arm board (in front).
    const upperCtx = part === 'arms' ? mask : realCtx;
    const lowerCtx = part === 'body' ? mask : realCtx;
    const joints = strokeChainSplit(upperCtx, lowerCtx, side * shoulderX, shoulderY,
      angles[0], angles[1], l1, l2, S.line, S.lineW);

    if (S.hands === 'ball') {
      const hr = Math.max(0.026, S.lineW * 0.9);
      lowerCtx.fillStyle = S.handColor;
      lowerCtx.strokeStyle = S.line;
      lowerCtx.lineWidth = S.outlineW * 0.8;
      lowerCtx.beginPath();
      lowerCtx.arc(joints.end[0], joints.end[1], hr, 0, Math.PI * 2);
      lowerCtx.fill();
      lowerCtx.stroke();
    }
    return joints;
  };

  // When turned, draw the far arm before the torso and the near arm after.
  const backSide = turn >= 0 ? -1 : 1;
  let armBack = null;
  if (Math.abs(turn) > 0.3) armBack = drawArm(backSide);

  // torso
  if (S.body === 'shirt') {
    const w = S.torsoW * (1 - Math.abs(turn) * 0.25);
    roundRectPath(ctx, -w / 2, torsoTop, w, S.torsoLen + 0.02, w * 0.45);
    ctx.fillStyle = S.shirt;
    ctx.fill();

    if (S.shirtShade) { // side shading on the screen-right edge
      ctx.save();
      ctx.clip();
      ctx.fillStyle = shade(S.shirt, 0.78);
      ctx.fillRect(st.flip ? -w * 0.18 - w : w * 0.18, torsoTop - 0.05, w, S.torsoLen + 0.1);
      ctx.restore();
    }

    ctx.lineWidth = S.outlineW;
    ctx.strokeStyle = S.line;
    ctx.stroke();

    if (S.rim) { // thin rim light on the lit edge, clipped to the torso
      ctx.save();
      ctx.clip();
      ctx.globalAlpha = 0.4;
      ctx.strokeStyle = S.rim;
      ctx.lineWidth = 0.014;
      ctx.beginPath();
      const rimX = (st.flip ? -1 : 1) * w * 0.36;
      ctx.moveTo(rimX, torsoTop + 0.01);
      ctx.lineTo(rimX, torsoTop + S.torsoLen);
      ctx.stroke();
      ctx.restore();
    }

    if (S.backpack && !back) { // strap
      ctx.lineWidth = 0.012;
      ctx.beginPath();
      ctx.moveTo(-w * 0.3, torsoTop + 0.02);
      ctx.lineTo(-w * 0.3, torsoTop + S.torsoLen * 0.7);
      ctx.stroke();
    }

    if (S.belt) {
      ctx.fillStyle = S.belt;
      ctx.fillRect(-w / 2 + 0.004, -0.045, w - 0.008, 0.035);
      if (S.buckle) {
        ctx.fillStyle = S.buckle;
        ctx.fillRect(-0.018 + turn * 0.04, -0.047, 0.036, 0.039);
      }
    }

    if (S.badge && !back) {
      ctx.fillStyle = S.badge;
      ctx.beginPath();
      const bx = (st.flip ? -1 : 1) * w * 0.18 + turn * 0.03;
      const by = torsoTop + 0.1;
      for (let i = 0; i < 10; i++) {
        const rr = i % 2 ? 0.012 : 0.026;
        const an = (i / 10) * Math.PI * 2 - Math.PI / 2;
        ctx.lineTo(bx + Math.cos(an) * rr, by + Math.sin(an) * rr);
      }
      ctx.closePath();
      ctx.fill();
    }
  } else {
    ctx.strokeStyle = S.line;
    ctx.lineWidth = S.lineW;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, torsoTop);
    ctx.stroke();
  }

  let jointR, jointL;
  if (Math.abs(turn) > 0.3) {
    const front = drawArm(-backSide);
    if (backSide > 0) { jointR = armBack; jointL = front; }
    else { jointL = armBack; jointR = front; }
  } else {
    jointR = drawArm(1);
    jointL = drawArm(-1);
  }

  // Held objects (2D, always glued to the hand). hold = object or ARRAY:
  // { hand:'R'|'L'|'both', draw(ctx,{t,u}), from?, to? }
  for (const hold of (Array.isArray(st.hold) ? st.hold : st.hold ? [st.hold] : [])) {
    if ((hold.from != null && t < hold.from) || (hold.to != null && t > hold.to)) continue;
    const at = hold.hand === 'L' ? jointL.end
      : hold.hand === 'both'
        ? (hold._anchor ? toLocal(hold._anchor) : [(jointR.end[0] + jointL.end[0]) / 2, (jointR.end[1] + jointL.end[1]) / 2])
        : jointR.end;
    const hctx = part === 'body' ? mask : realCtx;
    hctx.save();
    hctx.translate(at[0], at[1]);
    hold.draw(hctx, { t, u: 1 });
    hctx.restore();
  }

  // --- head ---
  const hr = S.headR;
  ctx.save();
  ctx.translate(0, torsoTop - hr * 0.82);
  ctx.rotate(deg(pose.headTilt || 0));
  renderHead(ctx, hr, S, { ...st, turn, back, t });
  ctx.restore();

  ctx.restore(); // lean
  ctx.restore(); // main transform

  // Joints in pixels, including the upper-body lean.
  const cl = Math.cos(lean), sl = Math.sin(lean);
  const toPxRaw = (p) => [
    x + (st.flip ? -1 : 1) * p[0] * u,
    y + (p[1] + hipY) * u * (pose.squash || 1),
  ];
  const toPx = (p) => toPxRaw([p[0] * cl - p[1] * sl, p[0] * sl + p[1] * cl]);

  return {
    feet: [x, y],
    hip: toPxRaw([0, 0]),
    chest: toPx([0, -S.torsoLen * 0.6]),
    head: toPx([0, -S.torsoLen - hr * 0.82]),
    handR: jointR ? toPx(jointR.end) : null,
    handL: jointL ? toPx(jointL.end) : null,
    headR: hr * u,
  };
}

// ---------------------------------------------------------------------------
// Head
// ---------------------------------------------------------------------------

function renderHead(ctx, r, S, st) {
  const { turn, back, t } = st;
  const lw = S.outlineW * 1.1;
  // Screen-frame compensation: asymmetric details stay on the same SCREEN side.
  const fl = st.flip ? -1 : 1;
  // b: 0..1 how far the character has turned away (see charView).
  const b = back ? 1 : Math.max(0, Math.min(1, st.backK || 0));

  ctx.strokeStyle = S.line;
  ctx.lineWidth = lw;

  // Bun behind the head.
  if (S.hair === 'bun') {
    ctx.fillStyle = S.hairColor;
    ctx.beginPath();
    ctx.arc(-turn * r * 0.5, -r * 1.06, r * 0.32, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // Back hair layer (long/bob) goes behind the skull.
  if (!back) renderHairBack(ctx, r, S, turn);

  // Skull (bean shape: slightly boxy, wide cheeks, narrower crown).
  headPath(ctx, r, S.headShape);
  ctx.fillStyle = S.skin;
  ctx.fill();

  // Soft cell shading along one side.
  ctx.save();
  ctx.clip();
  ctx.fillStyle = 'rgba(120,130,160,0.13)';
  ctx.beginPath();
  ctx.ellipse(fl * r * 0.35, r * 0.25, r * 0.9, r * 0.9, 0, 0, Math.PI * 2);
  ctx.ellipse(fl * r * 0.05, -r * 0.05, r * 1.0, r * 1.0, 0, 0, Math.PI * 2, true);
  ctx.fill('evenodd');
  ctx.restore();

  headPath(ctx, r, S.headShape);
  ctx.stroke();

  if (S.rim && !back) { // rim light on the head, clipped to its silhouette
    ctx.save();
    headPath(ctx, r, S.headShape, 0.98);
    ctx.clip();
    ctx.globalAlpha = 0.45;
    ctx.strokeStyle = S.rim;
    ctx.lineWidth = r * 0.09;
    ctx.beginPath();
    ctx.arc(-fl * r * 0.3, -r * 0.08, r * 0.98, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  if (back) {
    renderHair(ctx, r, S, 0, true, turn, st.seed, 1, fl);
    renderHat(ctx, r, S, 0, true);
    return;
  }

  // When turning away, face features slide off the head edge (like turning)
  // and get clipped.
  const fx = turn * r * 0.42 + smoothstep(0, 0.7, b) * r * 0.95;
  renderHair(ctx, r, S, fx, false, turn, st.seed, b, fl);

  const faceAlpha = 1 - smoothstep(0.45, 0.7, b);
  if (faceAlpha <= 0.01) {
    renderHat(ctx, r, S, fx, false);
    return;
  }

  ctx.save();
  if (faceAlpha < 1) {
    const ga = typeof ctx.globalAlpha === 'number' ? ctx.globalAlpha : 1;
    ctx.globalAlpha = ga * faceAlpha;
  }
  if (b > 0) { // features crossing the skull edge are clipped
    headPath(ctx, r, S.headShape, 1.02);
    ctx.clip();
  }

  const eyeSpread = r * 0.36 * (1 - Math.abs(turn) * 0.35);
  const e = st.expr || {};

  // Deterministic auto-blink.
  const blinkPhase = (t * 0.31 + (st.seed || 0) * 0.17) % 1;
  const blinking = st.blink !== false && blinkPhase > 0.965;
  const eyes = blinking ? 'closed' : e.eyes || 'normal';

  ctx.fillStyle = S.line;
  ctx.strokeStyle = S.line;
  const eyeY = -r * 0.05;

  // Two eyes → one eye GRADUALLY (the far eye fades, the near one slides to
  // the profile position).
  const sg = Math.sign(turn) || 1;
  const k1 = smoothstep(0.7, 0.95, Math.abs(turn));
  const nearX = fx + sg * (eyeSpread + (r * 0.12 - eyeSpread) * k1);
  const farX = fx - sg * eyeSpread * (1 - 0.5 * k1);
  const eyeXs = sg > 0 ? [farX, nearX] : [nearX, farX];
  const eyeAlphas = sg > 0 ? [1 - k1, 1] : [1, 1 - k1];

  const baseAlpha = typeof ctx.globalAlpha === 'number' ? ctx.globalAlpha : 1;
  const withAlpha = (a, fn) => {
    if (a <= 0.01) return;
    ctx.globalAlpha = baseAlpha * a;
    fn();
    ctx.globalAlpha = baseAlpha;
  };

  eyeXs.forEach((ex, i) => withAlpha(eyeAlphas[i], () => renderEye(ctx, ex, eyeY, r, eyes, S, e.look || [0, 0])));

  if (S.glasses) {
    ctx.lineWidth = lw * 0.75;
    eyeXs.forEach((ex, i) => withAlpha(eyeAlphas[i], () => {
      ctx.beginPath();
      ctx.arc(ex, eyeY, r * 0.2, 0, Math.PI * 2);
      ctx.stroke();
    }));
    withAlpha(1 - k1, () => {
      ctx.beginPath();
      ctx.moveTo(eyeXs[0] + r * 0.2, eyeY);
      ctx.lineTo(eyeXs[1] - r * 0.2, eyeY);
      ctx.stroke();
    });
  }

  const brows = e.brows || (eyes === 'angry' ? 'angry' : null);
  eyeXs.forEach((ex, i) => withAlpha(eyeAlphas[i], () => renderBrows(ctx, [ex], eyeY, r, brows, lw, i === 0 ? -1 : 1)));

  if (S.cheeks) {
    ctx.fillStyle = 'rgba(255,120,130,0.35)';
    eyeXs.forEach((ex, i) => withAlpha(eyeAlphas[i], () => {
      ctx.beginPath();
      ctx.ellipse(ex + (i === 0 ? -r * 0.08 : r * 0.08), eyeY + r * 0.3, r * 0.12, r * 0.07, 0, 0, Math.PI * 2);
      ctx.fill();
    }));
  }

  if (S.beard) renderBeard(ctx, r, S, fx);

  // Mouth: talking opens/closes deterministically from noise.
  let mouth = e.mouth || 'flat';
  if (st.talking) {
    const n = noise1(t * 11, (st.seed || 1) * 3.1);
    mouth = n > 0.15 ? 'open' : n > -0.35 ? 'talkMid' : 'flat';
  }
  renderMouth(ctx, fx, r * 0.42, r, mouth, lw, S);

  ctx.restore();
  renderHat(ctx, r, S, fx, false);
}

// ---------------------------------------------------------------------------
// Face features
// ---------------------------------------------------------------------------

function renderEye(ctx, x, y, r, type, S, look) {
  const lx = (look[0] || 0) * r * 0.06;
  const ly = (look[1] || 0) * r * 0.06;
  ctx.lineWidth = S.outlineW;

  switch (type) {
    case 'closed':
      ctx.beginPath(); ctx.moveTo(x - r * 0.11, y); ctx.lineTo(x + r * 0.11, y); ctx.stroke();
      break;
    case 'happy':
      ctx.beginPath(); ctx.arc(x, y + r * 0.04, r * 0.11, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
      break;
    case 'wide':
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(x, y, r * 0.14, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = S.line;
      ctx.beginPath(); ctx.arc(x + lx, y + ly, r * 0.05, 0, Math.PI * 2); ctx.fill();
      break;
    case 'half': // suspicious / wry
      ctx.beginPath(); ctx.ellipse(x + lx, y + ly + r * 0.02, r * 0.06, r * 0.05, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.moveTo(x - r * 0.12, y - r * 0.02); ctx.lineTo(x + r * 0.12, y - r * 0.02); ctx.stroke();
      break;
    case 'dead':
      ctx.beginPath();
      ctx.moveTo(x - r * 0.08, y - r * 0.08); ctx.lineTo(x + r * 0.08, y + r * 0.08);
      ctx.moveTo(x + r * 0.08, y - r * 0.08); ctx.lineTo(x - r * 0.08, y + r * 0.08);
      ctx.stroke();
      break;
    case 'star':
      ctx.fillStyle = '#f2c230';
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const rr = i % 2 ? r * 0.05 : r * 0.12;
        const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
        ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
      }
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = S.line;
      break;
    default:
      ctx.beginPath(); ctx.ellipse(x + lx, y + ly, r * 0.065, r * 0.085, 0, 0, Math.PI * 2); ctx.fill();
  }
}

function renderBrows(ctx, xs, y, r, type, lw, side = null) {
  if (!type) return;
  ctx.lineWidth = lw * 0.9;
  for (const x of xs) {
    const s = side ?? (xs.length === 2 ? (x === xs[0] ? -1 : 1) : 1);
    ctx.beginPath();
    if (type === 'angry') {
      ctx.moveTo(x - s * r * 0.13, y - r * 0.24); ctx.lineTo(x + s * r * 0.1, y - r * 0.14);
    } else if (type === 'sad' || type === 'worried') {
      ctx.moveTo(x - s * r * 0.13, y - r * 0.15); ctx.lineTo(x + s * r * 0.1, y - r * 0.25);
    } else if (type === 'raised') {
      ctx.arc(x, y - r * 0.12, r * 0.13, Math.PI * 1.2, Math.PI * 1.8);
    } else if (type === 'flat') {
      ctx.moveTo(x - r * 0.13, y - r * 0.2); ctx.lineTo(x + r * 0.13, y - r * 0.2);
    }
    ctx.stroke();
  }
}

function renderMouth(ctx, x, y, r, type, lw, S) {
  ctx.lineWidth = lw * 0.9;
  ctx.strokeStyle = S.line;
  ctx.fillStyle = S.line;
  const w = r * 0.24;
  ctx.beginPath();
  switch (type) {
    case 'smile':
      ctx.arc(x, y - r * 0.12, w, Math.PI * 0.2, Math.PI * 0.8); ctx.stroke();
      break;
    case 'grin':
      ctx.moveTo(x - w, y - r * 0.04);
      ctx.quadraticCurveTo(x, y + r * 0.26, x + w, y - r * 0.04);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#e85a5a';
      ctx.beginPath(); ctx.ellipse(x, y + r * 0.07, w * 0.45, r * 0.05, 0, 0, Math.PI * 2); ctx.fill();
      break;
    case 'open':
      ctx.ellipse(x, y, w * 0.55, r * 0.13, 0, 0, Math.PI * 2); ctx.fill();
      break;
    case 'talkMid':
      ctx.ellipse(x, y, w * 0.5, r * 0.06, 0, 0, Math.PI * 2); ctx.fill();
      break;
    case 'o':
      ctx.ellipse(x, y, r * 0.07, r * 0.09, 0, 0, Math.PI * 2); ctx.fill();
      break;
    case 'frown':
      ctx.arc(x, y + r * 0.16, w * 0.8, Math.PI * 1.2, Math.PI * 1.8); ctx.stroke();
      break;
    case 'smirk':
      ctx.moveTo(x - w * 0.7, y + r * 0.02);
      ctx.quadraticCurveTo(x + w * 0.2, y + r * 0.04, x + w, y - r * 0.08);
      ctx.stroke();
      break;
    case 'wavy':
      ctx.moveTo(x - w, y);
      for (let i = 1; i <= 4; i++) ctx.lineTo(x - w + (i * w) / 2, y + (i % 2 ? -1 : 1) * r * 0.04);
      ctx.stroke();
      break;
    case 'scream':
      ctx.ellipse(x, y + r * 0.06, w * 0.75, r * 0.22, 0, 0, Math.PI * 2); ctx.fill();
      break;
    case 'none':
      break;
    default: // flat
      ctx.moveTo(x - w * 0.6, y); ctx.lineTo(x + w * 0.6, y); ctx.stroke();
  }
}

function renderBeard(ctx, r, S, fx) {
  ctx.fillStyle = S.beardColor;
  if (S.beard === 'full') {
    ctx.beginPath(); ctx.ellipse(fx * 0.6, r * 0.38, r * 0.82, r * 0.6, 0, 0, Math.PI); ctx.fill();
  } else if (S.beard === 'mustache') {
    ctx.beginPath();
    ctx.ellipse(fx - r * 0.1, r * 0.3, r * 0.13, r * 0.05, 0.2, 0, Math.PI * 2);
    ctx.ellipse(fx + r * 0.1, r * 0.3, r * 0.13, r * 0.05, -0.2, 0, Math.PI * 2);
    ctx.fill();
  } else if (S.beard === 'stubble') {
    ctx.fillStyle = 'rgba(60,50,40,0.25)';
    ctx.beginPath(); ctx.ellipse(fx * 0.6, r * 0.45, r * 0.6, r * 0.38, 0, 0, Math.PI); ctx.fill();
  }
}

function renderHat(ctx, r, S, fx, back) {
  if (!S.hat) return;
  const c = S.hatColor;
  ctx.lineWidth = S.outlineW;
  ctx.strokeStyle = S.line;

  if (S.hat === 'cap') { // officer / police cap
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.moveTo(-r * 1.02, -r * 0.55);
    ctx.lineTo(-r * 0.95, -r * 1.05);
    ctx.quadraticCurveTo(0, -r * 1.35, r * 0.95, -r * 1.05);
    ctx.lineTo(r * 1.02, -r * 0.55);
    ctx.closePath(); ctx.fill(); ctx.stroke();

    ctx.fillStyle = shade(c, 0.55);
    ctx.beginPath(); ctx.ellipse(fx * 0.5, -r * 0.55, r * 1.05, r * 0.16, 0, 0, Math.PI); ctx.fill(); ctx.stroke();

    if (!back && S.hatAccent) {
      ctx.fillStyle = S.hatAccent;
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const rr = i % 2 ? r * 0.07 : r * 0.15;
        const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
        ctx.lineTo(fx * 0.6 + Math.cos(a) * rr, -r * 0.85 + Math.sin(a) * rr);
      }
      ctx.closePath(); ctx.fill();
    }
  } else if (S.hat === 'beanie') {
    ctx.fillStyle = c;
    ctx.beginPath(); ctx.ellipse(0, -r * 0.45, r * 1.03, r * 0.75, 0, Math.PI, Math.PI * 2); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = shade(c, 0.8);
    roundRectPath(ctx, -r * 1.05, -r * 0.6, r * 2.1, r * 0.25, r * 0.1); ctx.fill(); ctx.stroke();
  } else if (S.hat === 'helmet') {
    ctx.fillStyle = c;
    ctx.beginPath(); ctx.ellipse(0, -r * 0.35, r * 1.08, r * 0.85, 0, Math.PI, Math.PI * 2); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = shade(c, 1.3);
    ctx.beginPath(); ctx.ellipse(-r * 0.4, -r * 0.8, r * 0.25, r * 0.12, -0.4, 0, Math.PI * 2); ctx.fill();
    if (S.hatAccent) {
      ctx.fillStyle = S.hatAccent;
      ctx.beginPath(); ctx.ellipse(0, -r * 1.25, r * 0.18, r * 0.35, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
  } else if (S.hat === 'tophat') {
    ctx.fillStyle = c;
    ctx.fillRect(-r * 0.55, -r * 1.7, r * 1.1, r * 0.95);
    ctx.strokeRect(-r * 0.55, -r * 1.7, r * 1.1, r * 0.95);
    ctx.beginPath(); ctx.ellipse(0, -r * 0.75, r * 0.95, r * 0.14, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  } else if (S.hat === 'headband' || S.hat === 'bandana') {
    ctx.fillStyle = c;
    ctx.beginPath(); ctx.ellipse(0, -r * 0.55, r * 0.98, r * 0.18, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    if (S.hat === 'bandana') {
      ctx.beginPath(); ctx.ellipse(0, -r * 0.78, r * 0.86, r * 0.3, 0, Math.PI, Math.PI * 2); ctx.fill();
    }
  }
}

// ---------------------------------------------------------------------------
// Hair (solid mass)
// ---------------------------------------------------------------------------

const BACK_HAIR_Y = 0.5; // back-view hairline (nape), relative to r

const hairStyleOf = (S) => (S.hair === 'tuft' ? 'short' : S.hair); // legacy name

/**
 * Hair growth line (y relative to r) at horizontal position xr:
 * lower y = higher up (canvas y points down).
 */
function hairlineY(style, xr, turn, back, seed, xh = xr, b = 0, fl = 1) {
  if (back) return BACK_HAIR_Y;
  const a = Math.abs(xr);
  const xs = xr * fl; // SCREEN frame: the parting never flips with the character
  let y;
  if (a < 0.68) y = -0.52 - 0.14 * (a / 0.68) ** 2;
  else y = -0.66 + ((a - 0.68) / 0.3) * 0.62; // sideburns descend at the sides

  if (style === 'side') y += 0.16 * Math.max(-1, Math.min(1, xs * 1.6)) - 0.04; // swept fringe
  else if (style === 'buzz') y -= 0.08;
  else if (style === 'bob' || style === 'long') y = a < 0.78 ? -0.42 - 0.04 * Math.cos(xr * 9) : -0.42 + (a - 0.78) * 4;
  else if (style !== 'pompadour') y += 0.035 * Math.sin(xs * 10 + seed); // uneven fringe tips
  if (style === 'pompadour') y -= 0.05;

  // The BACK of the skull (behind the ear, opposite the facing direction) is
  // covered as the character turns. xh is relative to the HEAD CENTER (not the
  // face), so eyes and face are never covered.
  if (turn) {
    const q = -xh * Math.sign(turn);
    y += Math.abs(turn) * (0.4 - y) * smoothstep(0.2, 0.62, q);
  }
  // Turning away from the camera closes the hair onto the head gradually.
  if (b > 0) y += (BACK_HAIR_Y - y) * smoothstep(0, 0.85, b);
  return y;
}

/** Solid hair shell around the crown with a growth line and a soft highlight. */
function renderHair(ctx, r, S, fx, back, turn = 0, seed = 1, b = 0, fl = 1) {
  const style = hairStyleOf(S);
  if (!style || style === 'bald' || style === 'none') return;
  if (style === 'strands') { renderLegacyStrands(ctx, r, S, back); return; }
  if (style === 'messy' && S._legacyMessy) { renderLegacyStrands(ctx, r, S, back); return; }

  const col = S.hairColor;
  const shape = S.headShape;
  const lw = S.outlineW * 1.1;
  const grow = style === 'buzz' ? 1.025 : style === 'curly' ? 1.1 : style === 'messy' ? 1.08 : 1.05;
  const sd = (seed % 7) * 0.9;

  // Outer hair contour.
  const outer = (c) => {
    c.beginPath();
    const N = 96;
    for (let i = 0; i < N; i++) {
      const th = (i / N) * Math.PI * 2;
      const tn = fl < 0 ? Math.PI - th : th; // texture frame follows the SCREEN
      let k = grow;
      if (style === 'curly') k += 0.05 * Math.cos(tn * 13 + sd);
      if (style === 'messy') k += 0.04 * Math.sin(tn * 7 + sd) + 0.03 * Math.sin(tn * 17);
      if (style === 'spiky' && Math.sin(th) < -0.1) k += 0.16 * Math.max(0, Math.sin(tn * 11 + sd)) ** 2 * Math.abs(Math.sin(th));
      const p = headPt(r, th, shape, k);
      i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]);
    }
    c.closePath();
  };

  // Region above the growth line.
  const above = (c) => {
    c.beginPath();
    const x0 = -r * 1.6, x1 = r * 1.6, n = 48;
    for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n;
      const y = hairlineY(style, (x - fx) / r, turn, back, sd, x / r, b, fl) * r;
      i ? c.lineTo(x, y) : c.moveTo(x, y);
    }
    c.lineTo(x1, -r * 2.6);
    c.lineTo(x0, -r * 2.6);
    c.closePath();
  };

  ctx.save();

  // Pompadour: a volume wave above the forehead.
  if (style === 'pompadour') {
    ctx.fillStyle = col;
    ctx.strokeStyle = S.line;
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.ellipse(fx * 0.6 + turn * r * 0.15, -r * 0.92, r * 0.78, r * 0.36, turn * 0.15, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  ctx.save();
  above(ctx);
  ctx.clip();
  outer(ctx);
  ctx.fillStyle = col;
  ctx.fill();

  // Highlight and cell shadow inside the hair mass.
  ctx.save();
  outer(ctx);
  ctx.clip();
  ctx.fillStyle = shade(col, 1.35);
  ctx.globalAlpha = 0.55;
  ctx.beginPath(); ctx.ellipse(fx * 0.4 - fl * r * 0.25, -r * 0.82, r * 0.42, r * 0.12, -0.35 * fl, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = shade(col, 0.75);
  ctx.beginPath(); ctx.ellipse(fl * r * 0.55, -r * 0.25, r * 0.6, r * 0.8, 0, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  ctx.strokeStyle = S.line;
  ctx.lineWidth = lw;
  outer(ctx);
  ctx.stroke();
  ctx.restore();

  // Growth line (fringe edge) inside the contour.
  ctx.save();
  outer(ctx);
  ctx.clip();
  ctx.strokeStyle = S.line;
  ctx.lineWidth = lw;
  ctx.beginPath();
  for (let i = 0; i <= 48; i++) {
    const x = -r * 1.6 + (r * 3.2 * i) / 48;
    const y = hairlineY(style, (x - fx) / r, turn, back, sd, x / r, b, fl) * r;
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  }
  ctx.stroke();
  ctx.restore();

  if (style === 'bun') {
    ctx.fillStyle = col;
    ctx.strokeStyle = S.line;
    ctx.lineWidth = lw;
    ctx.beginPath(); ctx.arc(-turn * r * 0.5, -r * 1.12, r * 0.3, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

/** Back hair layer falling to the shoulders for 'long' and 'bob' - drawn BEFORE the head. */
function renderHairBack(ctx, r, S, turn) {
  const style = hairStyleOf(S);
  if (style !== 'long' && style !== 'bob') return;
  const len = style === 'long' ? 1.45 : 0.55;
  const wd = style === 'long' ? 1.08 : 1.07;

  ctx.save();
  ctx.fillStyle = shade(S.hairColor, 0.85);
  ctx.strokeStyle = S.line;
  ctx.lineWidth = S.outlineW * 1.1;
  ctx.beginPath();
  ctx.moveTo(-r * wd, -r * 0.2);
  ctx.quadraticCurveTo(-r * (wd + 0.08), r * len * 0.7, -r * (wd - 0.1) - turn * r * 0.2, r * len);
  ctx.lineTo(r * (wd - 0.1) - turn * r * 0.2, r * len);
  ctx.quadraticCurveTo(r * (wd + 0.08), r * len * 0.7, r * wd, -r * 0.2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** Legacy three-strand hair (kept for 'strands' and old messy styles). */
function renderLegacyStrands(ctx, r, S, back) {
  ctx.strokeStyle = S.hairColor;
  ctx.fillStyle = S.hairColor;
  ctx.lineWidth = S.outlineW * 1.2;
  if (S.hair === 'tuft' || S.hair === 'spiky') {
    const n = S.hair === 'spiky' ? 5 : 3;
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (i - (n - 1) / 2) * 0.28;
      const bx = Math.cos(a) * r * 0.95, by = Math.sin(a) * r * 0.95;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.quadraticCurveTo(bx + r * 0.1, by - r * 0.25, bx + r * 0.18 * (i - 1), by - r * 0.3);
      ctx.stroke();
    }
  } else if (S.hair === 'messy') {
    ctx.beginPath(); ctx.ellipse(0, -r * 0.72, r * 0.8, r * 0.35, 0, Math.PI, Math.PI * 2); ctx.fill();
  }
}

// ---------------------------------------------------------------------------
// Arm IK, facing, head shape
// ---------------------------------------------------------------------------

const RAD_TO_DEG = 180 / Math.PI;

/** Interpolate angles along the shortest arc. */
function lerpAngle(a, b, k) {
  const d = ((b - a + 540) % 360) - 180;
  return a + d * k;
}

/** Default two-hand grip anchor: in front of the chest, slightly toward the facing side (screen units). */
export function holdAnchor(S, turn, flip, hd: any = {}) {
  if (hd.at) return hd.at;
  const legLen = S.thigh + S.shin;
  const sc = S.scale || 1;
  const dir = flip ? -1 : 1;
  return [dir * Math.abs(turn) * 0.13 * sc, -(legLen + S.torsoLen * 0.42) * sc];
}

/**
 * 2-segment arm IK: [shoulder, elbow] angles (degrees, limb convention) that
 * land the hand on the target. The arm may stretch up to 1.35x for cartoon
 * reach. The elbow is biased outward/down.
 */
export function solveArm(sx, sy, tgt, l1, l2, side) {
  const dx = tgt[0] - sx;
  const dy = tgt[1] - sy;
  let D = Math.hypot(dx, dy) || 1e-6;

  let stretch = 1;
  if (D > (l1 + l2) * 0.999) stretch = Math.min(1.35, D / ((l1 + l2) * 0.999));
  const L1 = l1 * stretch, L2 = l2 * stretch;
  D = Math.min(D, (L1 + L2) * 0.999);
  D = Math.max(D, Math.abs(L1 - L2) + 1e-4);

  const base = Math.atan2(dx, dy);
  const A = Math.acos(Math.max(-1, Math.min(1, (L1 * L1 + D * D - L2 * L2) / (2 * L1 * D))));
  const B = Math.acos(Math.max(-1, Math.min(1, (L1 * L1 + L2 * L2 - D * D) / (2 * L1 * L2))));

  let best = null;
  for (const sgn of [1, -1]) {
    const a1 = base + sgn * A;
    const a2 = -sgn * (Math.PI - B);
    const ex = sx + Math.sin(a1) * L1;
    const ey = sy + Math.cos(a1) * L1;
    const score = ex * side + ey * 0.35; // elbow out from the body and slightly down
    if (!best || score > best.score) best = { score, a1: a1 * RAD_TO_DEG, a2: a2 * RAD_TO_DEG };
  }
  return { a1: best.a1, a2: best.a2, l1: L1, l2: L2 };
}

/**
 * Facing relative to the camera → drawing parameters.
 * front = cos(angle between facing and camera direction), side = screen-right component.
 *
 * mode 'front' (DEFAULT, reference style): face and body are ALWAYS drawn
 *   front-on (turn 0) - the camera may move but the face and hair never
 *   shift or get cut. Only when the character truly faces AWAY (angle >
 *   ~125°, front < -0.58) does it hard-cut to a back view without eyes or
 *   mouth. flip (left/right) only mirrors the pose direction; asymmetric
 *   details are compensated inside drawStickman.
 * mode 'free': gradual turn following the camera (profile, 3/4 back) for
 *   scenes that really need a side view.
 */
export function charView(front, side, mode = 'front') {
  if (mode !== 'free') {
    const back = front < -0.58;
    return { turn: 0, backK: 0, flip: side < 0, view: back ? 'back' : 'front' };
  }

  const phi = Math.atan2(Math.abs(side), front); // 0 front … π/2 profile … π back
  const back = phi <= Math.PI / 2 ? 0 : Math.min(1, (phi - Math.PI / 2) / (Math.PI / 2 * 0.9));
  const t0 = Math.min(1, Math.abs(side) * 1.1);
  const turn = phi <= Math.PI / 2 ? t0 : 1 + (t0 * 0.5 - 1) * smoothstep(0.3, 1, back);
  return { turn, backK: back, flip: side < 0, view: back >= 0.97 ? 'back' : 'front' };
}

/** Skull contour point at angle th (0 right, π/2 down - canvas y is down). */
export function headPt(r, th, shape = 'bean', k = 1) {
  const c = Math.cos(th), s = Math.sin(th);
  if (shape === 'round') return [c * r * k, s * r * 0.97 * k];

  const n = 2.45; // superellipse exponent - slightly boxy
  const x = Math.sign(c) * Math.pow(Math.abs(c), 2 / n);
  const y = Math.sign(s) * Math.pow(Math.abs(s), 2 / n);
  // Wide cheeks, narrower crown.
  const w = 1 + 0.07 * Math.max(0, s) * (1 - Math.max(0, s) * 0.6) - 0.07 * Math.max(0, -s);
  return [x * r * 0.95 * w * k, y * r * 1.03 * k];
}

/** Path of the skull contour. */
export function headPath(ctx, r, shape = 'bean', k = 1) {
  ctx.beginPath();
  const N = 72;
  for (let i = 0; i < N; i++) {
    const p = headPt(r, (i / N) * Math.PI * 2, shape, k);
    i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]);
  }
  ctx.closePath();
}

// ---------------------------------------------------------------------------
// Masked context (split character boards)
// ---------------------------------------------------------------------------

const TRANSFORM_OPS = new Set([
  'save', 'restore', 'translate', 'rotate', 'scale', 'setTransform',
  'getTransform', 'transform', 'resetTransform',
]);

const SWALLOWED = { addColorStop() {}, width: 0 };

/**
 * A "mask" context: transform calls are forwarded to the real canvas (so
 * joint math stays correct) while every drawing call is swallowed.
 */
function maskedContext(real) {
  return new Proxy({}, {
    get: (_target, key) => {
      if (TRANSFORM_OPS.has(key as string)) return real[key].bind(real);
      return typeof real[key] === 'function' ? () => SWALLOWED : real[key];
    },
    set: () => true,
  });
}
