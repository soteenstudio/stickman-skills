// Dek kapal siang: papan kayu, pagar, tiang layar, laut, meriam logam & panci kuningan. Koki BERJALAN ke panci.
export const meta = {
  mode: '3d',
  world: { sky: { top: '#3f8fe0', bottom: '#cfe8ff' }, ambient: 0.62, sunDir: [0.4, 0.8, 0.5], lightColor: '#fff4e0', shadow: 0.3, fog: { color: '#cfe8ff', near: 30, far: 140, max: 0.6 } },
};
export default function (S) {
  const { W, cam, props, duration } = S;
  W.plane({ size: [300, 300], pos: [0, -1.2, 0], color: '#1e6f9a', mat: 'water' });           // laut
  W.box({ pos: [0, -1.4, 0], size: [8, 1.4, 16], color: '#7a2a1e', mat: 'paint' });          // lambung
  W.plane({ size: [8, 16], pos: [0, 0.006, 0], color: '#a8743e' });                             // dek papan
  for (const x of [-3.9, 3.9]) {
    W.box({ pos: [x, 0, 0], size: [0.18, 0.9, 16], color: '#6e4523', mat: 'wood' });
    W.box({ pos: [x, 0.9, 0], size: [0.28, 0.08, 16.1], color: '#8a5a2e', mat: 'wood' });
  }
  W.cylinder({ pos: [0, 0, -3], r: 0.22, rTop: 0.16, h: 9, color: '#8a5a2e', mat: 'wood' });  // tiang
  W.box({ pos: [0, 6.5, -3], size: [4.5, 0.12, 0.12], color: '#8a5a2e', mat: 'wood' });
  W.sprite({ mode: 'fixed', pos: [0, 3.0, -2.9], size: [4.2, 3.4], draw: (ctx) => { // layar bergaris
    for (let i = 0; i < 6; i++) { ctx.fillStyle = i % 2 ? '#f4f1ea' : '#d33b32'; ctx.fillRect(-2.1 + i * 0.7, -3.4, 0.7, 3.4); }
  } });
  // meriam logam gelap
  W.cylinder({ pos: [-2.6, 0.45, 2.5], rot: [0, 0, 80], anchor: 'center', r: 0.2, rTop: 0.15, h: 1.6, color: '#2a2d31', mat: 'metal' });
  W.box({ pos: [-2.5, 0, 2.5], size: [0.8, 0.35, 0.6], color: '#5a3a1e', mat: 'wood' });
  for (let i = 0; i < 4; i++) W.sphere({ pos: [-1.8 + (i % 2) * 0.26, 0.12 + (i > 1 ? 0.2 : 0), 3.2], r: 0.12, color: '#1c1d20', mat: 'metal' });
  // panci kuningan + kompor
  W.box({ pos: [1.8, 0, 1.5], size: [0.9, 0.7, 0.7], color: '#3b3f45', mat: 'steel' });
  W.cylinder({ pos: [1.8, 0.7, 1.5], r: 0.36, h: 0.45, sides: 28, color: '#d8a44a', mat: 'metal' });
  W.cylinder({ pos: [1.8, 1.15, 1.5], r: 0.37, h: 0.03, sides: 28, color: '#e2b65c', mat: 'metal' });
  W.box({ pos: [-1, 0, -1.2], size: [0.7, 0.6, 0.7], color: '#7a4a24', mat: 'wood' });       // peti
  W.cylinder({ pos: [2.6, 0, -1.6], r: 0.3, h: 0.8, color: '#6e4523', mat: 'wood' });         // tong

  const chef = W.character({ id: 'chef', pos: [-0.5, 0, 4.5], yaw: 160, style: { shirt: '#f4f4f4', hat: 'tophat', hatColor: '#ffffff', beard: 'mustache' } });
  chef.act([{ t: 0, pose: 'walk' }, { t: 2.4, pose: 'reach', blend: 0.3 }]);
  chef.move([{ t: 0, v: [-0.5, 0, 4.5] }, { t: 2.4, v: [1.4, 0, 2.3], ease: 'inOutSine' }]);
  chef.turn([{ t: 0, v: 140 }]);
  chef.face([{ t: 0, eyes: 'half', mouth: 'flat' }]);
  cam.shot(0, { target: chef, yaw: -35, pitch: 10, dist: 4.5, fov: 46 });
  cam.shot(2.3, { target: chef, yaw: 20, pitch: 12, dist: 3.4, fov: 44 });
  cam.shot(duration, { target: [1.8, 1.0, 1.5], yaw: 40, pitch: 25, dist: 2.0, fov: 40 }); // close-up panci kuningan
}
