// Lite3D — renderer 3D software di atas Canvas 2D (tanpa WebGL, tanpa dependensi).
// Tampilan: flat/toon-shaded + outline kartun → "terlihat 2D, tetapi ruang & kamera 3D".
// Painter's algorithm per-layer: layer 0 (lantai/dinding/langit-langit) → bayangan → layer 1 (isi) → layer 2 (glow/partikel).
import { v3, clamp, hexToRgb, rgbStr, smoothstep, deg } from '../core/math.js';
import { drawStickman, charView } from '../character/stickman.js';
import { toWorld, rotOnly } from './world.js';
import { cameraBasis } from '../camera/camera3d.js';

const NEAR = 0.06;

function newell(pts) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return v3.norm([nx, ny, nz]);
}

// Clip poligon (titik kamera + atribut uv) pada z > NEAR
function clipNear(poly) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const ain = a.c[2] > NEAR, bin = b.c[2] > NEAR;
    if (ain) out.push(a);
    if (ain !== bin) {
      const k = (NEAR - a.c[2]) / (b.c[2] - a.c[2]);
      out.push({ c: v3.lerp(a.c, b.c, k), uv: a.uv && b.uv ? [a.uv[0] + (b.uv[0] - a.uv[0]) * k, a.uv[1] + (b.uv[1] - a.uv[1]) * k] : null, w: v3.lerp(a.w, b.w, k) });
    }
  }
  return out;
}

// Potong poligon (titik {c,w,uv}) dengan bidang: d[i] = jarak bertanda titik i. Mengembalikan [depan(d>=0), belakang(d<0)].
// edges[i] = apakah sisi i→i+1 adalah tepi asli (untuk outline); sisi potongan baru = false.
function splitPoly(poly, d, edges) {
  const lerpP = (a, b, k) => ({ c: v3.lerp(a.c, b.c, k), w: v3.lerp(a.w, b.w, k), uv: a.uv && b.uv ? [a.uv[0] + (b.uv[0] - a.uv[0]) * k, a.uv[1] + (b.uv[1] - a.uv[1]) * k] : null });
  const side = (sg) => {
    const out = [], fl = [];
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length, a = poly[i], b = poly[j], ina = sg * d[i] >= 0, inb = sg * d[j] >= 0, f = edges ? edges[i] : true;
      if (ina) { out.push(a); fl.push(f); }
      if (ina !== inb) { const k = d[i] / (d[i] - d[j]); out.push(lerpP(a, b, k)); fl.push(ina ? false : f); }
    }
    return { poly: out, edges: fl };
  };
  return [side(1), side(-1)];
}

let G_FRAME = 0;              // penghitung render global (semua adegan Lite3D)
const REG_OBJS = new Set();   // objek yang memegang kanvas wilayah tekstur

function convexHull2(pts) { // [x,z]
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

function drawTexTri(ctx, img, p0, p1, p2, t0, t1, t2) {
  const [x0, y0] = p0, [x1, y1] = p1, [x2, y2] = p2;
  const [u0, v0] = t0, [u1, v1] = t1, [u2, v2] = t2;
  const det = u0 * v1 + v0 * u2 + u1 * v2 - v1 * u2 - v0 * u1 - u0 * v2;
  if (Math.abs(det) < 1e-9) return;
  const a = (x0 * v1 + v0 * x2 + x1 * v2 - v1 * x2 - v0 * x1 - x0 * v2) / det;
  const b = (y0 * v1 + v0 * y2 + y1 * v2 - v1 * y2 - v0 * y1 - y0 * v2) / det;
  const c = (u0 * x1 + x0 * u2 + u1 * x2 - x1 * u2 - x0 * u1 - u0 * x2) / det;
  const d = (u0 * y1 + y0 * u2 + u1 * y2 - y1 * u2 - y0 * u1 - u0 * y2) / det;
  const e = (u0 * v1 * x2 + v0 * x1 * u2 + x0 * u1 * v2 - x0 * v1 * u2 - v0 * u1 * x2 - u0 * x1 * v2) / det;
  const f = (u0 * v1 * y2 + v0 * y1 * u2 + y0 * u1 * v2 - y0 * v1 * u2 - v0 * u1 * y2 - u0 * y1 * v2) / det;
  // perbesar sedikit segitiga clip untuk menutup celah antar-segitiga
  const cx = (x0 + x1 + x2) / 3, cy = (y0 + y1 + y2) / 3, g = (x, y) => { const dx = x - cx, dy = y - cy, l = Math.hypot(dx, dy) || 1; return [x + (dx / l) * 0.7, y + (dy / l) * 0.7]; };
  const q0 = g(x0, y0), q1 = g(x1, y1), q2 = g(x2, y2);
  ctx.save();
  ctx.beginPath(); ctx.moveTo(q0[0], q0[1]); ctx.lineTo(q1[0], q1[1]); ctx.lineTo(q2[0], q2[1]); ctx.closePath(); ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

export function createLite3D(canvas) {
  const ctx = canvas.getContext('2d');
  const shadowCanvas = document.createElement('canvas');
  const sctx = shadowCanvas.getContext('2d');

  const REGION_BUDGET = 48e6; // piksel total kanvas wilayah per frame (≈190 MB) — di atas itu resolusi diturunkan
  function render(world, pose, t) {
    const W = canvas.width, H = canvas.height;
    const frameNo = ++G_FRAME;
    const PF = (k, t0) => { if (window.__profOn) { const P = (window.__prof = window.__prof || {}); P['lite.' + k] = (P['lite.' + k] || 0) + performance.now() - t0; } };
    let tq = performance.now();
    let regionPx = 0, animPx = 0;
    const env = world.env;
    const S = H / 1080; // skala garis relatif 1080p
    const { f, r, u } = cameraBasis(pose);
    const F = H / 2 / Math.tan(deg(pose.fov || 45) / 2);
    const camPos = pose.pos;
    const toCam = (p) => { const d = v3.sub(p, camPos); return [v3.dot(d, r), v3.dot(d, u), v3.dot(d, f)]; };
    const proj = (c) => [W / 2 + (c[0] * F) / c[2], H / 2 - (c[1] * F) / c[2]];
    const sun = env.sun;
    const lightRGB = hexToRgb(env.lightColor);
    const fog = env.fog;
    const fogRGB = fog ? hexToRgb(fog.color) : null;

    const shadeColor = (hex, b, dist) => {
      const c = hexToRgb(hex);
      let o = [c[0] * b * lightRGB[0] / 255, c[1] * b * lightRGB[1] / 255, c[2] * b * lightRGB[2] / 255];
      if (fog && dist != null) {
        const k = smoothstep(fog.near ?? 10, fog.far ?? 40, dist) * (fog.max ?? 1);
        o = o.map((v, i) => v + (fogRGB[i] - v) * k);
      }
      return rgbStr(o.map((v) => clamp(v, 0, 255)));
    };
    const bright = (n) => {
      const lam = Math.max(0, v3.dot(n, sun));
      const band = env.toon ? (lam > 0.55 ? 1 : lam > 0.2 ? 0.62 : 0.34) : lam;
      return env.ambient + (1 - env.ambient) * band;
    };

    // --- background / sky ---
    const sky = env.sky;
    if (typeof sky === 'function') sky(ctx, W, H, t, pose);
    else {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, sky.top); g.addColorStop(1, sky.bottom);
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }

    const items = [];
    const shadows = [];
    for (const o of world.objects) {
      if (!o.visible || o.type === 'group') continue;
      let par = o.parent, hidden = false;
      while (par) { if (par.visible === false) hidden = true; par = par.parent; }
      if (hidden) continue;

      if (o.type === 'mesh') {
        const wv = o.mesh.verts.map((p) => toWorld(p, o));
        const cv = wv.map(toCam);
        if (o.castShadow && env.shadow > 0) {
          const y0 = o.shadowY ?? 0;
          const pts = wv.filter((p) => p[1] >= y0 - 0.01).map((p) => { const k = (p[1] - y0) / Math.max(0.15, sun[1]); return [p[0] - sun[0] * k, p[2] - sun[2] * k]; });
          if (pts.length >= 3) shadows.push(convexHull2(pts).map(([x, z]) => [x, y0 + 0.005, z]));
        }
        o.mesh.faces.forEach((face, fi) => {
          const wp = face.idx.map((i) => wv[i]);
          let n = newell(wp);
          const center = v3.mul(wp.reduce((a, b) => v3.add(a, b), [0, 0, 0]), 1 / wp.length);
          const toEye = v3.sub(camPos, center);
          if (v3.dot(n, toEye) < 0) { if (!o.doubleSided) return; n = v3.mul(n, -1); }
          let col = face.color || (face.cap === 'top' && o.params.capColor) || o.color;
          if (typeof col === 'function') col = col(t, o, face, fi);
          const b = o.emissive || o.flat ? 1 : bright(n);
          const base = face.idx.map((i) => ({ c: cv[i], uv: o.mesh.uv ? o.mesh.uv[i] : null, w: wv[i] }));
          let pieces = [{ poly: base, edges: base.map(() => true) }];
          const texQuad = !!(o.texture && o.mesh.uv && base.length === 4);
          let tnu = 1, tnv = 1;
          if (texQuad && base.every((q) => q.c[2] > NEAR)) {
            // sisi bertekstur yang tampil besar di layar dipecah agar tiap potongan punya kanvas tajam (≤ ~1400 px)
            const [A, B, , D] = base.map((q) => proj(q.c));
            // dibulatkan ke 1/2/4/8/16 agar batas potongan STABIL antar frame (kanvas wilayah bisa dipakai ulang)
            const p2 = (v) => Math.min(16, 2 ** Math.ceil(Math.log2(Math.max(1, v))));
            tnu = p2(Math.hypot(B[0] - A[0], B[1] - A[1]) / 1400); tnv = p2(Math.hypot(D[0] - A[0], D[1] - A[1]) / 1400);
          }
          if (tnu > 1 || tnv > 1) {
            const [A, B, C, D] = base;
            const nu = tnu, nv = tnv;
            if (nu > 1 || nv > 1) {
              const bl = (a, b, c, d, u, v) => a * (1 - u) * (1 - v) + b * u * (1 - v) + c * u * v + d * (1 - u) * v;
              const at = (u, v) => { const w = [0, 1, 2].map((k) => bl(A.w[k], B.w[k], C.w[k], D.w[k], u, v)); return { w, c: toCam(w), uv: A.uv ? [bl(A.uv[0], B.uv[0], C.uv[0], D.uv[0], u, v), bl(A.uv[1], B.uv[1], C.uv[1], D.uv[1], u, v)] : null }; };
              pieces = [];
              for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
                const u0 = i / nu, u1 = (i + 1) / nu, v0 = j / nv, v1 = (j + 1) / nv;
                pieces.push({ poly: [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)], edges: [j === 0, i === nu - 1, j === nv - 1, i === 0] });
              }
            }
          }
          for (const pc of pieces) {
            const clipped = clipNear(pc.poly);
            if (clipped.length < 3) continue;
            const edges = clipped.length === pc.poly.length && clipped.every((q, k) => q === pc.poly[k]) ? pc.edges : null;
            const z = clipped.reduce((a, p) => a + p.c[2], 0) / clipped.length;
            const cen = v3.mul(clipped.reduce((a, p) => v3.add(a, p.w), [0, 0, 0]), 1 / clipped.length);
            items.push({ kind: 'face', layer: o.layer, key: z + (o.depthBias || 0), o, poly: clipped, edges, col, b, dist: v3.len(toEye), decal: o.decal, smooth: o.smooth, n, center: cen });
          }
        });
      } else if (o.type === 'character') {
        const s = o._state; if (!s) continue;
        const pos = o.parent ? toWorld([0, 0, 0], { ...o, rot: [0, 0, 0], scale: 1 }) : s.pos;
        const h = o.ch.height * (s.scale || 1);
        const cMid = toCam(v3.add(pos, [0, h * 0.5, 0]));
        if (cMid[2] < NEAR * 2) continue;
        if (o.castShadow && env.shadow > 0) {
          const rad = h * 0.2, sh = [];
          for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; sh.push([pos[0] + Math.cos(a) * rad - sun[0] * 0.15, pos[1] + 0.006, pos[2] + Math.sin(a) * rad * 0.7 - sun[2] * 0.15]); }
          shadows.push(sh);
        }
        items.push({ kind: 'char', layer: o.layer, key: cMid[2] + (o.depthBias || 0), o, s, pos, h, dist: v3.len(v3.sub(pos, camPos)) });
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

    // ===================== URUTAN GAMBAR: BSP TREE =====================
    // Semua sisi (dinding, benda, decal) disusun dalam BSP tree → urutan belakang→depan yang BENAR secara geometris
    // di seluruh layar (sisi yang saling menembus dipotong). Karakter & sprite = papan (polygon) yang disisipkan ke tree;
    // bila terpotong, tiap potongan digambar dengan clip. Lantai (cangkang datar di bawah kamera) digambar paling awal,
    // lalu bayangan. Efek (partikel, cahaya) paling akhir.
    PF('siapkan_objek', tq); tq = performance.now();
    const faces = [], boards = [], fx = [];
    const floorObjs = new Set();
    for (const it of items) {
      if (it.kind === 'face' && it.o.layer === 0 && !it.decal && Math.abs(it.n[1]) > 0.9 && it.center[1] < camPos[1] - 0.01) floorObjs.add(it.o);
    }
    const floor = [];
    for (const it of items) {
      if (it.kind === 'face') {
        if (floorObjs.has(it.o) || (it.decal && it.o.parent && floorObjs.has(it.o.parent))) floor.push(it); else faces.push(it);
      } else if (it.kind === 'char' || it.kind === 'sprite') boards.push(it);
      else fx.push(it);
    }
    // papan karakter: tegak, menghadap kamera (sumbu Y); tinggi disesuaikan agar proyeksinya menutup gambar karakter
    const mkPt = (w) => ({ w, c: toCam(w), uv: null });
    for (const it of boards) {
      let quad;
      if (it.kind === 'char') {
        const { pos, h } = it;
        const L = Math.hypot(camPos[0] - pos[0], camPos[2] - pos[2]) || 1e-6;
        const rb = [(camPos[2] - pos[2]) / L, 0, -(camPos[0] - pos[0]) / L];
        const elev = Math.atan2(Math.abs(camPos[1] - (pos[1] + h * 0.5)), L);
        const Hb = h * 1.15 / Math.max(0.3, Math.cos(elev)), hw = h * 0.65;
        quad = [v3.add(pos, v3.mul(rb, -hw)), v3.add(pos, v3.mul(rb, hw)), v3.add(v3.add(pos, v3.mul(rb, hw)), [0, Hb, 0]), v3.add(v3.add(pos, v3.mul(rb, -hw)), [0, Hb, 0])];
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
    const cenOf = (poly) => v3.mul(poly.reduce((a, p) => v3.add(a, p.w), [0, 0, 0]), 1 / poly.length);
    // klasifikasi poligon terhadap bidang: 1 depan, -1 belakang, 0 sebidang, 2 menyilang (+ jarak titik)
    const classify = (poly, pl) => {
      let fr = false, bk = false; const d = poly.map((p) => v3.dot(pl.n, p.w) - pl.d);
      for (const x of d) { if (x > EPS) fr = true; else if (x < -EPS) bk = true; }
      return { side: fr && bk ? 2 : fr ? 1 : bk ? -1 : 0, d };
    };
    const splitFace = (it, d) => {
      const [fr, bk] = splitPoly(it.poly, d, it.edges || it.poly.map(() => true));
      const mk = (q) => (q.poly.length >= 3 ? { ...it, poly: q.poly, edges: q.edges, center: cenOf(q.poly), key: avgZ(q.poly) } : null);
      return [mk(fr), mk(bk)];
    };
    // bangun BSP (iteratif; pemisah: cangkang dulu, lalu kandidat dengan potongan paling sedikit)
    const root = { list: faces };
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      const list = node.list; delete node.list;
      if (!list.length) { node.leaf = true; node.items = []; continue; }
      let best = 0;
      const shellIdx = list.findIndex((f) => f.o.layer === 0 && !f.decal);
      if (shellIdx >= 0) best = shellIdx;
      else if (list.length > 2) {
        let bestScore = Infinity;
        const step = Math.max(1, Math.floor(list.length / 5));
        for (let c = 0; c < list.length && c < step * 5; c += step) {
          const pl = planeOf(list[c]); let sp = 0, fr = 0, bk = 0;
          for (const f of list) { const k = classify(f.poly, pl).side; if (k === 2) sp++; else if (k === 1) fr++; else if (k === -1) bk++; }
          const score = sp * 4 + Math.abs(fr - bk);
          if (score < bestScore) { bestScore = score; best = c; }
        }
      }
      const sp = list[best], pl = planeOf(sp);
      const on = [sp], front = [], back = [];
      for (let k = 0; k < list.length; k++) {
        if (k === best) continue;
        const f = list[k], c = classify(f.poly, pl);
        if (c.side === 0) on.push(f); else if (c.side === 1) front.push(f); else if (c.side === -1) back.push(f);
        else { const [a, b] = splitFace(f, c.d); if (a) front.push(a); if (b) back.push(b); }
      }
      on.sort((a, b) => (a.decal ? 1 : 0) - (b.decal ? 1 : 0) || (a.o.decalOrder || 0) - (b.o.decalOrder || 0));
      node.plane = pl; node.on = on; node.front = { list: front }; node.back = { list: back };
      stack.push(node.front, node.back);
    }
    PF('bangun_bsp', tq); tq = performance.now();
    // sisipkan papan karakter/sprite (dipotong bila melintasi bidang)
    for (const it of boards) {
      if (!it.board) continue;
      const q = [{ node: root, poly: it.board }];
      let pieces = 0;
      while (q.length) {
        const { node, poly } = q.pop();
        if (node.leaf) { node.items.push({ it, poly, z: avgZ(poly) }); pieces++; continue; }
        const c = classify(poly, node.plane);
        if (c.side === 2) {
          const [fr, bk] = splitPoly(poly, c.d, null);
          if (fr.poly.length >= 3) q.push({ node: node.front, poly: fr.poly });
          if (bk.poly.length >= 3) q.push({ node: node.back, poly: bk.poly });
        } else q.push({ node: c.side === -1 ? node.back : node.front, poly });
      }
      it.pieces = pieces;
    }

    const olw = (z) => env.outlineW * S * clamp(3 / Math.max(0.3, z), 0.45, 2.2);
    const drawShadows = () => {
      if (!shadows.length) return;
      if (shadowCanvas.width !== W || shadowCanvas.height !== H) { shadowCanvas.width = W; shadowCanvas.height = H; }
      sctx.clearRect(0, 0, W, H);
      sctx.fillStyle = '#000';
      for (const sp of shadows) {
        let poly = clipNear(sp.map((p) => ({ c: toCam(p), w: p })));
        if (poly.length < 3) continue;
        sctx.beginPath(); poly.forEach((p, i) => { const q = proj(p.c); i ? sctx.lineTo(q[0], q[1]) : sctx.moveTo(q[0], q[1]); }); sctx.closePath(); sctx.fill();
      }
      ctx.save(); ctx.globalAlpha = env.shadow; ctx.drawImage(shadowCanvas, 0, 0); ctx.restore();
    };
    const drawBoard = (b) => {
      const draw = () => (b.it.kind === 'char' ? drawChar(b.it) : drawSprite(b.it));
      if (b.it.pieces <= 1) { draw(); return; }
      const pts = b.poly.map((p) => proj(p.c));
      ctx.save(); ctx.beginPath(); pts.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath(); ctx.clip(); draw(); ctx.restore();
    };

    PF('sisip_papan', tq); tq = performance.now();
    // 1) lantai (jauh → dekat) + decal lantai, 2) bayangan
    floor.sort((a, b) => (a.decal ? 1 : 0) - (b.decal ? 1 : 0) || b.key - a.key);
    for (const it of floor) drawFace(it);
    PF('gambar_lantai', tq); tq = performance.now();
    drawShadows();
    PF('gambar_bayangan', tq); tq = performance.now();
    // 3) BSP belakang → depan
    const walk = [{ node: root, phase: 0 }];
    while (walk.length) {
      const top = walk.pop(), node = top.node;
      if (node.leaf) { node.items.sort((a, b) => b.z - a.z); for (const b of node.items) drawBoard(b); continue; }
      const camFront = v3.dot(node.plane.n, camPos) - node.plane.d >= 0;
      const near = camFront ? node.front : node.back, far = camFront ? node.back : node.front;
      if (top.phase === 0) { walk.push({ node, phase: 1 }); walk.push({ node: far, phase: 0 }); }
      else { for (const f of node.on) drawFace(f); walk.push({ node: near, phase: 0 }); }
    }
    PF('gambar_bsp', tq); tq = performance.now();
    // 4) efek
    fx.sort((a, b) => a.layer - b.layer || b.key - a.key);
    for (const it of fx) { if (it.kind === 'light') drawLight(it); else if (it.kind === 'particles') drawParticles(it); }
    PF("efek", tq); tq = performance.now();
    // buang kanvas wilayah yang tidak dipakai beberapa frame terakhir — termasuk milik adegan lain (mencegah memori menumpuk)
    for (const o of REG_OBJS) { for (const [k2, r] of o._reg) if (r.used < frameNo - 3) { r.c.width = r.c.height = 0; o._reg.delete(k2); } if (!o._reg.size) REG_OBJS.delete(o); }

    function drawFace(it) {
      const pts = it.poly.map((p) => proj(p.c));
      const o = it.o;
      ctx.globalAlpha = o.opacity ?? 1;
      if (o.texture && it.poly[0].uv) {
        // kanvas WILAYAH (sebagian tekstur yang dipakai face ini) dengan resolusi sesuai ukuran tampil → tajam
        const us = it.poly.map((p) => p.uv[0]), vs = it.poly.map((p) => p.uv[1]);
        const u0 = Math.min(...us), u1 = Math.max(...us), v0 = Math.min(...vs), v1 = Math.max(...vs);
        const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
        const sb = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
        const reg = getRegion(o, t, u0, v0, u1, v1, sb);
        const ru = Math.max(1e-6, u1 - u0), rv = Math.max(1e-6, v1 - v0), tw = reg.width / ru, th = reg.height / rv;
        const tc = (p) => [(p.uv[0] - u0) * tw, (p.uv[1] - v0) * th];
        for (let i = 1; i < pts.length - 1; i++) {
          drawTexTri(ctx, reg, pts[0], pts[i], pts[i + 1], tc(it.poly[0]), tc(it.poly[i]), tc(it.poly[i + 1]));
        }
        if (it.b < 0.999) { ctx.beginPath(); pts.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath(); ctx.fillStyle = `rgba(0,0,0,${(1 - it.b) * 0.9})`; ctx.fill(); }
      } else {
        ctx.beginPath(); pts.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath();
        const fill = shadeColor(it.col, it.b, it.dist);
        ctx.fillStyle = fill; ctx.fill();
        ctx.lineJoin = 'round';
        if (o.outline && !it.smooth && !it.edges) { ctx.strokeStyle = typeof o.outline === 'string' ? o.outline : env.outline; ctx.lineWidth = olw(it.key); ctx.stroke(); }
        else {
          ctx.strokeStyle = fill; ctx.lineWidth = 1.2; ctx.stroke(); // tutup celah antialias
          if (o.outline && !it.smooth && it.edges) { // potongan: outline hanya di tepi asli
            ctx.beginPath();
            for (let i = 0; i < pts.length; i++) if (it.edges[i]) { const q = pts[i], r2 = pts[(i + 1) % pts.length]; ctx.moveTo(q[0], q[1]); ctx.lineTo(r2[0], r2[1]); }
            ctx.strokeStyle = typeof o.outline === 'string' ? o.outline : env.outline; ctx.lineWidth = olw(it.key); ctx.stroke();
          }
        }
      }
      ctx.globalAlpha = 1;
    }

    // Wilayah tekstur [u0..u1]×[v0..v1] dalam kanvas sendiri. Ukuran = ukuran tampil di layar (sb px) — tidak pernah
    // lebih kecil dari resolusi nominal (texRes) — maks 2048 px per sisi. Disimpan & hanya digambar ulang bila
    // resolusi perlu naik/turun jauh atau tekstur beranimasi (texStatic:false).
    function getRegion(o, t, u0, v0, u1, v1, sb) {
      const nom = getTex(o, t, true);
      const FW = nom.width, FH = nom.height;
      const rw = Math.max(1e-6, u1 - u0) * FW, rh = Math.max(1e-6, v1 - v0) * FH;
      let k = clamp((sb * 1.2) / Math.max(rw, rh), 1, 2048 / Math.max(rw, rh));
      if (regionPx + rw * rh * k * k > REGION_BUDGET) k = Math.max(1, Math.sqrt(Math.max(0, REGION_BUDGET - regionPx) / (rw * rh)));
      // tekstur beranimasi digambar ulang tiap frame → anggaran terpisah (8 juta px/frame)
      if (!o.texStatic && animPx + rw * rh * k * k > 8e6) k = Math.max(1, Math.sqrt(Math.max(0, 8e6 - animPx) / (rw * rh)));
      const cw = Math.max(8, Math.ceil(rw * k)), ch = Math.max(8, Math.ceil(rh * k));
      o._reg = o._reg || new Map();
      const key = `${u0.toFixed(4)},${v0.toFixed(4)},${u1.toFixed(4)},${v1.toFixed(4)}`;
      let r = o._reg.get(key);
      const resize = !r || cw > r.c.width * 1.1 || ch > r.c.height * 1.1 || (cw < r.c.width * 0.45 && ch < r.c.height * 0.45);
      if (resize) { r = { c: document.createElement('canvas'), t: null }; r.c.width = cw; r.c.height = ch; o._reg.set(key, r); }
      if (resize || (!o.texStatic && r.t !== t)) {
        const x = r.c.getContext('2d');
        x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, r.c.width, r.c.height);
        const sx = r.c.width / rw, sy = r.c.height / rh;
        x.setTransform(sx, 0, 0, sy, -u0 * FW * sx, -v0 * FH * sy);
        o.texture(x, t, o, FW, FH);
        x.setTransform(1, 0, 0, 1, 0, 0);
        r.t = t;
      }
      r.used = frameNo; regionPx += r.c.width * r.c.height; if (!o.texStatic) animPx += r.c.width * r.c.height; REG_OBJS.add(o);
      return r.c;
    }

    function getTex(o, t, sizeOnly = false) {
      if (!o._tex) { o._tex = document.createElement('canvas'); const [w, h] = o.params.size || [1, 1]; const ar = (o.shape === 'wall' ? Math.hypot(o.params.to[0] - o.params.from[0], o.params.to[1] - o.params.from[1]) / (o.params.h ?? 2.8) : w / h); o._tex.width = Math.round(o.texRes * Math.min(2, Math.max(0.5, ar))); o._tex.height = Math.round(o.texRes * Math.min(2, Math.max(0.5, 1 / ar))); o._texDrawn = false; }
      if (sizeOnly) return o._tex; // hanya ukuran nominal (FW×FH) untuk getRegion
      if (!o._texDrawn || !o.texStatic) {
        const c = o._tex.getContext('2d');
        c.clearRect(0, 0, o._tex.width, o._tex.height);
        o.texture(c, t, o, o._tex.width, o._tex.height);
        o._texDrawn = true;
      }
      return o._tex;
    }

    function screenUp(pos, h) {
      const a = toCam(pos), b = toCam(v3.add(pos, [0, h, 0]));
      if (a[2] < NEAR || b[2] < NEAR) return null;
      const pa = proj(a), pb = proj(b);
      return { foot: pa, head: pb, ang: Math.atan2(pb[0] - pa[0], -(pb[1] - pa[1])), z: a[2] };
    }

    function drawChar(it) {
      const { s, pos, h, o } = it;
      const su = screenUp(pos, h); if (!su) return;
      const sizePx = (h * F) / su.z;
      // arah hadap relatif kamera
      const yaw = deg(s.yaw || 0);
      const fw = [Math.sin(yaw), 0, Math.cos(yaw)];
      const V = charView(-v3.dot(fw, f), v3.dot(fw, r), o.ch.facing);
      ctx.save();
      ctx.translate(su.foot[0], su.foot[1]);
      ctx.rotate(su.ang);
      if (fog) ctx.globalAlpha = 1;
      const joints = drawStickman(ctx, 0, 0, sizePx, { ...s, ...V });
      if (o.ch.extra) o.ch.extra(ctx, joints, s.t, sizePx);
      ctx.restore();
      o._screen = { foot: su.foot, size: sizePx, joints };
    }

    function drawSprite(it) {
      const o = it.o;
      const su = screenUp(it.pos, 1); if (!su) return;
      const scale = F / su.z;
      ctx.save();
      ctx.globalAlpha = o.opacity ?? 1;
      ctx.translate(su.foot[0], su.foot[1]);
      ctx.rotate(su.ang);
      ctx.scale(scale, scale);
      if (o.anchor === 'center') ctx.translate(0, 0);
      o.draw(ctx, t, o);
      ctx.restore();
    }

    function drawLight(it) {
      const o = it.o, q = proj(it.c), rad = (o.radius * F) / it.c[2];
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(q[0], q[1], 0, q[0], q[1], rad);
      const c = hexToRgb(o.color);
      g.addColorStop(0, rgbStr(c, 0.55 * o.intensity)); g.addColorStop(0.35, rgbStr(c, 0.22 * o.intensity)); g.addColorStop(1, rgbStr(c, 0));
      ctx.fillStyle = g; ctx.fillRect(q[0] - rad, q[1] - rad, rad * 2, rad * 2);
      ctx.restore();
    }

    function drawParticles(it) {
      const o = it.o, c = hexToRgb(o.color);
      for (let i = 0; i < o.count; i++) {
        const h1 = Math.sin(i * 12.9898 + o.seed * 78.233) * 43758.5453, r1 = h1 - Math.floor(h1);
        const h2 = Math.sin(i * 39.3468 + o.seed * 11.135) * 24634.6345, r2 = h2 - Math.floor(h2);
        const h3 = Math.sin(i * 73.156 + o.seed * 52.235) * 12345.6789, r3 = h3 - Math.floor(h3);
        let age = t - o.start;
        if (age < 0) continue;
        let ph = age / o.life + r1;
        if (!o.loop && ph >= 1 + r1) continue;
        ph = ph % 1; age = ph * o.life;
        const p0 = [o.origin[0] + (r2 - 0.5) * o.spread[0], o.origin[1] + (r3 - 0.5) * o.spread[1], o.origin[2] + (r1 - 0.5) * o.spread[2]];
        const v = [o.velocity[0] * (0.6 + r3 * 0.8), o.velocity[1] * (0.6 + r2 * 0.8), o.velocity[2] * (0.6 + r1 * 0.8)];
        const p = [p0[0] + v[0] * age, p0[1] + v[1] * age + 0.5 * o.gravity * age * age, p0[2] + v[2] * age];
        const cc = toCam(p); if (cc[2] < NEAR) continue;
        const q = proj(cc), sz = Math.max(1, (o.size * F) / cc[2]);
        const a = o.opacity * (o.fade ? Math.sin(ph * Math.PI) : 1);
        ctx.fillStyle = rgbStr(c, a); ctx.strokeStyle = rgbStr(c, a);
        if (o.kind === 'streak') {
          const p2 = v3.sub(p, v3.mul(v3.add(v, [0, o.gravity * age, 0]), 0.04)), c2 = toCam(p2);
          if (c2[2] < NEAR) continue; const q2 = proj(c2);
          ctx.lineWidth = sz; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(q[0], q[1]); ctx.lineTo(q2[0], q2[1]); ctx.stroke();
        } else { ctx.beginPath(); ctx.arc(q[0], q[1], sz, 0, Math.PI * 2); ctx.fill(); }
      }
    }

    return { F, toCam, proj };
  }
  // lepas kanvas wilayah tekstur milik objek dunia ini
  function dispose(world) {
    for (const o of (world ? world.objects : [])) if (o._reg) { for (const r of o._reg.values()) r.c.width = r.c.height = 0; o._reg.clear(); REG_OBJS.delete(o); }
  }
  return { render, dispose, ctx, canvas, kind: 'lite' };
}
