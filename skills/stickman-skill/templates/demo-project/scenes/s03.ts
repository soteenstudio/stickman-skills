// Pagi: tak ada yang sadar — "who measures their couch?"
import { livingRoom } from './lib/livingroom.ts';
export const meta = { mode: '3d', world: { sky: { top: '#f7e7c6', bottom: '#fff7e8' }, ambient: 0.62, shadow: 0.2 }, grade: { vignette: 0.2, light: { at: [0.95, 0.05] } } };
export default function (S) {
  const { W, cam, at, duration } = S;
  const L = livingRoom(S, { night: false });
  L.couchG.pos = [0.28, 0, -2.9];
  const dad = W.character({ id: 'dad', pos: [-2.6, 0, -0.6], yaw: 90, style: { shirt: '#2fa39a', glasses: true, hair: 'tuft' } });
  const mom = W.character({ id: 'mom', pos: [2.4, 0, -1.0], yaw: -60, style: { shirt: '#e86fa8', hair: 'bun', hairColor: '#6b3b22' } });
  const tMeas = at('measures');
  dad.act([{ t: 0, pose: 'walk', speed: 1.5 }, { t: at('notices'), pose: 'idle' }, { t: tMeas, pose: 'shrug' }]);
  dad.move([{ t: 0, v: [-2.6, 0, -0.6] }, { t: at('notices'), v: [-0.5, 0, -1.0], ease: 'inOutSine' }]);
  dad.turn([{ t: at('notices') + 0.2, v: 10 }]);
  dad.face([{ t: 0, eyes: 'normal', mouth: 'smile' }, { t: tMeas, eyes: 'half', mouth: 'flat', brows: 'raised' }]);
  mom.act([{ t: 0, pose: 'talk', speed: 0.6 }]); mom.talk([[0.2, 1.6]]);
  mom.face([{ t: 0, eyes: 'happy', mouth: 'smile' }]);
  cam.shot(0, { target: dad, yaw: 45, pitch: 9, dist: 3.6, fov: 46 });
  cam.shot(at('nobody'), { target: [0.6, 1.0, -1.6], yaw: 0, pitch: 12, dist: 5.4, fov: 48 });  // reveal ruangan
  cam.hold(at('nobody'), 0.3);
  cam.shot(tMeas, { target: { obj: 'couchG', offset: [0, 0.6, 0] }, yaw: -30, pitch: 18, dist: 2.6, fov: 42 });
  cam.shot(duration + 0.35, { target: dad, yaw: -20, pitch: 5, dist: 1.9, fov: 42 });
}
