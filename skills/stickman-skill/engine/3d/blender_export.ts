// Ekspor World (scene graph netral-backend) ke Blender Eevee.
// Adegan yang SAMA (file adegan tidak berubah) dijalankan di Chromium seperti biasa, lalu modul ini mengubahnya menjadi
// data yang dibaca scripts/blender_render.py:
//   - statis (sekali per adegan): mesh (verts/faces/uv/warna per face), material hint, tekstur kanvas → PNG, langit, cahaya
//   - per frame: matriks dunia setiap objek (hanya bila berubah), kamera, papan karakter (PNG stickman), sprite, partikel
// Koordinat tetap ruang ENGINE (Y atas); Blender memutarnya ke Z atas lewat satu matriks akar.
// Karakter = papan tegak yang menghadap kamera di sumbu Y, IDENTIK dengan backend Three.js (lihat three3d.js),
// sehingga posisi benda yang dipegang (W.resolveAttachments(.., 'three')) tetap tepat di tangan.
import { drawStickman, charView } from '../character/stickman.js';
import { cameraBasis } from '../camera/camera3d.js';
import { v3, deg, clamp } from '../core/math.js';
import { charBoard } from './world.js';

const quant = (v, lo, hi) => clamp(Math.ceil(v / 32) * 32, lo, hi);

// ---------- matriks 4x4 (baris-mayor, untuk Blender mathutils.Matrix) ----------
const I4 = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a, b) {
  const r = new Array(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    r[i * 4 + j] = a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j] + a[i * 4 + 3] * b[12 + j];
  }
  return r;
}
const T = (x, y, z) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const Sc = (x, y, z) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
const RX = (a) => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1]; };
const RY = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1]; };
const RZ = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; };
// sama dengan applyTRS di world.js: skala → rotZ → rotX → rotY → translasi
function localM(o) {
  const s = Array.isArray(o.scale) ? o.scale : [o.scale ?? 1, o.scale ?? 1, o.scale ?? 1];
  const r = o.rot || [0, 0, 0], p = o.pos || [0, 0, 0];
  return mul(T(p[0], p[1], p[2]), mul(RY(deg(r[1] || 0)), mul(RX(deg(r[0] || 0)), mul(RZ(deg(r[2] || 0)), Sc(s[0], s[1], s[2])))));
}
function worldM(o) {
  let m = localM(o), par = o.parent;
  while (par) { m = mul(localM(par), m); par = par.parent; }
  return m;
}
const round = (m) => m.map((x) => Math.round(x * 1e5) / 1e5);
const visibleChain = (o) => { for (let q = o; q; q = q.parent) if (q.visible === false) return false; return true; };

function canvas(w, h) { const c = document.createElement('canvas'); c.width = Math.max(4, Math.round(w)); c.height = Math.max(4, Math.round(h)); return c; }
const png = (c) => c.toDataURL('image/png');

function colorOf(o, f) {
  let c = f.color || (f.cap === 'top' && o.params?.capColor) || o.color;
  if (typeof c !== 'string') c = typeof o.color === 'string' ? o.color : '#cccccc';
  return c;
}

/**
 * exp = createBlenderExport({ world, cam, hooks, W, H, fps, scene })
 * exp.static()      → { env, objects:[...], images:{key:dataURL} }
 * exp.frame(tLocal) → { cam, xf:{id:[m16]|null}, img:{id:key}, parts:{id:[[x,y,z]...]}, images:{key:dataURL} }
 */
export function createBlenderExport({ world, cam, hooks, W: SW, H: SH }) {
  const objs = world.objects;
  const ids = new Map(); objs.forEach((o, i) => ids.set(o, `o${i}`));
  const lastM = new Map(), lastImg = new Map(), imgCount = new Map();
  let lastSky = null;

  // tekstur statis permukaan (dinding, lantai, poster) dirender sekali, resolusi tinggi (sisi terpanjang ≤ 2048–4096)
  function texSize(o) {
    const [w, h] = o.params.size || [1, 1];
    const ar = o.shape === 'wall' ? Math.hypot(o.params.to[0] - o.params.from[0], o.params.to[1] - o.params.from[1]) / (o.params.h ?? 2.8) : w / h;
    const FW = Math.round(o.texRes * Math.min(2, Math.max(0.5, ar))), FH = Math.round(o.texRes * Math.min(2, Math.max(0.5, 1 / ar)));
    // ukuran fisik → kepadatan ±600 px/m (sisi terpanjang maks 4096 px), tidak pernah di bawah resolusi nominal
    const meters = o.shape === 'wall' ? Math.max(Math.hypot(o.params.to[0] - o.params.from[0], o.params.to[1] - o.params.from[1]), o.params.h ?? 2.8) : Math.max(w, h);
    const big = Math.max(FW, FH);
    const k = clamp((meters * 600) / big, 1, 4096 / big);
    return { FW, FH, k };
  }
  function drawTex(o, t) {
    const { FW, FH, k } = texSize(o);
    const c = canvas(FW * k, FH * k), x = c.getContext('2d');
    x.setTransform(c.width / FW, 0, 0, c.height / FH, 0, 0);
    o.texture(x, t, o, FW, FH);
    return png(c);
  }

  function meshData(o) {
    const verts = o.mesh.verts.map((v) => v.map((n) => Math.round(n * 1e5) / 1e5));
    const faces = o.mesh.faces.map((f) => ({ i: f.idx, c: colorOf(o, f), s: f.smoothGroup ? 1 : 0 }));
    const d = { verts, faces };
    if (o.texture && o.mesh.uv) d.uv = o.mesh.uv;
    return d;
  }

  function skyImage(t, pose) {
    const env = world.env;
    const c = canvas(SW / 2, SH / 2), x = c.getContext('2d');
    if (typeof env.sky === 'function') env.sky(x, c.width, c.height, t, pose);
    else { const g = x.createLinearGradient(0, 0, 0, c.height); g.addColorStop(0, env.sky.top); g.addColorStop(1, env.sky.bottom); x.fillStyle = g; x.fillRect(0, 0, c.width, c.height); }
    return png(c);
  }

  function staticDump() {
    const env = world.env, images = {};
    const out = [];
    for (const o of objs) {
      const id = ids.get(o);
      const base = { id, type: o.type, name: o.id, parent: o.parent ? ids.get(o.parent) : null };
      if (o.type === 'mesh') {
        const p = o.params || {};
        const d = { ...base, shape: o.shape, mesh: meshData(o), color: typeof o.color === 'string' ? o.color : '#cccccc',
          layer: o.layer, decal: !!o.decal, emissive: !!o.emissive, flat: !!o.flat, opacity: o.opacity ?? 1,
          doubleSided: !!o.doubleSided, smooth: !!o.smooth, castShadow: !!o.castShadow,
          mat: p.mat || p.material || null, rough: p.roughness ?? null, metal: p.metalness ?? null, glow: p.glow ?? null,
          texAnim: !!(o.texture && !o.texStatic) };
        if (o.texture && o.mesh.uv) { const key = `tex_${id}`; images[key] = drawTex(o, 0); d.tex = key; }
        out.push(d);
      } else if (o.type === 'character') {
        out.push({ ...base, height: o.ch.height, shadow: !!o.castShadow });
      } else if (o.type === 'sprite') {
        out.push({ ...base, size: o.size, anchor: o.anchor, opacity: o.opacity ?? 1, castShadow: !!o.castShadow, glow: !!o.glow, kind: o.kind || null, seed: o.seed ?? null, color: o.color || null });
      } else if (o.type === 'light') {
        out.push({ ...base, color: o.color, radius: o.radius, intensity: o.intensity });
      } else if (o.type === 'particles') {
        out.push({ ...base, count: o.count, color: o.color, size: o.size, opacity: o.opacity ?? 1, kind: o.kind });
      } else out.push(base);
    }
    return {
      env: { sky: typeof env.sky === 'function' ? 'fn' : env.sky, sun: env.sun, ambient: env.ambient, lightColor: env.lightColor,
        fog: env.fog, shadow: env.shadow },
      objects: out, images,
    };
  }

  // gambar ulang sebuah gambar (karakter/sprite) → kunci; bila sama dengan frame sebelumnya pakai kunci lama
  function putImage(id, dataURL, images) {
    if (lastImg.get(id)?.data === dataURL) return lastImg.get(id).key;
    const n = (imgCount.get(id) || 0) + 1; imgCount.set(id, n);
    const key = `${id}_${n}`; images[key] = dataURL; lastImg.set(id, { data: dataURL, key });
    return key;
  }

  function frame(t) {
    world.update(t);
    if (hooks.update) hooks.update(t);
    const pose = cam.sample(t);
    if (world.resolveAttachments) world.resolveAttachments(pose, 'three', t); // papan karakter = geometri Three.js
    const { f, r, u } = cameraBasis(pose);
    const FPX = SH / 2 / Math.tan(deg(pose.fov || 45) / 2);
    const depthOf = (p) => Math.max(0.08, (p[0] - pose.pos[0]) * f[0] + (p[1] - pose.pos[1]) * f[1] + (p[2] - pose.pos[2]) * f[2]);
    const images = {}, xf = {}, img = {}, parts = {};
    const camM = [r[0], u[0], -f[0], pose.pos[0], r[1], u[1], -f[1], pose.pos[1], r[2], u[2], -f[2], pose.pos[2], 0, 0, 0, 1];
    const tgtDist = Math.hypot(...v3.sub(pose.target, pose.pos));
    const setK = (id, m) => {
      const key = m ? round(m).join(',') : 'hide';
      if (lastM.get(id) === key) return;
      lastM.set(id, key); xf[id] = m ? round(m) : null;
    };
    const setM = (o, m) => setK(ids.get(o), m);
    for (const o of objs) {
      const id = ids.get(o);
      if (o.type === 'character') {
        const s = o._state;
        if (!s || s.visible === false) { setM(o, null); setK(`${id}_sh`, null); setK(`${id}_arms`, null); continue; }
        const h = o.ch.height * (s.scale || 1);
        // papan DITARIK ke arah kamera (ukuran di layar tetap) agar tidak menembus benda di dekat karakter
        const B = s._board || charBoard(pose, s, h, 'three', s.boardPull);
        const ang = Math.atan2(B.nb[0], B.nb[2]), k = B.k;
        const boardM = (b) => mul(T(...b.base), mul(RY(ang), Sc(h * 0.8 * b.m, h * k * b.m, 1)));
        setM(o, boardM(B));
        // papan BAYANGAN di posisi asli (tidak terlihat kamera) → bayangan karakter tetap jatuh di tempat yang benar
        setK(`${id}_sh`, mul(T(...s.pos), mul(RY(ang), Sc(h * 0.8, h * k, 1))));
        const yaw = deg(s.yaw || 0), fw = [Math.sin(yaw), 0, Math.cos(yaw)];
        const V = charView(-v3.dot(fw, f), v3.dot(fw, r), o.ch.facing);
        const FHc = quant((h * k * FPX) / depthOf([s.pos[0], s.pos[1] + h * 0.5, s.pos[2]]) * 1.15, 256, 3072), FWc = Math.round(FHc * 0.8);
        const sz = FHc * 0.94;
        const st2 = { ...s, ...V };
        const split = s.armPull != null;
        const c = canvas(FWc, FHc), x = c.getContext('2d');
        const j = drawStickman(x, FWc / 2, FHc * 0.994, sz, split ? { ...st2, part: 'body' } : st2);
        if (o.ch.extra) o.ch.extra(x, j, s.t, sz);
        img[id] = putImage(id, png(c), images);
        if (split) { // lengan + benda dipegang di papan terpisah pada kedalaman target raihan
          const BA = charBoard(pose, s, h, 'three', s.armPull);
          setK(`${id}_arms`, boardM(BA));
          const ca = canvas(FWc, FHc), xa = ca.getContext('2d');
          drawStickman(xa, FWc / 2, FHc * 0.994, sz, { ...st2, part: 'arms' });
          img[`${id}_arms`] = putImage(`${id}_arms`, png(ca), images);
        } else setK(`${id}_arms`, null);
        // bayangan kontak (blob) di kaki
        xf[`${id}_blob`] = round(T(s.pos[0], s.pos[1] + 0.006, s.pos[2]));
        continue;
      }
      if (!visibleChain(o)) { setM(o, null); continue; }
      if (o.type === 'mesh' || o.type === 'group') { setM(o, worldM(o)); }
      else if (o.type === 'sprite' && o.kind === 'cloud') {
        const p = world.worldPos(o), [w, h] = o.size;
        setM(o, mul(T(...p), Sc(w, h, w * 0.6))); // awan 3D (dibangun Blender), tidak perlu gambar
      }
      else if (o.type === 'sprite') {
        const p = world.worldPos(o), [w, h] = o.size;
        // menghadap kamera penuh (seperti THREE.Sprite): sumbu papan = r, u kamera
        const R = [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, 0, 0, 0, 1];
        let m = mul(T(...p), mul(R, Sc(w, h, 1)));
        if (o.anchor === 'center') m = mul(m, T(0, -0.5, 0));
        setM(o, m);
        const L = quant((Math.max(w, h) * 1.15 * FPX) / depthOf(p), 64, 2048), m2 = Math.max(w, h);
        const c = canvas(Math.max(16, L * w / m2), Math.max(16, L * h / m2)), x = c.getContext('2d');
        x.save(); x.scale(c.width / w, c.height / h); x.translate(w / 2, o.anchor === 'center' ? h / 2 : h); o.draw(x, t, o); x.restore();
        img[id] = putImage(id, png(c), images);
      } else if (o.type === 'light') {
        setM(o, T(...world.worldPos(o)));
      } else if (o.type === 'particles') {
        const pts = [];
        for (let i = 0; i < o.count; i++) {
          const fr = (kk, a, b) => { const hh = Math.sin(i * a + o.seed * b) * kk; return hh - Math.floor(hh); };
          const r1 = fr(43758.5453, 12.9898, 78.233), r2 = fr(24634.6345, 39.3468, 11.135), r3 = fr(12345.6789, 73.156, 52.235);
          let age = t - o.start; if (age < 0) { pts.push(null); continue; }
          let ph = age / o.life + r1; if (!o.loop && ph >= 1 + r1) { pts.push(null); continue; }
          ph %= 1; age = ph * o.life;
          const v = [o.velocity[0] * (0.6 + r3 * 0.8), o.velocity[1] * (0.6 + r2 * 0.8), o.velocity[2] * (0.6 + r1 * 0.8)];
          pts.push([o.origin[0] + (r2 - 0.5) * o.spread[0] + v[0] * age, o.origin[1] + (r3 - 0.5) * o.spread[1] + v[1] * age + 0.5 * o.gravity * age * age, o.origin[2] + (r1 - 0.5) * o.spread[2] + v[2] * age].map((n) => Math.round(n * 1e4) / 1e4));
        }
        parts[id] = pts;
      }
      // tekstur beranimasi (texStatic:false) → gambar ulang tiap frame
      if (o.type === 'mesh' && o.texture && !o.texStatic && o.mesh.uv) img[id] = putImage(id, drawTex(o, t), images);
    }
    let sky = null;
    if (typeof world.env.sky === 'function' || lastSky === null) {
      const s = skyImage(t, pose);
      if (s !== lastSky) { lastSky = s; sky = putImage('sky', s, images); }
    }
    return { cam: { m: round(camM), fov: pose.fov || 45, focus: Math.round(tgtDist * 1000) / 1000 }, xf, img, parts, sky, images };
  }

  return { static: staticDump, frame };
}
