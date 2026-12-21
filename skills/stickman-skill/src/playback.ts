// Runtime player.
// Loads a project (timeline.json), builds each scene, renders a frame by
// GLOBAL time, composites scene transitions, applies grading, then captions.
// Called frame by frame by pipeline/raster.ts through Playwright.

import * as M from './lib/num.js';
import { Ease, getEase } from './lib/curves.js';
import { track, tween, prog, envelope, pop, shake, follow } from './lib/tracks.js';
import { characterStyleIssues, createWorld } from './space/scene.js';
import { createLite3D } from './space/canvas3d.js';
import { createBlenderExport } from './space/blender_dump.js';
import { CAMERA_POLICY, createCamera3D } from './view/camera.js';
import { createStage2D } from './flat/stage2d.js';
import { drawStickman, POSES, proceduralPose } from './figure/figure.js';
import * as props3d from './props/shapes3d.js';
import * as props2d from './props/shapes2d.js';
import { drawCaptions } from './text/overlay.js';

// PERFORMANCE: every 2D canvas uses CPU rasterization. Without this,
// headless Chrome routes 2D drawing through its emulated GPU (SwiftShader),
// which is far slower: draw commands are queued and only executed when the
// frame is read back (toDataURL). Measured 3-4x faster, especially on
// single-core machines. WebGL contexts are unaffected.
{
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, options) {
    if (type === '2d') options = { willReadFrequently: true, ...(options || {}) };
    return original.call(this, type, options);
  };
}

const query = new URLSearchParams(location.search);
const PROJECT = (query.get('project') || '/project/').replace(/\/?$/, '/');

const state: any = {
  scenes: [],
  cfg: null,
  captions: null,
  words: [],
  main: null,
  mctx: null,
  babylon: null,
  babylonErr: null,
  backendUsed: {},
};

async function loadJSON(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

/** Lazily load the Babylon.js backend (WebGL). Returns null if unavailable. */
async function getBabylonBackend() {
  if (state.babylon || state.babylonErr) return state.babylon;
  try {
    const mod = await import('./space/webgl3d.ts');
    state.babylon = await mod.loadBabylonBackend();
  } catch (e) {
    state.babylonErr = String(e);
    console.warn('[babylon] not available:', e);
  }
  return state.babylon;
}

/** Scene-level helpers exposed to scene files as `S`. */
function makeContext(scene, cfg, W, H): any {
  const t0 = scene.start, t1 = scene.end;
  const words = state.words
    .filter((w) => w.end > t0 - 0.05 && w.start < t1 + 0.05)
    .map((w) => ({ ...w, start: w.start - t0, end: w.end - t0 }));

  const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

  /** Local time of the nth occurrence of a word. at('fridge') → seconds. */
  const at = (word, nth = 1, which = 'start') => {
    const target = norm(word).split(/\s+/)[0];
    let count = 0;
    for (const w of words) {
      if (norm(w.text) === target && ++count === nth) return w[which];
    }
    console.warn(`[at] word "${word}" not found in ${scene.id}`);
    return 0;
  };

  /** Phrase span: span('called the police') → [start, end] local. */
  const span = (phrase) => {
    const tokens = String(phrase).split(/\s+/).map(norm).filter(Boolean);
    for (let i = 0; i <= words.length - tokens.length; i++) {
      if (tokens.every((tk, j) => norm(words[i + j].text) === tk)) {
        return [words[i].start, words[i + tokens.length - 1].end];
      }
    }
    console.warn(`[span] phrase "${phrase}" not found in ${scene.id}`);
    return [0, t1 - t0];
  };

  return {
    id: scene.id,
    duration: t1 - t0,
    width: W,
    height: H,
    aspect: W / H,
    fps: cfg.fps,
    words,
    at,
    span,
    notes: scene.notes || '',
    continuity: cfg.continuity || null,
    styleGuide: cfg.styleGuide || null,
    M, Ease, getEase, track, tween, prog, envelope, pop, shake, follow,
    POSES, proceduralPose, drawStickman,
    props: props3d, props3d, props2d,
    rand: M.rng(scene.seed || [...scene.id].reduce((a, c) => a + c.charCodeAt(0), 0)),
  };
}

async function buildScene(scene, cfg, opts: any = {}) {
  const W = cfg.width, H = cfg.height;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;

  const mod = await import(`${PROJECT}${scene.file}?v=${scene.hash || Date.now()}`);
  const mode = (mod.meta && mod.meta.mode) || scene.mode || '3d';
  const ctx = makeContext(scene, cfg, W, H);
  const inst: any = { sc: scene, canvas, mode, meta: mod.meta || {} };

  if (mode === '3d') {
    const world = createWorld(mod.meta?.world || {});
    const framing = cfg.styleGuide?.framing || {};
    const camOpts: any = { aspect: W / H, ...(framing.camera || {}), ...(mod.meta?.camera || {}) };
    camOpts.policy = {
      ...(framing.policy || {}),
      ...(framing.safe ? { safe: { ...CAMERA_POLICY.safe, ...framing.safe } } : {}),
      ...(camOpts.policy || {}),
    };
    const cam = createCamera3D(world, camOpts);
    inst.world = world;
    inst.cam = cam;
    Object.assign(ctx, { mode, W: world, world, cam });
    const hooks = (await mod.default(ctx)) || {};

    let backend = null;
    const want = scene.backend || cfg.backend3d || 'lite';

    if (opts.blenderExport) {
      // Export data only (pipeline/blender.ts) - nothing is drawn.
      inst.exporter = createBlenderExport({ world, cam, hooks, W, H, fps: cfg.fps });
      return inst;
    }

    if (want === 'blender') {
      // 3D frames were rendered by Blender Eevee beforehand into
      // render/blender/<WxH>/<scene>/f<frame>.jpg. Here we just load them and
      // still draw overlays, transitions, grading and captions.
      const ctx2 = canvas.getContext('2d');
      let image = null, lite = null;
      backend = {
        kind: 'blender',
        async prepare(t) {
          if (window.__overview) return;
          const gi = Math.round((t + scene.start) * cfg.fps);
          const url = `${PROJECT}render/blender/${W}x${H}/${scene.id}/f${String(gi).padStart(6, '0')}.jpg?v=${scene.hash || ''}`;
          const im = new Image();
          im.src = url;
          try {
            await im.decode();
          } catch {
            throw new Error(`Blender frame missing: ${url} - run rendering via sa.ts (render/stills/make) so Blender renders it first`);
          }
          image = im;
        },
        render(worldNow, pose, t) {
          if (window.__overview) { // debug layout from above
            lite = lite || createLite3D(canvas);
            lite.render(worldNow, pose, t);
            return;
          }
          ctx2.drawImage(image, 0, 0, W, H);
        },
        dispose() {
          image = null;
          if (lite && lite.dispose) lite.dispose(world);
        },
      };
    }

    // 'three' is accepted as a legacy alias for the Babylon.js backend.
    if (want === 'babylon' || want === 'three' || want === 'auto') {
      const babylon = await getBabylonBackend();
      if (babylon) backend = babylon.create(canvas);
      else if (want === 'babylon' || want === 'three') {
        throw new Error(`Backend ${want} requested but Babylon.js is not available: ` + state.babylonErr);
      }
    }
    if (!backend) backend = createLite3D(canvas);

    inst.backend = backend.kind;
    inst.dispose = () => { if (backend.dispose) backend.dispose(world); };
    if (backend.prepare) inst.prepare = (t) => backend.prepare(t);

    inst.render = (t) => {
      world.update(t);
      if (hooks.update) hooks.update(t);
      let pose = cam.sample(t);
      // Attach held objects to hands (needs the final pose).
      if (world.resolveAttachments) world.resolveAttachments(pose, backend.kind, t);
      if (window.__overview) {
        pose = {
          pos: window.__overview.pos || [0, 14, 13],
          target: window.__overview.target || [0, 0, -1],
          fov: 55,
          roll: 0,
        };
      }
      backend.render(world, pose, t);
      if (hooks.overlay) hooks.overlay(canvas.getContext('2d'), t, W, H);
    };

    // Static quality audit (used by `sa.ts sceneaudit`): camera pacing /
    // framing and spatial grounding. Nothing is rendered or mutated.
    inst.audit = (opts: any = {}) => ({
      id: scene.id,
      camera: cam.audit({ duration: scene.end - scene.start, ...(opts.camera || {}) }),
      spatial: world.audit({ intersections: !!opts.intersections, ...(opts.spatial || {}) }),
      style: world.auditStyle(opts.visualLock || {}),
    });

    if (inst.backend === 'babylon' && backend.isReady) {
      // Babylon compiles shaders on a later task, so the very first draw can
      // be blank (check --test, a still at t=0). Warm up until ready.
      const deadline = Date.now() + 5000;
      while (!backend.isReady() && Date.now() < deadline) {
        inst.render(0);
        await new Promise((r) => setTimeout(r, 16));
      }
    }
  } else {
    const stage = createStage2D(mod.meta?.stage || {});
    Object.assign(ctx, { mode, stage, cam: stage.camera, layer: stage.layer });
    const hooks = (await mod.default(ctx)) || {};
    const c2d = canvas.getContext('2d');
    inst.backend = '2d';
    inst.render = (t) => {
      if (hooks.update) hooks.update(t);
      stage.render(c2d, W, H, t);
      if (hooks.overlay) hooks.overlay(c2d, t, W, H);
    };

    inst.audit = (opts: any = {}) => {
      const issues: any[] = [];
      for (const layer of stage.layers ?? []) {
        for (const item of layer.items ?? []) {
          if (item.kind === 'char' && item.ch) issues.push(...characterStyleIssues(item.ch, opts.visualLock || {}));
        }
      }
      return {
        id: scene.id,
        camera: null,
        spatial: null,
        style: { ok: !issues.some((q) => q.severity === 'error'), issues },
      };
    };
  }
  return inst;
}

// ---------------------------------------------------------------------------
// Transitions
// ---------------------------------------------------------------------------

/** Stack `n` offset copies of an image for a motion-blur smear. */
function drawBlurCopies(ctx, img, dx, dy, n = 14) {
  ctx.drawImage(img, 0, 0);
  for (let i = 1; i < n; i++) {
    ctx.globalAlpha = 1 / (i + 1);
    ctx.drawImage(img, dx * (i / n), dy * (i / n));
  }
  ctx.globalAlpha = 1;
}

/** Composite scene B over scene A with progress p using transition `tr`. */
function composite(ctx, W, H, A, B, p, tr) {
  const type = tr.type || 'cut';
  const q = Math.max(0, Math.min(1, p));
  ctx.save();
  ctx.clearRect(0, 0, W, H);

  if (type === 'crossfade' || type === 'dissolve') {
    ctx.drawImage(A, 0, 0);
    ctx.globalAlpha = getEase(tr.ease || 'inOutSine')(q);
    ctx.drawImage(B, 0, 0);
  } else if (type === 'whip') {
    // Fast slide with motion blur - a camera whip into the next scene.
    const dir = tr.dir || 'left';
    const sx = dir === 'left' ? -1 : dir === 'right' ? 1 : 0;
    const sy = dir === 'up' ? -1 : dir === 'down' ? 1 : 0;
    const e = getEase(tr.ease || 'inOutQuint')(q);
    const blur = Math.sin(q * Math.PI) * (tr.blur ?? 0.18);
    const offA = [sx * e * W, sy * e * H];
    const offB = [sx * (e - 1) * W, sy * (e - 1) * H];

    ctx.translate(offA[0], offA[1]);
    drawBlurCopies(ctx, A, -sx * blur * W, -sy * blur * H);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.translate(offB[0], offB[1]);
    drawBlurCopies(ctx, B, -sx * blur * W, -sy * blur * H);
  } else if (type === 'zoom') {
    // Zoom-through.
    const e = getEase(tr.ease || 'inOutCubic')(q);
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.scale(1 + e * 1.6, 1 + e * 1.6);
    ctx.globalAlpha = 1 - getEase('inQuad')(q);
    ctx.drawImage(A, -W / 2, -H / 2);
    ctx.restore();

    ctx.save();
    ctx.translate(W / 2, H / 2);
    const s = 0.6 + 0.4 * e;
    ctx.scale(s, s);
    ctx.globalAlpha = getEase('outQuad')(q);
    ctx.drawImage(B, -W / 2, -H / 2);
    ctx.restore();
  } else if (type === 'slide') {
    const e = getEase(tr.ease || 'inOutCubic')(q);
    const sx = tr.dir === 'right' ? 1 : -1;
    ctx.drawImage(A, sx * e * W * 0.35, 0);
    ctx.drawImage(B, sx * (e - 1) * W, 0);
  } else if (type === 'flash') {
    ctx.drawImage(q < 0.5 ? A : B, 0, 0);
    ctx.globalAlpha = Math.sin(q * Math.PI);
    ctx.fillStyle = tr.color || '#fff';
    ctx.fillRect(0, 0, W, H);
  } else if (type === 'iris') {
    // Cartoon/binos iris opening.
    ctx.drawImage(A, 0, 0);
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, Math.hypot(W, H) * 0.5 * getEase(tr.ease || 'inOutCubic')(q), 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(B, 0, 0);
  } else if (type === 'dip') {
    const c = tr.color || '#000';
    ctx.drawImage(q < 0.5 ? A : B, 0, 0);
    ctx.globalAlpha = 1 - Math.abs(q * 2 - 1);
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, W, H);
  } else {
    ctx.drawImage(B, 0, 0);
  }
  ctx.restore();
}

/** Color grading pass (tint, vignette, warm light). */
function grade(ctx, W, H, g) {
  if (!g) return;
  if (g.tint) {
    ctx.save();
    ctx.globalCompositeOperation = g.blend || 'multiply';
    ctx.globalAlpha = g.amount ?? 0.25;
    ctx.fillStyle = g.tint;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  if (g.vignette) {
    const radial = ctx.createRadialGradient(
      W / 2, H * 0.48, Math.min(W, H) * 0.35,
      W / 2, H / 2, Math.hypot(W, H) * 0.6,
    );
    radial.addColorStop(0, 'rgba(0,0,0,0)');
    radial.addColorStop(1, `rgba(0,0,0,${g.vignette})`);
    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, W, H);
  }
  if (g.light) { // warm light from a corner
    const [x, y] = g.light.at || [0.85, 0.1];
    const radial = ctx.createRadialGradient(
      W * x, H * y, 0,
      W * x, H * y, Math.max(W, H) * (g.light.radius || 0.8),
    );
    radial.addColorStop(0, g.light.color || 'rgba(255,220,160,0.35)');
    radial.addColorStop(1, 'rgba(255,220,160,0)');
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
// Public API (consumed by pipeline/raster.ts via page.evaluate)
// ---------------------------------------------------------------------------

window.__init = async (opts: any = {}) => {
  const cfg = await loadJSON(`${PROJECT}timeline.json`);
  if (opts.width) { cfg.width = opts.width; cfg.height = opts.height; }
  state.cfg = cfg;

  try { state.words = cfg.words ? await loadJSON(`${PROJECT}${cfg.words}`) : []; }
  catch { state.words = []; }

  try { state.captions = cfg.captions ? await loadJSON(`${PROJECT}${cfg.captions}`) : null; }
  catch { state.captions = null; }

  const font = new FontFace('Poppins', `url(${opts.skillBase || '/skill/'}assets/fonts/Poppins-Bold.ttf)`, { weight: '700' });
  try { await font.load(); document.fonts.add(font); }
  catch (e) { console.warn('font load failed', e); }

  const main = document.getElementById('c') as HTMLCanvasElement;
  main.width = cfg.width;
  main.height = cfg.height;
  state.main = main;
  state.mctx = main.getContext('2d');
  state.only = opts.scenes || null; // build only needed scenes (per-scene render)
  state.scenes = cfg.scenes.map((sc) => ({ sc, inst: null }));

  return {
    width: cfg.width, height: cfg.height, fps: cfg.fps, duration: cfg.duration,
    scenes: cfg.scenes.map((s) => s.id),
  };
};

/** Lazily build scene i. */
async function inst(i) {
  const entry = state.scenes[i];
  if (!entry.inst) {
    entry.inst = await buildScene(entry.sc, state.cfg);
    state.backendUsed[entry.sc.id] = entry.inst.backend;
  }
  return entry.inst;
}

const PREVIEW = /[?&]preview=/.test(location.search); // interactive preview draws onto the page canvas
const PROF = (k, t0) => {
  if (window.__profOn) {
    const P = (window.__prof = window.__prof || {});
    P[k] = (P[k] || 0) + performance.now() - t0;
  }
};

/** Render global time t (seconds) into the main canvas. */
window.__renderTime = async (t) => {
  const T0 = performance.now();
  const cfg = state.cfg, W = cfg.width, H = cfg.height;
  let ctx = state.mctx;

  const list = state.scenes;
  let i = list.findIndex((e) => t >= e.sc.start && t < e.sc.end);
  if (i < 0) i = t < list[0].sc.start ? 0 : list.length - 1;

  // Drop scenes that are no longer needed (keep current + previous for the
  // transition) so GPU/memory never piles up.
  list.forEach((e, j) => {
    if (e.inst && j !== i && j !== i - 1) {
      if (e.inst.dispose) e.inst.dispose();
      e.inst = null;
    }
  });

  const cur = await inst(i);
  const tr = cur.sc.transition || { type: 'cut' };
  const local = t - cur.sc.start;

  if (i > 0 && tr.type !== 'cut' && local < (tr.dur || 0.4)) {
    const prev = await inst(i - 1);
    if (prev.prepare) await prev.prepare(t - prev.sc.start);
    if (cur.prepare) await cur.prepare(local);

    let q = performance.now();
    prev.render(t - prev.sc.start);
    cur.render(local);
    PROF('engine', q);

    q = performance.now();
    composite(ctx, W, H, prev.canvas, cur.canvas, local / (tr.dur || 0.4), tr);
    PROF('transisi', q);
  } else {
    if (cur.prepare) await cur.prepare(local);

    let q = performance.now();
    cur.render(local);
    PROF('engine', q);

    if (PREVIEW) {
      q = performance.now();
      ctx.clearRect(0, 0, W, H);
      ctx.drawImage(cur.canvas, 0, 0);
      PROF('salin', q);
    } else {
      // PERFORMANCE: grab the frame straight from the scene canvas - no
      // full-screen copy.
      ctx = cur.canvas.getContext('2d');
    }
  }

  state.out = ctx.canvas;

  let q2 = performance.now();
  grade(ctx, W, H, cur.meta.grade || cfg.grade);
  PROF('grading', q2);

  q2 = performance.now();
  if (cfg.captionStyle?.enabled !== false) {
    drawCaptions(ctx, W, H, t, state.captions, cfg.captionStyle || {});
  }
  PROF('caption', q2);

  PROF('renderTime_total', T0);
  return { scene: cur.sc.id, backend: cur.backend };
};

/** Render frame index i and return it as JPEG data URL. */
window.__frame = async (i, quality = 0.95) => {
  await window.__renderTime(i / state.cfg.fps);
  return (state.out || state.main).toDataURL('image/jpeg', quality);
};

window.__state = state;

/**
 * Static quality audit of scene i (used by `sa.ts sceneaudit`):
 * camera pacing + live framing, and spatial grounding of objects.
 * Nothing is rendered; the scene module is built once and reused.
 */
window.__auditScene = async (i, opts: any = {}) => {
  const entry = state.scenes[i];
  if (!entry) throw new Error(`scene index ${i} does not exist`);
  const built = await inst(i);
  if (!built.audit) return { id: entry.sc.id, camera: null, spatial: null };
  return built.audit(opts);
};

// ---------------------------------------------------------------------------
// Blender export API (used by pipeline/blender.ts)
// ---------------------------------------------------------------------------
// __blenderOpen(id) builds the scene in export mode → static data.
// __blenderFrame(i) returns frame data for global frame i.
window.__blenderOpen = async (id) => {
  const entry = state.scenes.find((x) => x.sc.id === id);
  if (!entry) throw new Error(`scene ${id} does not exist`);
  const exported = await buildScene(entry.sc, state.cfg, { blenderExport: true });
  if (!exported.exporter) throw new Error(`scene ${id} is not a 3D scene - Blender only supports 3d mode`);
  state.blender = { sc: entry.sc, ex: exported.exporter };
  return { ...exported.exporter.static(), opts: (exported.meta && exported.meta.blender) || {} };
};

window.__blenderFrame = async (gi) => {
  const b = state.blender;
  return b.ex.frame(gi / state.cfg.fps - b.sc.start);
};
