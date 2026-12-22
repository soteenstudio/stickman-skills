// Backend-neutral 3D world (scene graph).
// The same data is rendered by Lite3D (Canvas) or Babylon.js (WebGL).
// Units: meters. Axes: X right, Y up, Z toward the default camera.
// Rotations are DEGREES [rx, ry, rz], applied Z → X → Y.

import { v3, deg, rng } from '../lib/num.js';
import { createCharacter } from '../figure/motion.js';
import { drawStickman, holdAnchor, charView } from '../figure/figure.js';
import { cameraBasis } from '../view/camera.js';

// A canvas stand-in that never draws: used to compute stickman joint
// positions without producing any pixels.
const NOOP = new Proxy(function () {}, {
  get: (_t, k) => (k === 'canvas' ? {} : NOOP),
  set: () => true,
  apply: () => NOOP,
});

let _idCounter = 0;
const nextId = (prefix) => `${prefix}${++_idCounter}`;

// ---------------------------------------------------------------------------
// Mesh generators (pure: verts + faces, faces wound CCW seen from outside)
// ---------------------------------------------------------------------------

/** Axis-aligned box. anchor 'bottom' puts Y=0 at the base. */
export function boxMesh(w, h, d, anchor = 'bottom', colors: any = {}) {
  const y0 = anchor === 'bottom' ? 0 : -h / 2;
  const y1 = y0 + h;
  const x = w / 2, z = d / 2;
  const verts = [
    [-x, y0, -z], [x, y0, -z], [x, y1, -z], [-x, y1, -z], // back (-Z)
    [-x, y0, z], [x, y0, z], [x, y1, z], [-x, y1, z], // front (+Z)
  ];
  const color = (side) => colors[side] || colors.sides || colors.all;
  const faces = [
    { idx: [4, 5, 6, 7], color: color('front') },
    { idx: [1, 0, 3, 2], color: color('back') },
    { idx: [5, 1, 2, 6], color: color('right') },
    { idx: [0, 4, 7, 3], color: color('left') },
    { idx: [7, 6, 2, 3], color: colors.top },
    { idx: [0, 1, 5, 4], color: colors.bottom },
  ];
  return { verts, faces };
}

/**
 * Horizontal grid plane (floors). size [w, d].
 * uv per vertex: u to the right, v = 0 at the -Z edge (top of the texture).
 */
export function planeMesh(w, d, seg = 1, checker = null) {
  const n = Math.max(1, seg | 0);
  const verts = [], uv = [], faces = [];
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      verts.push([-w / 2 + (w * i) / n, 0, -d / 2 + (d * j) / n]);
      uv.push([i / n, j / n]);
    }
  }
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      faces.push({ idx: [a + n + 1, a + n + 2, a + 1, a], color: checker ? checker[(i + j) % 2] : undefined });
    }
  }
  return { verts, faces, uv };
}

/** Cylinder (or truncated cone when rTop differs). anchor 'bottom' starts at Y=0. */
export function cylinderMesh(r, h, sides = 14, rTop = null, anchor = 'bottom', caps = true) {
  const rt = rTop ?? r;
  const y0 = anchor === 'bottom' ? 0 : -h / 2;
  const y1 = y0 + h;
  const verts = [], faces = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    verts.push(
      [Math.cos(a) * r, y0, Math.sin(a) * r], // bottom ring
      [Math.cos(a) * rt, y1, Math.sin(a) * rt], // top ring
    );
  }
  for (let i = 0; i < sides; i++) {
    const a = i * 2, b = ((i + 1) % sides) * 2;
    faces.push({ idx: [a + 1, b + 1, b, a], smoothGroup: 1 }); // CCW from outside
  }
  if (caps) {
    if (rt > 0.0001) faces.push({ idx: Array.from({ length: sides }, (_, i) => i * 2 + 1).reverse(), cap: 'top' });
    faces.push({ idx: Array.from({ length: sides }, (_, i) => i * 2), cap: 'bottom' });
  }
  return { verts, faces };
}

/** UV sphere around the origin. */
export function sphereMesh(r, wSeg = 12, hSeg = 8) {
  const verts = [], faces = [];
  for (let j = 0; j <= hSeg; j++) {
    const theta = (j / hSeg) * Math.PI;
    for (let i = 0; i < wSeg; i++) {
      const phi = (i / wSeg) * Math.PI * 2;
      verts.push([
        Math.sin(theta) * Math.cos(phi) * r,
        Math.cos(theta) * r,
        Math.sin(theta) * Math.sin(phi) * r,
      ]);
    }
  }
  for (let j = 0; j < hSeg; j++) {
    for (let i = 0; i < wSeg; i++) {
      const a = j * wSeg + i;
      const b = j * wSeg + ((i + 1) % wSeg);
      faces.push({ idx: [a, b, b + wSeg, a + wSeg], smoothGroup: 1 }); // CCW from outside
    }
  }
  return { verts, faces };
}

/** Prism from a 2D polygon (XZ) extruded to height h - stages, roofs, free shapes. */
export function extrudeMesh(points, h) {
  const n = points.length;
  const verts = [], faces = [];
  for (const [x, z] of points) verts.push([x, 0, z], [x, h, z]);
  for (let i = 0; i < n; i++) {
    const a = i * 2, b = ((i + 1) % n) * 2;
    faces.push({ idx: [a, a + 1, b + 1, b] });
  }
  faces.push({ idx: points.map((_, i) => i * 2 + 1), cap: 'top' });
  faces.push({ idx: points.map((_, i) => i * 2).reverse(), cap: 'bottom' });
  return { verts, faces };
}

// ---------------------------------------------------------------------------
// Transforms
// ---------------------------------------------------------------------------

/** Scale → rotate (Z, X, Y) → translate one point by an object's TRS. */
export function applyTRS(p, o) {
  const s = Array.isArray(o.scale) ? o.scale : [o.scale ?? 1, o.scale ?? 1, o.scale ?? 1];
  let q = [p[0] * s[0], p[1] * s[1], p[2] * s[2]];
  const r = o.rot || [0, 0, 0];
  if (r[2]) q = v3.rotZ(q, deg(r[2]));
  if (r[0]) q = v3.rotX(q, deg(r[0]));
  if (r[1]) q = v3.rotY(q, deg(r[1]));
  return [q[0] + (o.pos?.[0] || 0), q[1] + (o.pos?.[1] || 0), q[2] + (o.pos?.[2] || 0)];
}

/** Rotation part of a TRS only (no scale/translation). */
export function rotOnly(p, o) {
  const r = o.rot || [0, 0, 0];
  let q = p;
  if (r[2]) q = v3.rotZ(q, deg(r[2]));
  if (r[0]) q = v3.rotX(q, deg(r[0]));
  if (r[1]) q = v3.rotY(q, deg(r[1]));
  return q;
}

/** Point in world space: own TRS then every ancestor's. */
export function toWorld(p, o) {
  let q = applyTRS(p, o);
  for (let par = o.parent; par; par = par.parent) q = applyTRS(q, par);
  return q;
}

// ---------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------

export function createWorld(opts: any = {}) {
  const W: any = {
    objects: [],
    byId: {},
    env: {
      sky: opts.sky || { top: '#e8a25c', bottom: '#f6d7a0' },
      sun: v3.norm(opts.sunDir || [-0.45, 0.8, 0.4]),
      ambient: opts.ambient ?? 0.55,
      lightColor: opts.lightColor || '#ffffff',
      fog: opts.fog || null, // { color, near, far }
      outline: opts.outline ?? '#2a1c12',
      outlineW: opts.outlineW ?? 2.2, // px at 1 m @ 1080p
      shadow: opts.shadow ?? 0.22, // shadow opacity
      toon: opts.toon ?? true,
      grade: opts.grade || null, // { tint, amount, vignette, glow, ... }
    },
    updaters: [],
    rand: rng(opts.seed || 7),
  };

  /** Register an object: defaults, id, parent lookup and fluent set(). */
  const add = (o) => {
    o.id = o.id || nextId(o.type);
    o.visible = o.visible ?? true;
    o.layer = o.layer ?? 1;
    W.objects.push(o);
    W.byId[o.id] = o;
    if (o.update) W.updaters.push(o);
    o.set = (props) => Object.assign(o, props);
    return o;
  };
  W.get = (id) => (typeof id === 'string' ? W.byId[id] : id);

  /** Shared factory for every solid mesh shape. */
  const meshObj = (shape, mesh, p) => add({
    type: 'mesh',
    shape,
    mesh,
    pos: p.pos || [0, 0, 0],
    rot: p.rot || [0, 0, 0],
    scale: p.scale ?? 1,
    color: p.color || '#cccccc',
    outline: p.outline ?? true,
    castShadow: p.castShadow ?? (p.layer ?? 1) > 0,
    doubleSided: p.doubleSided ?? false,
    emissive: p.emissive ?? false,
    flat: p.flat ?? false,
    opacity: p.opacity ?? 1,
    parent: p.parent ? W.get(p.parent) : null,
    layer: p.layer,
    decal: p.decal ?? false,
    texture: p.texture || null,
    texRes: p.texRes || 256,
    texResAuto: p.texResAuto ?? (p.texRes == null),
    texStatic: p.texStatic ?? true,
    id: p.id,
    update: p.update,
    depthBias: p.depthBias || 0,
    smooth: p.smooth ?? false,
    params: p,
  });

  /** Box. size [w, h, d]; anchor 'bottom' means pos is the base center. colors: {top, sides, front, ...} */
  W.box = (p: any = {}) => {
    const [w, h, d] = p.size || [1, 1, 1];
    return meshObj('box', boxMesh(w, h, d, p.anchor || 'bottom', p.colors || {}), p);
  };

  /** Horizontal plane (floor). size [w, d], seg, checker [c1, c2]. Use rot for walls. */
  W.plane = (p: any = {}) => {
    const [w, d] = p.size || [10, 10];
    return meshObj('plane', planeMesh(w, d, p.seg || (p.checker ? p.checkerN || 8 : 1), p.checker), {
      layer: 0, castShadow: false, outline: false, doubleSided: true, ...p,
    });
  };

  W.cylinder = (p: any = {}) => meshObj('cylinder',
    cylinderMesh(p.r ?? 0.5, p.h ?? 1, p.sides || 14, p.rTop ?? null, p.anchor || 'bottom', p.caps ?? true),
    { smooth: true, ...p });

  W.cone = (p: any = {}) => meshObj('cone',
    cylinderMesh(p.r ?? 0.5, p.h ?? 1, p.sides || 14, 0, p.anchor || 'bottom'),
    { smooth: true, ...p });

  W.sphere = (p: any = {}) => meshObj('sphere',
    sphereMesh(p.r ?? 0.5, p.wSeg || 14, p.hSeg || 9), { smooth: true, ...p });

  W.extrude = (p: any = {}) => meshObj('extrude', extrudeMesh(p.points, p.h ?? 1), p);

  /** Free mesh: { verts:[[x,y,z]], faces:[{idx, color}] } */
  W.mesh = (p: any = {}) => meshObj('custom', p.mesh, p);

  /**
   * Vertical wall from a=[x,z] to b=[x,z], centered between the points.
   * `texture` can turn it into wallpaper / a window wall.
   */
  W.wall = (p: any = {}) => {
    const [ax, az] = p.from, [bx, bz] = p.to;
    const h = p.h ?? 2.8;
    const y0 = p.y0 ?? 0;
    const len = Math.hypot(bx - ax, bz - az);
    const yaw = (Math.atan2(-(bz - az), bx - ax) * 180) / Math.PI;

    const m = planeMesh(len, h, p.seg || 1, p.checker);
    // Lay the XZ plane upright: rotate -90° about X → XY plane, normal +Z.
    m.verts = m.verts.map(([x, , z]) => [x, -z + h / 2, 0]);
    if (p.flip) m.faces.forEach((f) => f.idx.reverse()); // default normal = right side of a→b seen from above

    return meshObj('wall', m, {
      layer: 0, castShadow: false, outline: p.outline ?? true, doubleSided: p.doubleSided ?? true, ...p,
      pos: [(ax + bx) / 2, y0, (az + bz) / 2],
      rot: [0, yaw, 0],
    });
  };

  /** Group / empty node. Children reference it with { parent: group }. */
  W.group = (p: any = {}) => add({
    type: 'group',
    pos: p.pos || [0, 0, 0],
    rot: p.rot || [0, 0, 0],
    scale: p.scale ?? 1,
    parent: p.parent ? W.get(p.parent) : null,
    id: p.id,
    update: p.update,
    layer: p.layer ?? 1,
    visible: p.visible,
  });

  /**
   * 2D sprite living in 3D space.
   * draw(ctx, t, o) receives a context translated to the anchor and scaled so
   * 1 unit = 1 meter (y down).
   * mode 'billboard' always faces the camera; 'fixed' is a static textured
   * plane placed with rot.
   */
  W.sprite = (p: any = {}) => {
    if (p.mode === 'fixed') {
      const [w, h] = p.size || [1, 1];
      const m = planeMesh(w, h, p.seg || (p.bend ? 16 : 4));
      m.verts = m.verts.map(([x, , z]) => [x, -z + (p.anchor === 'center' ? 0 : h / 2), 0]);

      // bend: wrap the plane onto a CYLINDER (fuselage, pole, barrel) so
      // decals do not float. bend = { radius, axis:'x'|'y' }; the plane
      // touches the surface at its center (pos) and curves backwards.
      if (p.bend) {
        const R = p.bend.radius ?? p.bend;
        const axis = p.bend.axis || 'x';
        const yc = p.anchor === 'center' ? 0 : h / 2;
        m.verts = m.verts.map(([x, y]) => {
          if (axis === 'x') {
            const th = (y - yc) / R;
            return [x, yc + R * Math.sin(th), R * (Math.cos(th) - 1)];
          }
          const th = x / R;
          return [R * Math.sin(th), y, R * (Math.cos(th) - 1)];
        });
      }

      m.faces.forEach((f) => f.idx.reverse());
      const drawFn = p.draw;
      return meshObj('spriteFixed', m, {
        doubleSided: true, outline: false, castShadow: false, flat: true, ...p,
        texture: (ctx, t, o, W2, H2) => {
          ctx.save();
          ctx.scale(W2 / w, H2 / h);
          ctx.translate(w / 2, h);
          drawFn(ctx, t, o);
          ctx.restore();
        },
        texRes: p.texRes || 512,
        texResAuto: p.texRes == null,
      });
    }

    return add({
      type: 'sprite',
      kind: p.kind || null,
      seed: p.seed,
      color: p.color,
      pos: p.pos || [0, 0, 0],
      size: p.size || [1, 1],
      anchor: p.anchor || 'bottom',
      draw: p.draw,
      parent: p.parent ? W.get(p.parent) : null,
      id: p.id,
      update: p.update,
      castShadow: p.castShadow ?? false,
      layer: p.layer ?? 1,
      depthBias: p.depthBias || 0,
      fog: p.fog ?? true,
      opacity: p.opacity ?? 1,
    });
  };

  /** Stickman character (billboard that knows its facing). opts = createCharacter opts + height. */
  W.character = (opts: any = {}) => {
    const ch = createCharacter({ height: 1.7, ...opts });
    add({
      type: 'character',
      ch,
      id: ch.id,
      layer: 1,
      castShadow: opts.shadow !== false,
      depthBias: opts.depthBias || 0,
      parent: opts.parent ? W.get(opts.parent) : null,
    });
    W.byId[ch.id].pos = ch.pos;
    return ch;
  };

  /** Point light (glow sprite + local grading influence). */
  W.light = (p: any = {}) => add({
    type: 'light',
    pos: p.pos || [0, 2, 0],
    color: p.color || '#ffd27a',
    radius: p.radius ?? 1.5,
    intensity: p.intensity ?? 0.8,
    parent: p.parent ? W.get(p.parent) : null,
    id: p.id,
    update: p.update,
    layer: 2,
  });

  /** Simple deterministic particles (dust, sparks, rain). */
  W.particles = (p: any = {}) => add({
    type: 'particles',
    layer: p.layer ?? 2,
    count: p.count || 60,
    seed: p.seed || 3,
    origin: p.origin || [0, 1, 0],
    spread: p.spread || [2, 2, 2],
    color: p.color || '#ffffff',
    size: p.size || 0.03,
    life: p.life || 1.5,
    start: p.start ?? 0,
    velocity: p.velocity || [0, 1, 0],
    gravity: p.gravity ?? -2,
    kind: p.kind || 'dot',
    id: p.id,
    opacity: p.opacity ?? 1,
    loop: p.loop ?? true,
    fade: p.fade ?? true,
  });

  /** Advance every updater and refresh character state for time t. */
  W.update = (t) => {
    for (const o of W.updaters) o.update(t, o, W);
    for (const o of W.objects) {
      if (o.type !== 'character') continue;
      const s = o.ch.state(t);
      o.pos = s.pos;
      o._state = s;
      o.visible = s.visible;
    }
  };

  /** World position of an object (parents applied). */
  W.worldPos = (o, offset = [0, 0, 0]) => {
    o = W.get(o);
    if (!o) return offset;
    if (o.kind === 'character') o = W.byId[o.id];
    const base = o.type === 'character' ? o.pos : o.pos || [0, 0, 0];
    let q = v3.add(base, offset);
    for (let par = o.parent; par; par = par.parent) q = applyTRS(q, par);
    return q;
  };

  // -------------------------------------------------------------------
  // Hand attachments
  // -------------------------------------------------------------------

  /**
   * Attach a 3D object to a character hand. Its position is recomputed every
   * frame from the pose and camera, so it never floats.
   *
   * opts: { hand:'R'|'L'|'both', offset:[x,y,z] (meters, world), from, to,
   *         grip (half grip width for 'both'; default 0.17),
   *         at:[x,y] (grip point in character screen units, optional) }
   *
   * 'both' holds the object in front of the chest and IKs BOTH hands to its
   * left/right edges so the grip always reads correctly.
   */
  W.attachments = [];
  W.attach = (obj, ch, opts: any = {}) => {
    obj = W.get(obj);
    W.attachments.push({
      obj, ch,
      hand: opts.hand || 'R',
      offset: opts.offset || [0, 0, 0],
      from: opts.from,
      to: opts.to,
      grip: opts.grip,
      at: opts.at,
    });
    return obj;
  };

  const targetPos = (tg, t) => {
    if (typeof tg === 'function') return tg(t);
    if (Array.isArray(tg)) return tg;
    if (tg && tg.obj !== undefined) return W.worldPos(tg.obj, tg.offset || [0, 0, 0]);
    return W.worldPos(tg);
  };

  /** Cached local AABB of a mesh object. */
  const localBox = (o) => {
    if (o._lb) return o._lb;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const v of o.mesh.verts) {
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i], v[i]);
        hi[i] = Math.max(hi[i], v[i]);
      }
    }
    return (o._lb = { lo, hi });
  };

  const chainVisible = (o) => {
    for (let q = o; q; q = q.parent) if (q.visible === false) return false;
    return true;
  };

  /**
   * Horizontal distance from the character's feet (heading nb toward the
   * camera) to the FIRST solid object tall enough to hit the body.
   *
   * Caps boardPull so the character board never gets pulled past/into a
   * table, chair or low wall in front of the character.
   */
  W.obstacleDist = (P, nb, h, maxD, skip) => {
    let best = Infinity;
    for (const o of W.objects) {
      if (o.type !== 'mesh' || o.layer === 0 || o.decal) continue;
      if (o.shape === 'spriteFixed' || o.shape === 'plane' || o.shape === 'wall') continue;
      if ((o.opacity ?? 1) < 0.05 || (skip && skip.has(o)) || !chainVisible(o)) continue;

      const { lo, hi } = localBox(o);
      const wl = [Infinity, Infinity, Infinity];
      const wh = [-Infinity, -Infinity, -Infinity];
      for (let c = 0; c < 8; c++) {
        const q = toWorld([c & 1 ? hi[0] : lo[0], c & 2 ? hi[1] : lo[1], c & 4 ? hi[2] : lo[2]], o);
        for (let i = 0; i < 3; i++) {
          wl[i] = Math.min(wl[i], q[i]);
          wh[i] = Math.max(wh[i], q[i]);
        }
      }

      // Must overlap the body height range.
      if (wh[1] < P[1] + 0.05 * h || wl[1] > P[1] + h) continue;
      // Feet already inside the object footprint (sitting on a chair,
      // standing on a stage) → it is not an obstacle in front.
      if (P[0] > wl[0] && P[0] < wh[0] && P[2] > wl[2] && P[2] < wh[2]) continue;

      // Slab test of the horizontal ray against the box in X/Z.
      let t0 = 0, t1 = maxD, blocked = false;
      for (const i of [0, 2]) {
        if (Math.abs(nb[i]) < 1e-9) {
          if (P[i] < wl[i] || P[i] > wh[i]) { blocked = true; break; }
          continue;
        }
        let a = (wl[i] - P[i]) / nb[i];
        let b = (wh[i] - P[i]) / nb[i];
        if (a > b) [a, b] = [b, a];
        t0 = Math.max(t0, a);
        t1 = Math.min(t1, b);
        if (t0 > t1) { blocked = true; break; }
      }
      if (!blocked && t0 < best) best = t0;
    }
    return best;
  };

  /**
   * Recompute held objects, board pull, arm board and hand IK for every
   * character. Called by the runtime once the camera pose is known.
   * kind = 'lite' | 'babylon' (Blender uses 'babylon').
   */
  W.resolveAttachments = (pose, kind, t) => {
    const { f, r } = cameraBasis(pose);

    const byChar = new Map();
    for (const a of W.attachments) {
      if (!byChar.has(a.ch.id)) byChar.set(a.ch.id, []);
      byChar.get(a.ch.id).push(a);
    }

    for (const o of W.objects) {
      if (o.type !== 'character' || !o._state) continue;
      const s = o._state;
      const h = o.ch.height * (s.scale || 1);
      const atts = byChar.get(o.ch.id) || [];

      // Facing relative to the camera - exactly what the backends draw.
      const yaw = deg(s.yaw || 0);
      const fw = [Math.sin(yaw), 0, Math.cos(yaw)];
      const V = charView(-v3.dot(fw, f), v3.dot(fw, r), o.ch.facing);
      const { turn, flip } = V;

      // 1) Board pull toward the camera: base amount + reach depth.
      let B = charBoard(pose, s, h, kind, 0);
      let pull = kind === 'lite' ? 0 : (o.ch.boardPull ?? 0.16 * h);
      if (pull > 0) {
        // Never pull the board into a solid object in front.
        const skip = new Set(atts.map((a) => a.obj));
        const d = W.obstacleDist(s.pos, B.nb, h, pull + 0.1, skip);
        if (d < pull + 0.04) pull = Math.max(0, d - 0.04);
      }

      const reaches = (s.reach || [])
        .filter((q) => q.w > 0)
        .map((q) => ({ ...q, P: targetPos(q.target, t) }))
        .filter((q) => q.P);

      // An arm reaching for something in front of the body is drawn on a
      // SEPARATE arm board pulled to the object's depth: the hand appears in
      // front of the surface while the body stays correctly occluded.
      let armPull = null;
      if (kind !== 'lite') {
        for (const q of reaches) {
          const d = v3.dot(v3.sub(q.P, s.pos), B.nb) + 0.05;
          if (d > pull + 0.02) armPull = Math.max(armPull ?? 0, d);
        }
      }
      s.boardPull = pull;
      s.armPull = armPull;

      // A 2D two-hand hold draws hands + prop on the arm board too: pull that
      // board in front of the body so the prop can never sit behind the torso.
      const holds = Array.isArray(s.hold) ? s.hold : s.hold ? [s.hold] : [];
      const activeHold = holds.some((q) => q.hand === 'both'
        && (q.from == null || t >= q.from) && (q.to == null || t <= q.to));
      if (activeHold && kind !== 'lite') s.armPull = Math.max(s.armPull ?? 0, pull + 0.05 * h + 0.04);

      B = charBoard(pose, s, h, kind, pull);
      s._board = B;

      // 2) Hand IK targets in character screen units.
      const ik: any = {};
      const fl = flip ? -1 : 1;
      for (const q of reaches) {
        const u = boardUnits(B, pose, q.P, h);
        if (q.hand === 'both') {
          const g = (q.grip ?? 0.12) / (h * B.g);
          ik.R = { p: [u[0] + fl * g, u[1]], w: q.w };
          ik.L = { p: [u[0] - fl * g, u[1]], w: q.w };
        } else {
          ik[q.hand === 'L' ? 'L' : 'R'] = { p: u, w: q.w };
        }
      }

      const S = o.ch.style;
      for (const a of atts) {
        const on = (a.from == null || t >= a.from)
          && (a.to == null || t <= a.to)
          && s.visible !== false;
        a._on = on;
        if (!on || a.hand !== 'both') continue;

        const anc = holdAnchor(S, turn, flip, { at: a.at });
        // Default grip width = 42% of the object width (sprite), so hands sit
        // exactly on the left/right edges.
        const gripW = a.grip ?? (a.obj.size ? a.obj.size[0] * 0.42 : 0.17);
        const g = gripW / (h * B.g);

        // Hands must appear IN FRONT of the held object: arm board just ahead.
        if (kind !== 'lite') s.armPull = Math.max(s.armPull ?? 0, pull + 0.05 * h + 0.04);

        if (!ik.R) ik.R = { p: [anc[0] + fl * g, anc[1]], w: 1 };
        if (!ik.L) ik.L = { p: [anc[0] - fl * g, anc[1]], w: 1 };
        a._anchor = anc;
      }
      s.ik = Object.keys(ik).length ? ik : null;

      // 3) Place held objects at the hand.
      for (const a of atts) {
        a.obj.visible = !!a._on;
        if (!a._on) continue;

        let hp;
        if (a.hand === 'both') hp = a._anchor;
        else {
          const j = drawStickman(NOOP, 0, 0, 1, { ...s, ...V });
          hp = a.hand === 'L' ? j.handL : j.handR;
        }
        if (!hp) continue;

        const wp = boardWorld(B, hp, h);
        // Nudge toward the camera so the object is drawn in the hand, not behind it.
        a.obj.pos = [
          wp[0] + B.nb[0] * 0.05 * h * B.m + a.offset[0],
          wp[1] + a.offset[1],
          wp[2] + B.nb[2] * 0.05 * h * B.m + a.offset[2],
        ];
      }
    }
  };

  // -------------------------------------------------------------------
  // Spatial quality (grounding / intersections)
  // -------------------------------------------------------------------

  /** World-space axis-aligned bounds of any object, group, sprite or character. */
  W.aabb = (o) => {
    o = W.get(o);
    if (!o) return null;

    if (o.type === 'character') {
      const s = o._state || o.ch.state(0);
      const h = o.ch.height * (s.scale || 1);
      const p = s.pos;
      return { lo: [p[0] - h * 0.4, p[1], p[2] - 0.15], hi: [p[0] + h * 0.4, p[1] + h, p[2] + 0.15] };
    }
    if (o.type === 'group') {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const child of W.objects) {
        let under = false;
        for (let q = child.parent; q; q = q.parent) if (q === o) { under = true; break; }
        if (!under) continue;
        const b = W.aabb(child);
        if (!b) continue;
        for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], b.lo[i]); hi[i] = Math.max(hi[i], b.hi[i]); }
      }
      if (!Number.isFinite(lo[0])) return { lo: [...o.pos], hi: [...o.pos] };
      return { lo, hi };
    }
    if (o.type === 'sprite') {
      const [w, h] = o.size ?? [1, 1];
      const p = o.pos;
      const y0 = o.anchor === 'center' ? -h / 2 : 0;
      return { lo: [p[0] - w / 2, p[1] + y0, p[2] - 0.05], hi: [p[0] + w / 2, p[1] + y0 + h, p[2] + 0.05] };
    }
    if (o.mesh) {
      const { lo, hi } = localBox(o);
      const wl = [Infinity, Infinity, Infinity], wh = [-Infinity, -Infinity, -Infinity];
      for (let c = 0; c < 8; c++) {
        const q = toWorld([c & 1 ? hi[0] : lo[0], c & 2 ? hi[1] : lo[1], c & 4 ? hi[2] : lo[2]], o);
        for (let i = 0; i < 3; i++) { wl[i] = Math.min(wl[i], q[i]); wh[i] = Math.max(wh[i], q[i]); }
      }
      return { lo: wl, hi: wh };
    }
    const p = o.pos ?? [0, 0, 0];
    return { lo: [...p], hi: [...p] };
  };

  /**
   * Highest solid surface under (x, z), optionally capped at maxY.
   * `ground` (default 0) is the implicit floor.
   */
  W.supportY = (x, z, opts: any = {}) => {
    const eps = opts.eps ?? 1e-4;
    const maxY = opts.maxY ?? Infinity;
    const exclude = opts.exclude ? W.get(opts.exclude) : null;
    let best = opts.ground ?? 0;
    if (best > maxY + eps) best = -Infinity;

    for (const o of W.objects) {
      if (o === exclude || o.type !== 'mesh' || o.decal || o.layer === 0) continue;
      if (o.visible === false || (o.opacity ?? 1) < 0.05) continue;
      const b = W.aabb(o);
      if (!b) continue;
      if (x < b.lo[0] - eps || x > b.hi[0] + eps || z < b.lo[2] - eps || z > b.hi[2] + eps) continue;
      if (b.hi[1] > maxY + eps) continue;
      if (b.hi[1] > best) best = b.hi[1];
    }
    return best;
  };

  /** Snap an object's base onto a surface (or `on` object) with an optional gap. */
  W.anchor = (o, opts: any = {}) => {
    o = W.get(o);
    if (!o) return o;
    const b = W.aabb(o);
    const cx = (b.lo[0] + b.hi[0]) / 2, cz = (b.lo[2] + b.hi[2]) / 2;
    const top = opts.on
      ? W.aabb(opts.on).hi[1]
      : W.supportY(cx, cz, { maxY: b.hi[1] + (opts.search ?? 0.5), exclude: o });
    o.pos[1] += top + (opts.gap ?? 0) - b.lo[1];
    return o;
  };

  /**
   * Deterministic scene audit: objects must rest on a surface (no floating
   * frogs / bags), and optionally must not intersect.
   * Returns { ok, issues: [{severity, code, text, message}] }.
   */
  W.audit = (opts: any = {}) => {
    const tol = opts.tolerance ?? 0.03;
    const issues: any[] = [];
    const exempt = (o) => o.type === 'group' || o.type === 'light' || o.type === 'particles'
      || o.parent || o.decal || o.layer === 0 || o.layer >= 2 || (o.opacity ?? 1) < 0.5
      || o.params?.float === true || (o.type === 'sprite' && !o.params?.grounded);

    const solids: any[] = [];
    for (const o of W.objects) {
      if (exempt(o)) continue;
      const b = W.aabb(o);
      if (!b) continue;
      if (b.hi[1] - b.lo[1] < 0.005) continue;
      solids.push([o, b]);

      const cx = (b.lo[0] + b.hi[0]) / 2, cz = (b.lo[2] + b.hi[2]) / 2;
      const top = W.supportY(cx, cz, { maxY: b.hi[1] + 0.5, exclude: o });
      const drop = b.lo[1] - top;
      const isChar = o.type === 'character';
      const grounded = o.params?.grounded === true;

      // Low hovers are suspicious; a high object may be a hanging prop/ceiling.
      if (drop > tol && (isChar || drop <= (opts.maxFloat ?? 2.0))) {
        issues.push({ severity: 'error', code: 'spatial.floating', text: o.id,
          message: `melayang ${drop.toFixed(2)}m di atas permukaan ${top.toFixed(2)}m` });
      } else if (drop < -tol && b.hi[1] > top + tol) {
        // Only report an object that straddles the surface; a rock partially
        // buried on purpose is a valid art choice (info, not a warning).
        issues.push({ severity: isChar || grounded ? 'warn' : 'info', code: 'spatial.sunk', text: o.id,
          message: `tertanam ${(-drop).toFixed(2)}m di bawah permukaan ${top.toFixed(2)}m` });
      }
    }

    if (opts.intersections) {
      const min = opts.minOverlap ?? 0.002;
      for (let i = 0; i < solids.length; i++) {
        for (let j = i + 1; j < solids.length; j++) {
          const [a, ba] = solids[i], [b, bb] = solids[j];
          const d = [0, 1, 2].map((k) => Math.min(ba.hi[k], bb.hi[k]) - Math.max(ba.lo[k], bb.lo[k]));
          if (d.some((x) => x <= 0.005)) continue;
          const vol = d[0] * d[1] * d[2];
          if (vol > min) {
            issues.push({ severity: 'error', code: 'spatial.intersect', text: `${a.id} × ${b.id}`,
              message: `tumpang tindih ${vol.toFixed(3)}m³ - pisahkan atau set float/decal` });
          }
        }
      }
    }
    return { ok: !issues.some((q) => q.severity === 'error'), issues };
  };

  /** Style lock over every character in this world (see characterStyleIssues). */
  W.auditStyle = (lock: any = {}) => {
    const issues: any[] = [];
    for (const o of W.objects) {
      if (o.type === 'character' && o.ch) issues.push(...characterStyleIssues(o.ch, lock));
    }
    return { ok: !issues.some((q) => q.severity === 'error'), issues };
  };

  return W;
}

/**
 * Style-lock check for one character controller - shared by 3D (`W.auditStyle`)
 * and 2D (`stage.layers[].items`). `lock` is art-direction/visual-lock.json.
 */
export function characterStyleIssues(ch, lock: any = {}) {
  const issues: any[] = [];
  const c = lock.character ?? {};
  const inside = (list, value) => !list || list.includes(value);
  const style = ch.style ?? {};
  const id = ch.id;
  const add = (severity, code, message) => issues.push({ severity, code, text: id, message });

  if (!inside(c.headShape, style.headShape ?? 'bean')) {
    add('error', 'style.headShape', `headShape "${style.headShape}" di luar vocabulary (${c.headShape.join(', ')})`);
  }
  if (!inside(c.body, style.body ?? 'shirt')) {
    add('error', 'style.body', `body "${style.body}" di luar vocabulary (${c.body.join(', ')})`);
  }
  const hair = style.hair ?? 'short';
  if (c.hair && !c.hair.includes(hair)) {
    add('error', 'style.hair', `hair "${hair}" di luar vocabulary (${c.hair.join(', ')})`);
  } else if ((c.hairForbidden ?? []).includes(hair)) {
    add('error', 'style.hair', `hair "${hair}" dilarang oleh visual lock`);
  }
  if (c.skinForbidden && style.skin && c.skinForbidden.includes(String(style.skin).toLowerCase())) {
    add('error', 'style.skin', `skin "${style.skin}" dilarang - pakai warna kulit, bukan putih`);
  }
  if (c.lineW && (style.lineW < c.lineW[0] || style.lineW > c.lineW[1])) {
    add('error', 'style.lineW', `lineW ${style.lineW} di luar ${c.lineW[0]}-${c.lineW[1]} (terlalu kurus = lidi)`);
  }
  if (c.outlineW && (style.outlineW < c.outlineW[0] || style.outlineW > c.outlineW[1])) {
    add('error', 'style.outlineW', `outlineW ${style.outlineW} di luar ${c.outlineW[0]}-${c.outlineW[1]}`);
  }

  for (const face of ch.faces ?? []) {
    if (face.eyes && !inside(c.eyes, face.eyes)) {
      add('error', 'style.eyes', `eyes "${face.eyes}" tidak ada di expression grid`);
    }
    if (face.mouth && !inside(c.mouth, face.mouth)) {
      add('error', 'style.mouth', `mouth "${face.mouth}" di luar vocabulary`);
    }
    if (face.brows && !inside(c.brows, face.brows)) {
      add('warn', 'style.brows', `brows "${face.brows}" di luar vocabulary`);
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Character board (2D in 3D space)
// ---------------------------------------------------------------------------

/**
 * Single source of truth for the character board position used by
 * Babylon.js, Blender and object attachment.
 *
 * The board stands upright facing the camera (Y axis). `pull` slides it
 * ALONG the camera→feet ray by `pull` meters and shrinks it proportionally,
 * so the on-screen projection is IDENTICAL while its depth is closer to the
 * camera. That keeps the wide board from intersecting nearby objects
 * (chair backs, tables, walls) - the cause of faces "appearing/disappearing".
 *
 * Returns { base, nb, rb, k, g, m, L }:
 *   base = board foot point, nb = horizontal unit vector feet→camera,
 *   rb = board right vector, k = vertical foreshortening compensation,
 *   g = drawing height factor, m = pull scale, L = camera distance.
 */
export function charBoard(pose, s, h, kind = 'babylon', pull = null): any {
  const C = pose.pos, P = s.pos;
  const dx = C[0] - P[0], dz = C[2] - P[2];
  const L = Math.hypot(dx, dz) || 1e-6;
  const nb = [dx / L, 0, dz / L];
  const rb = [nb[2], 0, -nb[0]];

  const elevation = Math.atan2(Math.abs(C[1] - (P[1] + h * 0.5)), L);
  const k = 1 / Math.max(kind === 'lite' ? 0.3 : 0.74, Math.cos(elevation));
  const g = kind === 'lite' ? 1 : 0.94;

  const pl = kind === 'lite' ? 0 : Math.max(0, Math.min(pull ?? s.boardPull ?? 0, L - 0.3));
  const m = (L - pl) / L;
  const base = [
    C[0] + (P[0] - C[0]) * m,
    C[1] + (P[1] - C[1]) * m,
    C[2] + (P[2] - C[2]) * m,
  ];
  return { base, nb, rb, k, g, m, L };
}

/** Character screen units (x right, y down, feet = (0,0), height = 1) → world point on the board. */
export function boardWorld(B, u, h) {
  const sx = u[0] * h * B.g * B.m;
  const sy = (-u[1] * h * B.g * B.k + 0.006 * h * B.k) * B.m;
  return [B.base[0] + B.rb[0] * sx, B.base[1] + sy, B.base[2] + B.rb[2] * sx];
}

/** World point → character screen units (projected along the camera ray onto the board plane). */
export function boardUnits(B, pose, P, h) {
  const C = pose.pos;
  const d = v3.sub(P, C);
  const den = v3.dot(d, B.nb);
  const sP = Math.abs(den) < 1e-6 ? 1 : v3.dot(v3.sub(B.base, C), B.nb) / den;
  const Q = [C[0] + d[0] * sP, C[1] + d[1] * sP, C[2] + d[2] * sP];
  const rel = v3.sub(Q, B.base);
  return [
    v3.dot(rel, B.rb) / (h * B.g * B.m),
    -((rel[1] / B.m) - 0.006 * h * B.k) / (h * B.g * B.k),
  ];
}
