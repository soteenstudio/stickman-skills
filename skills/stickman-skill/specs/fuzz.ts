#!/usr/bin/env node
/**
 * RANDOM layer/occlusion accuracy test (fuzz) for Lite3D & Babylon.js.
 *
 * Every case is a random scene with a textured floor & walls (layer 0),
 * boxes, cylinders (upright / lying), spheres and characters, seen from a
 * random camera angle (high / low / side). The camera always aims at a point
 * on one object. The object that SHOULD be visible at screen center is
 * computed analytically (ray casting), then compared with the rendered pixel
 * color. Ambiguous cases (ray passing near an object edge) are discarded.
 *
 *   node specs/fuzz.ts [--n 60] [--seed 1] [--babylon] [--keep DIR]
 *
 * Passes when every case matches. Failing cases are printed in full
 * (seed + index) so they can be reproduced.
 * Documented exception: Lite3D (painter's algorithm) cannot guarantee the
 * order when TWO SOLID OBJECTS INTERPENETRATE along the view ray; such
 * failures are recorded in "known_limit_fails" (Babylon.js must still pass).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain, findBabylon, launchBrowser, openPlayer, saveJson, startServer } from '../pipeline/shared.ts';
import { main as timelineMain } from '../pipeline/cue.ts';
import { rng } from '../src/lib/num.ts';

type Vec3 = [number, number, number];

export const PALETTE = [
  '#e6194b', '#3cb44b', '#ffe119', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6',
  '#bfef45', '#469990', '#9a6324', '#800000', '#000075', '#aaffc3', '#808000', '#ffd8b1',
];
export const SKY = '#7f7f7f';

const EPS_EDGE = 0.06;  // the ray must pass ≥ 6 cm from a hit object's edge
const EPS_DEPTH = 0.06; // surfaces closer than 6 cm are ambiguous

export function hexrgb(hex: string): Vec3 {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

// ---------------------------------------------------------------------------
// Geometry primitives
// ---------------------------------------------------------------------------

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addV = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mulV = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: Vec3): Vec3 => {
  const l = Math.sqrt(dot(a, a));
  return [a[0] / l, a[1] / l, a[2] / l];
};
const dist3 = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

type Hit = [number, number] | null; // [t, edge distance]

/** AABB hit. Returns [t, distance to the nearest box edge] or null. */
export function hitBox(o: Vec3, d: Vec3, box: any): Hit {
  let tmin = -1e9, tmax = 1e9;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-12) {
      if (o[i] < box.min[i] || o[i] > box.max[i]) return null;
      continue;
    }
    const t1 = (box.min[i] - o[i]) / d[i];
    const t2 = (box.max[i] - o[i]) / d[i];
    tmin = Math.max(tmin, Math.min(t1, t2));
    tmax = Math.min(tmax, Math.max(t1, t2));
  }
  if (tmax < Math.max(tmin, 1e-6)) return null;
  const t = tmin > 1e-6 ? tmin : tmax;
  const p = addV(o, mulV(d, t));
  // Edge distance: the smallest distance to a boundary on the two axes
  // that are not the face normal axis.
  const ds = [0, 1, 2].map((i) => Math.min(p[i] - box.min[i], box.max[i] - p[i])).sort((a, b) => a - b);
  return [t, ds[1]];
}

/** Rectangle hit: center origin, normal n, axes u/v, half sizes hu/hv. */
export function hitPlaneRect(o: Vec3, d: Vec3, origin: Vec3, n: Vec3, u: Vec3, v: Vec3, hu: number, hv: number): Hit {
  const den = dot(d, n);
  if (Math.abs(den) < 1e-9) return null;
  const t = dot(sub(origin, o), n) / den;
  if (t <= 1e-6) return null;
  const p = sub(addV(o, mulV(d, t)), origin);
  const a = dot(p, u), b = dot(p, v);
  if (Math.abs(a) > hu || Math.abs(b) > hv) return null;
  return [t, Math.min(hu - Math.abs(a), hv - Math.abs(b))];
}

export function hitSphere(o: Vec3, d: Vec3, c: Vec3, r: number): Hit {
  const oc = sub(o, c);
  const b = dot(oc, d);
  const cc = dot(oc, oc) - r * r;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  let t = -b - s;
  if (t <= 1e-6) {
    t = -b + s;
    if (t <= 1e-6) return null;
  }
  // Edge distance = how far the ray passes from the center, vs the radius.
  const edge = r - Math.sqrt(Math.max(0, dot(oc, oc) - b * b));
  return [t, edge];
}

/** Closed cylinder, center c, axis 'y' or 'x', length h. */
export function hitCyl(o: Vec3, d: Vec3, c: Vec3, r: number, h: number, axis: 'y' | 'x'): Hit {
  const ai = axis === 'y' ? 1 : 0;
  const pi = [0, 1, 2].filter((i) => i !== ai);
  let best: Hit = null;

  // Side surface.
  const ox = o[pi[0]] - c[pi[0]], oz = o[pi[1]] - c[pi[1]];
  const dx = d[pi[0]], dz = d[pi[1]];
  const A = dx * dx + dz * dz;
  if (A > 1e-12) {
    const B = 2 * (ox * dx + oz * dz);
    const C = ox * ox + oz * oz - r * r;
    const disc = B * B - 4 * A * C;
    if (disc >= 0) {
      const roots = [(-B - Math.sqrt(disc)) / (2 * A), (-B + Math.sqrt(disc)) / (2 * A)].sort((a, b) => a - b);
      for (const t of roots) {
        if (t <= 1e-6) continue;
        const ya = o[ai] + d[ai] * t - c[ai];
        if (Math.abs(ya) <= h / 2) {
          // Silhouette: distance from the ray line (2D projection) to the center.
          const cross = Math.abs(ox * dz - oz * dx) / Math.sqrt(A);
          best = [t, Math.min(h / 2 - Math.abs(ya), r - cross)];
          break;
        }
      }
    }
  }

  // Caps.
  for (const sgn of [1, -1]) {
    if (Math.abs(d[ai]) < 1e-12) continue;
    const t = (c[ai] + (sgn * h) / 2 - o[ai]) / d[ai];
    if (t <= 1e-6) continue;
    const p = addV(o, mulV(d, t));
    const rr = Math.hypot(p[pi[0]] - c[pi[0]], p[pi[1]] - c[pi[1]]);
    if (rr <= r && (best === null || t < best[0])) best = [t, r - rr];
  }
  return best;
}

interface HitRecord { t: number; edge: number; obj: any }

/** All objects hit by the ray, sorted by distance. */
export function raycast(objs: any[], o: Vec3, d: Vec3): HitRecord[] {
  const hits: HitRecord[] = [];

  for (const ob of objs) {
    let hh: Hit = null;
    switch (ob.kind) {
      case 'box': hh = hitBox(o, d, ob); break;
      case 'sphere': hh = hitSphere(o, d, ob.c, ob.r); break;
      case 'cyl': hh = hitCyl(o, d, ob.c, ob.r, ob.h, ob.axis); break;
      case 'rect': hh = hitPlaneRect(o, d, ob.origin, ob.n, ob.u, ob.v, ob.hu, ob.hv); break;
      case 'char': {
        // Upright board facing the camera (Y axis) - only the shirt area is modeled.
        const to = sub(o, ob.pos);
        const n = norm([to[0], 0, to[2]]);
        const u: Vec3 = [n[2], 0, -n[0]];
        hh = hitPlaneRect(o, d, [ob.pos[0], ob.yc, ob.pos[2]], n, u, [0, 1, 0], ob.hw, ob.hh);
        break;
      }
      default: hh = null;
    }
    if (hh) hits.push({ t: hh[0], edge: hh[1], obj: ob });
  }
  hits.sort((a, b) => a.t - b.t);
  return hits;
}

// ---------------------------------------------------------------------------
// Random scene generator
// ---------------------------------------------------------------------------

/** Shuffle a copy of the palette with the seeded rng. */
function shuffled<T>(arr: T[], next: () => number): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const f3 = (x: number) => x.toFixed(3);

/** One random scene: analytic object list + matching scene-source lines. */
export function genCase(next: any, idx: number): any {
  const colors = shuffled(PALETTE, next);
  let take = 0;
  const nextColor = () => colors[take++ % colors.length];

  const objs: any[] = [];
  const js: string[] = [];
  const uniform = (a: number, b: number) => next.range(a, b);
  const pick = <T,>(arr: T[]): T => arr[Math.floor(next() * arr.length)];

  // Floor (layer 0, textured).
  const floorColor = nextColor();
  objs.push({ kind: 'rect', name: 'floor', color: floorColor, origin: [0, 0, 0], n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1], hu: 7, hv: 7 });
  js.push(`W.plane({ size: [14, 14], seg: 4, color: '${floorColor}', emissive: true, texture: (c, t, o, w, h) => { c.fillStyle = '${floorColor}'; c.fillRect(0, 0, w, h); } });`);

  // Back wall (layer 0).
  const wallColor = nextColor();
  objs.push({ kind: 'rect', name: 'backwall', color: wallColor, origin: [0, 1.75, -5], n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], hu: 7, hv: 1.75 });
  js.push(`W.wall({ from: [-7, -5], to: [7, -5], h: 3.5, emissive: true, outline: false, color: '${wallColor}', texture: (c, t, o, w, h) => { c.fillStyle = '${wallColor}'; c.fillRect(0, 0, w, h); } });`);

  // Middle partition (sometimes) - may sit IN FRONT of a character.
  if (next() < 0.5) {
    const pc = nextColor();
    const z = uniform(-3.5, 1.5);
    const x0 = uniform(-3, 0);
    const x1 = x0 + uniform(1.0, 3.0);
    const hh = uniform(0.8, 2.6);
    objs.push({ kind: 'rect', name: 'partition', color: pc, origin: [(x0 + x1) / 2, hh / 2, z], n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], hu: (x1 - x0) / 2, hv: hh / 2 });
    js.push(`W.wall({ from: [${f3(x0)}, ${f3(z)}], to: [${f3(x1)}, ${f3(z)}], h: ${f3(hh)}, emissive: true, outline: false, color: '${pc}', texture: (c, t, o, w, h) => { c.fillStyle = '${pc}'; c.fillRect(0, 0, w, h); } });`);
  }

  // Boxes.
  for (let n = next.int(1, 3); n > 0; n--) {
    const bc = nextColor();
    const w = uniform(0.3, 1.6), h = uniform(0.3, 1.6), d = uniform(0.3, 1.6);
    const x = uniform(-3, 3), z = uniform(-4, 2);
    const y0 = pick([0.0, 0.0, uniform(0.2, 1.0)]);
    objs.push({ kind: 'box', name: 'box', color: bc, min: [x - w / 2, y0, z - d / 2], max: [x + w / 2, y0 + h, z + d / 2] });
    js.push(`W.box({ pos: [${f3(x)}, ${f3(y0)}, ${f3(z)}], size: [${f3(w)}, ${f3(h)}, ${f3(d)}], color: '${bc}', emissive: true, outline: false });`);
  }

  // Cylinder (upright or lying on X).
  if (next() < 0.8) {
    const cc = nextColor();
    const r = uniform(0.25, 0.8), L = uniform(0.6, 2.5);
    const axis = pick(['y', 'x'] as const);
    const x = uniform(-3, 3), z = uniform(-4, 2);
    const y = (axis === 'y' ? L / 2 : r) + pick([0.0, uniform(0, 0.8)]);
    objs.push({ kind: 'cyl', name: 'cyl', color: cc, c: [x, y, z], r, h: L, axis });
    const rot = axis === 'y' ? '[0, 0, 0]' : '[0, 0, 90]';
    js.push(`W.cylinder({ pos: [${f3(x)}, ${f3(y)}, ${f3(z)}], r: ${f3(r)}, h: ${f3(L)}, anchor: 'center', rot: ${rot}, sides: 32, color: '${cc}', emissive: true, outline: false });`);
  }

  // Sphere.
  if (next() < 0.6) {
    const sc = nextColor();
    const r = uniform(0.25, 0.8);
    const x = uniform(-3, 3), z = uniform(-4, 2);
    const y = r + pick([0.0, uniform(0, 1.0)]);
    objs.push({ kind: 'sphere', name: 'sphere', color: sc, c: [x, y, z], r });
    js.push(`W.sphere({ pos: [${f3(x)}, ${f3(y)}, ${f3(z)}], r: ${f3(r)}, wSeg: 32, hSeg: 20, color: '${sc}', emissive: true, outline: false });`);
  }

  // Characters.
  const chars: any[] = [];
  for (let n = next.int(1, 2); n > 0; n--) {
    const hc = nextColor();
    const x = uniform(-3, 3), z = uniform(-4, 2);
    const ob = { kind: 'char', name: 'char', color: hc, pos: [x, 0.0, z], yc: 0.875, hw: 0.1, hh: 0.15 };
    objs.push(ob);
    chars.push(ob);
    js.push(`W.character({ pos: [${f3(x)}, 0, ${f3(z)}], yaw: ${pick([0, 30, -30, 90, -90, 180])}, shadow: false, style: { shirt: '${hc}', shirtShade: false } });`);
  }

  // Target: a point on a non-shell object (characters are favored).
  const pool = objs.filter((ob) => !['floor', 'backwall', 'partition'].includes(ob.name));
  const target = pick([...chars, ...pool]);

  let P: Vec3;
  let pitch: number;
  if (target.kind === 'char') {
    pitch = uniform(-12, 45);
    // Compensate the board height when the camera pitches (see webgl3d.ts).
    const k = 1 / Math.max(0.74, Math.cos((Math.abs(pitch) * Math.PI) / 180));
    target.yc = 0.875 * k;
    target.hh = 0.15 * k;
    P = [target.pos[0], target.yc, target.pos[2]];
  } else if (target.kind === 'box') {
    P = [0, 1, 2].map((i) => (target.min[i] + target.max[i]) / 2) as Vec3;
    pitch = uniform(-15, 65);
  } else {
    P = target.c;
    pitch = uniform(-15, 65);
  }

  const yaw = uniform(-75, 75);
  const dist = uniform(2.2, 9.0);
  const yr = (yaw * Math.PI) / 180, pr = (pitch * Math.PI) / 180;
  const cam: Vec3 = [
    P[0] + Math.sin(yr) * Math.cos(pr) * dist,
    P[1] + Math.sin(pr) * dist,
    P[2] + Math.cos(yr) * Math.cos(pr) * dist,
  ];

  // Half of the cases: drop an OCCLUDER exactly on the line of sight.
  if (next() < 0.55) {
    const frac = uniform(0.3, 0.7);
    const Q: Vec3 = [0, 1, 2].map((i) => cam[i] + (P[i] - cam[i]) * frac) as Vec3;
    const kind = pick(['box', 'cyl', 'sphere', 'partition', 'char']);
    const oc = nextColor();

    if (kind === 'box') {
      const s = uniform(0.5, 1.1);
      const y0 = Math.max(0, Q[1] - s / 2);
      objs.push({ kind: 'box', name: 'occ_box', color: oc, min: [Q[0] - s / 2, y0, Q[2] - s / 2], max: [Q[0] + s / 2, y0 + s, Q[2] + s / 2] });
      js.push(`W.box({ pos: [${f3(Q[0])}, ${f3(y0)}, ${f3(Q[2])}], size: [${f3(s)}, ${f3(s)}, ${f3(s)}], color: '${oc}', emissive: true, outline: false });`);
    } else if (kind === 'cyl') {
      const r = uniform(0.3, 0.6);
      const L = Math.max(0.8, Q[1] * 2 + 0.6);
      objs.push({ kind: 'cyl', name: 'occ_cyl', color: oc, c: [Q[0], L / 2, Q[2]], r, h: L, axis: 'y' });
      js.push(`W.cylinder({ pos: [${f3(Q[0])}, ${f3(L / 2)}, ${f3(Q[2])}], r: ${f3(r)}, h: ${f3(L)}, anchor: 'center', sides: 32, color: '${oc}', emissive: true, outline: false });`);
    } else if (kind === 'sphere') {
      const r = uniform(0.35, 0.7);
      const cy = Math.max(r, Q[1]);
      objs.push({ kind: 'sphere', name: 'occ_sphere', color: oc, c: [Q[0], cy, Q[2]], r });
      js.push(`W.sphere({ pos: [${f3(Q[0])}, ${f3(cy)}, ${f3(Q[2])}], r: ${f3(r)}, wSeg: 32, hSeg: 20, color: '${oc}', emissive: true, outline: false });`);
    } else if (kind === 'partition') {
      const hd = norm([P[0] - cam[0], 0, P[2] - cam[2]]);
      const u: Vec3 = [hd[2], 0, -hd[0]];
      const hw = uniform(0.6, 1.5);
      const hh = Math.max(1.0, Q[1] + 0.6);
      const a = [Q[0] - u[0] * hw, Q[2] - u[2] * hw];
      const b = [Q[0] + u[0] * hw, Q[2] + u[2] * hw];
      objs.push({ kind: 'rect', name: 'occ_partition', color: oc, origin: [Q[0], hh / 2, Q[2]], n: hd, u, v: [0, 1, 0], hu: hw, hv: hh / 2 });
      js.push(`W.wall({ from: [${f3(a[0])}, ${f3(a[1])}], to: [${f3(b[0])}, ${f3(b[1])}], h: ${f3(hh)}, emissive: true, outline: false, color: '${oc}', texture: (c, t, o, w, h) => { c.fillStyle = '${oc}'; c.fillRect(0, 0, w, h); } });`);
    } else {
      const k = 1 / Math.max(0.74, Math.cos(Math.atan2(Math.abs(cam[1] - 0.85), Math.hypot(cam[0] - Q[0], cam[2] - Q[2]))));
      objs.push({ kind: 'char', name: 'occ_char', color: oc, pos: [Q[0], 0.0, Q[2]], yc: 0.875 * k, hw: 0.1, hh: 0.15 * k });
      js.push(`W.character({ pos: [${f3(Q[0])}, 0, ${f3(Q[2])}], yaw: 0, shadow: false, style: { shirt: '${oc}', shirtShade: false } });`);
    }
  }

  return { idx, objs, js, P, cam, yaw, pitch, dist, target: target.name };
}

// ---------------------------------------------------------------------------
// Expected visible color
// ---------------------------------------------------------------------------

/** The color that should be visible at center, or null when ambiguous/invalid. */
export function expected(c: any): string | null {
  const o: Vec3 = c.cam, P: Vec3 = c.P;

  // Camera outside the set and not uselessly far.
  if (o[1] < 0.15 || o[2] < -4.8 || Math.abs(o[0]) > 6.8 || Math.abs(o[2]) > 6.8) return null;

  // Camera inside a solid object?
  for (const ob of c.objs) {
    if (ob.kind === 'box' && [0, 1, 2].every((i) => ob.min[i] - 0.1 < o[i] && o[i] < ob.max[i] + 0.1)) return null;
    if (ob.kind === 'sphere' && dist3(o, ob.c) < ob.r + 0.1) return null;
    if (ob.kind === 'cyl') {
      const ai = ob.axis === 'y' ? 1 : 0;
      const pi = [0, 1, 2].filter((i) => i !== ai);
      if (Math.abs(o[ai] - ob.c[ai]) < ob.h / 2 + 0.1
        && Math.hypot(o[pi[0]] - ob.c[pi[0]], o[pi[1]] - ob.c[pi[1]]) < ob.r + 0.1) return null;
    }
  }

  const d = norm(sub(P, o));
  const hits = raycast(c.objs, o, d);
  if (!hits.length) return SKY;

  const first = hits[0];
  if (first.edge < EPS_EDGE) return null; // ray grazes an edge
  if (hits.length > 1 && hits[1].t - first.t < EPS_DEPTH && hits[1].obj !== first.obj) return null; // near-tie

  // Characters: only the shirt area is modeled. If the ray crosses a
  // character silhouette (head/hands/feet) before the first hit but outside
  // the shirt area, the result is ambiguous.
  for (const ch of c.objs) {
    if (ch.kind !== 'char' || ch === first.obj) continue;
    const to = sub(o, ch.pos);
    const n = norm([to[0], 0, to[2]]);
    const u: Vec3 = [n[2], 0, -n[0]];
    // The board grows when the camera pitches (see charBoard).
    const ang = Math.atan2(Math.abs(o[1] - 0.85), Math.hypot(o[0] - ch.pos[0], o[2] - ch.pos[2]));
    const kk = 1 / Math.max(0.3, Math.cos(ang));
    const big = hitPlaneRect(o, d, [ch.pos[0], 0.9 * kk, ch.pos[2]], n, u, [0, 1, 0], 0.5, 0.9 * kk + 0.2);
    if (big && big[0] < first.t + EPS_DEPTH) return null;
  }
  return first.obj.color;
}

/** World AABB of a solid object (null for planes/characters). */
function aabb(ob: any): [Vec3, Vec3] | null {
  if (ob.kind === 'box') return [ob.min, ob.max];
  if (ob.kind === 'sphere') {
    return [[ob.c[0] - ob.r, ob.c[1] - ob.r, ob.c[2] - ob.r], [ob.c[0] + ob.r, ob.c[1] + ob.r, ob.c[2] + ob.r]];
  }
  if (ob.kind === 'cyl') {
    const ext = [ob.r, ob.r, ob.r];
    ext[ob.axis === 'y' ? 1 : 0] = ob.h / 2;
    return [[ob.c[0] - ext[0], ob.c[1] - ext[1], ob.c[2] - ext[2]], [ob.c[0] + ext[0], ob.c[1] + ext[1], ob.c[2] + ext[2]]];
  }
  return null;
}

/** Two solid objects interpenetrating on the ray → painter's-algorithm limit (Lite3D). */
function interpenetratingOnRay(c: any): boolean {
  const o: Vec3 = c.cam, P: Vec3 = c.P;
  const d = norm(sub(P, o));
  const solid = raycast(c.objs, o, d).map((h) => h.obj).filter((ob) => ['box', 'sphere', 'cyl'].includes(ob.kind));
  for (let i = 0; i < solid.length; i++) {
    for (let j = i + 1; j < solid.length; j++) {
      const a = aabb(solid[i]), b = aabb(solid[j]);
      if (a && b && [0, 1, 2].every((k) => a[0][k] < b[1][k] && b[0][k] < a[1][k])) return true;
    }
  }
  return false;
}

/** Generate n valid, unambiguous cases (deterministic for a seed). */
export function buildCases(n: number, seed: number): any[] {
  const next = rng(seed);
  const out: any[] = [];
  let tries = 0;
  while (out.length < n && tries < n * 40) {
    tries++;
    const c = genCase(next, out.length);
    const e = expected(c);
    if (e === null) continue;
    c.expect = e;
    c.interpenetrate = interpenetratingOnRay(c);
    out.push(c);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Project construction
// ---------------------------------------------------------------------------

const SCENE = (body: string, cam: Vec3, P: Vec3) => `export const meta = { mode: '3d', camera: { handheld: { amp: 0, rot: 0 } }, grade: { vignette: 0 },
  world: { sky: { top: '${SKY}', bottom: '${SKY}' }, ambient: 1, shadow: 0, outlineW: 0 } };
export default function (S) {
  const { W, cam } = S;
  ${body}
  cam.at(0, { pos: [${cam[0].toFixed(4)}, ${cam[1].toFixed(4)}, ${cam[2].toFixed(4)}], target: [${P[0].toFixed(4)}, ${P[1].toFixed(4)}, ${P[2].toFixed(4)}], fov: 45 });
  cam.at(S.duration + 1, { pos: [${cam[0].toFixed(4)}, ${cam[1].toFixed(4)}, ${cam[2].toFixed(4)}], target: [${P[0].toFixed(4)}, ${P[1].toFixed(4)}, ${P[2].toFixed(4)}], fov: 45 });
}
`;

export async function makeProject(dir: string, backend: string, cases: any[]): Promise<string> {
  const project = path.join(dir, `fuzz_${backend}`);
  fs.mkdirSync(path.join(project, 'scenes'), { recursive: true });
  saveJson(path.join(project, 'words.json'), []);

  const scenes: any[] = [];
  for (const c of cases) {
    const name = `c${String(c.idx).padStart(3, '0')}`;
    fs.writeFileSync(path.join(project, 'scenes', `${name}.ts`),
      SCENE(c.js.join('\n  '), c.cam, c.P), 'utf8');
    scenes.push({ id: name, file: `scenes/${name}.ts`, start: c.idx, transition: { type: 'cut' } });
  }

  saveJson(path.join(project, 'storyboard.json'), {
    title: 'layerfuzz', fps: 30, aspect: '9:16', resolution: '720p',
    duration: cases.length, // no audio needed
    backend3d: backend,
    captionStyle: { enabled: false },
    grade: { vignette: 0 },
    scenes,
  });

  if (await timelineMain(['build', project]) !== 0) throw new Error('timeline build failed');
  return project;
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

/** Nearest palette color (Euclidean RGB distance). */
export function classify(rgb: Vec3, cols: string[]): [string, number] {
  let best = '', bestDist = Infinity;
  for (const c of cols) {
    const dd = dist3(rgb, hexrgb(c));
    if (dd < bestDist) { best = c; bestDist = dd; }
  }
  return [best, bestDist];
}

export interface FuzzOptions {
  n?: number;
  seed?: number;
  requireBabylon?: boolean;
  keep?: string | null;
}

export async function runFuzz(work: string, opts: FuzzOptions = {}): Promise<any> {
  const n = opts.n ?? 60;
  const seed = opts.seed ?? 1;

  const cases = buildCases(n, seed);
  const res: any = { seed, n: cases.length, backends: {}, ok: true, errors: [] };
  const backends = ['lite', ...((findBabylon() || opts.requireBabylon) ? ['babylon'] : [])];

  for (const backend of backends) {
    const project = await makeProject(work, backend, cases);
    const { server, port } = await startServer(project);
    const fails: any[] = [], limits: any[] = [];

    try {
      const browser = await launchBrowser();
      try {
        const { page } = await openPlayer(browser, port);

        for (const c of cases) {
          // Render and take the median RGB of the 5x5 center patch in-page.
          const rgb = await page.evaluate(async (frame: number) => {
            const url = await (window as any).__frame(frame, 0.95);
            const im = new Image();
            im.src = url;
            await im.decode();
            const cv = document.createElement('canvas');
            cv.width = im.width;
            cv.height = im.height;
            const x = cv.getContext('2d', { willReadFrequently: true })!;
            x.drawImage(im, 0, 0);
            const data = x.getImageData(Math.floor(im.width / 2) - 2, Math.floor(im.height / 2) - 2, 5, 5).data;
            const ch: number[][] = [[], [], []];
            for (let p = 0; p < data.length; p += 4) {
              ch[0].push(data[p]); ch[1].push(data[p + 1]); ch[2].push(data[p + 2]);
            }
            const median = (a: number[]) => a.sort((m, k) => m - k)[a.length >> 1];
            return ch.map(median) as number[];
          }, c.idx * 30 + 15);

          const cols = [...c.objs.map((ob: any) => ob.color), SKY];
          const [got] = classify(rgb as Vec3, cols);

          if (got !== c.expect) {
            const names: Record<string, string> = {};
            for (const ob of c.objs) names[ob.color] = ob.name;
            names[SKY] = 'sky';

            const record = {
              case: c.idx,
              expect: names[c.expect],
              got: names[got],
              rgb: rgb.map((v: number) => Math.round(v)),
              target: c.target,
              pitch: Math.round(c.pitch * 10) / 10,
              yaw: Math.round(c.yaw * 10) / 10,
              dist: Math.round(c.dist * 100) / 100,
            };
            (backend === 'lite' && c.interpenetrate ? limits : fails).push(record);
          }
        }
      } finally {
        await browser.close();
      }
    } finally {
      server.close();
    }

    res.backends[backend] = {
      passed: cases.length - fails.length - limits.length,
      total: cases.length,
      fails,
      interpenetration_cases: cases.filter((c) => c.interpenetrate).length,
      known_limit_fails: limits,
    };
    if (fails.length) res.ok = false;
  }

  if (opts.requireBabylon && !('babylon' in res.backends)) {
    res.ok = false;
    res.errors.push('Babylon.js tidak tersedia');
  }
  return res;
}

export async function main(argv: string[] = []): Promise<number> {
  const ni = argv.indexOf('--n');
  const n = ni >= 0 ? parseInt(argv[ni + 1] ?? '60', 10) : 60;
  const si = argv.indexOf('--seed');
  const seed = si >= 0 ? parseInt(argv[si + 1] ?? '1', 10) : 1;
  const requireBabylon = argv.includes('--babylon') || argv.includes('--three');
  const ki = argv.indexOf('--keep');
  const keep = ki >= 0 ? argv[ki + 1] : null;

  const workDir = keep ? path.resolve(keep) : fs.mkdtempSync(path.join(os.tmpdir(), 'sa_fuzz_'));
  try {
    if (keep) fs.mkdirSync(workDir, { recursive: true });
    const result = await runFuzz(workDir, { n, seed, requireBabylon, keep });
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  } finally {
    if (!keep) fs.rmSync(workDir, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => { console.error(e?.stack ?? String(e)); process.exit(1); },
  );
}
