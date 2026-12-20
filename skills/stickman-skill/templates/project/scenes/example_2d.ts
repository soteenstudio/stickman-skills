// EXAMPLE 2D SCENE (fallback when 3D is unsuitable/unavailable). Units = px at 1080-wide reference.
// Layer parallax: 0.3 = jauh (bergerak lambat), 1 = dunia, 1.4 = foreground.
export const meta = { mode: '2d', stage: { bg: ['#9fd4ff', '#e8f6ff'] }, grade: { vignette: 0.2 } };

export default function (S) {
  const { layer, cam, props2d: P, duration } = S;
  const far = layer({ parallax: 0.35 });
  far.draw((ctx, t) => { P.sun2d(ctx, 380, -700, 110, t); P.cloud2d(ctx, -300 + t * 12, -620, 1.3); P.cloud2d(ctx, 500 + t * 8, -500, 0.9); P.hills2d(ctx, 120); });
  const mid = layer({ parallax: 1 });
  mid.draw((ctx) => { P.ground2d(ctx, 300); P.house2d(ctx, 0, 300, { color: '#8fd0cf' }); P.tree2d(ctx, -720, 300, { s: 1.2 }); P.tree2d(ctx, 760, 300); });
  const guy = mid.character({ pos: [-300, 330], yaw: 0, height: 430, style: { shirt: '#f2c230', hat: 'beanie', hatColor: '#3a3a44', beard: 'full' } });
  guy.act([{ t: 0, pose: 'idle' }, { t: duration * 0.4, pose: 'wave' }, { t: duration * 0.7, pose: 'laughHard', speed: 0.8 }]);
  guy.face([{ t: 0, eyes: 'half', mouth: 'smirk' }, { t: duration * 0.7, eyes: 'happy', mouth: 'grin' }]);
  const front = layer({ parallax: 1.5 });
  front.draw((ctx) => { ctx.fillStyle = '#4f9e46'; for (let i = -8; i < 8; i++) { ctx.beginPath(); ctx.arc(i * 260, 760, 140, 0, 7); ctx.fill(); } });

  cam.shot(0, { x: 0, y: -150, zoom: 0.9 });
  cam.shot(duration * 0.35, { x: -300, y: 80, zoom: 1.6 });
  cam.hold(duration * 0.35, 0.3);
  cam.shot(duration, { x: -200, y: 40, zoom: 2.2, rot: -3, ease: 'inOutCubic' });
}
