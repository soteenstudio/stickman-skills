// HOOK — malam, pria misterius mengendap ke rumah keluarga.
export const meta = {
  mode: '3d',
  world: { sky: { top: '#071233', bottom: '#2a4c9c' }, ambient: 0.42, lightColor: '#a9b8ff', sunDir: [0.4, 0.7, 0.5], fog: { color: '#1a2d66', near: 14, far: 45, max: 0.6 }, shadow: 0.3 },
  grade: { tint: '#3a55c8', amount: 0.18, vignette: 0.45 },
};
export default function (S) {
  const { W, cam, props, at, duration } = S;
  props.ground(W, { color: '#2f6e4a', hillColor: '#24573d' });
  const H = props.house(W, { pos: [0, 0, -3], w: 6, d: 4.5, color: '#7fb6c9', roof: '#8a3a3a' });
  W.light({ parent: H.group, pos: [1.8, 1.6, 2.35], color: '#ffd27a', radius: 1.2, intensity: 0.8 });
  props.tree(W, { pos: [-5, 0, -1.5], h: 3.6, color: '#2f7d4a' });
  props.bush(W, { pos: [2.6, 0, -0.4], color: '#2f7d4a' });
  props.bush(W, { pos: [-2.2, 0, -0.3], color: '#2f7d4a' });
  W.sprite({ pos: [-9, 15, -40], size: [6, 6], anchor: 'center', layer: 0, fog: false, draw: (ctx) => { ctx.fillStyle = '#fff6cf'; ctx.beginPath(); ctx.arc(0, 0, 2.4, 0, 7); ctx.fill(); } });
  for (let i = 0; i < 40; i++) { const x = (S.rand() - 0.5) * 80, y = 8 + S.rand() * 20; W.sprite({ pos: [x, y, -45], size: [0.4, 0.4], anchor: 'center', layer: 0, draw: (ctx, t) => { ctx.fillStyle = `rgba(255,255,255,${0.5 + 0.5 * Math.sin(t * 3 + i)})`; ctx.beginPath(); ctx.arc(0, 0, 0.12, 0, 7); ctx.fill(); } }); }
  const thief = W.character({ id: 'thief', pos: [-4.2, 0, 1.6], yaw: 70, style: { shirt: '#262a3d', hat: 'beanie', hatColor: '#15161f', skin: '#eef0ff' } });
  thief.act([{ t: 0, pose: 'sneak', blend: 0 }]);
  thief.move([{ t: 0, v: [-4.2, 0, 1.6] }, { t: duration, v: [-0.6, 0, 0.3], ease: 'linear' }]);
  thief.face([{ t: 0, eyes: 'half', mouth: 'smirk', look: [1, 0] }]);
  // Kamera: wide tinggi → arc turun ke pencuri (A→B), sedikit zoom saat "house"
  cam.shot(0, { target: [0, 1.5, -2], yaw: 25, pitch: 28, dist: 13, fov: 46 });
  cam.shot(at('house') , { target: thief, yaw: -35, pitch: 10, dist: 4.2, fov: 44 });
  cam.shot(duration + 0.4, { target: thief, yaw: -60, pitch: 6, dist: 2.8, fov: 42 });
}
