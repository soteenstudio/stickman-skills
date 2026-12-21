/**
 * Engine-side quality tests (camera framing / spatial grounding).
 * Runs INSIDE the browser page, where `.js` imports map to the TypeScript
 * sources served by the dev server. `specs/qa.ts` imports this module over
 * HTTP - never from Node (Node cannot resolve the engine's `.js` imports).
 */

import { createWorld } from '../src/space/scene.js';
import { createCamera3D, fitDistance } from '../src/view/camera.js';
import { drawCaptions } from '../src/text/overlay.js';

const results: Array<{ name: string; ok: boolean; error?: string }> = [];

function test(name: string, fn: () => void): void {
  try { fn(); results.push({ name, ok: true }); }
  catch (e) { results.push({ name, ok: false, error: String((e as Error)?.message ?? e) }); }
}

function expect(cond: unknown, message: string): void {
  if (!cond) throw new Error(message);
}

export function runEngineQa(): any {
  results.length = 0;

  test('camera: fit distance keeps the subject inside', () => {
    const world = createWorld({});
    const hero = world.character({ id: 'hero', pos: [0, 0, 0], height: 1.7 });
    const cam = createCamera3D(world, { aspect: 9 / 16 });
    cam.fit(0, { target: hero, fov: 45 });
    cam.fit(2, { target: hero, fov: 45, yaw: 12 });
    const audit = cam.audit({ duration: 2 });
    expect(audit.ok, JSON.stringify(audit.issues));
  });
  test('camera: fit math is monotonic', () => {
    expect(fitDistance(1.7, 45, 0.2) > fitDistance(1.7, 45, 0.1), 'margin besar harus lebih jauh');
    expect(fitDistance(1.7, 30, 0.1) > fitDistance(1.7, 60, 0.1), 'fov sempit harus lebih jauh');
  });
  test('camera: too-close shot clips the head/feet', () => {
    const world = createWorld({});
    const hero = world.character({ id: 'hero', pos: [0, 0, 0], height: 1.7 });
    const cam = createCamera3D(world, { aspect: 9 / 16 });
    cam.shot(0, { target: hero, yaw: 0, pitch: 0, dist: 0.8, fov: 45 });
    cam.shot(2, { target: hero, yaw: 0, pitch: 0, dist: 0.8, fov: 45 });
    const audit = cam.audit({ duration: 2 });
    expect(audit.issues.some((i) => i.code === 'frame.clip.top' || i.code === 'frame.clip.bottom'), JSON.stringify(audit.issues));
  });
  test('camera: a 0.1s segment is rejected', () => {
    const world = createWorld({});
    const hero = world.character({ id: 'hero', pos: [0, 0, 0], height: 1.7 });
    const cam = createCamera3D(world, { aspect: 9 / 16 });
    cam.shot(0, { target: hero, yaw: 0, pitch: 0, dist: 5, fov: 45 });
    cam.shot(0.1, { target: hero, yaw: 40, pitch: 0, dist: 5, fov: 45 });
    const audit = cam.audit({ duration: 2 });
    expect(audit.issues.some((i) => i.code === 'camera.segment.short'), JSON.stringify(audit.issues));
  });
  test('camera: cut holds A then jumps to B', () => {
    const world = createWorld({});
    const a = world.character({ id: 'a', pos: [-3, 0, 0], height: 1.2 });
    const b = world.character({ id: 'b', pos: [3, 0, 0], height: 1.2 });
    const cam = createCamera3D(world, { aspect: 9 / 16 });
    cam.fit(0, { target: a });
    cam.fit(1, { target: b, cut: true });
    cam.fit(2, { target: b, yaw: 10 });
    const before = cam.sample(0.5);
    const at = cam.sample(1.0);
    expect(Math.abs(before.target[0] - (-3)) < 0.01, JSON.stringify(before.target));
    expect(Math.abs(at.target[0] - 3) < 0.01, JSON.stringify(at.target));
    const audit = cam.audit({ duration: 2 });
    expect(!audit.issues.some((i) => i.code === 'camera.target.jump'), JSON.stringify(audit.issues));
  });

  test('expression: blends instead of snapping', () => {
    const world = createWorld({});
    const hero = world.character({ id: 'hero', pos: [0, 0, 0], expr: { eyes: 'normal', mouth: 'flat' } });
    hero.face([{ t: 1, eyes: 'wide', mouth: 'o', look: [1, 0], blend: 0.4 }]);
    const mid = hero.exprAt(1.2);
    const after = hero.exprAt(1.5);
    expect(mid.look[0] > 0 && mid.look[0] < 1, `look=${JSON.stringify(mid.look)}`);
    expect(after.look[0] === 1 && after.eyes === 'wide', JSON.stringify(after));
  });
  test('expression: flicker keys are merged', () => {
    const world = createWorld({});
    const hero = world.character({ id: 'hero', pos: [0, 0, 0] });
    hero.face([{ t: 1, eyes: 'wide' }, { t: 1.02, eyes: 'happy' }]);
    expect(hero.faces.filter((f) => f.t > 0).length === 1, JSON.stringify(hero.faces.map((f) => f.t)));
  });

  test('caption: speaker color is rendered', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 240; canvas.height = 240;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    drawCaptions(ctx, 240, 240, 0.2, [{ text: 'HALO', start: 0, end: 1, speaker: 'anak' }],
      { colors: { anak: '#ff0000' }, pop: 0.01 });
    const data = ctx.getImageData(0, 0, 240, 240).data;
    let red = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 150 && data[i + 1] < 90 && data[i + 2] < 90) red++;
    }
    expect(red > 0, 'tidak ada piksel merah - warna speaker tidak terpakai');
  });

  test('style: expression outside the sheet vocabulary is rejected', () => {
    const world = createWorld({});
    const hero = world.character({ id: 'hero', pos: [0, 0, 0] });
    hero.face([{ t: 1, eyes: 'star' }]);
    const lock = { character: { eyes: ['normal', 'happy'], headShape: ['bean'], body: ['shirt'], hairForbidden: ['strands'] } };
    const audit = world.auditStyle(lock);
    expect(!audit.ok && audit.issues.some((i) => i.code === 'style.eyes'), JSON.stringify(audit.issues));
  });
  test('style: reference-conforming character passes', () => {
    const world = createWorld({});
    const hero = world.character({ id: 'hero', pos: [0, 0, 0], style: { hair: 'short', headShape: 'bean', body: 'shirt' } });
    hero.face([{ t: 1, eyes: 'happy', mouth: 'grin' }]);
    const lock = { character: { eyes: ['normal', 'happy'], mouth: ['flat', 'grin'], headShape: ['bean'], body: ['shirt'], hairForbidden: ['strands'] } };
    const audit = world.auditStyle(lock);
    expect(audit.ok, JSON.stringify(audit.issues));
  });

  test('spatial: grounded object passes', () => {
    const world = createWorld({});
    world.plane({ size: [10, 10] });
    world.box({ id: 'crate', size: [1, 1, 1], pos: [0, 0, 0] });
    const audit = world.audit();
    expect(audit.ok, JSON.stringify(audit.issues));
  });
  test('spatial: floating object is detected and anchored', () => {
    const world = createWorld({});
    world.plane({ size: [10, 10] });
    const box = world.box({ id: 'crate', size: [1, 1, 1], pos: [0, 2, 0] });
    const audit = world.audit();
    expect(audit.issues.some((i) => i.code === 'spatial.floating' && i.text === 'crate'), JSON.stringify(audit.issues));
    world.anchor(box);
    expect(Math.abs(box.pos[1]) < 1e-6, `pos=${box.pos[1]}`);
  });
  test('spatial: sunk object is detected', () => {
    const world = createWorld({});
    world.plane({ size: [10, 10] });
    world.box({ id: 'table', size: [1, 0.2, 1], pos: [3, 0, 0] });
    world.box({ id: 'cup', size: [0.3, 0.3, 0.3], pos: [3, 0.05, 0] });
    const audit = world.audit();
    expect(audit.issues.some((i) => i.code === 'spatial.sunk' && i.text === 'cup'), JSON.stringify(audit.issues));
  });

  const failed = results.filter((r) => !r.ok);
  return { ok: failed.length === 0, passed: results.length - failed.length, total: results.length, failures: failed, results };
}
