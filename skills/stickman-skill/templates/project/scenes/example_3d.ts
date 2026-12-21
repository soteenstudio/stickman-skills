// EXAMPLE 3D SCENE - copy & modify. Scene files use NO imports: every tool is on the S object.
// S.W (world), S.cam (kamera), S.props (prefab), S.at('kata') → waktu lokal kata, S.span('frasa') → [mulai, selesai],
// S.duration, S.tween/prog/pop/shake/envelope, S.M (math), S.rand (acak deterministik).
// Pola kamera referensi: tampilkan A → geser (arc) ke B → diam sangat sebentar → zoom-in → geser ke C … selalu ada gerak halus.

export const meta = {
  mode: '3d',
  world: {
    sky: { top: '#f7e7c6', bottom: '#fff7e8' },
    ambient: 0.62,
    sunDir: [-0.5, 0.85, 0.35],
    shadow: 0.2,
  },
  grade: { vignette: 0.22, light: { at: [0.9, 0.05], color: 'rgba(255,214,150,0.28)' } },
};

export default function (S) {
  const { W, cam, props, at, duration } = S;

  // ---------- 1. ENVIRONMENT (build first, then the camera) ----------
  const r = props.room(W, { w: 8, d: 7, h: 3.2, wall: '#f4ecd8', floor: '#ead9b8', rug: '#c9a46a' });
  props.windowOn(W, r.back, { x: 1.7, y: 1.0, size: [1.6, 1.4], curtain: '#e9a23b' });
  props.frameOn(W, r.back, { x: -1.3, y: 1.55, size: [0.55, 0.65] });
  props.frameOn(W, r.back, { x: -0.5, y: 1.7, size: [0.4, 0.45], bg: '#ffd9e0', accent: '#5aa0e8' });
  props.doorOn(W, r.left, { x: 1.2, color: '#3b6fb6' });
  const couch = props.couch(W, { pos: [0.4, 0, -2.75], color: '#c8323a' });
  props.lamp(W, { pos: [-1.25, 0, -3.0], on: true });
  const table = props.table(W, { pos: [2.6, 0, -2.6], size: [0.6, 0.6, 0.6] });
  const pot = W.cylinder({ pos: [2.6, 0, -2.6], r: 0.18, rTop: 0.12, h: 0.3, color: '#5b8f3a' }); // pot tanaman
  W.anchor(pot, { on: table, gap: 0.005 }); // always snaps onto the table top

  // ---------- 2. KARAKTER ----------
  const hero = W.character({ id: 'hero', pos: [-2.6, 0, 0.6], yaw: 90, style: { shirt: '#2fa39a', glasses: true, hair: 'tuft', rim: '#9fc4ff' } });
  const tWalkEnd = Math.min(1.8, duration * 0.35);
  hero.act([
    { t: 0, pose: 'walk', speed: 1.7 },
    { t: tWalkEnd, pose: 'idle', blend: 0.2 },
    { t: tWalkEnd + 0.5, pose: 'point', blend: 0.25 },
    { t: duration * 0.75, pose: 'shrug', blend: 0.3 },
  ]);
  hero.move([{ t: 0, v: [-2.6, 0, 0.6] }, { t: tWalkEnd, v: [-0.7, 0, 0.1], ease: 'inOutSine' }]);
  hero.turn([{ t: tWalkEnd + 0.1, v: 20 }, { t: tWalkEnd + 0.5, v: -40 }]);
  hero.face([{ t: tWalkEnd + 0.5, eyes: 'wide', mouth: 'o', brows: 'raised' }, { t: duration * 0.75, eyes: 'half', mouth: 'flat', brows: null }]);

  // ---------- 3. KAMERA (shot berbasis orbit) ----------
  // cam.fit = jarak dihitung dari tinggi subjek + safe margin (kepala tidak pernah terpotong).
  cam.fit(0, { target: hero, yaw: 40, pitch: 8, fov: 46 });                                       // A: karakter masuk
  cam.fit(tWalkEnd, { target: hero, yaw: 15, pitch: 6, fov: 46 });                                // ikuti sambil arc
  cam.hold(tWalkEnd, 0.35);                                                                      // diam sangat sebentar
  cam.shot(tWalkEnd + 0.9, { target: { obj: couch, offset: [0, 0.6, 0] }, yaw: -25, pitch: 14, dist: 3.2, fov: 44 }); // B: tunjukkan sofa
  cam.shot(tWalkEnd + 1.5, { target: { obj: couch, offset: [0, 0.5, 0] }, yaw: -30, pitch: 10, dist: 1.9, fov: 40, ease: 'inOutCubic' }); // zoom-in
  cam.fit(duration, { target: hero, yaw: -55, pitch: 4, fov: 44 });                               // C: kembali ke karakter
  // Cek cepat: cam.audit({ duration }) → { ok, issues } (framing semua karakter + pacing).

  return {
    update(t) { /* logika tambahan per frame (opsional) */ },
  };
}
