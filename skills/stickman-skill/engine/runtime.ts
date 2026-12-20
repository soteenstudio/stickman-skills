// Runtime player: memuat project (timeline.json), membangun setiap adegan, merender frame berdasarkan WAKTU GLOBAL,
// mengomposisi transisi antar-adegan, grading, lalu caption. Dipanggil frame-per-frame oleh scripts/render.py (Playwright).
import * as M from './core/math.js';
import { Ease, getEase } from './core/easing.js';
import { track, tween, prog, envelope, pop, shake } from './core/keyframes.js';
import { createWorld } from './3d/world.js';
import { createLite3D } from './3d/lite3d.js';
import { createBlenderExport } from './3d/blender_export.js';
import { createCamera3D } from './camera/camera3d.js';
import { loadBabylonBackend } from './3d/babylon3d.ts';
import { createStage2D } from './2d/engine2d.js';
import { drawStickman, POSES, proceduralPose } from './character/stickman.js';
import * as props3d from './objects/props3d.js';
import * as props2d from './objects/props2d.js';
import { drawCaptions } from './caption/captions.js';

// KINERJA: semua kanvas 2D memakai rasterisasi CPU. Tanpa ini Chrome headless menggambar kanvas 2D lewat GPU tiruan
// (SwiftShader) yang jauh lebih lambat — perintah gambar ditunda lalu dikerjakan saat frame diambil (toDataURL).
// Terukur 3–4× lebih cepat, terutama di mesin 1 core (Claude.ai). Konteks WebGL (Three.js) tidak terpengaruh.
{
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, opts) {
    if (type === '2d') opts = { willReadFrequently: true, ...(opts || {}) };
    return orig.call(this, type, opts);
  };
}

const qs = new URLSearchParams(location.search);
const PROJECT = (qs.get('project') || '/project/').replace(/\/?$/, '/');

const state = { scenes: [], cfg: null, captions: null, words: [], main: null, mctx: null, three: null, threeErr: null, backendUsed: {} };

async function loadJSON(url) { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); }

async function getBabylonBackend() {
  if (state.babylon || state.babylonErr) return state.babylon;
  try {
    const mod = await import('./3d/babylon3d.ts');
    state.babylon = await mod.loadBabylonBackend();
  } catch (e) { state.babylonErr = String(e); console.warn('[babylon] tidak tersedia:', e); }
  return state.babylon;
}

function makeContext(sc, cfg, W, H) {
  const t0 = sc.start, t1 = sc.end;
  const words = state.words.filter((w) => w.end > t0 - 0.05 && w.start < t1 + 0.05).map((w) => ({ ...w, start: w.start - t0, end: w.end - t0 }));
  const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
  /** Waktu lokal kata (kemunculan ke-n) di dalam adegan ini. at('fridge') → detik. */
  const at = (word, nth = 1, which = 'start') => {
    const target = norm(word).split(/\s+/)[0];
    let c = 0;
    for (const w of words) if (norm(w.text) === target && ++c === nth) return w[which];
    console.warn(`[at] kata "${word}" tidak ditemukan di ${sc.id}`);
    return 0;
  };
  /** Rentang frasa: span('called the police') → [start, end] lokal. */
  const span = (phrase) => {
    const toks = String(phrase).split(/\s+/).map(norm).filter(Boolean);
    for (let i = 0; i <= words.length - toks.length; i++) {
      if (toks.every((tk, j) => norm(words[i + j].text) === tk)) return [words[i].start, words[i + toks.length - 1].end];
    }
    console.warn(`[span] frasa "${phrase}" tidak ditemukan di ${sc.id}`);
    return [0, t1 - t0];
  };
  return {
    id: sc.id, duration: t1 - t0, width: W, height: H, aspect: W / H, fps: cfg.fps,
    words, at, span, notes: sc.notes || '',
    M, Ease, getEase, track, tween, prog, envelope, pop, shake,
    POSES, proceduralPose, drawStickman,
    props: props3d, props3d, props2d,
    rand: M.rng(sc.seed || [...sc.id].reduce((a, c) => a + c.charCodeAt(0), 0)),
  };
}

async function buildScene(sc, cfg, opts = {}) {
  const W = cfg.width, H = cfg.height;
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const mod = await import(`${PROJECT}${sc.file}?v=${sc.hash || Date.now()}`);
  const mode = (mod.meta && mod.meta.mode) || sc.mode || '3d';
  const S = makeContext(sc, cfg, W, H);
  const inst = { sc, canvas, mode, meta: mod.meta || {} };

  if (mode === '3d') {
    const world = createWorld(mod.meta?.world || {});
    const cam = createCamera3D(world, mod.meta?.camera || {});
    Object.assign(S, { mode, W: world, world, cam });
    const hooks = (await mod.default(S)) || {};
    let backend = null;
    const want = sc.backend || cfg.backend3d || 'lite';
    if (opts.blenderExport) { // hanya ekspor data untuk Blender (scripts/blender_bridge.py), tanpa menggambar
      inst.exporter = createBlenderExport({ world, cam, hooks, W, H, fps: cfg.fps });
      return inst;
    }
    if (want === 'blender') {
      // Frame 3D dirender Blender Eevee (scripts/blender_render.py) SEBELUMNYA ke render/blender/<WxH>/<adegan>/f<frame>.jpg.
      // Di sini frame itu hanya dimuat lalu overlay, transisi, grading & caption tetap digambar oleh runtime ini.
      const ctx2 = canvas.getContext('2d');
      let img = null, lite = null;
      backend = {
        kind: 'blender',
        async prepare(t) {
          if (window.__overview) return;
          const gi = Math.round((t + sc.start) * cfg.fps);
          const url = `${PROJECT}render/blender/${W}x${H}/${sc.id}/f${String(gi).padStart(6, '0')}.jpg?v=${sc.hash || ''}`;
          const im = new Image(); im.src = url;
          try { await im.decode(); } catch { throw new Error(`Frame Blender belum ada: ${url} — jalankan render lewat sa.py (render/stills/make) agar Blender merendernya dulu`); }
          img = im;
        },
        render(world2, pose, t) {
          if (window.__overview) { lite = lite || createLite3D(canvas); lite.render(world2, pose, t); return; } // debug tata letak
          ctx2.drawImage(img, 0, 0, W, H);
        },
        dispose() { img = null; if (lite && lite.dispose) lite.dispose(world); },
      };
    }
    if (want === 'babylon' || want === 'auto' || want === 'three') { // 'three' accepted as alias
      const tb = await getBabylonBackend();
      if (tb) backend = tb.create(canvas);
      else if (want === 'three' || want === 'babylon') throw new Error(`Backend ${want} diminta tetapi Babylon.js tidak tersedia: ` + state.babylonErr);
    }
    if (!backend) backend = createLite3D(canvas);
    inst.backend = backend.kind;
    inst.dispose = () => { if (backend.dispose) backend.dispose(world); };
    if (backend.prepare) inst.prepare = (t) => backend.prepare(t);
    inst.render = (t) => {
      world.update(t);
      if (hooks.update) hooks.update(t);
      let pose = cam.sample(t);
      if (world.resolveAttachments) world.resolveAttachments(pose, backend.kind, t); // benda yang dipegang ikut tangan
      if (window.__overview) pose = { pos: window.__overview.pos || [0, 14, 13], target: window.__overview.target || [0, 0, -1], fov: 55, roll: 0 }; // debug: lihat tata letak dari atas
      backend.render(world, pose, t);
      if (hooks.overlay) hooks.overlay(canvas.getContext('2d'), t, W, H);
    };
  } else {
    const stage = createStage2D(mod.meta?.stage || {});
    Object.assign(S, { mode, stage, cam: stage.camera, layer: stage.layer });
    const hooks = (await mod.default(S)) || {};
    const ctx = canvas.getContext('2d');
    inst.backend = '2d';
    inst.render = (t) => {
      if (hooks.update) hooks.update(t);
      stage.render(ctx, W, H, t);
      if (hooks.overlay) hooks.overlay(ctx, t, W, H);
    };
  }
  return inst;
}

// ---------- transisi ----------
function drawBlurCopies(ctx, img, dx, dy, n = 14) {
  ctx.drawImage(img, 0, 0);
  for (let i = 1; i < n; i++) { ctx.globalAlpha = 1 / (i + 1); ctx.drawImage(img, dx * (i / n), dy * (i / n)); }
  ctx.globalAlpha = 1;
}
function composite(ctx, W, H, A, B, p, tr) {
  const type = tr.type || 'cut';
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  if (type === 'crossfade' || type === 'dissolve') {
    ctx.drawImage(A, 0, 0); ctx.globalAlpha = getEase('inOutSine')(p); ctx.drawImage(B, 0, 0);
  } else if (type === 'whip') { // geser cepat + motion blur (kesan kamera di-whip ke adegan lain)
    const dir = tr.dir || 'left', sx = dir === 'left' ? -1 : dir === 'right' ? 1 : 0, sy = dir === 'up' ? -1 : dir === 'down' ? 1 : 0;
    const e = getEase('inOutQuint')(p), blur = Math.sin(p * Math.PI) * 0.18;
    const offA = [sx * e * W, sy * e * H], offB = [sx * (e - 1) * W, sy * (e - 1) * H];
    ctx.translate(offA[0], offA[1]); drawBlurCopies(ctx, A, -sx * blur * W, -sy * blur * H); ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.translate(offB[0], offB[1]); drawBlurCopies(ctx, B, -sx * blur * W, -sy * blur * H);
  } else if (type === 'zoom') { // zoom-through
    const e = getEase('inOutCubic')(p);
    ctx.save(); ctx.translate(W / 2, H / 2); ctx.scale(1 + e * 1.6, 1 + e * 1.6); ctx.globalAlpha = 1 - getEase('inQuad')(p); ctx.drawImage(A, -W / 2, -H / 2); ctx.restore();
    ctx.save(); ctx.translate(W / 2, H / 2); const s = 0.6 + 0.4 * e; ctx.scale(s, s); ctx.globalAlpha = getEase('outQuad')(p); ctx.drawImage(B, -W / 2, -H / 2); ctx.restore();
  } else if (type === 'slide') {
    const e = getEase('inOutCubic')(p), sx = tr.dir === 'right' ? 1 : -1;
    ctx.drawImage(A, sx * e * W * 0.35, 0); ctx.drawImage(B, sx * (e - 1) * W, 0);
  } else if (type === 'flash') {
    ctx.drawImage(p < 0.5 ? A : B, 0, 0); ctx.globalAlpha = Math.sin(p * Math.PI); ctx.fillStyle = tr.color || '#fff'; ctx.fillRect(0, 0, W, H);
  } else if (type === 'iris') { // lingkaran membuka (gaya teropong/kartun)
    ctx.drawImage(A, 0, 0); ctx.beginPath(); ctx.arc(W / 2, H / 2, Math.hypot(W, H) * 0.5 * getEase('inOutCubic')(p), 0, Math.PI * 2); ctx.clip(); ctx.drawImage(B, 0, 0);
  } else if (type === 'dip') {
    const c = tr.color || '#000'; ctx.drawImage(p < 0.5 ? A : B, 0, 0); ctx.globalAlpha = 1 - Math.abs(p * 2 - 1); ctx.fillStyle = c; ctx.fillRect(0, 0, W, H);
  } else ctx.drawImage(B, 0, 0);
  ctx.restore();
}

function grade(ctx, W, H, g) {
  if (!g) return;
  if (g.tint) { ctx.save(); ctx.globalCompositeOperation = g.blend || 'multiply'; ctx.globalAlpha = g.amount ?? 0.25; ctx.fillStyle = g.tint; ctx.fillRect(0, 0, W, H); ctx.restore(); }
  if (g.vignette) {
    const r = ctx.createRadialGradient(W / 2, H * 0.48, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.6);
    r.addColorStop(0, 'rgba(0,0,0,0)'); r.addColorStop(1, `rgba(0,0,0,${g.vignette})`);
    ctx.fillStyle = r; ctx.fillRect(0, 0, W, H);
  }
  if (g.light) { // sinar hangat dari sudut
    const [x, y] = g.light.at || [0.85, 0.1];
    const r = ctx.createRadialGradient(W * x, H * y, 0, W * x, H * y, Math.max(W, H) * (g.light.radius || 0.8));
    r.addColorStop(0, g.light.color || 'rgba(255,220,160,0.35)'); r.addColorStop(1, 'rgba(255,220,160,0)');
    ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.fillStyle = r; ctx.fillRect(0, 0, W, H); ctx.restore();
  }
}

// ---------- API untuk renderer ----------
window.__init = async (opts = {}) => {
  const cfg = await loadJSON(`${PROJECT}timeline.json`);
  if (opts.width) { cfg.width = opts.width; cfg.height = opts.height; }
  state.cfg = cfg;
  try { state.words = cfg.words ? await loadJSON(`${PROJECT}${cfg.words}`) : []; } catch { state.words = []; }
  try { state.captions = cfg.captions ? await loadJSON(`${PROJECT}${cfg.captions}`) : null; } catch { state.captions = null; }
  const ff = new FontFace('Poppins', `url(${opts.skillBase || '/skill/'}assets/fonts/Poppins-Bold.ttf)`, { weight: '700' });
  try { await ff.load(); document.fonts.add(ff); } catch (e) { console.warn('font gagal', e); }
  const main = document.getElementById('c');
  main.width = cfg.width; main.height = cfg.height;
  state.main = main; state.mctx = main.getContext('2d');
  state.only = opts.scenes || null; // bangun hanya adegan yang dibutuhkan (render per adegan)
  state.scenes = cfg.scenes.map((sc) => ({ sc, inst: null }));
  return { width: cfg.width, height: cfg.height, fps: cfg.fps, duration: cfg.duration, scenes: cfg.scenes.map((s) => s.id) };
};

async function inst(i) {
  const e = state.scenes[i];
  if (!e.inst) { e.inst = await buildScene(e.sc, state.cfg); state.backendUsed[e.sc.id] = e.inst.backend; }
  return e.inst;
}

/** Render waktu global t (detik) ke canvas utama. */
const PREVIEW = /[?&]preview=/.test(location.search); // pratinjau interaktif: tampilkan di kanvas halaman
const PROF = (k, t0) => { if (window.__profOn) { const P = (window.__prof = window.__prof || {}); P[k] = (P[k] || 0) + performance.now() - t0; } };
window.__renderTime = async (t) => {
  const T0 = performance.now();
  const cfg = state.cfg, W = cfg.width, H = cfg.height;
  let ctx = state.mctx;
  const list = state.scenes;
  let i = list.findIndex((e) => t >= e.sc.start && t < e.sc.end);
  if (i < 0) i = t < list[0].sc.start ? 0 : list.length - 1;
  // lepas adegan yang tidak dipakai (selain adegan ini & sebelumnya untuk transisi) agar memori/konteks WebGL tidak habis
  list.forEach((e, j) => { if (e.inst && j !== i && j !== i - 1) { if (e.inst.dispose) e.inst.dispose(); e.inst = null; } });
  const cur = await inst(i);
  const tr = cur.sc.transition || { type: 'cut' };
  const local = t - cur.sc.start;
  if (i > 0 && tr.type !== 'cut' && local < (tr.dur || 0.4)) {
    const prev = await inst(i - 1);
    if (prev.prepare) await prev.prepare(t - prev.sc.start);
    if (cur.prepare) await cur.prepare(local);
    let q = performance.now(); prev.render(t - prev.sc.start); cur.render(local); PROF('engine', q);
    q = performance.now(); composite(ctx, W, H, prev.canvas, cur.canvas, local / (tr.dur || 0.4), tr); PROF('transisi', q);
  } else {
    if (cur.prepare) await cur.prepare(local);
    let q = performance.now(); cur.render(local); PROF('engine', q);
    if (PREVIEW) { q = performance.now(); ctx.clearRect(0, 0, W, H); ctx.drawImage(cur.canvas, 0, 0); PROF('salin', q); }
    else { ctx = cur.canvas.getContext('2d'); } // KINERJA: tanpa salin satu layar penuh — frame diambil langsung dari kanvas adegan
  }
  state.out = ctx.canvas;
  let q2 = performance.now(); grade(ctx, W, H, cur.meta.grade || cfg.grade); PROF('grading', q2);
  q2 = performance.now(); if (cfg.captionStyle?.enabled !== false) drawCaptions(ctx, W, H, t, state.captions, cfg.captionStyle || {}); PROF('caption', q2);
  PROF('renderTime_total', T0);
  return { scene: cur.sc.id, backend: cur.backend };
};

window.__frame = async (i, quality = 0.95) => {
  await window.__renderTime(i / state.cfg.fps);
  return (state.out || state.main).toDataURL('image/jpeg', quality);
};
window.__state = state;

// ---------- Ekspor ke Blender (dipakai scripts/blender_bridge.py) ----------
// __blenderOpen(id) membangun adegan dalam mode ekspor → data statis; __blenderFrame(i) → data frame global i.
window.__blenderOpen = async (id) => {
  const e = state.scenes.find((x) => x.sc.id === id);
  if (!e) throw new Error(`adegan ${id} tidak ada`);
  const ex = await buildScene(e.sc, state.cfg, { blenderExport: true });
  if (!ex.exporter) throw new Error(`adegan ${id} bukan adegan 3D — Blender hanya untuk mode 3d`);
  state.blender = { sc: e.sc, ex: ex.exporter };
  return { ...ex.exporter.static(), opts: (ex.meta && ex.meta.blender) || {} };
};
window.__blenderFrame = async (gi) => {
  const b = state.blender;
  return b.ex.frame(gi / state.cfg.fps - b.sc.start);
};
