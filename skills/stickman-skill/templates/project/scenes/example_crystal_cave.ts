// EXAMPLE crystal cave - the curated version (no solid cones, no flat rainbow).
// Copy next to a `lib/crystal-cave.ts` and adapt.
//
// What this scene demonstrates:
//   - crystal clusters with core, rim, contact shadow (props.crystalCluster)
//   - layered cave silhouettes + one warm shaft + cool rim lights
//   - cam.fit for every character shot (safe margins), cam.shot for object shots
//   - caustic fan instead of a saturated rainbow arc

import { crystalCave } from './lib/crystal-cave.ts';

export const meta = {
  mode: '3d',
  world: {
    sky: { top: '#0c0818', bottom: '#241c34' },
    ambient: 0.34,
    sunDir: [-0.2, 0.9, 0.3],
    lightColor: '#e6d8ff',
    fog: { color: '#191228', near: 10, far: 55, max: 0.3 },
    shadow: 0.24,
  },
  camera: { handheld: { amp: 0.024, rot: 0.32, freq: 0.3 } },
  grade: { vignette: 0.36, tint: 'rgba(18,8,46,0.14)' },
};

export default function (S) {
  const { W, cam, duration } = S;

  const cave = crystalCave(S, { heroAt: [0, 0, -6] });

  const hero = W.character({
    id: 'hero', pos: [-1.6, 0, -1.6], yaw: 0, height: 1.15,
    style: { shirt: '#ef8f3c', hair: 'messy', hairColor: '#2b1a10', headShape: 'bean' },
    expr: { eyes: 'wide', mouth: 'o' },
  });
  const friend = W.character({
    id: 'friend', pos: [-2.5, 0, -2.1], yaw: 0, height: 1.35,
    style: { shirt: '#2fa39a', hair: 'side', hairColor: '#1c2430', glasses: true },
    expr: { eyes: 'wide', mouth: 'o' },
  });

  hero.act([{ t: 0, pose: 'idle' }, { t: 2.2, pose: 'walk', speed: 1.1, blend: 0.2 }, { t: 5.2, pose: 'surprised', blend: 0.3 }]);
  hero.move([{ t: 0, v: [-1.6, 0, -1.6] }, { t: 2.2, v: [-1.6, 0, -1.6] }, { t: 5.2, v: [0.2, 0, -2.4], ease: 'inOutSine' }]);
  hero.face([{ t: 0, eyes: 'wide', mouth: 'o' }, { t: 5.0, eyes: 'happy', mouth: 'grin', brows: 'raised' }]);
  friend.act([{ t: 0, pose: 'idle' }, { t: 2.6, pose: 'walk', speed: 1.0, blend: 0.2 }, { t: 5.4, pose: 'idle', blend: 0.3 }]);
  friend.move([{ t: 0, v: [-2.5, 0, -2.1] }, { t: 2.6, v: [-2.5, 0, -2.1] }, { t: 5.4, v: [-1.1, 0, -2.8], ease: 'inOutSine' }]);

  // Shots are short and always moving; a target change is a CUT (`cut:true`),
  // never an interpolated sweep through the characters.
  cam.shot(0, { target: [0, 2, -4], yaw: 10, pitch: 8, dist: 7.0, fov: 48 });
  cam.shot(1.6, { target: [0, 2, -4], yaw: 4, pitch: 6, dist: 5.2, fov: 46, ease: 'inOutSine' });
  cam.fit(1.8, { target: hero, yaw: -6, pitch: 3, fov: 46, cut: true });
  cam.fit(3.4, { target: hero, yaw: 8, pitch: 2, fov: 45 });
  cam.shot(3.6, { target: { obj: cave.hero, offset: [0, 1.2, 0] }, yaw: -14, pitch: 8, dist: 4.2, fov: 45, ease: 'inOutCubic', cut: true });
  cam.shot(5.0, { target: { obj: cave.hero, offset: [0, 1.2, 0] }, yaw: -8, pitch: 6, dist: 4.8, fov: 44 });
  cam.fit(5.2, { target: friend, yaw: 10, pitch: 2, fov: 44, cut: true });
  cam.fit(6.6, { target: friend, yaw: -6, pitch: 2, fov: 43 });
  cam.fit(6.8, { target: hero, yaw: -10, pitch: 2, fov: 44, cut: true });
  cam.fit(duration, { target: hero, yaw: -22, pitch: 1, fov: 42 });

  // Quick self-check while developing: console.log(cam.audit({ duration }));
  return {
    update(_t) { /* crystals and caustics animate themselves */ },
  };
}
