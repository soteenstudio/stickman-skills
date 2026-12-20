// Akhir minggu: kulkas menghalangi pintu belakang, ayah merasa gila.
export const meta = { mode: '3d', world: { sky: { top: '#fde9a8', bottom: '#fff6d6' }, ambient: 0.62, shadow: 0.2 }, grade: { vignette: 0.25 } };
export default function (S) {
  const { W, cam, props, at, duration, shake } = S;
  const r = props.room(W, { w: 7, d: 6, h: 3, wall: '#f6d75a', checker: ['#2fb7a8', '#f4f4ee'], checkerN: 12, stripes: false });
  props.windowOn(W, r.back, { x: -1.6, y: 1.2, size: [1.2, 1.0], curtain: '#e84d4d' });
  const door = props.doorOn(W, r.back, { x: 0.9, color: '#ffffff' });
  for (let i = 0; i < 3; i++) W.box({ pos: [-2.9 + i * 0.75, 0, -2.6], size: [0.72, 0.9, 0.7], color: '#5fc9c0' });
  W.box({ pos: [-2.15, 0.9, -2.6], size: [2.3, 0.06, 0.75], color: '#f0f0f0' });
  const fr = W.group({ id: 'fridge', pos: [0.9, 0, -2.6] });
  props.fridge(W, { parent: fr });
  W.sprite({ mode: 'fixed', parent: fr, pos: [-0.05, 1.25, 0.36], size: [0.34, 0.24], draw: (ctx) => { ctx.fillStyle = '#ffd23f'; ctx.fillRect(-0.17, -0.24, 0.34, 0.24); ctx.fillStyle = '#c62828'; ctx.font = 'bold 0.08px Poppins'; ctx.textAlign = 'center'; ctx.fillText("DON'T", 0, -0.14); ctx.fillText('MOVE!', 0, -0.05); } });
  const tFr = at('fridge'), tMind = at('losing');
  fr.update = (t, o) => { o.pos = [0.9 - S.tween(t, 0, tFr + 0.3, 0.9, 0, 'outCubic'), 0, -2.6]; }; W.updaters.push(fr);
  const dad = W.character({ id: 'dad', pos: [0.2, 0, 0.4], yaw: -10, style: { shirt: '#2fa39a', glasses: true, hair: 'tuft' } });
  dad.act([{ t: 0, pose: 'idle' }, { t: at('dad') - 0.1, pose: 'think' }, { t: tMind - 0.1, pose: 'panic', speed: 0.9 }]);
  dad.face([{ t: 0, eyes: 'normal', mouth: 'flat' }, { t: at('dad'), eyes: 'half', mouth: 'wavy', brows: 'worried' }, { t: tMind, eyes: 'wide', mouth: 'scream', brows: 'worried' }]);
  cam.shot(0, { target: { obj: 'fridge', offset: [0, 1.0, 0] }, yaw: 30, pitch: 10, dist: 3.4, fov: 46 });
  cam.shot(tFr + 0.3, { target: { obj: 'fridge', offset: [0, 1.0, 0] }, yaw: 10, pitch: 6, dist: 2.4, fov: 44 });
  cam.hold(tFr + 0.3, 0.3);
  cam.shot(at('dad'), { target: dad, yaw: -35, pitch: 8, dist: 2.6, fov: 44 });
  cam.shot(tMind, { target: dad, yaw: -10, pitch: 4, dist: 1.5, fov: 40, ease: 'outExpo' });
  cam.shake(tMind, 0.5, 0.04);
  cam.shot(duration, { target: dad, yaw: 5, pitch: 2, dist: 1.3, fov: 40 });
}
