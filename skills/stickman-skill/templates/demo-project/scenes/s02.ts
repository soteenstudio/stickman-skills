// Pencuri menggeser sofa tepat "satu inci ke kiri" — malam di dalam rumah.
import { livingRoom } from './lib/livingroom.ts';
export const meta = {
  mode: '3d',
  world: { sky: { top: '#141a3a', bottom: '#2b356e' }, ambient: 0.4, lightColor: '#9fb0ff', sunDir: [0.6, 0.75, 0.3], shadow: 0.3 },
  grade: { tint: '#3047c0', amount: 0.22, vignette: 0.5 },
};
export default function (S) {
  const { W, cam, at, span, duration, tween } = S;
  const L = livingRoom(S, { night: true });
  const thief = W.character({ id: 'thief', pos: [2.0, 0, -2.2], yaw: -90, style: { shirt: '#262a3d', hat: 'beanie', hatColor: '#15161f', skin: '#eef0ff' } });
  const tPush = at('moved'), tInch = at('inch');
  thief.act([{ t: 0, pose: 'sneak' }, { t: tPush - 0.2, pose: 'push', blend: 0.25 }, { t: at('left'), pose: 'handsHips', blend: 0.3 }]);
  thief.move([{ t: 0, v: [2.2, 0, -1.9] }, { t: tPush, v: [1.75, 0, -2.75] }, { t: tInch + 0.4, v: [1.55, 0, -2.75], ease: 'inOutSine' }]);
  thief.face([{ t: 0, eyes: 'half', mouth: 'smirk' }, { t: tPush, eyes: 'closed', mouth: 'wavy' }, { t: at('left'), eyes: 'half', mouth: 'grin' }]);
  // sofa bergeser 1 inci (dilebihkan sedikit agar terbaca)
  L.couchG.update = (t, o) => { o.pos = [0.4 - tween(t, tPush, tInch + 0.4, 0, 0.12, 'inOutSine'), 0, -2.9]; };
  W.updaters.push(L.couchG);
  // penanda "1 inch"
  W.sprite({ pos: [0.4 - 1.15, 0.02, -2.4], size: [0.6, 0.3], layer: 2, draw: (ctx, t) => {
    const k = S.pop(t, tInch - 0.1, 0.3); if (k <= 0) return;
    ctx.scale(k, k); ctx.strokeStyle = '#ffd23f'; ctx.fillStyle = '#ffd23f'; ctx.lineWidth = 0.03;
    ctx.beginPath(); ctx.moveTo(-0.12, -0.05); ctx.lineTo(0.0, -0.05); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-0.16, -0.05); ctx.lineTo(-0.1, -0.09); ctx.lineTo(-0.1, -0.01); ctx.fill();
  } });
  cam.shot(0, { target: thief, yaw: -20, pitch: 12, dist: 3.6, fov: 46 });
  cam.shot(tPush, { target: { obj: 'couchG', offset: [0.6, 0.5, 0] }, yaw: 35, pitch: 16, dist: 3.4, fov: 44 });
  cam.hold(tPush, 0.25);
  cam.shot(tInch - 0.05, { target: { obj: 'couchG', offset: [-1.1, 0.1, 0.35] }, yaw: 55, pitch: 22, dist: 1.25, fov: 40, ease: 'inOutCubic' });   // zoom ke kaki sofa
  cam.hold(tInch - 0.05, 0.35);
  cam.shot(duration + 0.35, { target: thief, yaw: 70, pitch: 8, dist: 2.4, fov: 44 });
}
