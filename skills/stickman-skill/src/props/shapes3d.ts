// 3D prefab props assembled from World primitives.
// These are EXAMPLES and starting points - a scene can freely build new
// objects from W.box/cylinder/sphere/extrude/mesh/sprite.
// Every prefab returns a group so it can be moved / rotated / animated as one.

import { shade } from '../lib/num.js';

/** Group helper shared by the prefabs. */
const makeGroup = (W, p) => W.group({
  pos: p.pos || [0, 0, 0],
  rot: [0, p.rotY || 0, 0],
  scale: p.scale ?? 1,
  id: p.id,
  layer: p.layer,
  parent: p.parent,
});

// ---------------------------------------------------------------------------
// Room & wall dressing
// ---------------------------------------------------------------------------

/**
 * Interior room: floor + 3 walls (+ optional front wall) + baseboard.
 * Returns { group, floor, back, left, right, ceiling, w, d, h }.
 */
export function room(W, p: any = {}) {
  const w = p.w ?? 8, d = p.d ?? 7, h = p.h ?? 3;
  const floorCol = p.floor || '#e9dcc0';
  const wallCol = p.wall || '#f3ead6';
  const stripes = p.stripes ?? true;

  const wallTex = (ctx, t, o, Wd, Hd) => {
    ctx.fillStyle = o.params.color;
    ctx.fillRect(0, 0, Wd, Hd);
    if (stripes) {
      ctx.fillStyle = shade(o.params.color, 0.94);
      const n = 26;
      for (let i = 0; i < n; i += 2) ctx.fillRect((i / n) * Wd, 0, (Wd / n) * 0.35, Hd);
    }
    ctx.fillStyle = shade(o.params.color, 0.82);
    ctx.fillRect(0, Hd * 0.93, Wd, Hd * 0.07); // baseboard
  };

  const floorTex = p.floorTexture || ((ctx, t, o, Wd, Hd) => {
    ctx.fillStyle = floorCol;
    ctx.fillRect(0, 0, Wd, Hd);
    if (p.floorStyle === 'wood') {
      ctx.strokeStyle = shade(floorCol, 0.85);
      ctx.lineWidth = 2;
      for (let i = 0; i < 14; i++) {
        ctx.beginPath();
        ctx.moveTo(0, (i / 14) * Hd);
        ctx.lineTo(Wd, (i / 14) * Hd);
        ctx.stroke();
      }
    } else {
      for (let i = 0; i < 900; i++) {
        const x = (Math.sin(i * 91.3) * 0.5 + 0.5) * Wd;
        const y = (Math.sin(i * 47.7) * 0.5 + 0.5) * Hd;
        ctx.fillStyle = `rgba(160,120,60,${0.04 + (i % 5) * 0.012})`;
        ctx.fillRect(x, y, 3, 3);
      }
    }
    if (p.rug) {
      ctx.strokeStyle = p.rug;
      ctx.lineWidth = Wd * 0.012;
      ctx.strokeRect(Wd * 0.18, Hd * 0.2, Wd * 0.64, Hd * 0.6);
    }
  });

  const group = makeGroup(W, p);

  const floor = p.checker
    ? W.plane({ size: [w, d], parent: group, checker: p.checker, checkerN: p.checkerN || 10 })
    : W.plane({ size: [w, d], parent: group, color: floorCol, seg: 4, texture: floorTex, texRes: 512 });

  const wall = (from, to, side) => W.wall({
    from, to, h, parent: group,
    color: wallCol, seg: 2, texture: wallTex, texRes: 512, outline: true,
    id: p.id ? `${p.id}_${side}` : undefined,
  });

  const back = wall([-w / 2, -d / 2], [w / 2, -d / 2], 'back');
  const left = wall([-w / 2, d / 2], [-w / 2, -d / 2], 'left');
  const right = wall([w / 2, -d / 2], [w / 2, d / 2], 'right');

  const ceiling = p.ceiling
    ? W.plane({ size: [w, d], parent: group, pos: [0, h, 0], color: shade(wallCol, 1.04) })
    : null;

  return { group, floor, back, left, right, ceiling, w, d, h };
}

/**
 * Window / door / poster as a decal on a wall.
 * x = position along the wall (0 = center), y = base height.
 */
export function wallDecal(W, wall, p: any = {}) {
  return W.sprite({
    mode: 'fixed', parent: wall, decal: true,
    pos: [p.x ?? 0, p.y ?? 1, 0.015],
    size: p.size || [1, 1],
    draw: p.draw,
    texRes: p.texRes || 384,
    texStatic: p.static ?? true,
    decalOrder: p.order || 0,
  });
}

/** Window decal with sky gradient, frame, optional moon / scene / curtains. */
export function windowOn(W, wall, p: any = {}) {
  const [w, h] = p.size || [1.4, 1.3];
  const sky = p.sky || ['#7ec4ff', '#d6efff'];
  const frame = p.frame || '#ffffff';
  return wallDecal(W, wall, {
    ...p, size: [w, h], static: !p.animated,
    draw: (ctx, t) => {
      const g = ctx.createLinearGradient(0, -h, 0, 0);
      g.addColorStop(0, sky[0]);
      g.addColorStop(1, sky[1]);
      ctx.fillStyle = g;
      ctx.fillRect(-w / 2, -h, w, h);

      if (p.moon) {
        ctx.fillStyle = '#fff7d6';
        ctx.beginPath(); ctx.arc(-w * 0.2, -h * 0.65, h * 0.12, 0, Math.PI * 2); ctx.fill();
      }
      if (p.scene) p.scene(ctx, w, h, t);

      ctx.strokeStyle = frame;
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-w / 2, -h, w, h);

      ctx.lineWidth = 0.04;
      ctx.beginPath();
      ctx.moveTo(0, -h); ctx.lineTo(0, 0);
      ctx.moveTo(-w / 2, -h / 2); ctx.lineTo(w / 2, -h / 2);
      ctx.stroke();

      ctx.strokeStyle = '#1b1b22';
      ctx.lineWidth = 0.02;
      ctx.strokeRect(-w / 2 - 0.035, -h - 0.035, w + 0.07, h + 0.07);

      if (p.curtain) {
        ctx.fillStyle = p.curtain;
        ctx.fillRect(-w / 2 - 0.2, -h - 0.1, 0.28, h + 0.2);
        ctx.fillRect(w / 2 - 0.08, -h - 0.1, 0.28, h + 0.2);
      }
    },
  });
}

/** Door decal with panels and a knob. */
export function doorOn(W, wall, p: any = {}) {
  const [w, h] = p.size || [0.95, 2.1];
  const col = p.color || '#3b6fb6';
  return wallDecal(W, wall, {
    ...p, y: 0, size: [w + 0.2, h + 0.1],
    draw: (ctx) => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-w / 2 - 0.1, -h - 0.1, w + 0.2, h + 0.1);
      ctx.fillStyle = col;
      ctx.fillRect(-w / 2, -h, w, h);

      ctx.strokeStyle = shade(col, 0.7);
      ctx.lineWidth = 0.03;
      ctx.strokeRect(-w / 2 + 0.12, -h + 0.15, w - 0.24, h * 0.38);
      ctx.strokeRect(-w / 2 + 0.12, -h * 0.5, w - 0.24, h * 0.38);

      ctx.fillStyle = '#e8c547';
      ctx.beginPath(); ctx.arc(w / 2 - 0.13, -h * 0.48, 0.045, 0, Math.PI * 2); ctx.fill();

      ctx.strokeStyle = '#1b1b22';
      ctx.lineWidth = 0.02;
      ctx.strokeRect(-w / 2, -h, w, h);
    },
  });
}

/** Framed picture decal. */
export function frameOn(W, wall, p: any = {}) {
  const [w, h] = p.size || [0.5, 0.6];
  return wallDecal(W, wall, {
    ...p, size: [w, h],
    draw: (ctx) => {
      ctx.fillStyle = p.frame || '#2b2b33';
      ctx.fillRect(-w / 2, -h, w, h);
      ctx.fillStyle = p.bg || '#bfe3ff';
      ctx.fillRect(-w / 2 + 0.05, -h + 0.05, w - 0.1, h - 0.1);
      if (p.art) p.art(ctx, w - 0.1, h - 0.1);
      else {
        ctx.fillStyle = p.accent || '#f29b38';
        ctx.beginPath(); ctx.arc(0, -h / 2, Math.min(w, h) * 0.2, 0, Math.PI * 2); ctx.fill();
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Furniture
// ---------------------------------------------------------------------------

export function couch(W, p: any = {}) {
  const c = p.color || '#c8323a';
  const g = makeGroup(W, p);
  const w = p.w ?? 2.2;

  W.box({ parent: g, size: [w, 0.42, 0.9], pos: [0, 0.08, 0], color: c });
  W.box({ parent: g, size: [w, 0.55, 0.22], pos: [0, 0.45, -0.34], color: shade(c, 0.92) });
  W.box({ parent: g, size: [0.24, 0.32, 0.9], pos: [-w / 2 + 0.12, 0.5, 0], color: c });
  W.box({ parent: g, size: [0.24, 0.32, 0.9], pos: [w / 2 - 0.12, 0.5, 0], color: c });
  for (let i = 0; i < 2; i++) {
    W.box({ parent: g, size: [w / 2 - 0.28, 0.1, 0.62], pos: [(i ? 1 : -1) * (w / 4 - 0.07), 0.5, 0.08], color: shade(c, 1.08) });
  }
  for (const x of [-w / 2 + 0.15, w / 2 - 0.15]) {
    for (const z of [-0.33, 0.33]) {
      W.cylinder({ parent: g, r: 0.05, rTop: 0.035, h: 0.08, pos: [x, 0, z], color: '#3a2a20', sides: 8, castShadow: false });
    }
  }
  return g;
}

export function table(W, p: any = {}) {
  const c = p.color || '#a8703f';
  const g = makeGroup(W, p);
  const [w, h, d] = p.size || [1.2, 0.75, 0.7];

  W.box({ parent: g, size: [w, 0.06, d], pos: [0, h - 0.06, 0], color: c });
  for (const x of [-w / 2 + 0.07, w / 2 - 0.07]) {
    for (const z of [-d / 2 + 0.07, d / 2 - 0.07]) {
      W.box({ parent: g, size: [0.06, h - 0.06, 0.06], pos: [x, 0, z], color: shade(c, 0.8) });
    }
  }
  return g;
}

export function chair(W, p: any = {}) {
  const c = p.color || '#7a4b2a';
  const g = makeGroup(W, p);
  W.box({ parent: g, size: [0.45, 0.05, 0.45], pos: [0, 0.45, 0], color: c }); // seat
  W.box({ parent: g, size: [0.45, 0.5, 0.05], pos: [0, 0.5, -0.2], color: c }); // back
  for (const x of [-0.19, 0.19]) {
    for (const z of [-0.19, 0.19]) {
      W.box({ parent: g, size: [0.04, 0.45, 0.04], pos: [x, 0, z], color: shade(c, 0.8) });
    }
  }
  return g;
}

export function lamp(W, p: any = {}) {
  const g = makeGroup(W, p);
  const c = p.color || '#8fd0c8';
  const h = p.h ?? 1.6;

  W.cylinder({ parent: g, r: 0.18, h: 0.04, pos: [0, 0, 0], color: '#333' }); // base
  W.cylinder({ parent: g, r: 0.025, h, pos: [0, 0, 0], color: '#333', sides: 6 }); // pole
  W.cylinder({ parent: g, r: 0.28, rTop: 0.16, h: 0.3, pos: [0, h - 0.05, 0], color: c, emissive: !!p.on }); // shade
  if (p.on) W.light({ parent: g, pos: [0, h, 0], color: p.lightColor || '#ffe2a0', radius: 1.6, intensity: 0.7 });
  return g;
}

export function fridge(W, p: any = {}) {
  const g = makeGroup(W, p);
  const c = p.color || '#cfe9ef';

  W.box({ parent: g, size: [0.8, 1.85, 0.7], pos: [0, 0, 0], color: c });
  W.box({ parent: g, size: [0.04, 0.5, 0.04], pos: [0.3, 1.15, 0.37], color: '#888' });
  W.box({ parent: g, size: [0.04, 0.35, 0.04], pos: [0.3, 0.55, 0.37], color: '#888' });
  W.box({ parent: g, size: [0.78, 0.02, 0.02], pos: [0, 0.95, 0.36], color: '#9ab', outline: false });
  return g;
}

export function bed(W, p: any = {}) {
  const g = makeGroup(W, p);
  const c = p.color || '#5b7fd6';
  const w = p.w ?? 1.6;
  const l = p.l ?? 2.1;

  W.box({ parent: g, size: [w, 0.35, l], pos: [0, 0, 0], color: '#8a5a35' }); // frame
  W.box({ parent: g, size: [w - 0.06, 0.18, l - 0.1], pos: [0, 0.35, 0.03], color: '#ffffff' }); // mattress
  W.box({ parent: g, size: [w - 0.02, 0.2, l * 0.62], pos: [0, 0.4, l * 0.18], color: c }); // blanket
  W.box({ parent: g, size: [w, 0.9, 0.1], pos: [0, 0, -l / 2], color: '#8a5a35' }); // headboard
  W.box({ parent: g, size: [w * 0.38, 0.12, 0.35], pos: [-w * 0.22, 0.53, -l / 2 + 0.3], color: '#f4f4f4' }); // pillows
  W.box({ parent: g, size: [w * 0.38, 0.12, 0.35], pos: [w * 0.22, 0.53, -l / 2 + 0.3], color: '#f4f4f4' });
  return g;
}

export function crate(W, p: any = {}) {
  const g = makeGroup(W, p);
  const s = p.s ?? 0.6;
  W.box({ parent: g, size: [s, s, s], color: p.color || '#c99a5b' });
  return g;
}

// ---------------------------------------------------------------------------
// Nature
// ---------------------------------------------------------------------------

export function tree(W, p: any = {}) {
  const g = makeGroup(W, p);
  const h = p.h ?? 3;
  const c = p.color || '#4fae4a';

  W.cylinder({ parent: g, r: 0.15, rTop: 0.09, h: h * 0.55, color: '#6e4426', sides: 10, mat: 'wood' });

  // Canopy = several leaf clumps (Blender gives them foliage texture) so the
  // silhouette is never a perfect ball.
  const blobs = [
    [0, 0.62, 0, 0.3], [0.16, 0.8, 0.06, 0.22], [-0.15, 0.74, -0.05, 0.22],
    [0.02, 0.9, -0.1, 0.18], [-0.05, 0.56, 0.14, 0.2],
  ];
  const tints = [1, 1.12, 0.9, 1.05, 0.95];
  blobs.forEach(([x, y, z, r], i) => {
    W.sphere({ parent: g, r: h * r, pos: [h * x, h * y, h * z], color: shade(c, tints[i]), wSeg: 12, hSeg: 8, mat: 'foliage' });
  });
  return g;
}

export function bush(W, p: any = {}) {
  const g = makeGroup(W, p);
  const c = p.color || '#4f9e46';
  W.sphere({ parent: g, r: 0.45, pos: [0, 0.3, 0], color: c, wSeg: 10, hSeg: 6 });
  W.sphere({ parent: g, r: 0.35, pos: [0.4, 0.25, 0.05], color: shade(c, 1.1), wSeg: 10, hSeg: 6 });
  return g;
}

/** Simple exterior house (walls + gable roof + door + windows). */
export function house(W, p: any = {}) {
  const g = makeGroup(W, p);
  const w = p.w ?? 5, d = p.d ?? 4, h = p.h ?? 3;
  const c = p.color || '#8ccfd0';
  const roof = p.roof || '#c8504a';

  const body = W.box({ parent: g, size: [w, h, d], color: c });

  const roofMesh = W.mesh({
    parent: g, color: roof, doubleSided: true,
    mesh: {
      verts: [
        [-w / 2 - 0.3, h, -d / 2 - 0.3], [w / 2 + 0.3, h, -d / 2 - 0.3],
        [w / 2 + 0.3, h, d / 2 + 0.3], [-w / 2 - 0.3, h, d / 2 + 0.3],
        [-w / 2 - 0.3, h + 1.4, 0], [w / 2 + 0.3, h + 1.4, 0],
      ],
      faces: [
        { idx: [3, 2, 5, 4] }, { idx: [1, 0, 4, 5] },
        { idx: [0, 3, 4], color: c }, { idx: [2, 1, 5], color: c },
      ],
    },
  });

  // Door & windows as thin boxes on the front face.
  W.box({ parent: g, size: [0.95, 2.05, 0.06], pos: [p.doorX ?? 0, 0, d / 2 + 0.03], color: p.door || '#d8433b' });
  for (const x of [-w * 0.3, w * 0.3]) {
    W.box({ parent: g, size: [1, 1, 0.05], pos: [x, 1.1, d / 2 + 0.03], color: '#bfe6ff' });
  }
  return { group: g, body, roof: roofMesh };
}

/** Outdoor ground + low-poly background hills. */
export function ground(W, p: any = {}) {
  const s = p.size ?? 80;
  const g = W.plane({ size: [s, s], color: p.color || '#7cc45a', seg: p.seg || 6, outline: false });

  if (p.hills !== false) {
    const hc = p.hillColor || '#5fae55';
    const count = p.hillCount || 7;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + 0.3;
      const R = s * 0.42;
      W.sphere({
        r: 6 + (i % 3) * 3,
        pos: [Math.cos(a) * R, -3, Math.sin(a) * R],
        scale: [1.6, 0.7, 1.2],
        color: i % 2 ? hc : shade(hc, 1.12),
        outline: false, castShadow: false, wSeg: 10, hSeg: 6, layer: 0,
      });
    }
  }
  return g;
}

/** Billboard cloud (Blender turns kind 'cloud' into a volumetric 3D cloud). */
export function cloud(W, p: any = {}) {
  const s = p.s ?? 3;
  return W.sprite({
    kind: 'cloud',
    seed: p.seed ?? Math.round(((p.pos?.[0] ?? 0) * 7.3 + (p.pos?.[2] ?? 0) * 3.1) * 10),
    color: p.color || '#ffffff',
    pos: p.pos || [0, 12, -30],
    size: [s * 2, s],
    anchor: 'center',
    layer: 0,
    fog: false,
    draw: (ctx) => {
      ctx.fillStyle = p.color || '#ffffff';
      const puffs = [[-0.6, 0, 0.45], [0, -0.2, 0.6], [0.6, 0, 0.42], [0.2, 0.15, 0.4], [-0.25, 0.15, 0.4]];
      for (const [x, y, r] of puffs) {
        ctx.beginPath(); ctx.arc(x * s, y * s, r * s, 0, Math.PI * 2); ctx.fill();
      }
    },
  });
}

/** World-space label / sign board. */
export function sign(W, p: any = {}) {
  const [w, h] = p.size || [1.2, 0.5];
  return W.sprite({
    mode: p.billboard ? undefined : 'fixed',
    pos: p.pos,
    rot: [0, p.rotY || 0, 0],
    size: [w, h],
    parent: p.parent,
    anchor: 'bottom',
    draw: (ctx) => {
      ctx.fillStyle = p.bg || '#ffffff';
      ctx.fillRect(-w / 2, -h, w, h);
      ctx.strokeStyle = '#1b1b22';
      ctx.lineWidth = 0.03;
      ctx.strokeRect(-w / 2, -h, w, h);
      ctx.fillStyle = p.color || '#d22';
      ctx.font = `bold ${h * 0.5}px Poppins, Arial`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(p.text || 'SALE', 0, -h / 2);
    },
  });
}

// ---------------------------------------------------------------------------
// Vehicles & street furniture
// ---------------------------------------------------------------------------
// The `mat` hint (car paint, chrome, glass, rubber, metal) is consumed by the
// Blender backend for semi-realistic PBR materials; Babylon.js and Lite3D
// ignore it and keep the plain color, so every prefab is safe everywhere.

/** Prism from a side profile [[x,y],...] (CCW seen from +Z), extruded w along Z. */
function profilePrism(points, w) {
  const n = points.length;
  const verts = [], faces = [];
  for (const [x, y] of points) verts.push([x, y, w / 2], [x, y, -w / 2]);
  for (let i = 0; i < n; i++) {
    const a = i * 2, b = ((i + 1) % n) * 2;
    faces.push({ idx: [a, a + 1, b + 1, b] });
  }
  faces.push({ idx: points.map((_, i) => i * 2) });
  faces.push({ idx: points.map((_, i) => i * 2 + 1).reverse() });
  return { verts, faces };
}

/** Cylinder between points a and b (wires, pipes, rails, slanted posts). */
export function tube(W, a, b, p: any = {}) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const L = Math.hypot(...d) || 1e-6;
  const pitch = (Math.acos(Math.max(-1, Math.min(1, d[1] / L))) * 180) / Math.PI;
  const yaw = (Math.atan2(d[0], d[2]) * 180) / Math.PI;
  return W.cylinder({
    pos: a, rot: [pitch, yaw, 0],
    r: p.r ?? 0.02, h: L, sides: p.sides || 8,
    color: p.color || '#2a2a2a', mat: p.mat, parent: p.parent,
    castShadow: p.castShadow ?? true, glow: p.glow, emissive: p.emissive,
  });
}

/** Sedan (long along X, front = +X). Options: color, rotY, scale. Returns { group, body }. */
export function car(W, p: any = {}) {
  const g = makeGroup(W, p);
  const col = p.color || '#c0272d';

  const body = W.mesh({
    parent: g,
    mesh: profilePrism([
      [-2.1, 0.3], [2.1, 0.3], [2.18, 0.56], [2.06, 0.8],
      [0.95, 0.9], [-1.6, 0.92], [-2.12, 0.84], [-2.18, 0.56],
    ], 1.78),
    color: col, mat: 'carpaint',
  });

  W.mesh({ parent: g, mesh: profilePrism([[-1.5, 0.9], [0.9, 0.9], [0.22, 1.38], [-1.08, 1.4]], 1.56), color: '#1b2229', mat: 'tinted' });
  W.box({ parent: g, pos: [-0.43, 1.385, 0], size: [1.32, 0.04, 1.5], color: col, mat: 'carpaint' }); // roof

  for (const z of [-0.79, 0.79]) {
    W.box({ parent: g, pos: [-0.3, 0.88, z], size: [2.3, 0.05, 0.04], color: '#c9ced6', mat: 'chrome' }); // window trim
  }
  W.box({ parent: g, pos: [2.2, 0.3, 0], size: [0.1, 0.16, 1.7], color: '#c9ced6', mat: 'chrome' }); // bumpers
  W.box({ parent: g, pos: [-2.2, 0.3, 0], size: [0.1, 0.16, 1.7], color: '#c9ced6', mat: 'chrome' });
  W.box({ parent: g, pos: [2.17, 0.5, 0], size: [0.04, 0.16, 0.7], color: '#15171a', mat: 'plastic' }); // grille

  for (const z of [-0.62, 0.62]) {
    W.box({ parent: g, pos: [2.15, 0.6, z], size: [0.06, 0.12, 0.3], color: '#fff6dc', emissive: true, glow: p.lights === false ? 1 : 6 }); // headlights
    W.box({ parent: g, pos: [-2.16, 0.62, z], size: [0.05, 0.1, 0.3], color: '#d4141c', emissive: true, glow: 3 }); // tail lights
    W.box({ parent: g, pos: [0.75, 0.95, z * 1.5], size: [0.12, 0.09, 0.08], color: col, mat: 'carpaint' }); // mirrors
  }

  for (const x of [-1.35, 1.35]) {
    for (const z of [-0.8, 0.8]) {
      W.cylinder({ parent: g, pos: [x, 0.34, z], rot: [90, 0, 0], anchor: 'center', r: 0.34, h: 0.24, sides: 24, color: '#18191b', mat: 'rubber' });
      W.cylinder({ parent: g, pos: [x, 0.34, z * 1.02], rot: [90, 0, 0], anchor: 'center', r: 0.2, h: 0.24, sides: 20, color: '#cfd3da', mat: 'chrome' });
    }
  }
  return { group: g, body };
}

/** Hanging decorative lights: sagging wire + glowing bulbs. from/to = [x,y,z]. */
export function stringLights(W, p: any = {}) {
  const a = p.from || [-3, 3, 0];
  const b = p.to || [3, 3, 0];
  const n = p.n || 14;
  const sag = p.sag ?? 0.35;
  const colors = p.colors || ['#ffd66b', '#ff5d5d', '#6bd0ff', '#7dff8a', '#ffa64d'];

  const at = (u) => [
    a[0] + (b[0] - a[0]) * u,
    a[1] + (b[1] - a[1]) * u - sag * 4 * u * (1 - u),
    a[2] + (b[2] - a[2]) * u,
  ];

  const seg = Math.max(8, n);
  for (let i = 0; i < seg; i++) {
    tube(W, at(i / seg), at((i + 1) / seg), { r: 0.008, color: '#1a1a1a', sides: 5, castShadow: false, parent: p.parent });
  }

  const bulbs = [];
  for (let i = 1; i < n; i++) {
    const q = at(i / n);
    const c = colors[i % colors.length];
    bulbs.push(W.sphere({
      pos: [q[0], q[1] - 0.05, q[2]], r: 0.045, wSeg: 10, hSeg: 7,
      color: c, emissive: true, glow: p.glow ?? 8, castShadow: false, parent: p.parent,
    }));
    if (p.lights !== false && i % (p.lightEvery || 4) === 0) {
      W.light({ pos: [q[0], q[1] - 0.1, q[2]], color: c, radius: 1.2, intensity: 0.5, parent: p.parent });
    }
  }
  return bulbs;
}

/** Street lamp post (metal) with optional lit head. */
export function lampPost(W, p: any = {}) {
  const g = makeGroup(W, p);
  const h = p.h ?? 3.2;
  W.cylinder({ parent: g, r: 0.07, rTop: 0.05, h, sides: 12, color: p.color || '#2b2f36', mat: 'steel' });
  W.box({ parent: g, pos: [0.3, h, 0], size: [0.7, 0.06, 0.08], color: p.color || '#2b2f36', mat: 'steel' });
  W.box({ parent: g, pos: [0.6, h - 0.12, 0], size: [0.3, 0.1, 0.22], color: '#fff4d6', emissive: p.on !== false, glow: p.on !== false ? 5 : 0 });
  if (p.on !== false) {
    W.light({ parent: g, pos: [0.6, h - 0.3, 0], color: p.lightColor || '#ffd79a', radius: 3, intensity: 0.9 });
  }
  return g;
}

/**
 * Faceted crystal cluster: tapered hex prisms with a bright inner core, a
 * dark base rock, a contact shadow and an optional local light. Deliberately
 * NOT a set of solid cones - silhouette, facets, core and grounding all read.
 */
export function crystalCluster(W, p: any = {}) {
  const g = makeGroup(W, p);
  const colors = p.colors || ['#63c6f2', '#9a7bf0', '#4fd8b8'];
  const n = p.n ?? 5;
  const h = p.h ?? 1.2;
  const seed = p.seed ?? 1;
  const rand = (i, k) => {
    const x = Math.sin((i + 1) * 12.9898 + (k + 1) * 78.233 + seed * 37.719) * 43758.5453;
    return x - Math.floor(x);
  };

  // Base rock the shards grow out of.
  W.sphere({
    parent: g, pos: [0, 0, 0], r: h * 0.32, scale: [1.6, 0.42, 1.3],
    color: p.rock || '#2b2438', wSeg: 8, hSeg: 5, outline: false,
  });

  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + rand(i, 1) * 0.7;
    const rr = h * (0.06 + rand(i, 2) * 0.16);
    const hh = h * (0.45 + rand(i, 3) * 0.75);
    const tilt = (rand(i, 4) - 0.5) * 26;
    const col = colors[i % colors.length];
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
    const spin = rand(i, 6) * 360;

    W.cylinder({
      parent: g, pos: [x, 0, z], r: h * 0.09 * (0.7 + rand(i, 5)), rTop: h * 0.03,
      h: hh, sides: 6, color: col, rot: [tilt, spin, tilt * 0.6], flat: true, smooth: false,
    });
    W.cylinder({
      parent: g, pos: [x * 0.9, hh * 0.18, z * 0.9], r: h * 0.035, rTop: h * 0.012,
      h: hh * 0.55, sides: 5, color: '#f4fbff', emissive: true, glow: p.glow ?? 3,
      opacity: 0.55, rot: [tilt, spin, tilt * 0.6], outline: false,
    });
  }

  // Hero shard with a lighter rim.
  W.cylinder({ parent: g, pos: [0, 0, 0], r: h * 0.14, rTop: h * 0.04, h: h * 1.25, sides: 6, color: colors[0], flat: true, smooth: false });
  W.cylinder({
    parent: g, pos: [h * 0.02, 0.02, -h * 0.02], r: h * 0.05, rTop: h * 0.015,
    h: h * 0.8, sides: 5, color: '#ffffff', emissive: true, glow: 4, opacity: 0.35, outline: false,
  });

  // Contact shadow so the cluster sits on its surface instead of hovering.
  W.sprite({
    parent: g, pos: [0, 0.012, 0], size: [h * 1.5, h * 0.5], anchor: 'center',
    draw: (ctx) => {
      const gr = ctx.createRadialGradient(0, 0, 0.02, 0, 0, 0.9);
      gr.addColorStop(0, 'rgba(0,0,0,0.32)');
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = gr;
      ctx.beginPath(); ctx.ellipse(0, 0, 0.9, 0.28, 0, 0, Math.PI * 2); ctx.fill();
    },
  });

  if (p.light !== false) {
    W.light({ parent: g, pos: [0, h * 0.8, 0], color: colors[0], radius: h * 1.4, intensity: p.lightIntensity ?? 0.55 });
  }
  return g;
}

/**
 * Satchel with a real silhouette, shoulder straps and hardware - the
 * replacement for a plain colored oval "bag". Returns { group, body, straps,
 * buckle } so a scene can attach the group to a hand/shoulder:
 *
 *   const bag = props.satchel(W, { pos: [0, 1, 0] });
 *   W.attach(bag.group, hero, { hand: 'both', from: tGive });
 */
export function satchel(W, p: any = {}) {
  const g = makeGroup(W, p);
  const w = p.w ?? 0.42, h = p.h ?? 0.34, d = p.d ?? 0.16;
  const leather = p.color || '#b06a2c';
  const trim = p.trim || '#7a4318';

  const body = W.box({ parent: g, size: [w, h, d], pos: [0, h / 2, 0], color: leather, anchor: 'bottom' });
  // flap with a soft edge
  W.box({ parent: g, size: [w * 1.02, h * 0.42, d * 1.05], pos: [0, h * 0.86, 0], color: trim, anchor: 'center' });
  // shoulder straps
  const straps = [
    tube(W, [-w * 0.34, h * 0.8, 0], [-w * 0.08, h * 1.85, 0], { r: 0.018, color: trim, parent: g }),
    tube(W, [w * 0.34, h * 0.8, 0], [w * 0.08, h * 1.85, 0], { r: 0.018, color: trim, parent: g }),
  ];
  // buckle + stitching
  const buckle = W.box({ parent: g, size: [0.07, 0.05, 0.025], pos: [0, h * 0.55, d * 0.56], color: p.buckle || '#ffd23f', anchor: 'center' });
  for (let i = -2; i <= 2; i++) {
    W.box({ parent: g, size: [0.012, 0.012, 0.012], pos: [i * w * 0.16, h * 0.18, d * 0.56], color: '#f6e3b0', anchor: 'center' });
  }
  return { group: g, body, straps, buckle };
}
