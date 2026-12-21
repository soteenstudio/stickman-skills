// Crystal cave environment - the "no AI slop" version.
//
//   import { crystalCave } from './lib/crystal-cave.ts';
//   ...
//   const cave = crystalCave(S, { heroAt: [0, 0, -6] });
//
// Design rules encoded here:
//   - rock walls are irregular extruded silhouettes, not a flat dark backdrop;
//   - crystals are faceted clusters with a core, rim and contact shadow
//     (S.props.crystalCluster), never solid cones;
//   - the rainbow is a low-saturation caustic fan on the wall, not a flat arc;
//   - one warm shaft + cool rim lights define the value hierarchy.

export function crystalCave(S, opts: any = {}) {
  const { W } = S;
  const rand = S.rand;

  // ---- floor: faceted violet rock with a soft texture -----------------
  W.plane({
    size: [38, 38], color: '#1c1628', outline: false, seg: 4,
    texture: (ctx, _t, _o, w, h) => {
      ctx.fillStyle = '#1c1628';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 260; i++) {
        const x = rand.range(0, w), y = rand.range(0, h), r = rand.range(1, 5);
        ctx.fillStyle = `rgba(${120 + (i % 40)},${100 + (i % 30)},${160 + (i % 50)},0.08)`;
        ctx.beginPath(); ctx.ellipse(x, y, r, r * 0.4, rand.range(0, 3.14), 0, Math.PI * 2); ctx.fill();
      }
      ctx.strokeStyle = 'rgba(10,6,18,0.35)';
      for (let i = 0; i < 18; i++) {
        ctx.lineWidth = rand.range(1, 3);
        ctx.beginPath();
        let x = rand.range(0, w), y = rand.range(0, h);
        ctx.moveTo(x, y);
        for (let k = 0; k < 4; k++) { x += rand.range(-40, 40); y += rand.range(-40, 40); ctx.lineTo(x, y); }
        ctx.stroke();
      }
    },
    texRes: 512,
  });

  // ---- walls: irregular prisms around the stage -----------------------
  const wall = (x, z, h, color, flip = false) => {
    const points = [];
    const n = 9;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const r = 2.2 + rand.range(-0.6, 0.9);
      points.push([Math.cos(a) * r, Math.sin(a) * r * 0.5]);
    }
    return W.extrude({
      points: flip ? points.reverse() : points,
      h, pos: [x, 0, z], color, outline: false,
    });
  };
  wall(-8, -6, 7, '#241d33');
  wall(8, -5, 6.5, '#1f192c', true);
  wall(-7, 5, 6, '#1b1628');
  wall(7, 6, 6.5, '#221b34', true);

  // ceiling chunks (leave a hole above the entrance shaft)
  W.sphere({ pos: [-4, 7.2, 0], r: 3.4, scale: [1.7, 0.7, 1.5], color: '#211a30', wSeg: 10, hSeg: 6, outline: false });
  W.sphere({ pos: [4.2, 7.0, 1], r: 3.2, scale: [1.6, 0.7, 1.4], color: '#251d36', wSeg: 10, hSeg: 6, outline: false });
  W.sphere({ pos: [0, 7.4, -5.5], r: 3.2, scale: [1.8, 0.7, 1.4], color: '#1e1829', wSeg: 10, hSeg: 6, outline: false });

  // ---- entrance shaft: one warm light source --------------------------
  W.cylinder({
    id: 'gate', r: 1.1, rTop: 2.4, h: 7, pos: [0, 0, 1.4], color: '#ffe9b0',
    opacity: 0.09, emissive: true, outline: false, sides: 18,
  });
  W.light({ pos: [0, 5.4, 1.4], color: '#ffe3a6', radius: 5, intensity: 0.55 });

  // ---- ledges + crystal clusters --------------------------------------
  const clusters = [];
  const spots = [
    [-5.0, -4.6, 1.4], [-2.2, -5.8, 1.0], [3.6, -5.2, 1.5],
    [5.8, -2.6, 0.9], [-6.2, -1.4, 1.1], [1.2, -3.8, 0.8],
    [-4.2, 3.0, 0.7], [4.6, 3.4, 0.8],
  ];
  spots.forEach(([x, z, h], i) => {
    const cluster = S.props.crystalCluster(W, {
      pos: [x, 0, z], h, n: 4 + (i % 3), seed: i + 1,
      colors: i % 2 ? ['#63c6f2', '#9a7bf0', '#4fd8b8'] : ['#9a7bf0', '#63c6f2', '#ffd98a'],
      light: false,
    });
    W.anchor(cluster, { gap: 0.01 });
    clusters.push(cluster);
  });

  // foreground shards + glow pebbles: the near floor must not be empty
  for (const [x, z, h] of [[-2.2, 2.4, 0.35], [0.4, 3.2, 0.28], [2.6, 2.0, 0.42], [-4.0, 3.6, 0.3]]) {
    const c = S.props.crystalCluster(W, { pos: [x, 0, z], h, n: 3, seed: x * 7, light: false });
    W.anchor(c, { gap: 0.005 });
    clusters.push(c);
  }
  for (let i = 0; i < 14; i++) {
    const x = rand.range(-5, 5), z = rand.range(-1, 4.5), r = rand.range(0.025, 0.05);
    W.sphere({
      pos: [x, r * 0.6, z], r, color: '#bfe9ff', emissive: true, glow: 2,
      wSeg: 6, hSeg: 4, outline: false,
    });
  }

  // ledges carrying crystals above eye level (silhouette against the glow)
  for (const [x, y, z] of [[-5.6, 1.1, -5.2], [4.9, 1.3, -5.0]]) {
    W.box({ size: [3, 0.28, 1.4], pos: [x, y, z], color: '#2a2138' });
    const c = S.props.crystalCluster(W, { pos: [x, y + 0.28, z], h: 0.9, n: 4, seed: x, light: false });
    W.anchor(c, { gap: 0.01 });
    clusters.push(c);
  }

  // hero cluster the camera can push into
  const hero = S.props.crystalCluster(W, {
    pos: opts.heroAt ?? [0, 0, -6], h: 2.2, n: 7, seed: 21,
    colors: ['#63c6f2', '#9a7bf0', '#4fd8b8'], glow: 5, lightIntensity: 0.45,
  });
  W.anchor(hero, { gap: 0.01 });
  clusters.push(hero);

  // cool rim light behind the hero (separates it from the wall)
  W.light({ pos: [(opts.heroAt ?? [0, 0, -6])[0] - 2.5, 3.2, -7.4], color: '#7fb8ff', radius: 3.5, intensity: 0.35 });
  W.light({ pos: [(opts.heroAt ?? [0, 0, -6])[0] + 2.8, 2.4, -6.8], color: '#c9a6ff', radius: 3, intensity: 0.3 });

  // ---- caustic fan on the back wall (replaces the flat rainbow arc) ----
  const caustic = W.sprite({
    id: 'caustic', mode: 'fixed', pos: [0, 3.2, -7.85], size: [11, 6.4], anchor: 'center',
    draw: (ctx, t) => {
      const cols = ['rgba(255,150,150,', 'rgba(255,205,130,', 'rgba(240,240,150,', 'rgba(140,230,170,', 'rgba(130,190,255,', 'rgba(190,150,255,'];
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < cols.length; i++) {
        const a = (i / cols.length) * Math.PI - Math.PI;
        const sway = Math.sin(t * 0.6 + i) * 0.12;
        const g = ctx.createLinearGradient(0, 2.6, Math.sin(a + sway) * 5.4, -2.2);
        g.addColorStop(0, cols[i] + '0)');
        g.addColorStop(0.25, cols[i] + '0.03)');
        g.addColorStop(1, cols[i] + '0.005)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(0, 2.6);
        ctx.lineTo(Math.sin(a + sway) * 5.4 - 0.3, -2.6);
        ctx.lineTo(Math.sin(a + sway) * 5.4 + 0.3, -2.6);
        ctx.closePath(); ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
    },
  });

  // ---- foreground silhouettes: frame the stage, add depth --------------
  for (const [x, z, r, sy] of [[-6.8, 5.6, 2.6, 0.55], [6.4, 5.9, 2.2, 0.5]]) {
    W.sphere({
      pos: [x, r * sy * 0.45, z], r, scale: [1.5, sy, 1.0],
      color: '#120d1c', wSeg: 9, hSeg: 5, outline: false,
    });
  }

  // ---- atmosphere -----------------------------------------------------
  W.particles({
    origin: [0, 1.8, -3], spread: [10, 3, 7], count: 22, velocity: [0, 0.14, 0],
    gravity: 0, life: 4.5, size: 0.028, color: '#ffe9f8', kind: 'dot', loop: true,
  });

  return { clusters, caustic, hero };
}

