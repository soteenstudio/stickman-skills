// Babylon.js (WebGL) backend for the same World that Lite3D renders.
//
// Babylon.js is loaded from /vendor/babylon.module.js (served by the render
// server, bundled from node_modules/@babylonjs/core). If it fails to load,
// the runtime automatically falls back to Lite3D (see playback.ts).
//
// Mapping of the backend-neutral World onto Babylon:
//   mesh      ΓåÆ Mesh from VertexData (positions, indices, vertex colors, uvs)
//               + StandardMaterial/ToonMaterial; canvas textures become
//               DynamicTextures
//   character ΓåÆ alpha-tested upright plane with a DynamicTexture redrawn per
//               frame (same board geometry as Lite3D/Blender via charBoard)
//   sprite    ΓåÆ camera-facing plane with a DynamicTexture
//   light     ΓåÆ additive glow plane + PointLight
//   particles ΓåÆ point cloud mesh updated per frame
//   group     ΓåÆ TransformNode
//
// Type-only imports are erased at runtime; every value comes from the
// `babylon` namespace passed into createBabylon().

import type {
  Camera, Color3, DynamicTexture, Mesh, Scene, ShadowGenerator, StandardMaterial, TransformNode,
} from '@babylonjs/core';
import { drawStickman, charView } from '../figure/figure.js';
import { cameraBasis } from '../view/camera.js';
import { charBoard, toWorld } from './scene.js';
import { clamp, deg, hexToRgb, lerp, v3 } from '../lib/num.js';

/** Load the vendored Babylon bundle and verify WebGL availability. */
export async function loadBabylonBackend() {
  const vendorUrl = '/vendor/babylon.module.js';
  const babylon = await import(vendorUrl);
  if (!babylon.Engine) throw new Error('babylon.module.js is not valid');

  const probe = document.createElement('canvas');
  if (!probe.getContext('webgl2') && !probe.getContext('webgl')) throw new Error('WebGL is not available');

  return { create: (canvas: HTMLCanvasElement) => createBabylon(babylon, canvas), babylon };
}

/** Convert an engine color (hex/rgb()/array) into a Babylon Color3. */
function color3(babylon: any, value: any): Color3 {
  const [r, g, b] = hexToRgb(value ?? '#cccccc');
  return new babylon.Color3(r / 255, g / 255, b / 255);
}

/** Draw an object's procedural texture into a DynamicTexture. */
function paintDynamic(babylon: any, scene: Scene, name: string, width: number,
                     height: number, paint: (ctx: any, w: number, h: number) => void): DynamicTexture {
  const tex = new babylon.DynamicTexture(name, { width: Math.max(4, width), height: Math.max(4, height) }, scene, false);
  const ctx = tex.getContext();
  ctx.clearRect(0, 0, tex.getSize().width, tex.getSize().height);
  paint(ctx, tex.getSize().width, tex.getSize().height);
  tex.update();
  tex.hasAlpha = true;
  return tex;
}

function createBabylon(babylon: any, outCanvas: HTMLCanvasElement) {
  const W = outCanvas.width, H = outCanvas.height;

  // Babylon renders into its own internal canvas; each frame is copied onto
  // the 2D output canvas that the runtime composites and reads from.
  const glCanvas = document.createElement('canvas');
  glCanvas.width = W;
  glCanvas.height = H;
  const out2d = outCanvas.getContext('2d');

  const engine = new babylon.Engine(glCanvas, {
    preserveDrawingBuffer: true, alpha: false, antialias: true, stencil: true,
  });
  // The canvas is not attached to the DOM, so its client size is 0 - tell
  // Babylon the real drawing-buffer size explicitly.
  engine.setSize(W, H);
  engine.setHardwareScalingLevel(1);
  const scene = new babylon.Scene(engine);
  // The World (and every mesh generator in scene.ts) uses right-handed
  // coordinates with CCW faces seen from outside - Babylon's default is
  // left-handed, which culls exactly those front faces (solid cylinders and
  // spheres became see-through). Keep Babylon in the same handedness.
  scene.useRightHandedSystem = true;
  scene.clearColor = new babylon.Color4(0, 0, 0, 1);
  scene.autoClear = true;

  // ---- camera ----
  const camera: Camera = new babylon.FreeCamera('camera', new babylon.Vector3(0, 1.6, 6), scene);
  (camera as any).minZ = 0.05;
  (camera as any).maxZ = 500;
  (camera as any).fov = deg(45);
  scene.activeCamera = camera;

  // ---- lights ----
  const ambient = new babylon.HemisphericLight('ambient', new babylon.Vector3(0, 1, 0), scene);
  ambient.intensity = 0.55;
  ambient.groundColor = new babylon.Color3(0.55, 0.55, 0.55);

  const sun = new babylon.DirectionalLight('sun', new babylon.Vector3(-0.45, 0.8, 0.4), scene);
  sun.intensity = 0.9;
  const shadows: ShadowGenerator = new babylon.ShadowGenerator(2048, sun);
  shadows.usePercentageCloserFiltering = true;
  shadows.bias = -0.0008;
  shadows.normalBias = 0.01;

  // ---- sky layer ----
  const skyLayer = new babylon.Layer('sky', null, scene, true);
  let skyKey: any = null;

  // ---- per-object state ----
  // o ΓåÆ { node, kind, tex?, canvas?, ctx?, mat?, ... }
  const nodes = new Map<any, any>();

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  /** Create an upright plane whose pivot is at its bottom edge. */
  function uprightPlane(name: string, width: number, height: number): Mesh {
    const plane: Mesh = babylon.MeshBuilder.CreatePlane(name, { width, height, sideOrientation: babylon.Mesh.DOUBLESIDE }, scene);
    // Move vertices up half a height: pivot = bottom center.
    plane.bakeTransformIntoVertices(babylon.Matrix.Translation(0, height / 2, 0));
    return plane;
  }

  /** Alpha-tested unlit material for canvas-drawn boards. */
  function boardMaterial(name: string, tex: any, opacity: number): StandardMaterial {
    const mat: StandardMaterial = new babylon.StandardMaterial(name, scene);
    // Unlit board: with lighting disabled the shader computes
    // clamp(emissiveColor) * diffuseTexture, so keep the canvas as the ONLY
    // texture and make the emissive term white. Assigning the same texture to
    // emissive as well would square every color (skin #f2c49a → #e6975e).
    mat.diffuseTexture = tex;
    mat.emissiveColor = new babylon.Color3(1, 1, 1);
    mat.useAlphaFromDiffuseTexture = true;
    mat.transparencyMode = babylon.Material.MATERIAL_ALPHATEST;
    mat.alphaCutOff = 0.04;
    mat.disableLighting = true;
    mat.backFaceCulling = false;
    mat.specularColor = new babylon.Color3(0, 0, 0);
    mat.alpha = opacity;
    return mat;
  }

  // -------------------------------------------------------------------------
  // Object builders (one per World object type)
  // -------------------------------------------------------------------------

  /** World-space center + largest extent of a mesh object (after TRS). */
  function worldBounds(o: any) {
    const mn = [Infinity, Infinity, Infinity];
    const mx = [-Infinity, -Infinity, -Infinity];
    for (const v of o.mesh.verts) {
      const q = toWorld(v, o);
      for (let i = 0; i < 3; i++) {
        if (q[i] < mn[i]) mn[i] = q[i];
        if (q[i] > mx[i]) mx[i] = q[i];
      }
    }
    return {
      center: [0, 1, 2].map((i) => (mn[i] + mx[i]) / 2),
      extent: Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]),
    };
  }

  /** Solid mesh: VertexData + toon/standard material, optional canvas texture. */
  function buildMesh(o: any, pose: any) {
    const verts: number[][] = o.mesh.verts;
    const positions: number[] = [], indices: number[] = [], colors: number[] = [], uvs: number[] = [];
    const hasUv = !!(o.texture && o.mesh.uv);

    o.mesh.faces.forEach((face: any) => {
      let c = face.color || (face.cap === 'top' && o.params.capColor) || o.color;
      if (typeof c === 'function') c = o.color;
      const rgb = hexToRgb(c ?? '#cccccc');
      // Triangulate the polygon as a fan.
      const base = positions.length / 3;
      for (const vi of face.idx) {
        positions.push(verts[vi][0], verts[vi][1], verts[vi][2]);
        // A texture already carries the color: keep vertex colors white so
        // Babylon does not multiply texture × face color (Lite3D draws the
        // texture OVER the face color instead of tinting it).
        if (hasUv) colors.push(1, 1, 1, 1);
        else colors.push(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, 1);
        if (hasUv) {
          const uv = o.mesh.uv[vi];
          uvs.push(uv[0], 1 - uv[1]);
        }
      }
      for (let i = 1; i < face.idx.length - 1; i++) {
        // Reverse the fan: scene.ts meshes are CCW seen from outside in a
        // right-handed space, while Babylon rasterizes with the opposite
        // front-face winding - without this, outward faces get culled and
        // solid shapes show their inside.
        indices.push(base, base + i + 1, base + i);
      }
    });

    const normals: number[] = [];
    babylon.VertexData.ComputeNormals(positions, indices, normals);

    const vd = new babylon.VertexData();
    vd.positions = positions;
    vd.indices = indices;
    vd.normals = normals;
    vd.colors = colors;
    if (hasUv) vd.uvs = uvs;

    const mesh: Mesh = new babylon.Mesh(`${o.id}_mesh`, scene);
    vd.applyToMesh(mesh, true);

    // Material: emissive/flat = unlit; otherwise toon-ish standard.
    const mat: StandardMaterial = new babylon.StandardMaterial(`${o.id}_mat`, scene);
    mat.specularColor = new babylon.Color3(0, 0, 0);
    mat.backFaceCulling = !o.doubleSided;

    if (o.emissive || o.flat) {
      mat.disableLighting = true;
      mat.emissiveColor = new babylon.Color3(1, 1, 1);
    } else if (babylon.ToonMaterial) {
      const toon: any = new babylon.ToonMaterial(`${o.id}_toon`, scene);
      toon.specularColor = new babylon.Color3(0, 0, 0);
      toon.backFaceCulling = !o.doubleSided;
      const node = mesh;
      node.material = toon;
      if (o.opacity < 1) { toon.alpha = o.opacity; }
      finalizeMesh(mesh, o, toon, null);
      return { node: mesh, mat: toon };
    }

    let tex: any = null;
    if (o.texture) {
      const [w, h] = o.params.size || [1, 1];
      const ar = o.shape === 'wall'
        ? Math.hypot(o.params.to[0] - o.params.from[0], o.params.to[1] - o.params.from[1]) / (o.params.h ?? 2.8)
        : w / h;
      let fw: number, fh: number;
      if (o.texResAuto && pose) {
        // Follow the on-screen size: one texel per projected pixel (capped),
        // so close-ups of a wall/poster stay sharp instead of mush.
        const b = worldBounds(o);
        const F = H / 2 / Math.tan(deg(pose.fov || 45) / 2);
        const d = Math.max(0.1, v3.len(v3.sub(b.center, pose.pos)));
        const px = clamp(Math.round((b.extent * F) / d), 64, 6144);
        fw = Math.max(64, Math.round(ar >= 1 ? px : px * ar));
        fh = Math.max(64, Math.round(ar >= 1 ? px / ar : px));
      } else {
        const base = o.texRes || 256;
        fw = Math.round(base * Math.min(2, Math.max(0.5, ar)));
        fh = Math.round(base * Math.min(2, Math.max(0.5, 1 / ar)));
      }
      tex = paintDynamic(babylon, scene, `${o.id}_tex`, fw, fh, (ctx, tw, th) => o.texture(ctx, 0, o, tw, th));
      // The texture is the surface color; vertex colors stay white (see
      // above), so on emissive/flat surfaces this renders exactly the
      // painted color and on lit surfaces it acts as albedo.
      mat.diffuseTexture = tex;
      mat.opacityTexture = tex;
      mat.useAlphaFromDiffuseTexture = true;
      // Only real decals need blending (soft edges over a surface). Opaque
      // textures (walls, floors, wallpaper) must stay in the opaque pass,
      // otherwise Babylon sorts them by distance and a floor can paint over
      // a wall that is actually in front of it.
      if (o.decal || o.shape === 'spriteFixed') {
        mat.transparencyMode = babylon.Material.MATERIAL_ALPHABLEND;
      } else {
        mat.transparencyMode = babylon.Material.MATERIAL_ALPHATEST;
        mat.alphaCutOff = 0.04;
      }
      mat.backFaceCulling = false;
    }
    if (o.opacity < 1) mat.alpha = o.opacity;

    finalizeMesh(mesh, o, mat, tex);
    return { node: mesh, mat, tex };
  }

  /** Shared mesh configuration: material, ordering and shadows. */
  function finalizeMesh(mesh: Mesh, o: any, mat: any, _tex: any) {
    mesh.material = mat;

    // Draw-order equivalent of three.js renderOrder: Babylon sorts
    // transparent meshes by alphaIndex (then distance).
    const order = o.layer === 0 ? -20 : o.decal ? -10 : 0;
    mat.alphaIndex = 1000 + order;

    if (o.castShadow) {
      try { shadows.addShadowCaster(mesh); } catch { /* shadow support is best-effort */ }
    }
    mesh.receiveShadows = true;
  }

  /** Character: alpha-tested upright board + per-frame stickman texture. */
  function buildCharacter(o: any) {
    const h = o.ch.height;
    const plane = uprightPlane(`${o.id}_char`, h * 0.8, h);

    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 640;
    const tex = new babylon.DynamicTexture(`${o.id}_charTex`, { width: canvas.width, height: canvas.height }, scene, false);
    tex.hasAlpha = true;
    const mat = boardMaterial(`${o.id}_charMat`, tex, 1);
    plane.material = mat;

    // Arms board (drawn separately when the hand reaches in front of the body).
    const armPlane = uprightPlane(`${o.id}_arms`, h * 0.8, h);
    const armTex = new babylon.DynamicTexture(`${o.id}_armTex`, { width: 256, height: 320 }, scene, false);
    armTex.hasAlpha = true;
    armPlane.material = boardMaterial(`${o.id}_armMat`, armTex, 1);
    armPlane.isVisible = false;

    return { node: plane, armNode: armPlane, tex, armTex, canvas, h, kind: 'char' };
  }

  /** Sprite: camera-facing plane with a per-frame canvas texture. */
  function buildSprite(o: any) {
    const [w, h] = o.size;
    const plane = uprightPlane(`${o.id}_sprite`, w, h);
    plane.billboardMode = babylon.Mesh.BILLBOARDMODE_ALL;
    if (o.anchor === 'center') {
      plane.bakeTransformIntoVertices(babylon.Matrix.Translation(0, -h / 2, 0));
    }

    const longest = Math.max(w, h);
    const px = (side: number) => Math.max(16, Math.round((256 * Math.min(4, side / Math.min(w, h)))));

    const canvas = document.createElement('canvas');
    canvas.width = px(w);
    canvas.height = px(h);

    const tex = new babylon.DynamicTexture(`${o.id}_spriteTex`, { width: canvas.width, height: canvas.height }, scene, false);
    tex.hasAlpha = true;
    const mat = boardMaterial(`${o.id}_spriteMat`, tex, o.opacity ?? 1);
    plane.material = mat;
    void longest;

    return { node: plane, tex, canvas, kind: 'sprite' };
  }

  /** Light: additive glow billboard + real point light.
   *  (Only registered when a scene actually asks for it - World lights
   *  are created by W.light().) */
  function buildLight(o: any) {
    const size = (o.radius ?? 1.5) * 2;
    const plane = uprightPlane(`${o.id}_glow`, size, size);
    plane.billboardMode = babylon.Mesh.BILLBOARDMODE_ALL;
    plane.isPickable = false;

    const rgb = hexToRgb(o.color);
    const tex = paintDynamic(babylon, scene, `${o.id}_glowTex`, 128, 128, (ctx, w, h) => {
      const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      g.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${0.55 * (o.intensity ?? 0.8)})`);
      g.addColorStop(0.35, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${0.22 * (o.intensity ?? 0.8)})`);
      g.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    });

    const mat: StandardMaterial = new babylon.StandardMaterial(`${o.id}_glowMat`, scene);
    mat.diffuseTexture = tex;
    mat.emissiveTexture = tex;
    mat.opacityTexture = tex;
    mat.disableLighting = true;
    mat.backFaceCulling = false;
    mat.alphaMode = babylon.Engine.ALPHA_ADD;
    plane.material = mat;

    return { node: plane, kind: 'light' };
  }

  /** Particles: point cloud mesh, positions updated every frame. */
  function buildParticles(o: any) {
    const mesh: Mesh = new babylon.Mesh(`${o.id}_particles`, scene);
    const positions = new Float32Array(o.count * 3);
    mesh.setVerticesData(babylon.VertexBuffer.PositionKind, positions, true);

    const mat: StandardMaterial = new babylon.StandardMaterial(`${o.id}_particleMat`, scene);
    mat.disableLighting = true;
    mat.emissiveColor = color3(babylon, o.color);
    mat.pointsCloud = true;
    mat.pointSize = Math.max(1, (o.size || 0.03) * 60);
    if ((o.opacity ?? 1) < 1) mat.alpha = o.opacity;
    mesh.material = mat;
    mesh.isPickable = false;
    return { node: mesh, positions, kind: 'particles' };
  }

  /** Create (once) the Babylon node for a World object. */
  function ensure(o: any, pose?: any) {
    if (nodes.has(o)) return nodes.get(o);

    let entry: any;
    if (o.type === 'group') {
      entry = { node: new babylon.TransformNode(`${o.id}_group`, scene), kind: 'group' };
    } else if (o.type === 'mesh') {
      entry = buildMesh(o, pose);
    } else if (o.type === 'character') {
      entry = buildCharacter(o);
    } else if (o.type === 'sprite') {
      entry = buildSprite(o);
    } else if (o.type === 'light') {
      entry = buildLight(o);
    } else if (o.type === 'particles') {
      entry = buildParticles(o);
    } else {
      entry = { node: new babylon.TransformNode(`${o.id}_node`, scene), kind: 'other' };
    }

    // Parent chain
    const parent = o.parent ? ensure(o.parent, pose) : null;
    entry.node.parent = parent ? parent.node : null;
    if (entry.armNode) entry.armNode.parent = null; // the arm board is placed in world space

    nodes.set(o, entry);
    return entry;
  }

  // -------------------------------------------------------------------------
  // Per-frame updates
  // -------------------------------------------------------------------------

  /** Apply position / rotation / scale from the World object. */
  function applyTransform(o: any, entry: any) {
    const n = entry.node;
    if (o.pos && o.type !== 'particles') n.position.set(o.pos[0], o.pos[1], o.pos[2]);
    if (o.rot && o.type !== 'sprite' && o.type !== 'light') {
      n.rotation.set(deg(o.rot[0]), deg(o.rot[1]), deg(o.rot[2]));
    }
    if (o.type === 'mesh' || o.type === 'group') {
      const s = Array.isArray(o.scale) ? o.scale : [o.scale ?? 1, o.scale ?? 1, o.scale ?? 1];
      n.scaling.set(s[0], s[1], s[2]);
    }
    n.isVisible = o.visible !== false;
  }

  /** Redraw the character board texture and place the board. */
  function updateCharacter(o: any, entry: any, pose: any, t: number) {
    const s = o._state;
    if (!s) return;

    const h = o.ch.height * (s.scale || 1);
    const B = s._board || charBoard(pose, s, h, 'babylon', s.boardPull);

    // The plane geometry is already (h0*0.8, h0) for the character's base
    // height h0 = o.ch.height - scale it by the pull compensation and the
    // character's own scale only (NOT by h again, or the board becomes h×
    // too large). Vertical stretch k compensates camera pitch.
    const sc = s.scale || 1;
    const board = entry.node;
    board.position.set(B.base[0], B.base[1], B.base[2]);
    board.rotation.y = Math.atan2(B.nb[0], B.nb[2]);
    board.scaling.set(sc * B.m, sc * B.k * B.m, 1);

    // Facing relative to the camera (same math as every backend).
    const yaw = deg(s.yaw || 0);
    const fw = [Math.sin(yaw), 0, Math.cos(yaw)];
    const { f, r } = cameraBasis(pose);
    const V = charView(-v3.dot(fw, f), v3.dot(fw, r), o.ch.facing);

    // Canvas resolution follows the on-screen size (anti-blur), capped at 3072.
    const F = H / 2 / Math.tan(deg(pose.fov || 45) / 2);
    const depth = Math.max(0.1, v3.len(v3.sub(s.pos, pose.pos)));
    const shown = clamp(((h * B.k * F) / depth) * 1.15, 256, 3072);
    const ch = Math.round(shown / 64) * 64;
    const cw = Math.round(ch * 0.8);

    const canvas = entry.canvas;
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
      const tex = entry.tex;
      tex.dispose();
      entry.tex = new babylon.DynamicTexture(`${o.id}_charTex`, { width: cw, height: ch }, scene, false);
      entry.tex.hasAlpha = true;
      entry.node.material.diffuseTexture = entry.tex;
      // Only the diffuse slot: boardMaterial() keeps the emissive term white
      // so the texture is not multiplied with itself.
    }

    const ctx = entry.tex.getContext();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    const split = s.armPull != null;
    const st2 = { ...s, ...V };
    const joints = drawStickman(ctx, cw / 2, ch * 0.994, ch * 0.94, split ? { ...st2, part: 'body' } : st2);
    if (o.ch.extra) o.ch.extra(ctx, joints, s.t, ch * 0.94);
    entry.tex.update();

    // Arm board
    const arms = entry.armNode;
    if (split) {
      const BA = charBoard(pose, s, h, 'babylon', s.armPull);
      arms.isVisible = s.visible !== false;
      arms.position.set(BA.base[0], BA.base[1], BA.base[2]);
      arms.rotation.y = Math.atan2(BA.nb[0], BA.nb[2]);
      arms.scaling.set(sc * BA.m, sc * BA.k * BA.m, 1);

      const actx = entry.armTex.getContext();
      actx.setTransform(1, 0, 0, 1, 0, 0);
      actx.clearRect(0, 0, entry.armTex.getSize().width, entry.armTex.getSize().height);
      drawStickman(actx, entry.armTex.getSize().width / 2, entry.armTex.getSize().height * 0.994,
        entry.armTex.getSize().height * 0.94, { ...st2, part: 'arms' });
      entry.armTex.update();
    } else {
      arms.isVisible = false;
      const blob = null;
      void blob;
    }
  }

  /** Redraw a sprite texture with its draw callback. */
  function updateSprite(o: any, entry: any, t: number) {
    const [w, h] = o.size;
    const tex = entry.tex;
    const size = tex.getSize();
    const ctx = tex.getContext();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, size.width, size.height);
    ctx.save();
    ctx.scale(size.width / w, size.height / h);
    ctx.translate(w / 2, o.anchor === 'center' ? h / 2 : h);
    o.draw(ctx, t, o);
    ctx.restore();
    tex.update();
    entry.node.material.alpha = o.opacity ?? 1;
  }

  /** Advance the particle point cloud. */
  function updateParticles(o: any, entry: any, t: number) {
    const arr: Float32Array = entry.positions;
    for (let i = 0; i < o.count; i++) {
      const hash = (k: number, a: number, b: number) => {
        const v = Math.sin(i * a + (o.seed || 3) * b) * k;
        return v - Math.floor(v);
      };
      const r1 = hash(43758.5453, 12.9898, 78.233);
      const r2 = hash(24634.6345, 39.3468, 11.135);
      const r3 = hash(12345.6789, 73.156, 52.235);

      let age = t - (o.start || 0);
      if (age < 0) { arr.fill(1e4, i * 3, i * 3 + 3); continue; }
      let ph = age / o.life + r1;
      if (!o.loop && ph >= 1 + r1) { arr.fill(1e4, i * 3, i * 3 + 3); continue; }
      ph %= 1;
      age = ph * o.life;

      const v = [
        o.velocity[0] * (0.6 + r3 * 0.8),
        o.velocity[1] * (0.6 + r2 * 0.8),
        o.velocity[2] * (0.6 + r1 * 0.8),
      ];
      arr[i * 3] = o.origin[0] + (r2 - 0.5) * o.spread[0] + v[0] * age;
      arr[i * 3 + 1] = o.origin[1] + (r3 - 0.5) * o.spread[1] + v[1] * age + 0.5 * o.gravity * age * age;
      arr[i * 3 + 2] = o.origin[2] + (r1 - 0.5) * o.spread[2] + v[2] * age;
    }
    entry.node.updateVerticesData(babylon.VertexBuffer.PositionKind, arr);
  }

  /** Draw the sky gradient into the background layer when it changes. */
  function updateSky(env: any, pose: any, t: number) {
    const key = typeof env.sky === 'function' ? 'fn' : JSON.stringify(env.sky);
    if (key === skyKey) return;
    skyKey = key;

    const tex = paintDynamic(babylon, scene, 'sky', 64, 512, (ctx, w, h) => {
      if (typeof env.sky === 'function') {
        env.sky(ctx, w, h, t, pose);
      } else {
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, env.sky.top);
        g.addColorStop(1, env.sky.bottom);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }
    });
    skyLayer.texture = tex;
  }

  // -------------------------------------------------------------------------
  // Render / dispose
  // -------------------------------------------------------------------------

  const render = (world: any, pose: any, t: number) => {
    const env = world.env;

    // ---- environment ----
    updateSky(env, pose, t);
    ambient.intensity = clamp(env.ambient ?? 0.55, 0, 1);
    ambient.diffuse = color3(babylon, env.lightColor ?? '#ffffff');
    sun.diffuse = color3(babylon, env.lightColor ?? '#ffffff');

    if (env.fog) {
      scene.fogMode = babylon.Scene.FOGMODE_LINEAR;
      scene.fogColor = color3(babylon, env.fog.color);
      scene.fogStart = env.fog.near ?? 10;
      scene.fogEnd = env.fog.far ?? 40;
    } else {
      scene.fogMode = babylon.Scene.FOGMODE_NONE;
    }

    // ---- camera ----
    const { f, u } = cameraBasis(pose);
    const cam: any = camera;
    cam.position.set(pose.pos[0], pose.pos[1], pose.pos[2]);
    cam.upVector.set(u[0], u[1], u[2]);
    cam.setTarget(new babylon.Vector3(
      pose.pos[0] + f[0], pose.pos[1] + f[1], pose.pos[2] + f[2],
    ));
    cam.fov = deg(pose.fov || 45);

    // Sun follows the target so shadows stay in the shot.
    const tgt = pose.target;
    sun.position.set(tgt[0] + env.sun[0] * 30, tgt[1] + env.sun[1] * 30, tgt[2] + env.sun[2] * 30);
    sun.target = new babylon.Vector3(tgt[0], tgt[1], tgt[2]);

    // ---- objects ----
    for (const o of world.objects) {
      if (o.visible === false && o.type !== 'character') {
        const cached = nodes.get(o);
        if (cached) cached.node.isVisible = false;
        continue;
      }

      const entry = ensure(o, pose);
      applyTransform(o, entry);

      if (o.type === 'character') updateCharacter(o, entry, pose, t);
      else if (o.type === 'sprite') updateSprite(o, entry, t);
      else if (o.type === 'particles') updateParticles(o, entry, t);
    }

    scene.render();
    out2d.drawImage(glCanvas, 0, 0, outCanvas.width, outCanvas.height);
    return { focal: H / 2 / Math.tan(deg(pose.fov || 45) / 2) };
  };

  /** Release every Babylon resource owned by this scene. */
  const dispose = (_world?: any) => {
    for (const entry of nodes.values()) {
      if (entry.tex) entry.tex.dispose();
      if (entry.armTex) entry.armTex.dispose();
      if (entry.node?.dispose) entry.node.dispose();
    }
    nodes.clear();
    if (skyLayer.texture) skyLayer.texture.dispose();
    scene.dispose();
    engine.dispose();
  };

  return { render, dispose, kind: 'babylon', isReady: () => scene.isReady() };
}

// Exposed for tooling/tests that need the conversion table without a scene.
export { color3 };

// Keep `lerp` in use for future easing of camera targets (tree-shaking hint).
void lerp;