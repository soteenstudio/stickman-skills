// Export a World (backend-neutral scene graph) to Blender Eevee.
// The SAME scene file runs in Chromium as usual; this module converts the
// resulting world into data consumed by pipeline/eevee_render.py:
//   - static (once per scene): meshes (verts/faces/uv/per-face color),
//     material hints, canvas textures ΓåÆ PNG, sky, lights
//   - per frame: each object's world matrix (only when changed), camera,
//     character boards (stickman PNG), sprites, particles
// Coordinates stay in ENGINE space (Y up); Blender rotates to Z-up with a
// single root matrix.
// Characters are upright boards facing the camera around Y, IDENTICAL to the
// Babylon.js backend (see babylon3d.ts), so held objects
// (W.resolveAttachments(.., 'babylon')) stay exactly in the hands.

import { drawStickman, charView } from '../figure/figure.js';
import { cameraBasis } from '../view/camera.js';
import { v3, deg, clamp } from '../lib/num.js';
import { charBoard } from './scene.js';

/** Round a canvas dimension up to a multiple of 32 within [lo, hi]. */
const quant = (v, lo, hi) => clamp(Math.ceil(v / 32) * 32, lo, hi);

// ---------------------------------------------------------------------------
// 4x4 matrices (row-major - Blender mathutils.Matrix reads them this way)
// ---------------------------------------------------------------------------

const IDENTITY = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function mul(a, b) {
  const out = new Array(16);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      out[i * 4 + j] =
        a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] +
        a[i * 4 + 2] * b[8 + j] + a[i * 4 + 3] * b[12 + j];
    }
  }
  return out;
}

/** Translation matrix; accepts (x, y, z) or a single [x, y, z] array. */
const translateM = (...args: any[]) => {
  const [x, y, z] = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  return [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
};
const scaleM = (x, y, z) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
const rotX = (a) => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1]; };
const rotY = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1]; };
const rotZ = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; };

/** Same composition order as applyTRS in world.ts: scale ΓåÆ rotZ ΓåÆ rotX ΓåÆ rotY ΓåÆ translate. */
function localMatrix(o) {
  const s = Array.isArray(o.scale) ? o.scale : [o.scale ?? 1, o.scale ?? 1, o.scale ?? 1];
  const r = o.rot || [0, 0, 0];
  const p = o.pos || [0, 0, 0];
  return mul(
    translateM(p[0], p[1], p[2]),
    mul(rotY(deg(r[1] || 0)),
      mul(rotX(deg(r[0] || 0)),
        mul(rotZ(deg(r[2] || 0)), scaleM(s[0], s[1], s[2])))),
  );
}

function worldMatrix(o) {
  let m = localMatrix(o);
  for (let par = o.parent; par; par = par.parent) m = mul(localMatrix(par), m);
  return m;
}

const roundMatrix = (m) => m.map((x) => Math.round(x * 1e5) / 1e5);

const visibleChain = (o) => {
  for (let q = o; q; q = q.parent) if (q.visible === false) return false;
  return true;
};

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(4, Math.round(w));
  c.height = Math.max(4, Math.round(h));
  return c;
}
const toPng = (c) => c.toDataURL('image/png');

function faceColor(o, face) {
  let c = face.color || (face.cap === 'top' && o.params?.capColor) || o.color;
  if (typeof c !== 'string') c = typeof o.color === 'string' ? o.color : '#cccccc';
  return c;
}

/**
 * exp = createBlenderExport({ world, cam, hooks, W, H, fps, scene })
 * exp.static()      ΓåÆ { env, objects:[...], images:{key:dataURL} }
 * exp.frame(tLocal) ΓåÆ { cam, xf:{id:[m16]|null}, img:{id:key}, parts:{id:[[x,y,z]...]}, images:{key:dataURL} }
 */
export function createBlenderExport(opts: any) {
  const { world, cam, hooks, W: SW, H: SH } = opts;
  const objects = world.objects;
  const ids = new Map();
  objects.forEach((o, i) => ids.set(o, `o${i}`));

  const lastMatrix = new Map();
  const lastImage = new Map();
  const imageCount = new Map();
  let lastSky = null;

  // ------------------------------------------------------------------
  // Static data
  // ------------------------------------------------------------------

  /** Surface texture size: high-res for static props (longest side Γëñ 2048ΓÇô4096). */
  function texSize(o) {
    const [w, h] = o.params.size || [1, 1];
    const ar = o.shape === 'wall'
      ? Math.hypot(o.params.to[0] - o.params.from[0], o.params.to[1] - o.params.from[1]) / (o.params.h ?? 2.8)
      : w / h;
    const FW = Math.round(o.texRes * Math.min(2, Math.max(0.5, ar)));
    const FH = Math.round(o.texRes * Math.min(2, Math.max(0.5, 1 / ar)));
    // Physical size ΓåÆ ~600 px/m (longest side Γëñ 4096), never below nominal.
    const meters = o.shape === 'wall'
      ? Math.max(Math.hypot(o.params.to[0] - o.params.from[0], o.params.to[1] - o.params.from[1]), o.params.h ?? 2.8)
      : Math.max(w, h);
    const big = Math.max(FW, FH);
    const k = clamp((meters * 600) / big, 1, 4096 / big);
    return { FW, FH, k };
  }

  function drawTexture(o, t) {
    const { FW, FH, k } = texSize(o);
    const c = makeCanvas(FW * k, FH * k);
    const x = c.getContext('2d');
    x.setTransform(c.width / FW, 0, 0, c.height / FH, 0, 0);
    o.texture(x, t, o, FW, FH);
    return toPng(c);
  }

  function meshData(o) {
    const verts = o.mesh.verts.map((v) => v.map((n) => Math.round(n * 1e5) / 1e5));
    const faces = o.mesh.faces.map((f) => ({
      i: f.idx,
      c: faceColor(o, f),
      s: f.smoothGroup ? 1 : 0,
    }));
    const d: any = { verts, faces };
    if (o.texture && o.mesh.uv) d.uv = o.mesh.uv;
    return d;
  }

  function skyImage(t, pose) {
    const env = world.env;
    const c = makeCanvas(SW / 2, SH / 2);
    const x = c.getContext('2d');
    if (typeof env.sky === 'function') {
      env.sky(x, c.width, c.height, t, pose);
    } else {
      const g = x.createLinearGradient(0, 0, 0, c.height);
      g.addColorStop(0, env.sky.top);
      g.addColorStop(1, env.sky.bottom);
      x.fillStyle = g;
      x.fillRect(0, 0, c.width, c.height);
    }
    return toPng(c);
  }

  function staticDump() {
    const env = world.env;
    const images: any = {};
    const out = [];

    for (const o of objects) {
      const id = ids.get(o);
      const base = { id, type: o.type, name: o.id, parent: o.parent ? ids.get(o.parent) : null };

      if (o.type === 'mesh') {
        const p = o.params || {};
        const d = {
          ...base,
          shape: o.shape,
          mesh: meshData(o),
          color: typeof o.color === 'string' ? o.color : '#cccccc',
          layer: o.layer,
          decal: !!o.decal,
          emissive: !!o.emissive,
          flat: !!o.flat,
          opacity: o.opacity ?? 1,
          doubleSided: !!o.doubleSided,
          smooth: !!o.smooth,
          castShadow: !!o.castShadow,
          mat: p.mat || p.material || null,
          rough: p.roughness ?? null,
          metal: p.metalness ?? null,
          glow: p.glow ?? null,
          texAnim: !!(o.texture && !o.texStatic),
        };
        if (o.texture && o.mesh.uv) {
          const key = `tex_${id}`;
          images[key] = drawTexture(o, 0);
          (d as any).tex = key;
        }
        out.push(d);
      } else if (o.type === 'character') {
        out.push({ ...base, height: o.ch.height, shadow: !!o.castShadow });
      } else if (o.type === 'sprite') {
        out.push({
          ...base,
          size: o.size,
          anchor: o.anchor,
          opacity: o.opacity ?? 1,
          castShadow: !!o.castShadow,
          glow: !!o.glow,
          kind: o.kind || null,
          seed: o.seed ?? null,
          color: o.color || null,
        });
      } else if (o.type === 'light') {
        out.push({ ...base, color: o.color, radius: o.radius, intensity: o.intensity });
      } else if (o.type === 'particles') {
        out.push({ ...base, count: o.count, color: o.color, size: o.size, opacity: o.opacity ?? 1, kind: o.kind });
      } else {
        out.push(base);
      }
    }

    return {
      env: {
        sky: typeof env.sky === 'function' ? 'fn' : env.sky,
        sun: env.sun,
        ambient: env.ambient,
        lightColor: env.lightColor,
        fog: env.fog,
        shadow: env.shadow,
      },
      objects: out,
      images,
    };
  }

  // ------------------------------------------------------------------
  // Per-frame data
  // ------------------------------------------------------------------

  /**
   * Store a redrawn image under a key. If it is identical to the previous
   * frame the old key is reused (deduplication).
   */
  function putImage(id, dataURL, images) {
    const prev = lastImage.get(id);
    if (prev?.data === dataURL) return prev.key;
    const n = (imageCount.get(id) || 0) + 1;
    imageCount.set(id, n);
    const key = `${id}_${n}`;
    images[key] = dataURL;
    lastImage.set(id, { data: dataURL, key });
    return key;
  }

  function frame(t) {
    world.update(t);
    if (hooks.update) hooks.update(t);

    const pose = cam.sample(t);
    // Character board geometry matches the Babylon.js backend.
    if (world.resolveAttachments) world.resolveAttachments(pose, 'babylon', t);

    const { f, r, u } = cameraBasis(pose);
    const FPX = SH / 2 / Math.tan(deg(pose.fov || 45) / 2);
    const depthOf = (p) =>
      Math.max(0.08, (p[0] - pose.pos[0]) * f[0] + (p[1] - pose.pos[1]) * f[1] + (p[2] - pose.pos[2]) * f[2]);

    const images = {}, xf = {}, img = {}, parts: any = {};

    // Camera matrix: right/up/-forward columns + position (Blender looks down -Z).
    const camM = [
      r[0], u[0], -f[0], pose.pos[0],
      r[1], u[1], -f[1], pose.pos[1],
      r[2], u[2], -f[2], pose.pos[2],
      0, 0, 0, 1,
    ];
    const targetDist = Math.hypot(...v3.sub(pose.target, pose.pos));

    const setKey = (id, m) => {
      const key = m ? roundMatrix(m).join(',') : 'hide';
      if (lastMatrix.get(id) === key) return;
      lastMatrix.set(id, key);
      xf[id] = m ? roundMatrix(m) : null;
    };
    const setObject = (o, m) => setKey(ids.get(o), m);

    for (const o of objects) {
      const id = ids.get(o);

      // ---- characters: board image + separate arm board + shadow board ----
      if (o.type === 'character') {
        const s = o._state;
        if (!s || s.visible === false) {
          setObject(o, null);
          setKey(`${id}_sh`, null);
          setKey(`${id}_arms`, null);
          continue;
        }
        const h = o.ch.height * (s.scale || 1);
        // The board is PULLED toward the camera (same screen size) so it does
        // not intersect nearby objects.
        const B = s._board || charBoard(pose, s, h, 'babylon', s.boardPull);
        const ang = Math.atan2(B.nb[0], B.nb[2]);
        const k = B.k;
        const boardMatrix = (b) =>
          mul(translateM(...b.base), mul(rotY(ang), scaleM(h * 0.8 * b.m, h * k * b.m, 1)));
        setObject(o, boardMatrix(B));

        // Shadow board at the true position (invisible to the camera) so the
        // character's shadow lands correctly.
        setKey(`${id}_sh`, mul(translateM(...s.pos), mul(rotY(ang), scaleM(h * 0.8, h * k, 1))));

        const yaw = deg(s.yaw || 0);
        const fw = [Math.sin(yaw), 0, Math.cos(yaw)];
        const V = charView(-v3.dot(fw, f), v3.dot(fw, r), o.ch.facing);

        const FHc = quant((h * k * FPX) / depthOf([s.pos[0], s.pos[1] + h * 0.5, s.pos[2]]) * 1.15, 256, 3072);
        const FWc = Math.round(FHc * 0.8);
        const sizePx = FHc * 0.94;
        const st2 = { ...s, ...V };
        const split = s.armPull != null;

        const c = makeCanvas(FWc, FHc);
        const x = c.getContext('2d');
        const joints = drawStickman(x, FWc / 2, FHc * 0.994, sizePx, split ? { ...st2, part: 'body' } : st2);
        if (o.ch.extra) o.ch.extra(x, joints, s.t, sizePx);
        img[id] = putImage(id, toPng(c), images);

        if (split) { // arms + held object on a separate board at reach depth
          const BA = charBoard(pose, s, h, 'babylon', s.armPull);
          setKey(`${id}_arms`, boardMatrix(BA));
          const armCanvas = makeCanvas(FWc, FHc);
          const xa = armCanvas.getContext('2d');
          drawStickman(xa, FWc / 2, FHc * 0.994, sizePx, { ...st2, part: 'arms' });
          img[`${id}_arms`] = putImage(`${id}_arms`, toPng(armCanvas), images);
        } else {
          setKey(`${id}_arms`, null);
        }

        // Contact blob at the feet.
        xf[`${id}_blob`] = roundMatrix(translateM(s.pos[0], s.pos[1] + 0.006, s.pos[2]));
        continue;
      }

      if (!visibleChain(o)) { setObject(o, null); continue; }

      if (o.type === 'mesh' || o.type === 'group') {
        setObject(o, worldMatrix(o));
      } else if (o.type === 'sprite' && o.kind === 'cloud') {
        const p = world.worldPos(o);
        const [w, h] = o.size;
        setObject(o, mul(translateM(...p), scaleM(w, h, w * 0.6))); // 3D cloud built by Blender
      } else if (o.type === 'sprite') {
        const p = world.worldPos(o);
        const [w, h] = o.size;
        // Full camera-facing board (like THREE.Sprite): axes are camera r, u.
        const R = [
          r[0], u[0], -f[0], 0,
          r[1], u[1], -f[1], 0,
          r[2], u[2], -f[2], 0,
          0, 0, 0, 1,
        ];
        let m = mul(translateM(...p), mul(R, scaleM(w, h, 1)));
        if (o.anchor === 'center') m = mul(m, translateM(0, -0.5, 0));
        setObject(o, m);

        const L = quant((Math.max(w, h) * 1.15 * FPX) / depthOf(p), 64, 2048);
        const m2 = Math.max(w, h);
        const c = makeCanvas(Math.max(16, (L * w) / m2), Math.max(16, (L * h) / m2));
        const x = c.getContext('2d');
        x.save();
        x.scale(c.width / w, c.height / h);
        x.translate(w / 2, o.anchor === 'center' ? h / 2 : h);
        o.draw(x, t, o);
        x.restore();
        img[id] = putImage(id, toPng(c), images);
      } else if (o.type === 'light') {
        setObject(o, translateM(...world.worldPos(o)));
      } else if (o.type === 'particles') {
        const pts = [];
        for (let i = 0; i < o.count; i++) {
          const hash = (k, a, b) => {
            const hh = Math.sin(i * a + o.seed * b) * k;
            return hh - Math.floor(hh);
          };
          const r1 = hash(43758.5453, 12.9898, 78.233);
          const r2 = hash(24634.6345, 39.3468, 11.135);
          const r3 = hash(12345.6789, 73.156, 52.235);

          let age = t - o.start;
          if (age < 0) { pts.push(null); continue; }
          let ph = age / o.life + r1;
          if (!o.loop && ph >= 1 + r1) { pts.push(null); continue; }
          ph %= 1;
          age = ph * o.life;

          const v = [
            o.velocity[0] * (0.6 + r3 * 0.8),
            o.velocity[1] * (0.6 + r2 * 0.8),
            o.velocity[2] * (0.6 + r1 * 0.8),
          ];
          pts.push([
            o.origin[0] + (r2 - 0.5) * o.spread[0] + v[0] * age,
            o.origin[1] + (r3 - 0.5) * o.spread[1] + v[1] * age + 0.5 * o.gravity * age * age,
            o.origin[2] + (r1 - 0.5) * o.spread[2] + v[2] * age,
          ].map((n) => Math.round(n * 1e4) / 1e4));
        }
        parts[id] = pts;
      }

      // Animated surface textures are redrawn every frame.
      if (o.type === 'mesh' && o.texture && !o.texStatic && o.mesh.uv) {
        img[id] = putImage(id, drawTexture(o, t), images);
      }
    }

    let sky = null;
    if (typeof world.env.sky === 'function' || lastSky === null) {
      const s = skyImage(t, pose);
      if (s !== lastSky) {
        lastSky = s;
        sky = putImage('sky', s, images);
      }
    }

    return {
      cam: { m: roundMatrix(camM), fov: pose.fov || 45, focus: Math.round(targetDist * 1000) / 1000 },
      xf, img, parts, sky, images,
    };
  }

  return { static: staticDump, frame };
}