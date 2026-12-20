// World 3D (scene graph netral-backend). Data yang sama dirender oleh Lite3D (Canvas) atau Three.js.
// Satuan: meter. Sumbu: X kanan, Y atas, Z ke arah kamera default.
// Rotasi dalam DERAJAT [rx, ry, rz], urutan penerapan: Z → X → Y.
import { v3, deg, rng } from '../core/math.js';
import { createCharacter } from '../character/controller.js';
import { drawStickman, holdAnchor, charView } from '../character/stickman.js';
import { cameraBasis } from '../camera/camera3d.js';

// konteks kanvas palsu (tanpa menggambar) untuk menghitung posisi sendi stickman
const NOOP = new Proxy(function () {}, { get: (t, k) => (k === 'canvas' ? {} : NOOP), set: () => true, apply: () => NOOP });

let _id = 0;
const nid = (p) => `${p}${++_id}`;

// ---------- mesh generators (lokal) ----------
export function boxMesh(w, h, d, anchor = 'bottom', colors = {}) {
  const y0 = anchor === 'bottom' ? 0 : -h / 2, y1 = y0 + h, x = w / 2, z = d / 2;
  const V = [[-x, y0, -z], [x, y0, -z], [x, y1, -z], [-x, y1, -z], [-x, y0, z], [x, y0, z], [x, y1, z], [-x, y1, z]];
  const c = (k) => colors[k] || colors.sides || colors.all;
  const F = [
    { idx: [4, 5, 6, 7], color: c('front') }, { idx: [1, 0, 3, 2], color: c('back') },
    { idx: [5, 1, 2, 6], color: c('right') }, { idx: [0, 4, 7, 3], color: c('left') },
    { idx: [7, 6, 2, 3], color: colors.top }, { idx: [0, 1, 5, 4], color: colors.bottom },
  ];
  return { verts: V, faces: F };
}

export function planeMesh(w, d, seg = 1, checker = null) {
  const verts = [], faces = [], uv = [];
  const n = Math.max(1, seg | 0);
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { verts.push([-w / 2 + (w * i) / n, 0, -d / 2 + (d * j) / n]); uv.push([i / n, j / n]); }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * (n + 1) + i;
    faces.push({ idx: [a + n + 1, a + n + 2, a + 1, a], color: checker ? checker[(i + j) % 2] : undefined });
  }
  return { verts, faces, uv }; // uv per-vertex: u kanan, v=0 di tepi -Z (atas tekstur)
}

export function cylinderMesh(r, h, sides = 14, rTop = null, anchor = 'bottom', caps = true) {
  const rt = rTop ?? r, y0 = anchor === 'bottom' ? 0 : -h / 2, y1 = y0 + h;
  const verts = [], faces = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    verts.push([Math.cos(a) * r, y0, Math.sin(a) * r], [Math.cos(a) * rt, y1, Math.sin(a) * rt]);
  }
  for (let i = 0; i < sides; i++) {
    const a = i * 2, b = ((i + 1) % sides) * 2;
    faces.push({ idx: [a + 1, b + 1, b, a], smoothGroup: 1 }); // CCW dari luar (normal keluar)
  }
  if (caps) {
    if (rt > 0.0001) faces.push({ idx: Array.from({ length: sides }, (_, i) => i * 2 + 1).reverse(), cap: 'top' });
    faces.push({ idx: Array.from({ length: sides }, (_, i) => i * 2), cap: 'bottom' });
  }
  return { verts, faces };
}

export function sphereMesh(r, wSeg = 12, hSeg = 8) {
  const verts = [], faces = [];
  for (let j = 0; j <= hSeg; j++) {
    const th = (j / hSeg) * Math.PI;
    for (let i = 0; i < wSeg; i++) {
      const ph = (i / wSeg) * Math.PI * 2;
      verts.push([Math.sin(th) * Math.cos(ph) * r, Math.cos(th) * r, Math.sin(th) * Math.sin(ph) * r]);
    }
  }
  for (let j = 0; j < hSeg; j++) for (let i = 0; i < wSeg; i++) {
    const a = j * wSeg + i, b = j * wSeg + ((i + 1) % wSeg);
    faces.push({ idx: [a, b, b + wSeg, a + wSeg], smoothGroup: 1 }); // CCW dari luar (normal keluar)
  }
  return { verts, faces };
}

/** Prisma dari poligon 2D (XZ) setinggi h — untuk bentuk bebas (atap, panggung, dsb). */
export function extrudeMesh(points, h) {
  const n = points.length, verts = [], faces = [];
  for (const [x, z] of points) verts.push([x, 0, z], [x, h, z]);
  for (let i = 0; i < n; i++) { const a = i * 2, b = ((i + 1) % n) * 2; faces.push({ idx: [a, a + 1, b + 1, b] }); }
  faces.push({ idx: points.map((_, i) => i * 2 + 1), cap: 'top' });
  faces.push({ idx: points.map((_, i) => i * 2).reverse(), cap: 'bottom' });
  return { verts, faces };
}

// ---------- transform ----------
export function applyTRS(p, o) {
  const s = Array.isArray(o.scale) ? o.scale : [o.scale ?? 1, o.scale ?? 1, o.scale ?? 1];
  let q = [p[0] * s[0], p[1] * s[1], p[2] * s[2]];
  const r = o.rot || [0, 0, 0];
  if (r[2]) q = v3.rotZ(q, deg(r[2]));
  if (r[0]) q = v3.rotX(q, deg(r[0]));
  if (r[1]) q = v3.rotY(q, deg(r[1]));
  return [q[0] + (o.pos?.[0] || 0), q[1] + (o.pos?.[1] || 0), q[2] + (o.pos?.[2] || 0)];
}
export function rotOnly(p, o) {
  const r = o.rot || [0, 0, 0];
  let q = p;
  if (r[2]) q = v3.rotZ(q, deg(r[2]));
  if (r[0]) q = v3.rotX(q, deg(r[0]));
  if (r[1]) q = v3.rotY(q, deg(r[1]));
  return q;
}
export function toWorld(p, o) {
  let q = applyTRS(p, o);
  let par = o.parent;
  while (par) { q = applyTRS(q, par); par = par.parent; }
  return q;
}

// ---------- World ----------
export function createWorld(opts = {}) {
  const W = {
    objects: [],
    byId: {},
    env: {
      sky: opts.sky || { top: '#8fc8ff', bottom: '#e9f4ff' },
      sun: v3.norm(opts.sunDir || [-0.45, 0.8, 0.4]),
      ambient: opts.ambient ?? 0.55,
      lightColor: opts.lightColor || '#ffffff',
      fog: opts.fog || null,          // {color, near, far}
      outline: opts.outline ?? '#1b1b22',
      outlineW: opts.outlineW ?? 2.2, // px pada jarak 1m @1080p (diskalakan)
      shadow: opts.shadow ?? 0.22,    // opasitas bayangan
      toon: opts.toon ?? true,
      grade: opts.grade || null,      // {tint:'#2040a0', amount:0.3, vignette:0.35, glow:[...]}
    },
    updaters: [],
    rand: rng(opts.seed || 7),
  };

  const add = (o) => {
    o.id = o.id || nid(o.type);
    o.visible = o.visible ?? true;
    o.layer = o.layer ?? 1;
    W.objects.push(o); W.byId[o.id] = o;
    if (o.update) W.updaters.push(o);
    o.set = (props) => Object.assign(o, props);
    return o;
  };
  W.get = (id) => (typeof id === 'string' ? W.byId[id] : id);

  const meshObj = (type, mesh, p) => add({
    type: 'mesh', shape: type, mesh,
    pos: p.pos || [0, 0, 0], rot: p.rot || [0, 0, 0], scale: p.scale ?? 1,
    color: p.color || '#cccccc', outline: p.outline ?? true, castShadow: p.castShadow ?? (p.layer ?? 1) > 0,
    doubleSided: p.doubleSided ?? false, emissive: p.emissive ?? false, flat: p.flat ?? false,
    opacity: p.opacity ?? 1, parent: p.parent ? W.get(p.parent) : null, layer: p.layer,
    decal: p.decal ?? false, texture: p.texture || null, texRes: p.texRes || 256, texStatic: p.texStatic ?? true,
    id: p.id, update: p.update, depthBias: p.depthBias || 0, smooth: p.smooth ?? false,
    params: p,
  });

  /** Balok. size:[w,h,d]; anchor 'bottom' (default) → pos = titik tengah dasar. colors:{top,sides,front,...} */
  W.box = (p = {}) => { const [w, h, d] = p.size || [1, 1, 1]; return meshObj('box', boxMesh(w, h, d, p.anchor || 'bottom', p.colors || {}), p); };
  /** Bidang horizontal (lantai). size:[w,d], seg, checker:[c1,c2]. Pakai rot untuk dinding. */
  W.plane = (p = {}) => { const [w, d] = p.size || [10, 10]; return meshObj('plane', planeMesh(w, d, p.seg || (p.checker ? p.checkerN || 8 : 1), p.checker), { layer: 0, castShadow: false, outline: false, doubleSided: true, ...p }); };
  W.cylinder = (p = {}) => meshObj('cylinder', cylinderMesh(p.r ?? 0.5, p.h ?? 1, p.sides || 14, p.rTop ?? null, p.anchor || 'bottom', p.caps ?? true), { smooth: true, ...p });
  W.cone = (p = {}) => meshObj('cone', cylinderMesh(p.r ?? 0.5, p.h ?? 1, p.sides || 14, 0, p.anchor || 'bottom'), { smooth: true, ...p });
  W.sphere = (p = {}) => meshObj('sphere', sphereMesh(p.r ?? 0.5, p.wSeg || 14, p.hSeg || 9), { smooth: true, ...p });
  W.extrude = (p = {}) => meshObj('extrude', extrudeMesh(p.points, p.h ?? 1), p);
  /** Mesh bebas: {verts:[[x,y,z]], faces:[{idx:[..], color}]} */
  W.mesh = (p = {}) => meshObj('custom', p.mesh, p);

  /** Dinding vertikal dari titik a=[x,z] ke b=[x,z]. Bisa diberi texture (wallpaper/jendela) lewat `texture`. */
  W.wall = (p = {}) => {
    const [ax, az] = p.from, [bx, bz] = p.to, h = p.h ?? 2.8, y0 = p.y0 ?? 0;
    const len = Math.hypot(bx - ax, bz - az);
    const yaw = (Math.atan2(-(bz - az), bx - ax) * 180) / Math.PI;
    const seg = p.seg || 1;
    const m = planeMesh(len, h, seg, p.checker);
    // plane XZ → berdiri: putar -90° di X → menjadi XY, normal +Z
    m.verts = m.verts.map(([x, , z]) => [x, -z + h / 2, 0]);
    if (p.flip) m.faces.forEach((f) => f.idx.reverse()); // default normal = sisi kanan arah a→b dilihat dari atas
    return meshObj('wall', m, { layer: 0, castShadow: false, outline: p.outline ?? true, doubleSided: p.doubleSided ?? true, ...p, pos: [(ax + bx) / 2, y0, (az + bz) / 2], rot: [0, yaw, 0] });
  };

  /** Group/empty untuk menggabungkan objek. Anak: {parent: group}. */
  W.group = (p = {}) => add({ type: 'group', pos: p.pos || [0, 0, 0], rot: p.rot || [0, 0, 0], scale: p.scale ?? 1, parent: p.parent ? W.get(p.parent) : null, id: p.id, update: p.update, layer: p.layer ?? 1, visible: p.visible });

  /**
   * Sprite 2D di ruang 3D (gaya "2D tapi 3D").
   * draw(ctx, t, o): ctx sudah ditranslasi ke anchor & diskalakan sehingga 1 unit = 1 meter (y ke bawah).
   * mode: 'billboard' (selalu menghadap kamera) | 'fixed' (bidang tetap, pakai rot) — fixed dirender sebagai plane bertekstur.
   */
  W.sprite = (p = {}) => {
    if (p.mode === 'fixed') {
      const [w, h] = p.size || [1, 1];
      const m = planeMesh(w, h, p.seg || (p.bend ? 16 : 4));
      m.verts = m.verts.map(([x, , z]) => [x, -z + (p.anchor === 'center' ? 0 : h / 2), 0]);
      // bend: tempelkan bidang ke permukaan SILINDER (badan pesawat, tiang, tong) agar tidak melayang.
      // bend = { radius, axis:'x'|'y' } — axis = sumbu lokal yang SEJAJAR sumbu silinder. Bidang menyentuh
      // permukaan di titik tengahnya (pos) dan melengkung ke belakang (−Z lokal) mengikuti jari-jari.
      if (p.bend) {
        const R = p.bend.radius ?? p.bend, ax = p.bend.axis || 'x', yc = p.anchor === 'center' ? 0 : h / 2;
        m.verts = m.verts.map(([x, y]) => {
          if (ax === 'x') { const th = (y - yc) / R; return [x, yc + R * Math.sin(th), R * (Math.cos(th) - 1)]; }
          const th = x / R; return [R * Math.sin(th), y, R * (Math.cos(th) - 1)];
        });
      }
      m.faces.forEach((f) => f.idx.reverse());
      const drawFn = p.draw;
      return meshObj('spriteFixed', m, {
        doubleSided: true, outline: false, castShadow: false, flat: true, ...p,
        texture: (ctx, t, o, W2, H2) => { ctx.save(); ctx.scale(W2 / w, H2 / h); ctx.translate(w / 2, h); drawFn(ctx, t, o); ctx.restore(); },
        texRes: p.texRes || 512,
      });
    }
    return add({ type: 'sprite', kind: p.kind || null, seed: p.seed, color: p.color, pos: p.pos || [0, 0, 0], size: p.size || [1, 1], anchor: p.anchor || 'bottom', draw: p.draw, parent: p.parent ? W.get(p.parent) : null, id: p.id, update: p.update, castShadow: p.castShadow ?? false, layer: p.layer ?? 1, depthBias: p.depthBias || 0, fog: p.fog ?? true, opacity: p.opacity ?? 1 });
  };

  /** Karakter stickman (billboard yang tahu arah hadap). opts = createCharacter opts + height (meter). */
  W.character = (opts = {}) => {
    const ch = createCharacter({ height: 1.7, ...opts });
    add({ type: 'character', ch, id: ch.id, layer: 1, castShadow: opts.shadow !== false, depthBias: opts.depthBias || 0, parent: opts.parent ? W.get(opts.parent) : null });
    W.byId[ch.id].pos = ch.pos;
    return ch;
  };

  /** Cahaya titik (glow + memengaruhi grading lokal). */
  W.light = (p = {}) => add({ type: 'light', pos: p.pos || [0, 2, 0], color: p.color || '#ffd27a', radius: p.radius ?? 1.5, intensity: p.intensity ?? 0.8, parent: p.parent ? W.get(p.parent) : null, id: p.id, update: p.update, layer: 2 });

  /** Partikel sederhana deterministik (debu, percikan, hujan). */
  W.particles = (p = {}) => add({ type: 'particles', layer: p.layer ?? 2, count: p.count || 60, seed: p.seed || 3, origin: p.origin || [0, 1, 0], spread: p.spread || [2, 2, 2], color: p.color || '#ffffff', size: p.size || 0.03, life: p.life || 1.5, start: p.start ?? 0, velocity: p.velocity || [0, 1, 0], gravity: p.gravity ?? -2, kind: p.kind || 'dot', id: p.id, opacity: p.opacity ?? 1, loop: p.loop ?? true, fade: p.fade ?? true });

  W.update = (t) => {
    for (const o of W.updaters) o.update(t, o, W);
    for (const o of W.objects) if (o.type === 'character') { const s = o.ch.state(t); o.pos = s.pos; o._state = s; o.visible = s.visible; }
  };

  /** Posisi dunia objek (memperhitungkan parent). */
  W.worldPos = (o, offset = [0, 0, 0]) => {
    o = W.get(o);
    if (!o) return offset;
    if (o.kind === 'character') o = W.byId[o.id];
    const base = o.type === 'character' ? o.pos : o.pos || [0, 0, 0];
    let q = v3.add(base, offset);
    let par = o.parent;
    while (par) { q = applyTRS(q, par); par = par.parent; }
    return q;
  };
  /**
   * Tempelkan benda 3D ke TANGAN karakter. Posisi dihitung ulang tiap frame dari pose + kamera (tidak melayang).
   * opts: { hand:'R'|'L'|'both', offset:[x,y,z] (meter, dunia), from, to, grip (meter, setengah lebar pegangan
   *         untuk 'both'; default 0.17), at:[x,y] (titik pegang dalam satuan layar karakter, opsional) }
   * 'both' = benda di depan dada/perut dan KEDUA tangan di-IK ke sisi kiri-kanan benda (selalu terlihat memegang).
   */
  W.attachments = [];
  W.attach = (obj, ch, opts = {}) => { obj = W.get(obj); W.attachments.push({ obj, ch, hand: opts.hand || 'R', offset: opts.offset || [0, 0, 0], from: opts.from, to: opts.to, grip: opts.grip, at: opts.at }); return obj; };

  const targetPos = (tg, t) => {
    if (typeof tg === 'function') return tg(t);
    if (Array.isArray(tg)) return tg;
    if (tg && tg.obj !== undefined) return W.worldPos(tg.obj, tg.offset || [0, 0, 0]);
    return W.worldPos(tg);
  };
  /** Dipanggil runtime setelah kamera diketahui (sebelum render). kind = 'three' | 'lite' (blender = 'three'). */
  /**
   * Jarak horizontal dari kaki karakter (arah nb = ke kamera) ke benda padat PERTAMA yang setinggi badannya.
   * Dipakai membatasi boardPull: papan karakter tidak boleh ditarik MELEWATI/ke dalam meja, kursi, dinding pendek
   * yang ada di depannya (dulu papan ditarik 0.16×tinggi tanpa cek → badan & tangan tampak menembus meja).
   */
  const localBox = (o) => {
    if (o._lb) return o._lb;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const v of o.mesh.verts) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], v[i]); hi[i] = Math.max(hi[i], v[i]); }
    return (o._lb = { lo, hi });
  };
  const chainVisible = (o) => { for (let q = o; q; q = q.parent) if (q.visible === false) return false; return true; };
  W.obstacleDist = (P, nb, h, maxD, skip) => {
    let best = Infinity;
    for (const o of W.objects) {
      if (o.type !== 'mesh' || o.layer === 0 || o.decal || o.shape === 'spriteFixed' || o.shape === 'plane' || o.shape === 'wall') continue;
      if ((o.opacity ?? 1) < 0.05 || (skip && skip.has(o)) || !chainVisible(o)) continue;
      const { lo, hi } = localBox(o);
      const wl = [Infinity, Infinity, Infinity], wh = [-Infinity, -Infinity, -Infinity];
      for (let c = 0; c < 8; c++) {
        const q = toWorld([c & 1 ? hi[0] : lo[0], c & 2 ? hi[1] : lo[1], c & 4 ? hi[2] : lo[2]], o);
        for (let i = 0; i < 3; i++) { wl[i] = Math.min(wl[i], q[i]); wh[i] = Math.max(wh[i], q[i]); }
      }
      if (wh[1] < P[1] + 0.05 * h || wl[1] > P[1] + h) continue; // tidak setinggi badan
      // kaki di dalam jejak benda (duduk di kursi, berdiri di panggung) → bukan penghalang di depan
      if (P[0] > wl[0] && P[0] < wh[0] && P[2] > wl[2] && P[2] < wh[2]) continue;
      let t0 = 0, t1 = maxD;
      for (const i of [0, 2]) {
        if (Math.abs(nb[i]) < 1e-9) { if (P[i] < wl[i] || P[i] > wh[i]) { t0 = Infinity; break; } continue; }
        let a = (wl[i] - P[i]) / nb[i], b = (wh[i] - P[i]) / nb[i];
        if (a > b) [a, b] = [b, a];
        t0 = Math.max(t0, a); t1 = Math.min(t1, b);
        if (t0 > t1) { t0 = Infinity; break; }
      }
      if (t0 < best) best = t0;
    }
    return best;
  };

  W.resolveAttachments = (pose, kind, t) => {
    const { f, r } = cameraBasis(pose);
    const byChar = new Map();
    for (const a of W.attachments) { if (!byChar.has(a.ch.id)) byChar.set(a.ch.id, []); byChar.get(a.ch.id).push(a); }
    for (const o of W.objects) {
      if (o.type !== 'character' || !o._state) continue;
      const s = o._state, h = o.ch.height * (s.scale || 1);
      const atts = (byChar.get(o.ch.id) || []);
      // arah hadap relatif kamera — sama persis dengan backend
      const yaw = deg(s.yaw || 0), fw = [Math.sin(yaw), 0, Math.cos(yaw)];
      const V = charView(-v3.dot(fw, f), v3.dot(fw, r), o.ch.facing), { turn, flip, view } = V;
      // 1) tarikan papan ke arah kamera: dasar + kedalaman target raihan
      let B = charBoard(pose, s, h, kind, 0);
      let pull = kind === 'lite' ? 0 : (o.ch.boardPull ?? 0.16 * h);
      if (pull > 0) { // jangan tarik papan ke dalam benda padat di depan karakter
        const skip = new Set(atts.map((a) => a.obj));
        const d = W.obstacleDist(s.pos, B.nb, h, pull + 0.1, skip);
        if (d < pull + 0.04) pull = Math.max(0, d - 0.04);
      }
      const reaches = (s.reach || []).filter((q) => q.w > 0).map((q) => ({ ...q, P: targetPos(q.target, t) })).filter((q) => q.P);
      // lengan yang meraih benda di depan badan digambar di PAPAN LENGAN terpisah yang ditarik ke kedalaman benda,
      // sehingga tangan tampil di depan permukaan yang disentuh, sementara badan tetap tertutup benar oleh meja dsb.
      let armPull = null;
      if (kind !== 'lite') for (const q of reaches) { const d = v3.dot(v3.sub(q.P, s.pos), B.nb) + 0.05; if (d > pull + 0.02) armPull = Math.max(armPull ?? 0, d); }
      s.boardPull = pull; s.armPull = armPull;
      B = charBoard(pose, s, h, kind, pull);
      s._board = B;
      // 2) target IK (satuan layar karakter)
      const ik = {};
      const fl = flip ? -1 : 1;
      for (const q of reaches) {
        const u = boardUnits(B, pose, q.P, h);
        if (q.hand === 'both') { const g = (q.grip ?? 0.12) / (h * B.g); ik.R = { p: [u[0] + fl * g, u[1]], w: q.w }; ik.L = { p: [u[0] - fl * g, u[1]], w: q.w }; }
        else ik[q.hand === 'L' ? 'L' : 'R'] = { p: u, w: q.w };
      }
      const S = o.ch.style;
      for (const a of atts) {
        const on = (a.from == null || t >= a.from) && (a.to == null || t <= a.to) && s.visible !== false;
        a._on = on;
        if (!on || a.hand !== 'both') continue;
        const anc = holdAnchor(S, turn, flip, { at: a.at });
        // lebar pegangan default = 42% lebar benda (sprite) → tangan tepat di tepi kiri-kanan benda
        const gw = a.grip ?? (a.obj.size ? a.obj.size[0] * 0.42 : 0.17);
        const g = gw / (h * B.g);
        // tangan harus tampil DI DEPAN benda yang dipegang → lengan di papan terpisah sedikit di depan benda
        if (kind !== 'lite') s.armPull = Math.max(s.armPull ?? 0, pull + 0.05 * h + 0.04);
        if (!ik.R) ik.R = { p: [anc[0] + fl * g, anc[1]], w: 1 };
        if (!ik.L) ik.L = { p: [anc[0] - fl * g, anc[1]], w: 1 };
        a._anchor = anc;
      }
      s.ik = Object.keys(ik).length ? ik : null;
      // 3) letakkan benda yang dipegang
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
        // sedikit di depan papan (ke arah kamera) agar benda tampil DI tangan, bukan di belakangnya
        a.obj.pos = [wp[0] + B.nb[0] * 0.05 * h * B.m + a.offset[0], wp[1] + a.offset[1], wp[2] + B.nb[2] * 0.05 * h * B.m + a.offset[2]];
      }
    }
  };
  return W;
}


/**
 * Papan karakter (2D di ruang 3D) — SATU sumber kebenaran untuk Three.js, Blender & penempelan benda.
 * Papan tegak menghadap kamera (sumbu Y). `pull` = papan digeser SEPANJANG sinar kamera→kaki sejauh `pull` meter
 * (horizontal) dan diperkecil sebanding, sehingga di layar ukurannya & posisinya IDENTIK, tetapi kedalamannya lebih
 * dekat ke kamera. Ini mencegah papan (yang lebar) menembus benda di dekat karakter (sandaran kursi, meja, dinding)
 * — penyebab wajah/badan "muncul-hilang".
 * Mengembalikan { base, nb, rb, k, g, m, L }: base = titik kaki papan; m = skala; g = tinggi gambar/papan.
 */
export function charBoard(pose, s, h, kind = 'three', pull = null) {
  const C = pose.pos, P = s.pos;
  const dx = C[0] - P[0], dz = C[2] - P[2], L = Math.hypot(dx, dz) || 1e-6;
  const nb = [dx / L, 0, dz / L], rb = [nb[2], 0, -nb[0]];
  const elev = Math.atan2(Math.abs(C[1] - (P[1] + h * 0.5)), L);
  const k = 1 / Math.max(kind === 'lite' ? 0.3 : 0.74, Math.cos(elev));
  const g = kind === 'lite' ? 1 : 0.94;
  const pl = kind === 'lite' ? 0 : Math.max(0, Math.min(pull ?? s.boardPull ?? 0, L - 0.3));
  const m = (L - pl) / L;
  const base = [C[0] + (P[0] - C[0]) * m, C[1] + (P[1] - C[1]) * m, C[2] + (P[2] - C[2]) * m];
  return { base, nb, rb, k, g, m, L };
}
/** Satuan layar karakter (x kanan, y ke bawah, kaki=(0,0), tinggi=1) → titik dunia pada papan. */
export function boardWorld(B, u, h) {
  const sx = u[0] * h * B.g * B.m, sy = (-u[1] * h * B.g * B.k + 0.006 * h * B.k) * B.m;
  return [B.base[0] + B.rb[0] * sx, B.base[1] + sy, B.base[2] + B.rb[2] * sx];
}
/** Titik dunia → satuan layar karakter (diproyeksikan sepanjang sinar kamera ke bidang papan). */
export function boardUnits(B, pose, P, h) {
  const C = pose.pos, d = v3.sub(P, C);
  const den = v3.dot(d, B.nb);
  const sP = Math.abs(den) < 1e-6 ? 1 : v3.dot(v3.sub(B.base, C), B.nb) / den;
  const Q = v3.add(C, v3.scale ? v3.scale(d, sP) : [d[0] * sP, d[1] * sP, d[2] * sP]);
  const rel = v3.sub(Q, B.base);
  return [v3.dot(rel, B.rb) / (h * B.g * B.m), -((rel[1] / B.m) - 0.006 * h * B.k) / (h * B.g * B.k)];
}
