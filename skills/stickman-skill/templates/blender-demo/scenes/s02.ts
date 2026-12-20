// Taman hiburan malam: dek papan kayu, rel roller coaster baja (loop), lampu hias, bulan. Karakter BERLARI.
export const meta = {
  mode: '3d',
  world: {
    sky: (ctx, W, H) => {
      const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#060b24'); g.addColorStop(0.6, '#1a2a5a'); g.addColorStop(1, '#2e3d6e');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      let s = 7; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
      ctx.fillStyle = '#ffffff'; for (let i = 0; i < 160; i++) { ctx.globalAlpha = 0.3 + r() * 0.7; ctx.fillRect(r() * W, r() * H * 0.6, 1.5, 1.5); }
      ctx.globalAlpha = 1;
    },
    ambient: 0.35, sunDir: [0.5, 0.6, -0.4], lightColor: '#9fb6ff', shadow: 0.35,
  },
};
export default function (S) {
  const { W, cam, props, duration } = S;
  props.ground(W, { size: 120, color: '#2d4a2a', hills: true, hillColor: '#22381f' });
  W.plane({ size: [16, 6], pos: [0, 0.02, 0], color: '#8a5a32' });                          // dek papan (auto → planks)
  for (const z of [-3, 3]) for (let x = -8; x <= 8; x += 1.6) W.box({ pos: [x, 0, z], size: [0.1, 1.0, 0.1], color: '#6b4426', mat: 'wood' });
  for (const z of [-3, 3]) W.box({ pos: [0, 1.0, z], size: [16.1, 0.08, 0.12], color: '#6b4426', mat: 'wood' });
  // roller coaster loop (baja) di belakang
  const C = [1.5, 4.2, -9], R = 3.6, N = 28;
  for (const dz of [-0.55, 0.55]) for (let i = 0; i < N; i++) {
    const a0 = (i / N) * Math.PI * 2, a1 = ((i + 1) / N) * Math.PI * 2;
    props.tube(W, [C[0] + Math.cos(a0) * R, C[1] + Math.sin(a0) * R, C[2] + dz], [C[0] + Math.cos(a1) * R, C[1] + Math.sin(a1) * R, C[2] + dz], { r: 0.09, color: '#d8dce3', mat: 'chrome' });
  }
  for (let i = 0; i < N; i += 2) { const a = (i / N) * Math.PI * 2; props.tube(W, [C[0] + Math.cos(a) * R, C[1] + Math.sin(a) * R, C[2] - 0.55], [C[0] + Math.cos(a) * R, C[1] + Math.sin(a) * R, C[2] + 0.55], { r: 0.04, color: '#b02a2a', mat: 'steel' }); }
  for (const x of [-2.2, 5.2]) for (const dz of [-0.6, 0.6]) props.tube(W, [x, 0, C[2] + dz], [C[0] + Math.sign(x - C[0]) * R * 0.7, C[1] - R * 0.7, C[2] + dz], { r: 0.12, color: '#b02a2a', mat: 'steel' });
  props.stringLights(W, { from: [-7, 3.2, -3], to: [7, 3.2, -3], n: 22, sag: 0.6 });
  props.stringLights(W, { from: [-7, 3.0, 3], to: [7, 3.0, 3], n: 22, sag: 0.5, lights: false });
  for (const x of [-7, 7]) for (const z of [-3, 3]) props.tube(W, [x, 0, z], [x, 3.3, z], { r: 0.06, color: '#3a2a1a', mat: 'wood' });
  W.sprite({ pos: [-6, 9, -30], size: [3, 3], anchor: 'center', draw: (ctx) => { ctx.fillStyle = '#fffbe6'; ctx.beginPath(); ctx.arc(0, 0, 1.2, 0, 7); ctx.fill(); } });
  W.box({ pos: [-4, 0.02, -1.5], size: [0.5, 0.9, 0.5], color: '#7a4a24', mat: 'wood' });  // tong kayu
  W.cylinder({ pos: [4.5, 0.02, 1.2], r: 0.35, h: 0.9, color: '#5a6470', mat: 'metal' }); // drum logam

  const hero = W.character({ id: 'hero', pos: [-6, 0.02, 0.5], yaw: 90, style: { shirt: '#2b6fd6', hat: 'cap', hatColor: '#d22' } });
  hero.act([{ t: 0, pose: 'run' }, { t: 2.2, pose: 'surprised', blend: 0.25 }]);
  hero.move([{ t: 0, v: [-6, 0.02, 0.5] }, { t: 2.2, v: [1.5, 0.02, 0.5], ease: 'outSine' }]);
  hero.face([{ t: 0, eyes: 'wide', mouth: 'open' }]);
  cam.shot(0, { target: hero, yaw: 10, pitch: 8, dist: 6, fov: 50 });
  cam.shot(2.2, { target: hero, yaw: -20, pitch: 6, dist: 4.5, fov: 48 });
  cam.shot(duration, { target: [1.5, 3.5, -9], yaw: -10, pitch: -6, dist: 10, fov: 50 });
}
