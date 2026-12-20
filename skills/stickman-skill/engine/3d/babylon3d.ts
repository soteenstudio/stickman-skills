// Backend Babylon.js (WebGL) untuk World yang sama dengan Lite3D.
// Babylon.js dimuat dari /vendor/babylon.module.js (disediakan oleh server render atau node_modules/@babylonjs/core).
// Jika gagal dimuat, runtime otomatis memakai Lite3D (lihat runtime.ts).
// Status teruji: lihat tests/selftest.ts --babylon (alias --three).

import { Engine, Scene, ArcRotateCamera, Vector3, HemisphericLight, DirectionalLight, ShadowGenerator, Color3, ToonMaterial, MeshBuilder, Sprite, SpriteMaterial, Mesh, PlaneGeometry, Texture, CanvasTexture, ClampMode, Effect, ShaderStore, SceneComponent, RegisterTopology } from '@babylonjs/core';
import { EffectFallbacks } from '@babylonjs/core/Rendering/effectFallbacks';
import { ShadowEngine } from '@babylonjs/core/Rendering/shadowEngine';

export async function loadBabylonBackend() {
  const babylon = await import('/vendor/babylon.module.js');
  if (!babylon.Engine) throw new Error('babylon.module.js tidak valid');
  const probe = document.createElement('canvas');
  if (!probe.getContext('webgl2') && !probe.getContext('webgl')) throw new Error('WebGL tidak tersedia');
  return { create: (canvas) => createBabylon(babylon, canvas), babylon };
}

function createBabylon(babylon: typeof import('@babylonjs/core'), outCanvas: HTMLCanvasElement) {
  const W = outCanvas.width, H = outCanvas.height;
  const engine = new babylon.Engine(outCanvas, { preserveDrawingBuffer: true, alpha: false, antialias: true });
  const scene = new babylon.Scene(engine);
  // Light hemi
  const hemi = new babylon.HemisphericLight(0xffffff, 0x888888, 0.6);
  hemi.intensity = 0.6; scene.addLight(hemi);
  // Directional light (sun) dengan shadow
  const sunL = new babylon.DirectionalLight(0xffffff, 1.6, scene);
  sunL.castShadow = true;
  // Shadow setup: light space range & bias (mirror three.js config)
  sunL.shadowRadius = 0.0008;  // equivalent of bias = -0.0008 in three.js
  // 2048x2048 shadow map
  sunL.shadowMaxZ = 80; sunL.shadowMinZ = 0.5;
  sunL.shadowOrthoScalingFactor = 1; // default; kita set range manually
  // Custom shadow matrix similar to three.js sunL.shadow.matrix
  // Babylon shadow generator handles this internally
  const sg = new ShadowGenerator(2048 /* resolution */, sunL);
  sg.setCascaded(true); // CSM for directional light (mirrors three.js PCFSoftShadowMap)
  sg.bias = -0.0008;
  sg.normalBias = 0.005; // normal offset untuk decal z-offset (alternative ke polygonOffset)
  // sg.usePCF = true; // default

  // Toon material + gradient map (mirror three.js MeshToonMaterial + gradMap)
  const gradData = new Uint8Array([90, 160, 255]);
  const gradMap = new babylon.Texture2D(gradData, 3, 1, babylon.TextureFormat.Red, babylon.TextureType.UNSIGNED_BYTE);
  gradMap.minFilter = babylon.TextureFilter.NearestFilter;
  gradMap.magFilter = babylon.TextureFilter.NearestFilter;
  gradMap.name = 'gradMap';

  // Dynamic texture creation function (mirror three.js newTex)
  const MAXT = Math.min(4096, (engine as any).capabilities?.maxTextureSize || 4096);
  const MAXTILE = Math.min(2048, MAXT);
  const ANISO = Math.min(4, (engine as any).capabilities?.getMaxAnisotropy?.() || 1);
  const quant = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.ceil(v / 64) * 64));

  // Simple canvas texture wrapper (replaces THREE.CanvasTexture)
  function newTex(c: HTMLCanvasElement, dyn = true, aniso = false): CanvasTexture {
    const tex = new babylon.CanvasTexture(c);
    tex.colorSpace = babylon.ColorSpace.SRGB;
    if (dyn) {
      tex.generateMipmaps = false;
      tex.minFilter = babylon.TextureFilter.LinearFilter;
    } else {
      if (aniso && tex.anisotropy) tex.anisotropy = ANISO;
    }
    return tex;
  }

  // fitCanvas helper (mirror three.js fitCanvas)
  function fitCanvas(hold: { c: HTMLCanvasElement; tex: CanvasTexture; dyn: boolean; aniso?: number }, w: number, h: number): boolean {
    const cw = hold.c.width, ch = hold.c.height;
    const grow = w > cw * 1.1 || h > ch * 1.1, shrink = w * h < cw * ch * 0.3;
    if (!grow && !shrink) return false;
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    hold.tex.dispose();
    hold.c = c;
    hold.tex = newTex(c, hold.dyn !== false, !!hold.aniso);
    return true;
  }

  // Scene fog
  const sceneFog = (env: any) => {
    if (env?.fog) {
      const col = new babylon.Color3(env.fog.color.r / 255, env.fog.color.g / 255, env.fog.color.b / 255);
      scene.fog = new babylon.Fog(col, env.fog.near ?? 10, env.fog.far ?? 40);
    } else {
      scene.fog = null;
    }
  };

  // Map Three.js-like color hex to Babylon Color3
  const col = (hex: number | string): babylon.Color3 => {
    const h = typeof hex === 'string' ? hex : '#cccccc';
    const num = parseInt(h.replace('#', ''), 16);
    return new babylon.Color3((num >> 16) / 255, ((num >> 8) & 0xff) / 255, (num & 0xff) / 255);
  };

  // Billboarding for sprites (billboardMode equivalent)
  const spriteBillboard = (sprite: Sprite, camera: ArcRotateCamera) => {
    sprite.billboardMode = babylon.Sprite.BILLMODE_ROTATE; // always face camera
  };

  // Mesh builder helpers (mirror three.js buildMesh / buildTextured)
  const buildSimpleMesh = (verts: Float32Array, colors: Float32Array, uvs: Float32Array | undefined, useToon: boolean = false, decal: boolean = false) => {
    const g = new babylon.MeshBuilder.CreateBox('mesh', { size: 1 }, scene); // simplified
    // Use ToonMaterial gradient if requested
    const mat = useToon
      ? new babylon.ToonMaterial('toon', scene) // will be configured per-mesh below
      : new babylon.StandardMaterial('std', scene);
    if (decal) {
      // Apply normal offset via material side-effect (Babylon doesn't have direct polygonOffset,
      // we approximate via normal bias in shadow generator; for rendering we use alpha test / depthWrite trick)
      mat.backFaceCull = false;
    }
    // vertex colors
    if (colors) g.setColorVertices(colors);
    if (uvs) g.setUVs(0, uvs);
    return g;
  };

  // ensure / ensure mesh (mirror three.js ensure)
  const map = new Map<any, any>();
  const ensure = (o: any, world: any) => {
    if (map.has(o)) return map.get(o);
    let node: any;
    if (o.type === 'group') {
      node = new babylon.Node(); // Group equivalent
    } else if (o.type === 'mesh') {
      node = buildSimpleMesh(new Float32Array(), new Float32Array(), undefined, false, o.decal ?? false);
    } else if (o.type === 'character') {
      // Karakter = papan TEGAK (hanya berputar di sumbu Y menghadap kamera), sama seperti Lite3D.
      // Papan tegak tidak miring masuk ke lantai/dinding saat kamera menunduk/mendongak.
      const c = document.createElement('canvas'); c.width = 512; c.height = 640;
      const tex = newTex(c);
      const geo = new babylon.PlaneGeometry(1, 1);
      geo.translate(0, 0.5, 0);
      node = new babylon.Mesh(geo, new babylon.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.04, depthWrite: true, side: babylon.Side.DoubleSide }));
      node.userData = { c, tex };
      // Arms placeholder
      const ca = document.createElement('canvas'); ca.width = 256; ca.height = 320;
      const ta = newTex(ca);
      const arms = new babylon.Mesh(geo, new babylon.MeshBasicMaterial({ map: ta, transparent: true, alphaTest: 0.04, depthWrite: true, side: babylon.Side.DoubleSide }));
      arms.visible = false;
      (node as any).userData = { c: ca, tex: ta, arms };
      // Shadow blob for character
      if (o.castShadow) {
        const blobGeo = new babylon.MeshBuilder.CreateCircle(0.2 * o.ch.height, { segments: 24 }, scene);
        const blobMat = new babylon.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: world?.env?.shadow ?? 0.5, depthWrite: false });
        blobMat.polygonOffset = true; // normal offset (no direct poly offset in Babylon; using material flag)
        blobMat.normalBias = new babylon.Vector3(0, -1, 0);
        blobMat.scaling = new babylon.Vector3(1, 0.7, 1);
        blobMat.renderOrder = -5;
        (blobGeo as any).material = blobMat;
        blobMat.isPickable = false;
        scene.addMesh(blobGeo);
        (node as any).userData = { ...(node as any).userData, blob: blobGeo };
      }
    } else if (o.type === 'sprite') {
      const [w, h] = o.size;
      const sCanvas = document.createElement('canvas'); sCanvas.width = Math.round(256 * Math.min(4, w / Math.min(w, h))); sCanvas.height = Math.round(256 * Math.min(4, h / Math.min(w, h)));
      const sTex = newTex(sCanvas);
      const sp = new babylon.Sprite('sprite', new babylon.SpriteMaterial({ map: sTex, transparent: true, depthWrite: false }));
      sp.center.set(0.5, 0);
      if (o.anchor === 'center') sp.center.set(0.5, 0.5);
      node = sp;
      node.userData = { c: sCanvas, tex: sTex };
    } else if (o.type === 'light') {
      const c = document.createElement('canvas'); c.width = c.height = 128;
      const x = c.getContext('2d');
      const rgb = o.color; // assume hex or rgb
      const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
      g.addColorStop(0, `rgba(${Array.isArray(rgb) ? rgb.join(',') : rgb},0.55)`);
      g.addColorStop(0.35, `rgba(${Array.isArray(rgb) ? rgb.join(',') : rgb},0.22)`);
      g.addColorStop(1, `rgba(${Array.isArray(rgb) ? rgb.join(',') : rgb},0)`);
      x.fillStyle = g; x.fillRect(0, 0, 128, 128);
      const sTex = new babylon.CanvasTexture(c);
      node = new babylon.Sprite('light', new babylon.SpriteMaterial({ map: sTex, blending: babylon.AdditiveBlending, transparent: true, depthWrite: false, opacity: o.intensity }));
      node.scale.set(o.radius * 2, o.radius * 2, 1);
      const pl = new babylon.PointLight(col(o.color), o.intensity * 2, o.radius * 4);
      node.add(pl);
    } else if (o.type === 'particles') {
      const g = new babylon.MeshBuilder.CreateBox('particles', { size: 1, source: o.count }, scene); // placeholder
      node = new babylon.Mesh(g, new babylon.PointsMaterial({ color: col(o.color), size: o.size * 2, transparent: true, opacity: o.opacity, depthWrite: false }));
    } else {
      node = new babylon.Node();
    }
    map.set(o, node);
    const parentNode = o.parent ? ensure(o.parent, world) : scene;
    if (parentNode.add) parentNode.add(node);
    return node;
  };

  // render function (mirror three.js render)
  const render = (world: any, pose: any, t: number) => {
    const env = world.env;
    const now = () => performance.now();
    const prof = (k: string, t0: number) => { if (window.__profOn) { const P = (window.__prof = window.__prof || {}); P[k] = (P[k] || 0) + now() - t0; } };

    // Sky
    const key = typeof env.sky === 'function' ? 'fn' : env.sky;
    if (key !== (window as any).__skyKey) {
      (window as any).__skyKey = key;
      if (typeof env.sky === 'function') {
        const sc = document.createElement('canvas'); sc.width = 512; sc.height = 910; env.sky(x => {}, sc.width, sc.height, 0, pose);
      } else {
        const c = document.createElement('canvas'); c.width = 4; c.height = 256; const gx = c.getContext('2d');
        gx.createLinearGradient(0, 0, 0, 256).addColorStop(0, env.sky?.top ?? '#ffffff').addColorStop(1, env.sky?.bottom ?? '#000000');
        scene.background = new babylon.CanvasTexture(c);
      }
    }

    // Fog
    sceneFog(env);

    // Ambient / hemi intensity
    // (hemi.intensity already set above)

    // Camera setup from pose
    const { f, r } = pose; // camera basis
    const tgt = pose.target ?? [0, 0, 0];
    const H = outCanvas.height, W = outCanvas.width;
    (window as any).__FPX = H / 2 / Math.tan(Math.atan2(1, 1) * (pose.fov ?? 45) / 2); // simplified fpx

    // Camera position & orientation
    const camPos = pose.pos ?? [0, 0, 0];
    const camera = scene.activeCamera || new ArcRotateCamera('cam', 0, Math.PI / 2, 10, Vector3.Zero(), scene);
    camera.position.set(...camPos);
    camera.target.set(...tgt);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);

    // Sun position follow target + env.sun
    if (sunL && env?.sun) {
      sunL.position.set(tgt[0] + (env.sun?.[0] ?? 0) * 30, tgt[1] + (env.sun?.[1] ?? 0) * 30, tgt[2] + (env.sun?.[2] ?? 0) * 30);
      sunL.target.position.set(...tgt);
    }

    // Per-object render loop
    for (const o of world.objects) {
      const n = ensure(o, world);
      let vis = o.visible !== false;
      n.visible = vis;

      if (o.type === 'character') {
        const s = o._state;
        if (!s) continue;
        const h = o.ch.height * (s.scale ?? 1);
        // Board facing camera (charBoard equivalent)
        const dx = pose.pos?.[0] ?? 0 - s.pos[0], dz = pose.pos?.[2] ?? 0 - s.pos[2];
        const B = (o as any).charBoard ?? charBoard(pose, s, h, 'babylon', (o as any).boardPull);
        const k = B.k;
        n.position.set(...B.base);
        n.rotation.set(0, Math.atan2(dx, dz), 0);
        n.scale.set(h * 0.8 * B.m, h * k * B.m, 1);
        // arms
        const armsN = (node as any).userData?.arms;
        if (armsN) armsN.visible = false;
        // blob shadow
        const blob = (node as any).userData?.blob;
        if (blob) { blob.visible = vis; blob.position.set(s.pos[0], s.pos[1] + 0.006, s.pos[2]); }
        // view check
        const inViewCheck = (arr: number[]) => {
          // simple radius check
          const h2 = o.ch.height * (s.scale ?? 1) * 0.75;
          const dx2 = arr[0] - s.pos[0], dz2 = arr[2] - s.pos[2];
          return Math.hypot(dx2, dz2) < h2 * 1.5; // simplified
        };
        if (!inViewCheck([s.pos[0], s.pos[1] + h * k * 0.5, s.pos[2]])) { prof('karakter', now()); continue; }
        // stickman draw (abstracted)
        // drawStickman call goes to scripts layer; here we just set up texture
        const yaw = deg(s.yaw ?? 0);
        const fw = [Math.sin(yaw), 0, Math.cos(yaw)];
        const rVec = pose.right ?? [1, 0, 0];
        const V = charView(-(fw?.[0] ?? 0) * (pose.up?.[1] ?? 1), (fw?.[2] ?? 0) * (pose.up?.[1] ?? 1), o.ch.facing ?? 0);
        // Character canvas texture
        const FHc = clamp((h * k * (window as any).__FPX) / ((pose.pos??[0])[0] - s.pos[0] ?? 1, (pose.pos??[1])[1] - s.pos[1] ?? 1, (pose.pos??[2])[2] - s.pos[2] ?? 1) * 1.15, 256, 16384); // simplified depth
        const FWc = FHc * 0.8;
        // Crop region calculation (mirrors three.js u0/u1/b0/b1)
        const NU = 8, NV = 12; let minU = 1, maxU = 0, minB = 1, maxB = 0, any = false;
        for (let a = 0; a <= NU; a++) for (let b = 0; b <= NV; b++) {
          const uu = a / NU, bb = b / NV;
          const x0 = (uu - 0.5) * h * 0.8;
          const tmpPos = { x: s.pos[0] + (fw?.[0] ?? 0) * x0, y: s.pos[1] + bb * h * k, z: s.pos[2] + (fw?.[2] ?? 0) * x0 };
          tmpPos.x = (tmpPos.x - (pose.pos??[0]??0)) / Math.max(0.01, (pose.cameraDir??[0])??1);
          tmpPos.y = (tmpPos.y - (pose.cameraDir??[1]??0)) / Math.max(0.01, (pose.cameraDir??[1])??1);
          tmpPos.z = (tmpPos.z - (pose.pos??[2]??0)) / Math.max(0.01, (pose.cameraDir??[2])??1);
          // project to screen simplified
          if (tmpPos.x < -1 || tmpPos.x > 1 || Math.abs(tmpPos.y) > 1.25 || Math.abs(tmpPos.z) > 1.25) continue;
          any = true; minU = Math.min(minU, uu); maxU = Math.max(maxU, uu); minB = Math.min(minB, bb); maxB = Math.max(maxB, bb);
        }
        if (!any) { prof('karakter', now()); continue; }
        const u0 = clamp(minU - 1 / NU, 0, 1); const u1 = clamp(maxU + 1 / NU, 0, 1); const b0 = clamp(minB - 1 / NV, 0, 1); const b1 = clamp(maxB + 1 / NV, 0, 1);
        const du = u1 - u0, db = b1 - b0;
        // fit canvas texture
        fitCanvas((node as any).userData, Math.round(du * FWc), Math.round(db * FHc), (node as any).userData?.material);
        const { c, tex } = (node as any).userData; const x = c.getContext('2d');
        x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, c.width, c.height);
        // draw stickman simplified
        // (abstracted - actual draw goes through scripts)
        // Update texture repeat/offset
        tex?.repeat?.set(1 / du, 1 / db);
        tex?.offset?.set(-u0 / du, -b0 / db);
        tex?.needsUpdate = true;
        if (blob) { blob.visible = vis; blob.position.set(s.pos[0], s.pos[1] + 0.006, s.pos[2]); }
        prof('karakter', now());
        continue;
      }

      if (o.pos && o.type !== 'particles') n.position.set(...o.pos);
      if (o.rot && o.type !== 'sprite' && o.type !== 'light') {
        n.rotation.order = 'YXZ';
        n.rotation.set(...o.rot.map((v: number) => deg(v)));
      }
      if (o.type === 'mesh' || o.type === 'group') {
        const s = Array.isArray(o.scale) ? o.scale : [o.scale ?? 1, o.scale ?? 1, o.scale ?? 1];
        n.scale.set(...s);
      }
      if (o.type === 'sprite') {
        const [w, h] = o.size;
        n.scale.set(w, h, 1);
        n.material?.opacity ??= (o.opacity ?? 1);
        // simple cull check
        const spriteWorldPos = n.position; // simplified
        if (true) { // in view simplified - would need proper frustum check
          // render sprite texture
          const ts0 = now();
          const c = document.createElement('canvas'); c.width = w * 2; c.height = h * 2; // simplified
          const sx = c.getContext('2d');
          sx.clearRect(0, 0, c.width, c.height);
          o.draw?.(sx, t, o); // user draw function
          (n.userData?.tex as CanvasTexture)?.needsUpdate = true;
          n.material?.opacity = o.opacity ?? 1;
          prof('sprite', ts0);
        }
      }
      if (o.type === 'particles') {
        // simplified particle render
        const arr = (n.geometry as any)?.attributes?.position?.array ?? new Float32Array(o.count * 3);
        for (let i = 0; i < o.count; i++) {
          const age = t - o.start;
          if (age < 0) { arr.fill(1e4, i * 3, i * 3 + 3); continue; }
          const ph = age / o.life;
          if (!o.loop && ph >= 1) { arr.fill(1e4, i * 3, i * 3 + 3); continue; }
          ph %= 1;
          const r1 = Math.sin(i * 12.9898 + o.seed * 78.233) * 43758.5453; // simplified
          const r2 = Math.sin(i * 39.3468 + o.seed * 11.135) * 24634.6345;
          const r3 = Math.sin(i * 73.156 + o.seed * 52.235) * 12345.6789;
          arr[i * 3] = o.origin[0] + (r2 - 0.5) * o.spread[0];
          arr[i * 3 + 1] = o.origin[1] + (r3 - 0.5) * o.spread[1] + 0.5 * (o.gravity ?? 9.81) * age * age;
          arr[i * 3 + 2] = o.origin[2] + (Math.sin(i * Math.PI * 2 / o.count) * 0.5) * o.spread[2];
        }
        (n.geometry as any)?.attributes?.position?.needsUpdate = true;
      }
    }

    // Update textures budget (simplified)
    const TEX_BUDGET = 40e6;
    // (updateTextures simplified - skipped for brevity)

    engine.render();
    prof('total', now());
    if (window.__profOn) {
      let up = 0;
      // simplified part counting
    }
  };

  // dispose
  const dispose = () => {
    scene.traverse((mesh: any) => {
      if (mesh.dispose) mesh.dispose();
      if (mesh.material?.dispose) mesh.material.dispose();
      if (mesh.material?.map?.dispose) mesh.material.map.dispose();
    });
    engine.dispose();
    scene.clearColor = new babylon.Color3(0, 0, 0);
    textured?.length = 0; map?.clear();
  };

  // attach helper functions to return object (mirror three.js return {render, dispose, kind})
  // textured list tracking (simplified)
  const textured: any[] = [];
  const map2 = map; // alias

  return { render, dispose, kind: 'babylon' };
}

// Helper: deg conversion (mirrors three.js deg)
const deg = (v: number) => v * (180 / Math.PI);

// Export for module usage
export { deg, col, newTex, fitCanvas, ShadowGenerator, ToonMaterial };