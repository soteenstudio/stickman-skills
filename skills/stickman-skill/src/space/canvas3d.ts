// Lite3D - a software 3D renderer on top of Canvas 2D (no WebGL, no dependencies).
// Look: flat/toon shading + cartoon outlines ΓåÆ "reads 2D, but the space and
// camera are 3D".
//
// Draw order per layer: layer 0 shell (floor/walls/ceiling) ΓåÆ shadows ΓåÆ
// layer 1 content (BSP-ordered) ΓåÆ layer 2 effects (glow/particles).

import { v3, clamp, hexToRgb, rgbStr, smoothstep, deg } from '../lib/num.js';
import { drawStickman, charView } from '../figure/figure.js';
import { toWorld } from './scene.js';
import { cameraBasis } from '../view/camera.js';

const NEAR = 0.06;

/** Polygon normal via Newell's method (robust for non-planar quads). */
function newellNormal(points) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return v3.norm([nx, ny, nz]);
}

/** Clip a camera-space polygon (points {c, uv, w}) against z > NEAR. */
function clipNear(poly) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const aIn = a.c[2] > NEAR, bIn = b.c[2] > NEAR;
    if (aIn) out.push(a);
    if (aIn !== bIn) {
      const k = (NEAR - a.c[2]) / (b.c[2] - a.c[2]);
      out.push({
        c: v3.lerp(a.c, b.c, k),
        uv: a.uv && b.uv
          ? [a.uv[0] + (b.uv[0] - a.uv[0]) * k, a.uv[1] + (b.uv[1] - a.uv[1]) * k]
          : null,
        w: v3.lerp(a.w, b.w, k),
      });
    }
  }
  return out;
}

/**
 * Split a polygon {c, w, uv} by a plane (d[i] = signed distance of vertex i).
 * Returns [front (d >= 0), back (d < 0)].
 * edges[i] marks whether side iΓåÆi+1 is an original edge (outline); freshly cut
 * sides get false.
 */
function splitPolygon(poly, d, edges) {
  const lerpPoint = (a, b, k) => ({
    c: v3.lerp(a.c, b.c, k),
    w: v3.lerp(a.w, b.w, k),
    uv: a.uv && b.uv
      ? [a.uv[0] + (b.uv[0] - a.uv[0]) * k, a.uv[1] + (b.uv[1] - a.uv[1]) * k]
      : null,
  });

  const half = (sign) => {
    const points = [], outEdges = [];
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length;
      const a = poly[i], b = poly[j];
      const aIn = sign * d[i] >= 0, bIn = sign * d[j] >= 0;
      const edge = edges ? edges[i] : true;
      if (aIn) { points.push(a); outEdges.push(edge); }
      if (aIn !== bIn) {
        const k = d[i] / (d[i] - d[j]);
        points.push(lerpPoint(a, b, k));
        outEdges.push(aIn ? false : edge);
      }
    }
    return { poly: points, edges: outEdges };
  };

  return [half(1), half(-1)];
}

// Global frame counter across every Lite3D scene (region canvas eviction).
let FRAME = 0;
const REGION_OWNERS = new Set();

/** Convex hull of 2D points [x, z] (monotone chain). */
function convexHull2(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  for (const p of sorted.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Draw one texture-mapped triangle (affine), slightly inflated to hide seams. */
function drawTexturedTriangle(ctx, image, p0, p1, p2, t0, t1, t2) {
  const [x0, y0] = p0, [x1, y1] = p1, [x2, y2] = p2;
  const [u0, v0] = t0, [u1, v1] = t1, [u2, v2] = t2;

  const det = u0 * v1 + v0 * u2 + u1 * v2 - v1 * u2 - v0 * u1 - u0 * v2;
  if (Math.abs(det) < 1e-9) return;

  // Affine transform mapping UV space onto screen space.
  const a = (x0 * v1 + v0 * x2 + x1 * v2 - v1 * x2 - v0 * x1 - x0 * v2) / det;
  const b = (y0 * v1 + v0 * y2 + y1 * v2 - v1 * y2 - v0 * y1 - y0 * v2) / det;
  const c = (u0 * x1 + x0 * u2 + u1 * x2 - x1 * u2 - x0 * u1 - u0 * x2) / det;
  const d = (u0 * y1 + y0 * u2 + u1 * y2 - y1 * u2 - y0 * u1 - u0 * y2) / det;
  const e = (u0 * v1 * x2 + v0 * x1 * u2 + x0 * u1 * v2 - x0 * v1 * u2 - v0 * u1 * x2 - u0 * x1 * v2) / det;
  const f = (u0 * v1 * y2 + v0 * y1 * u2 + y0 * u1 * v2 - y0 * v1 * u2 - v0 * u1 * y2 - u0 * y1 * v2) / det;

  // Inflate the clip triangle a hair so neighbouring triangles do not leak.
  const cx = (x0 + x1 + x2) / 3, cy = (y0 + y1 + y2) / 3;
  const out = (x, y) => {
    const dx = x - cx, dy = y - cy;
    const len = Math.hypot(dx, dy) || 1;
    return [x + (dx / len) * 0.7, y + (dy / len) * 0.7];
  };
  const q0 = out(x0, y0), q1 = out(x1, y1), q2 = out(x2, y2);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(q0[0], q0[1]);
  ctx.lineTo(q1[0], q1[1]);
  ctx.lineTo(q2[0], q2[1]);
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  ctx.drawImage(image, 0, 0);
  ctx.restore();
}

export function createLite3D(canvas) {
  const ctx = canvas.getContext('2d');
  const shadowCanvas = document.createElement('canvas');
  const sctx = shadowCanvas.getContext('2d');

  const REGION_BUDGET = 48e6; // total pixels of region canvases per frame (~190 MB) - scaled down above this

  function render(world, pose, t) {
    const W = canvas.width, H = canvas.height;
    const frameNo = ++FRAME;
    const prof = (label, t0) => {
      if (window.__profOn) {
        const P = (window.__prof = window.__prof || {});
        P['lite.' + label] = (P['lite.' + label] || 0) + performance.now() - t0;
      }
    };

    let mark = performance.now();
    let regionPx = 0, animPx = 0;

    const env = world.env;
    const S = H / 1080; // line scale relative to 1080p
    const { f, r, u } = cameraBasis(pose);
    const focal = H / 2 / Math.tan(deg(pose.fov || 45) / 2);
    const camPos = pose.pos;

    /** World point ΓåÆ camera space (x right, y up, z forward). */
    const toCam = (p) => {
      const d = v3.sub(p, camPos);
      return [v3.dot(d, r), v3.dot(d, u), v3.dot(d, f)];
    };
    /** Camera space ΓåÆ screen pixels. */
    const proj = (c) => [W / 2 + (c[0] * focal) / c[2], H / 2 - (c[1] * focal) / c[2]];

    const sun = env.sun;
    const lightRGB = hexToRgb(env.lightColor);
    const fog = env.fog;
    const fogRGB = fog ? hexToRgb(fog.color) : null;

    /** Lit + fogged CSS color for a base color. */
    const shadeColor = (hex, brightness, dist) => {
      const c = hexToRgb(hex);
      let out = [
        c[0] * brightness * lightRGB[0] / 255,
        c[1] * brightness * lightRGB[1] / 255,
        c[2] * brightness * lightRGB[2] / 255,
      ];
      if (fog && dist != null) {
        const k = smoothstep(fog.near ?? 10, fog.far ?? 40, dist) * (fog.max ?? 1);
        out = out.map((v, i) => v + (fogRGB[i] - v) * k);
      }
      return rgbStr(out.map((v) => clamp(v, 0, 255)));
    };

    /** Lambert brightness, optionally quantized into toon bands. */
    const brightnessOf = (normal) => {
      const lam = Math.max(0, v3.dot(normal, sun));
      const band = env.toon ? (lam > 0.55 ? 1 : lam > 0.2 ? 0.62 : 0.34) : lam;
      return env.ambient + (1 - env.ambient) * band;
    };

    // --- background ---
    const sky = env.sky;
    if (typeof sky === 'function') {
      sky(ctx, W, H, t, pose);
    } else {
      const grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, sky.top);
      grad.addColorStop(1, sky.bottom);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
    }

    // ------------------------------------------------------------------
    // 1) Collect renderable items
    // ------------------------------------------------------------------
    const items = [];
    const shadowPolys = [];

    for (const o of world.objects) {
      if (!o.visible || o.type === 'group') continue;
      let hidden = false;
      for (let par = o.parent; par; par = par.parent) if (par.visible === false) hidden = true;
      if (hidden) continue;

      if (o.type === 'mesh') {
        const worldVerts = o.mesh.verts.map((p) => toWorld(p, o));
        const camVerts = worldVerts.map(toCam);

        // Projected ground shadow from the sun direction.
        if (o.castShadow && env.shadow > 0) {
          const y0 = o.shadowY ?? 0;
          const pts = worldVerts
            .filter((p) => p[1] >= y0 - 0.01)
            .map((p) => {
              const k = (p[1] - y0) / Math.max(0.15, sun[1]);
              return [p[0] - sun[0] * k, p[2] - sun[2] * k];
            });
          if (pts.length >= 3) {
            shadowPolys.push(convexHull2(pts).map(([x, z]) => [x, y0 + 0.005, z]));
          }
        }

        o.mesh.faces.forEach((face, fi) => {
          const worldPoly = face.idx.map((i) => worldVerts[i]);
          let normal = newellNormal(worldPoly);
          const center = v3.mul(
            worldPoly.reduce((a, b) => v3.add(a, b), [0, 0, 0]),
            1 / worldPoly.length,
          );
          const toEye = v3.sub(camPos, center);

          // Backface culling (double-sided faces flip their normal instead).
          if (v3.dot(normal, toEye) < 0) {
            if (!o.doubleSided) return;
            normal = v3.mul(normal, -1);
          }

          let color = face.color || (face.cap === 'top' && o.params.capColor) || o.color;
          if (typeof color === 'function') color = color(t, o, face, fi);
          const b = o.emissive || o.flat ? 1 : brightnessOf(normal);

          const base = face.idx.map((i) => ({
            c: camVerts[i],
            uv: o.mesh.uv ? o.mesh.uv[i] : null,
            w: worldVerts[i],
          }));

          // Subdivide large textured quads so each piece gets a sharp canvas.
          let pieces = [{ poly: base, edges: base.map(() => true) }];
          const isTexQuad = !!(o.texture && o.mesh.uv && base.length === 4);
          let nu = 1, nv = 1;

          if (isTexQuad && base.every((q) => q.c[2] > NEAR)) {
            const [A, B, , D] = base.map((q) => proj(q.c));
            // Rounded to powers of two so splits stay STABLE between frames
            // (region canvases can then be reused).
            const pow2 = (v) => Math.min(16, 2 ** Math.ceil(Math.log2(Math.max(1, v))));
            nu = pow2(Math.hypot(B[0] - A[0], B[1] - A[1]) / 1400);
            nv = pow2(Math.hypot(D[0] - A[0], D[1] - A[1]) / 1400);
          }

          if (nu > 1 || nv > 1) {
            const [A, B, C, D] = base;
            const cornerBlend = (a, b, c, d, uu, vv) =>
              a * (1 - uu) * (1 - vv) + b * uu * (1 - vv) + c * uu * vv + d * (1 - uu) * vv;
            const at = (uu, vv) => {
              const w = [0, 1, 2].map((k) => cornerBlend(A.w[k], B.w[k], C.w[k], D.w[k], uu, vv));
              return {
                w,
                c: toCam(w),
                uv: A.uv
                  ? [
                      cornerBlend(A.uv[0], B.uv[0], C.uv[0], D.uv[0], uu, vv),
                      cornerBlend(A.uv[1], B.uv[1], C.uv[1], D.uv[1], uu, vv),
                    ]
                  : null,
              };
            };
            pieces = [];
            for (let i = 0; i < nu; i++) {
              for (let j = 0; j < nv; j++) {
                const u0 = i / nu, u1 = (i + 1) / nu;
                const v0 = j / nv, v1 = (j + 1) / nv;
                pieces.push({
                  poly: [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)],
                  edges: [j === 0, i === nu - 1, j === nv - 1, i === 0],
                });
              }
            }
          }

          for (const piece of pieces) {
            const clipped = clipNear(piece.poly);
            if (clipped.length < 3) continue;
            // Original edges survive only when no clipping happened.
            const edges = clipped.length === piece.poly.length
              && clipped.every((q, k) => q === piece.poly[k])
              ? piece.edges
              : null;
            const z = clipped.reduce((a, p) => a + p.c[2], 0) / clipped.length;
            const cen = v3.mul(
              clipped.reduce((a, p) => v3.add(a, p.w), [0, 0, 0]),
              1 / clipped.length,
            );
            items.push({
              kind: 'face', layer: o.layer, key: z + (o.depthBias || 0),
              o, poly: clipped, edges, col: color, b, dist: v3.len(toEye),
              decal: o.decal, smooth: o.smooth, n: normal, center: cen,
            });
          }
        });
      } else if (o.type === 'character') {
        const s = o._state;
        if (!s) continue;
        const pos = o.parent
          ? toWorld([0, 0, 0], { ...o, rot: [0, 0, 0], scale: 1 })
          : s.pos;
        const h = o.ch.height * (s.scale || 1);
        const mid = toCam(v3.add(pos, [0, h * 0.5, 0]));
        if (mid[2] < NEAR * 2) continue;

        if (o.castShadow && env.shadow > 0) {
          const rad = h * 0.2, blob = [];
          for (let i = 0; i < 16; i++) {
            const a = (i / 16) * Math.PI * 2;
            blob.push([
              pos[0] + Math.cos(a) * rad - sun[0] * 0.15,
              pos[1] + 0.006,
              pos[2] + Math.sin(a) * rad * 0.7 - sun[2] * 0.15,
            ]);
          }
          shadowPolys.push(blob);
        }
        items.push({ kind: 'char', layer: o.layer, key: mid[2] + (o.depthBias || 0), o, s, pos, h, dist: v3.len(v3.sub(pos, camPos)) });
      } else if (o.type === 'sprite') {
        const pos = toWorld([0, 0, 0], { ...o, rot: [0, 0, 0], scale: 1 });
        const c = toCam(v3.add(pos, [0, o.anchor === 'bottom' ? o.size[1] / 2 : 0, 0]));
        if (c[2] < NEAR * 2) continue;
        items.push({ kind: 'sprite', layer: o.layer, key: c[2] + (o.depthBias || 0), o, pos, dist: v3.len(v3.sub(pos, camPos)) });
      } else if (o.type === 'light') {
        const pos = toWorld([0, 0, 0], { ...o, rot: [0, 0, 0], scale: 1 });
        const c = toCam(pos);
        if (c[2] < NEAR) continue;
        items.push({ kind: 'light', layer: 3, key: c[2], o, c });
      } else if (o.type === 'particles') {
        const c = toCam(o.origin);
        items.push({ kind: 'particles', layer: o.layer, key: c[2], o });
      }
    }

    // ------------------------------------------------------------------
    // 2) BSP tree for geometrically correct back-to-front order
    // ------------------------------------------------------------------
    // All faces (walls, objects, decals) are ordered in a BSP tree, so
    // intersecting faces are split and the order is correct across the whole
    // screen. Character/sprite boards are inserted as polygons and clipped
    // per piece. Flat floor shell draws first, then shadows, then effects.
    prof('siapkan_objek', mark);
    mark = performance.now();

    const faces = [], boards = [], fx = [];
    const floorOwners = new Set();

    for (const it of items) {
      const flatFloorFace = it.kind === 'face' && it.o.layer === 0 && !it.decal
        && Math.abs(it.n[1]) > 0.9 && it.center[1] < camPos[1] - 0.01;
      if (flatFloorFace) floorOwners.add(it.o);
    }

    const floor = [];
    for (const it of items) {
      if (it.kind === 'face') {
        const onFloor = floorOwners.has(it.o)
          || (it.decal && it.o.parent && floorOwners.has(it.o.parent));
        (onFloor ? floor : faces).push(it);
      } else if (it.kind === 'char' || it.kind === 'sprite') {
        boards.push(it);
      } else {
        fx.push(it);
      }
    }

    // Character/sprite boards: upright quads facing the camera around Y.
    const mkPt = (w) => ({ w, c: toCam(w), uv: null });
    for (const it of boards) {
      let quad;
      if (it.kind === 'char') {
        const { pos, h } = it;
        const L = Math.hypot(camPos[0] - pos[0], camPos[2] - pos[2]) || 1e-6;
        const rb = [(camPos[2] - pos[2]) / L, 0, -(camPos[0] - pos[0]) / L];
        const elev = Math.atan2(Math.abs(camPos[1] - (pos[1] + h * 0.5)), L);
        const Hb = (h * 1.15) / Math.max(0.3, Math.cos(elev)); // compensate vertical foreshortening
        const hw = h * 0.65;
        quad = [
          v3.add(pos, v3.mul(rb, -hw)),
          v3.add(pos, v3.mul(rb, hw)),
          v3.add(v3.add(pos, v3.mul(rb, hw)), [0, Hb, 0]),
          v3.add(v3.add(pos, v3.mul(rb, -hw)), [0, Hb, 0]),
        ];
      } else {
        const o = it.o, [w, h] = o.size, base = it.pos;
        const y0 = o.anchor === 'center' ? -h / 2 : 0;
        const at = (x, y) => v3.add(base, v3.add(v3.mul(r, x), v3.mul(u, y)));
        quad = [at(-w / 2, y0), at(w / 2, y0), at(w / 2, y0 + h), at(-w / 2, y0 + h)];
      }
      const poly = clipNear(quad.map(mkPt));
      if (poly.length >= 3) it.board = poly;
    }

    const planeOf = (it) => ({ n: it.n, d: v3.dot(it.n, it.center) });
    const EPS = 1e-4;
    const avgZ = (poly) => poly.reduce((a, p) => a + p.c[2], 0) / poly.length;
    const centroid = (poly) => v3.mul(
      poly.reduce((a, p) => v3.add(a, p.w), [0, 0, 0]),
      1 / poly.length,
    );

    // Classify a polygon against a plane:
    //  1 front, -1 back, 0 coplanar, 2 crossing (plus per-vertex distances).
    const classify = (poly, pl) => {
      let front = false, back = false;
      const d = poly.map((p) => v3.dot(pl.n, p.w) - pl.d);
      for (const x of d) {
        if (x > EPS) front = true;
        else if (x < -EPS) back = true;
      }
      return { side: front && back ? 2 : front ? 1 : back ? -1 : 0, d };
    };

    const splitItem = (it, d) => {
      const [front, back] = splitPolygon(it.poly, d, it.edges || it.poly.map(() => true));
      const mk = (q) => (q.poly.length >= 3
        ? { ...it, poly: q.poly, edges: q.edges, center: centroid(q.poly), key: avgZ(q.poly) }
        : null);
      return [mk(front), mk(back)];
    };

    // Build the BSP iteratively. Separator choice: a shell face first,
    // otherwise the candidate that splits the fewest faces.
    const root: any = { list: faces };
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      const list = node.list;
      delete node.list;

      if (!list.length) { node.leaf = true; node.items = []; continue; }

      let best = 0;
      const shellIdx = list.findIndex((f) => f.o.layer === 0 && !f.decal);
      if (shellIdx >= 0) {
        best = shellIdx;
      } else if (list.length > 2) {
        let bestScore = Infinity;
        const step = Math.max(1, Math.floor(list.length / 5));
        for (let c = 0; c < list.length && c < step * 5; c += step) {
          const pl = planeOf(list[c]);
          let splits = 0, front = 0, back = 0;
          for (const f of list) {
            const side = classify(f.poly, pl).side;
            if (side === 2) splits++;
            else if (side === 1) front++;
            else if (side === -1) back++;
          }
          const score = splits * 4 + Math.abs(front - back);
          if (score < bestScore) { bestScore = score; best = c; }
        }
      }

      const separator = list[best];
      const pl = planeOf(separator);
      const on = [separator], front = [], back = [];

      for (let k = 0; k < list.length; k++) {
        if (k === best) continue;
        const f = list[k];
        const c = classify(f.poly, pl);
        if (c.side === 0) on.push(f);
        else if (c.side === 1) front.push(f);
        else if (c.side === -1) back.push(f);
        else {
          const [a, b] = splitItem(f, c.d);
          if (a) front.push(a);
          if (b) back.push(b);
        }
      }

      // Decals draw after their supporting surface.
      on.sort((a, b) => (a.decal ? 1 : 0) - (b.decal ? 1 : 0)
        || (a.o.decalOrder || 0) - (b.o.decalOrder || 0));

      node.plane = pl;
      node.on = on;
      node.front = { list: front };
      node.back = { list: back };
      stack.push(node.front, node.back);
    }

    prof('bangun_bsp', mark);
    mark = performance.now();

    // Insert boards (splitting them along the way when they cross planes).
    for (const it of boards) {
      if (!it.board) continue;
      const queue = [{ node: root, poly: it.board }];
      let pieces = 0;
      while (queue.length) {
        const { node, poly } = queue.pop();
        if (node.leaf) { node.items.push({ it, poly, z: avgZ(poly) }); pieces++; continue; }
        const c = classify(poly, node.plane);
        if (c.side === 2) {
          const [front, back] = splitPolygon(poly, c.d, null);
          if (front.poly.length >= 3) queue.push({ node: node.front, poly: front.poly });
          if (back.poly.length >= 3) queue.push({ node: node.back, poly: back.poly });
        } else {
          queue.push({ node: c.side === -1 ? node.back : node.front, poly });
        }
      }
      it.pieces = pieces;
    }

    // ------------------------------------------------------------------
    // 3) Drawing primitives
    // ------------------------------------------------------------------
    const outlineWidth = (z) => env.outlineW * S * clamp(3 / Math.max(0.3, z), 0.45, 2.2);

    const drawShadows = () => {
      if (!shadowPolys.length) return;
      if (shadowCanvas.width !== W || shadowCanvas.height !== H) {
        shadowCanvas.width = W;
        shadowCanvas.height = H;
      }
      sctx.clearRect(0, 0, W, H);
      sctx.fillStyle = '#000';
      for (const sp of shadowPolys) {
        const poly = clipNear(sp.map((p) => ({ c: toCam(p), w: p })));
        if (poly.length < 3) continue;
        sctx.beginPath();
        poly.forEach((p, i) => {
          const q = proj(p.c);
          i ? sctx.lineTo(q[0], q[1]) : sctx.moveTo(q[0], q[1]);
        });
        sctx.closePath();
        sctx.fill();
      }
      ctx.save();
      ctx.globalAlpha = env.shadow;
      ctx.drawImage(shadowCanvas, 0, 0);
      ctx.restore();
    };

    const drawBoard = (b) => {
      const paint = () => (b.it.kind === 'char' ? drawChar(b.it) : drawSprite(b.it));
      if (b.it.pieces <= 1) { paint(); return; }
      const pts = b.poly.map((p) => proj(p.c));
      ctx.save();
      ctx.beginPath();
      pts.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])));
      ctx.closePath();
      ctx.clip();
      paint();
      ctx.restore();
    };

    prof('sisip_papan', mark);
    mark = performance.now();

    // 1) floor (far ΓåÆ near) with its decals, 2) shadows
    floor.sort((a, b) => (a.decal ? 1 : 0) - (b.decal ? 1 : 0) || b.key - a.key);
    for (const it of floor) drawFace(it);

    prof('gambar_lantai', mark);
    mark = performance.now();

    drawShadows();

    prof('gambar_bayangan', mark);
    mark = performance.now();

    // 3) BSP walk back ΓåÆ front
    const walk = [{ node: root, phase: 0 }];
    while (walk.length) {
      const top = walk.pop();
      const node = top.node;
      if (node.leaf) {
        node.items.sort((a, b) => b.z - a.z);
        for (const b of node.items) drawBoard(b);
        continue;
      }
      const camInFront = v3.dot(node.plane.n, camPos) - node.plane.d >= 0;
      const near = camInFront ? node.front : node.back;
      const far = camInFront ? node.back : node.front;
      if (top.phase === 0) {
        walk.push({ node, phase: 1 });
        walk.push({ node: far, phase: 0 });
      } else {
        for (const face of node.on) drawFace(face);
        walk.push({ node: near, phase: 0 });
      }
    }

    prof('gambar_bsp', mark);
    mark = performance.now();

    // 4) effects (particles, lights) on top
    fx.sort((a, b) => a.layer - b.layer || b.key - a.key);
    for (const it of fx) {
      if (it.kind === 'light') drawLight(it);
      else if (it.kind === 'particles') drawParticles(it);
    }

    prof('efek', mark);

    // Evict region canvases unused for a few frames (across all scenes, so
    // memory never piles up).
    for (const o of REGION_OWNERS as Set<any>) {
      for (const [key, reg] of o._reg) {
        if (reg.used < frameNo - 3) {
          reg.c.width = reg.c.height = 0;
          o._reg.delete(key);
        }
      }
      if (!o._reg.size) REGION_OWNERS.delete(o);
    }

    // ------------------------------------------------------------------
    // Per-item drawing
    // ------------------------------------------------------------------

    function drawFace(it) {
      const pts = it.poly.map((p) => proj(p.c));
      const o = it.o;
      ctx.globalAlpha = o.opacity ?? 1;

      if (o.texture && it.poly[0].uv) {
        // Region canvas: only the part of the texture this face uses, at
        // screen resolution ΓåÆ sharp.
        const us = it.poly.map((p) => p.uv[0]);
        const vs = it.poly.map((p) => p.uv[1]);
        const u0 = Math.min(...us), u1 = Math.max(...us);
        const v0 = Math.min(...vs), v1 = Math.max(...vs);
        const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
        const screenBox = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));

        const region = getRegion(o, t, u0, v0, u1, v1, screenBox);
        const ru = Math.max(1e-6, u1 - u0), rv = Math.max(1e-6, v1 - v0);
        const tw = region.width / ru, th = region.height / rv;
        const texCoord = (p) => [(p.uv[0] - u0) * tw, (p.uv[1] - v0) * th];

        for (let i = 1; i < pts.length - 1; i++) {
          drawTexturedTriangle(
            ctx, region,
            pts[0], pts[i], pts[i + 1],
            texCoord(it.poly[0]), texCoord(it.poly[i]), texCoord(it.poly[i + 1]),
          );
        }

        // Extra darkening for faces turned away from the sun.
        if (it.b < 0.999) {
          ctx.beginPath();
          pts.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])));
          ctx.closePath();
          ctx.fillStyle = `rgba(0,0,0,${(1 - it.b) * 0.9})`;
          ctx.fill();
        }
      } else {
        ctx.beginPath();
        pts.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])));
        ctx.closePath();

        const fill = shadeColor(it.col, it.b, it.dist);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineJoin = 'round';

        if (o.outline && !it.smooth && !it.edges) {
          ctx.strokeStyle = typeof o.outline === 'string' ? o.outline : env.outline;
          ctx.lineWidth = outlineWidth(it.key);
          ctx.stroke();
        } else {
          // Hide antialiasing seams...
          ctx.strokeStyle = fill;
          ctx.lineWidth = 1.2;
          ctx.stroke();
          // ...and outline only the original edges of split pieces.
          if (o.outline && !it.smooth && it.edges) {
            ctx.beginPath();
            for (let i = 0; i < pts.length; i++) {
              if (!it.edges[i]) continue;
              const q = pts[i], r2 = pts[(i + 1) % pts.length];
              ctx.moveTo(q[0], q[1]);
              ctx.lineTo(r2[0], r2[1]);
            }
            ctx.strokeStyle = typeof o.outline === 'string' ? o.outline : env.outline;
            ctx.lineWidth = outlineWidth(it.key);
            ctx.stroke();
          }
        }
      }
      ctx.globalAlpha = 1;
    }

    /**
     * Region [u0..u1]x[v0..v1] of an object's texture, rendered into its own
     * canvas sized to the on-screen footprint (never below the nominal texRes
     * resolution, capped at 2048 px per side). Cached; redrawn only when the
     * resolution must change a lot or the texture animates.
     */
    function getRegion(o, t, u0, v0, u1, v1, screenBox) {
      const nominal = getTex(o, t, true);
      const FW = nominal.width, FH = nominal.height;
      const rw = Math.max(1e-6, u1 - u0) * FW;
      const rh = Math.max(1e-6, v1 - v0) * FH;

      let k = clamp((screenBox * 1.2) / Math.max(rw, rh), 1, 2048 / Math.max(rw, rh));

      // Global region budget.
      if (regionPx + rw * rh * k * k > REGION_BUDGET) {
        k = Math.max(1, Math.sqrt(Math.max(0, REGION_BUDGET - regionPx) / (rw * rh)));
      }
      // Animated textures get their own per-frame budget (8M px).
      if (!o.texStatic && animPx + rw * rh * k * k > 8e6) {
        k = Math.max(1, Math.sqrt(Math.max(0, 8e6 - animPx) / (rw * rh)));
      }

      const cw = Math.max(8, Math.ceil(rw * k));
      const ch = Math.max(8, Math.ceil(rh * k));

      o._reg = o._reg || new Map();
      const key = `${u0.toFixed(4)},${v0.toFixed(4)},${u1.toFixed(4)},${v1.toFixed(4)}`;
      let region = o._reg.get(key);

      // Hysteresis: resize only on significant growth/shrink.
      const resize = !region
        || cw > region.c.width * 1.1 || ch > region.c.height * 1.1
        || (cw < region.c.width * 0.45 && ch < region.c.height * 0.45);
      if (resize) {
        region = { c: document.createElement('canvas'), t: null };
        region.c.width = cw;
        region.c.height = ch;
        o._reg.set(key, region);
      }

      if (resize || (!o.texStatic && region.t !== t)) {
        const x = region.c.getContext('2d');
        x.setTransform(1, 0, 0, 1, 0, 0);
        x.clearRect(0, 0, region.c.width, region.c.height);
        const sx = region.c.width / rw, sy = region.c.height / rh;
        x.setTransform(sx, 0, 0, sy, -u0 * FW * sx, -v0 * FH * sy);
        o.texture(x, t, o, FW, FH);
        x.setTransform(1, 0, 0, 1, 0, 0);
        region.t = t;
      }

      region.used = frameNo;
      regionPx += region.c.width * region.c.height;
      if (!o.texStatic) animPx += region.c.width * region.c.height;
      REGION_OWNERS.add(o);
      return region.c;
    }

    /** Nominal full texture canvas of an object (aspect-matched to texRes). */
    function getTex(o, t, sizeOnly = false) {
      if (!o._tex) {
        o._tex = document.createElement('canvas');
        const [w, h] = o.params.size || [1, 1];
        const ar = o.shape === 'wall'
          ? Math.hypot(o.params.to[0] - o.params.from[0], o.params.to[1] - o.params.from[1]) / (o.params.h ?? 2.8)
          : w / h;
        o._tex.width = Math.round(o.texRes * Math.min(2, Math.max(0.5, ar)));
        o._tex.height = Math.round(o.texRes * Math.min(2, Math.max(0.5, 1 / ar)));
        o._texDrawn = false;
      }
      if (sizeOnly) return o._tex;
      if (!o._texDrawn || !o.texStatic) {
        const c = o._tex.getContext('2d');
        c.clearRect(0, 0, o._tex.width, o._tex.height);
        o.texture(c, t, o, o._tex.width, o._tex.height);
        o._texDrawn = true;
      }
      return o._tex;
    }

    /** Screen-space foot/head/angle of an upright object. */
    function screenUp(pos, h) {
      const a = toCam(pos);
      const b = toCam(v3.add(pos, [0, h, 0]));
      if (a[2] < NEAR || b[2] < NEAR) return null;
      const pa = proj(a), pb = proj(b);
      return {
        foot: pa,
        head: pb,
        ang: Math.atan2(pb[0] - pa[0], -(pb[1] - pa[1])),
        z: a[2],
      };
    }

    function drawChar(it) {
      const { s, pos, h, o } = it;
      const su = screenUp(pos, h);
      if (!su) return;
      const sizePx = (h * focal) / su.z;

      // Facing relative to the camera.
      const yaw = deg(s.yaw || 0);
      const fw = [Math.sin(yaw), 0, Math.cos(yaw)];
      const V = charView(-v3.dot(fw, f), v3.dot(fw, r), o.ch.facing);

      ctx.save();
      ctx.translate(su.foot[0], su.foot[1]);
      ctx.rotate(su.ang);
      const joints = drawStickman(ctx, 0, 0, sizePx, { ...s, ...V });
      if (o.ch.extra) o.ch.extra(ctx, joints, s.t, sizePx);
      ctx.restore();
      o._screen = { foot: su.foot, size: sizePx, joints };
    }

    function drawSprite(it) {
      const o = it.o;
      const su = screenUp(it.pos, 1);
      if (!su) return;
      const scale = focal / su.z;
      ctx.save();
      ctx.globalAlpha = o.opacity ?? 1;
      ctx.translate(su.foot[0], su.foot[1]);
      ctx.rotate(su.ang);
      ctx.scale(scale, scale);
      o.draw(ctx, t, o);
      ctx.restore();
    }

    function drawLight(it) {
      const o = it.o;
      const q = proj(it.c);
      const rad = (o.radius * focal) / it.c[2];
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(q[0], q[1], 0, q[0], q[1], rad);
      const c = hexToRgb(o.color);
      g.addColorStop(0, rgbStr(c, 0.55 * o.intensity));
      g.addColorStop(0.35, rgbStr(c, 0.22 * o.intensity));
      g.addColorStop(1, rgbStr(c, 0));
      ctx.fillStyle = g;
      ctx.fillRect(q[0] - rad, q[1] - rad, rad * 2, rad * 2);
      ctx.restore();
    }

    function drawParticles(it) {
      const o = it.o;
      const c = hexToRgb(o.color);
      for (let i = 0; i < o.count; i++) {
        // Deterministic per-particle hashes.
        const h1 = Math.sin(i * 12.9898 + o.seed * 78.233) * 43758.5453;
        const r1 = h1 - Math.floor(h1);
        const h2 = Math.sin(i * 39.3468 + o.seed * 11.135) * 24634.6345;
        const r2 = h2 - Math.floor(h2);
        const h3 = Math.sin(i * 73.156 + o.seed * 52.235) * 12345.6789;
        const r3 = h3 - Math.floor(h3);

        let age = t - o.start;
        if (age < 0) continue;
        let ph = age / o.life + r1;
        if (!o.loop && ph >= 1 + r1) continue;
        ph %= 1;
        age = ph * o.life;

        const origin = [
          o.origin[0] + (r2 - 0.5) * o.spread[0],
          o.origin[1] + (r3 - 0.5) * o.spread[1],
          o.origin[2] + (r1 - 0.5) * o.spread[2],
        ];
        const vel = [
          o.velocity[0] * (0.6 + r3 * 0.8),
          o.velocity[1] * (0.6 + r2 * 0.8),
          o.velocity[2] * (0.6 + r1 * 0.8),
        ];
        const p = [
          origin[0] + vel[0] * age,
          origin[1] + vel[1] * age + 0.5 * o.gravity * age * age,
          origin[2] + vel[2] * age,
        ];

        const cc = toCam(p);
        if (cc[2] < NEAR) continue;
        const q = proj(cc);
        const sz = Math.max(1, (o.size * focal) / cc[2]);
        const alpha = o.opacity * (o.fade ? Math.sin(ph * Math.PI) : 1);

        ctx.fillStyle = rgbStr(c, alpha);
        ctx.strokeStyle = rgbStr(c, alpha);

        if (o.kind === 'streak') {
          const tail = v3.sub(p, v3.mul(v3.add(vel, [0, o.gravity * age, 0]), 0.04));
          const c2 = toCam(tail);
          if (c2[2] < NEAR) continue;
          const q2 = proj(c2);
          ctx.lineWidth = sz;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(q[0], q[1]);
          ctx.lineTo(q2[0], q2[1]);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(q[0], q[1], sz, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    return { focal, toCam, proj };
  }

  /** Release region canvases owned by this world's objects. */
  function dispose(world) {
    for (const o of (world ? world.objects : [])) {
      if (!o._reg) continue;
      for (const region of o._reg.values()) region.c.width = region.c.height = 0;
      o._reg.clear();
      REGION_OWNERS.delete(o);
    }
  }

  return { render, dispose, ctx, canvas, kind: 'lite' };
}