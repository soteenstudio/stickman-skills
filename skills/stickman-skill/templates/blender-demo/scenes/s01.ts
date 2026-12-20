// Jalan siang: mobil (cat mobil, krom, kaca), aspal, trotoar beton, rumput. Karakter BERJALAN ke mobil.
export const meta = {
  mode: '3d',
  world: { sky: { top: '#5d9fe6', bottom: '#d9ecff' }, ambient: 0.6, sunDir: [-0.55, 0.75, 0.45], lightColor: '#fff3df', shadow: 0.3, fog: { color: '#d9ecff', near: 25, far: 90, max: 0.5 } },
};
export default function (S) {
  const { W, cam, props, duration } = S;
  props.ground(W, { size: 120, color: '#5f9e3f', hills: true });
  W.plane({ size: [60, 7], pos: [0, 0.01, 0], color: '#3a3c40' });                    // aspal
  for (let x = -28; x < 30; x += 4) W.plane({ size: [2, 0.15], pos: [x, 0.02, 0], color: '#e9e4d2', decal: true }); // marka
  W.box({ size: [60, 0.15, 2.4], pos: [0, 0, -4.7], color: '#a9a69f', mat: 'concrete' }); // trotoar
  W.box({ size: [60, 0.15, 2.4], pos: [0, 0, 4.7], color: '#a9a69f', mat: 'concrete' });
  props.car(W, { pos: [1.2, 0, -1.8], color: '#b3121b' });
  props.car(W, { pos: [-7, 0, 1.8], rotY: 180, color: '#1d4f91' });
  for (const x of [-10, 0, 10]) props.lampPost(W, { pos: [x, 0.15, -5.6], rotY: -90, on: false });
  props.house(W, { pos: [-4, 0.15, -11], color: '#e8d3b0' });
  props.house(W, { pos: [6, 0.15, -12], color: '#cfe0e8' });
  for (const x of [-14, 13, 17]) props.tree(W, { pos: [x, 0.15, -8], h: 4.5 });

  const hero = W.character({ id: 'hero', pos: [-3.5, 0.15, -4.4], yaw: 90, style: { shirt: '#f2b134', hat: 'cap', hatColor: '#c8282d' } });
  hero.act([{ t: 0, pose: 'walk' }, { t: 2.6, pose: 'point', blend: 0.3 }]);
  hero.move([{ t: 0, v: [-3.5, 0.15, -4.4] }, { t: 2.6, v: [-0.6, 0.15, -4.0], ease: 'inOutSine' }]);
  hero.face([{ t: 0, eyes: 'normal', mouth: 'smile' }]);

  cam.shot(0, { target: hero, yaw: 30, pitch: 14, dist: 7, fov: 42 });
  cam.shot(2.4, { target: { obj: 'hero', offset: [1.4, 0.9, 0] }, yaw: 55, pitch: 10, dist: 5.2, fov: 42 });
  cam.shot(duration, { target: [1.9, 0.7, -1.8], yaw: 70, pitch: 4, dist: 3.6, fov: 38 }); // close-up kap mobil
}
