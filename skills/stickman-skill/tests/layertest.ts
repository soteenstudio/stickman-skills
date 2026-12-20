#!/usr/bin/env node
/**
 * LAYER / draw-order (occlusion) accuracy test for the Lite3D and Babylon.js backends.
 *
 * Every case is a small scene with a fixed camera; the pixel color at the
 * center of the screen is compared with the color that SHOULD be visible.
 *
 *   char_on_floor       character on the floor, camera looking down → shirt visible (floor does not cover it)
 *   cylinder_solid      closed cylinder + box inside → cylinder skin visible (not see-through)
 *   sphere_solid        closed sphere + box inside → sphere skin visible
 *   occluder_front      solid box in front of the character's feet → box visible
 *   char_behind_wall    character behind a wall → wall visible (character does not "pierce" it)
 *   char_over_decal     character in front of a decal wall (poster) → character visible
 *   decal_bend_cylinder `bend` decal hugging a cylinder (a flat plane would float & cover the body)
 *   char_far_on_floor   character far from the floor center (floor center closer to camera) → shirt still visible
 *
 *   node tests/layertest.ts              test every available backend
 *   node tests/layertest.ts --babylon    require Babylon.js (fail when unavailable)
 *   node tests/layertest.ts --keep DIR   keep the project + per-case JPEGs in DIR for visual review
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain, findBabylon, launchBrowser, openPlayer, saveJson, startServer } from '../scripts/common.ts';
import { main as timelineMain } from '../scripts/timeline.ts';

// Shared scene header: flat gray sky, no handheld, no vignette.
const META = (shadow: number) => `export const meta = { mode: '3d', camera: { handheld: { amp: 0, rot: 0 } }, grade: { vignette: 0 },
  world: { sky: { top: '#808080', bottom: '#808080' }, ambient: 0.9, shadow: ${shadow} } };
const RED = { shirt: '#ff0000', shirtShade: false };
`;

interface Case { body: string; expect: 'red' | 'blue' | 'white'; shadow: number }

// body(S) → scene code; expect → color rule at screen center.
const CASES: Record<string, Case> = {
  char_on_floor: {
    expect: 'red', shadow: 0.22,
    body: `
  const { W, cam, props } = S;
  props.room(W, { w: 8, d: 8, h: 3, floor: '#c9b28c', floorStyle: 'wood' });
  W.character({ pos: [0, 0, 0], yaw: 0, style: RED });
  cam.shot(0, { target: [0, 0.8, 0], yaw: 20, pitch: 40, dist: 3.2 });
  cam.shot(S.duration + 1, { target: [0, 0.8, 0], yaw: 20, pitch: 40, dist: 3.2 });`,
  },
  cylinder_solid: {
    expect: 'white', shadow: 0,
    body: `
  const { W, cam } = S;
  W.cylinder({ r: 1, h: 3, anchor: 'center', rot: [0, 0, 90], pos: [0, 1.2, 0], color: '#ffffff', emissive: true, sides: 20 });
  W.box({ size: [0.6, 0.6, 0.6], anchor: 'center', pos: [0, 1.2, 0], color: '#00ff00', emissive: true });
  cam.shot(0, { target: [0, 1.2, 0], yaw: 10, pitch: 8, dist: 6 });
  cam.shot(S.duration + 1, { target: [0, 1.2, 0], yaw: 10, pitch: 8, dist: 6 });`,
  },
  sphere_solid: {
    expect: 'white', shadow: 0,
    body: `
  const { W, cam } = S;
  W.sphere({ r: 1, pos: [0, 1.2, 0], color: '#ffffff', emissive: true, wSeg: 18, hSeg: 12 });
  W.box({ size: [0.6, 0.6, 0.6], anchor: 'center', pos: [0, 1.2, 0], color: '#00ff00', emissive: true });
  cam.shot(0, { target: [0, 1.2, 0], yaw: -15, pitch: 12, dist: 6 });
  cam.shot(S.duration + 1, { target: [0, 1.2, 0], yaw: -15, pitch: 12, dist: 6 });`,
  },
  occluder_front: {
    expect: 'blue', shadow: 0.22,
    body: `
  const { W, cam, props } = S;
  props.room(W, { w: 8, d: 8, h: 3 });
  W.character({ pos: [0, 0, 0], yaw: 0, style: RED });
  W.box({ size: [1.4, 0.9, 0.3], pos: [0, 0, 0.6], color: '#0000ff', emissive: true });
  cam.shot(0, { target: [0, 0.45, 0.75], yaw: 0, pitch: 4, dist: 3 });
  cam.shot(S.duration + 1, { target: [0, 0.45, 0.75], yaw: 0, pitch: 4, dist: 3 });`,
  },
  char_behind_wall: {
    expect: 'blue', shadow: 0.22,
    body: `
  const { W, cam, props } = S;
  props.room(W, { w: 8, d: 8, h: 3 });
  W.character({ pos: [0, 0, -1.2], yaw: 0, style: RED });
  W.wall({ from: [-2.5, 0], to: [2.5, 0], h: 3, color: '#0050ff', texture: (ctx, t, o, w, h) => { ctx.fillStyle = '#0050ff'; ctx.fillRect(0, 0, w, h); } });
  cam.shot(0, { target: [0, 0.85, -1.2], yaw: 0, pitch: 5, dist: 4.5 });
  cam.shot(S.duration + 1, { target: [0, 0.85, -1.2], yaw: 0, pitch: 5, dist: 4.5 });`,
  },
  char_over_decal: {
    expect: 'red', shadow: 0.22,
    body: `
  const { W, cam, props } = S;
  const r = props.room(W, { w: 6, d: 6, h: 3 });
  props.wallDecal(W, r.back, { x: 0, y: 0.2, size: [2.4, 2.4], draw: (ctx) => { ctx.fillStyle = '#ffff00'; ctx.fillRect(-1.2, -2.4, 2.4, 2.4); } });
  W.character({ pos: [0, 0, -2.2], yaw: 0, style: RED });
  cam.shot(0, { target: [0, 0.82, -2.2], yaw: 0, pitch: 6, dist: 3.2 });
  cam.shot(S.duration + 1, { target: [0, 0.82, -2.2], yaw: 0, pitch: 6, dist: 3.2 });`,
  },
  char_far_on_floor: {
    expect: 'red', shadow: 0.22,
    body: `
  const { W, cam, props } = S;
  props.room(W, { w: 8, d: 8, h: 3, floor: '#c9b28c', floorStyle: 'wood' });
  W.character({ pos: [0, 0, -3], yaw: 0, style: RED });
  cam.shot(0, { target: [0, 0.8, -3], yaw: 0, pitch: 40, dist: 4 });
  cam.shot(S.duration + 1, { target: [0, 0.8, -3], yaw: 0, pitch: 40, dist: 4 });`,
  },
  decal_bend_cylinder: {
    expect: 'white', shadow: 0,
    body: `
  const { W, cam } = S;
  W.cylinder({ r: 0.6, h: 3, anchor: 'center', rot: [0, 0, 90], pos: [0, 1.2, 0], color: '#ffffff', emissive: true, sides: 48 });
  W.sprite({ mode: 'fixed', pos: [0, 1.2, 0.606], size: [1.0, 0.9], anchor: 'center', bend: { radius: 0.606, axis: 'x' },
    draw: (ctx) => { ctx.fillStyle = '#ff0000'; ctx.fillRect(-0.5, -0.9, 1.0, 0.9); } });
  cam.at(0, { pos: [0, 0.66, 3.228], target: [0, 1.651, 0.396], fov: 40 });
  cam.at(S.duration + 1, { pos: [0, 0.66, 3.228], target: [0, 1.651, 0.396], fov: 40 });`,
  },
};

type Rgb = [number, number, number];

const RULES: Record<string, (c: Rgb) => boolean> = {
  red: (c) => c[0] > 140 && c[0] > c[1] + 70 && c[0] > c[2] + 70,
  blue: (c) => c[2] > 140 && c[2] > c[0] + 70,
  white: (c) => Math.min(...c) > 200,
};

/** Build the layer-test project for one backend inside `dir`. */
async function makeProject(dir: string, backend: string): Promise<string> {
  const project = path.join(dir, `layer_${backend}`);
  fs.mkdirSync(path.join(project, 'scenes'), { recursive: true });

  saveJson(path.join(project, 'words.json'), []);

  const scenes: any[] = [];
  Object.entries(CASES).forEach(([name, c], i) => {
    fs.writeFileSync(path.join(project, 'scenes', `${name}.ts`),
      META(c.shadow) + 'export default function (S) {' + c.body + '\n}\n', 'utf8');
    scenes.push({ id: name, file: `scenes/${name}.ts`, start: i, transition: { type: 'cut' } });
  });

  saveJson(path.join(project, 'storyboard.json'), {
    title: 'layertest', fps: 30, aspect: '9:16', resolution: '720p',
    duration: Object.keys(CASES).length, // no audio needed - one second per case
    backend3d: backend,
    captionStyle: { enabled: false },
    grade: { vignette: 0 },
    scenes,
  });

  if (await timelineMain(['build', project]) !== 0) throw new Error('timeline build failed');
  return project;
}

export interface LayerOptions { requireBabylon?: boolean; keep?: string | null }

export async function runLayertest(work: string, opts: LayerOptions = {}): Promise<any> {
  const res: any = { backends: {}, ok: true, errors: [] };
  const backends = ['lite', ...((findBabylon() || opts.requireBabylon) ? ['babylon'] : [])];

  for (const backend of backends) {
    const project = await makeProject(work, backend);
    const { server, port } = await startServer(project);
    const out: any = {};

    try {
      const browser = await launchBrowser();
      try {
        const { page, logs } = await openPlayer(browser, port);

        let i = 0;
        for (const name of Object.keys(CASES)) {
          const c = CASES[name];
          try {
            const frame = i * 30 + 15; // middle of the scene

            // Render one frame and sample the median color of a 9x9 patch at
            // screen center - all inside the page, no image library needed.
            const probe = await page.evaluate(async (fi: number) => {
              const url = await (window as any).__frame(fi, 0.95);
              const im = new Image();
              im.src = url;
              await im.decode();
              const cv = document.createElement('canvas');
              cv.width = im.width;
              cv.height = im.height;
              const x = cv.getContext('2d', { willReadFrequently: true })!;
              x.drawImage(im, 0, 0);
              const data = x.getImageData(Math.floor(im.width / 2) - 4, Math.floor(im.height / 2) - 4, 9, 9).data;
              const ch: number[][] = [[], [], []];
              for (let p = 0; p < data.length; p += 4) {
                ch[0].push(data[p]); ch[1].push(data[p + 1]); ch[2].push(data[p + 2]);
              }
              const median = (a: number[]) => a.sort((m, n) => m - n)[a.length >> 1];
              return { url, rgb: ch.map(median) as number[] };
            }, frame);

            const used = await page.evaluate((sceneName: string) =>
              (window as any).__state.scenes.find((s: any) => s.sc.id === sceneName)?.inst?.backend || '?', name);

            const ok = RULES[c.expect](probe.rgb as Rgb) && (used === backend || backend === 'lite');
            out[name] = { ok, expect: c.expect, center_rgb: probe.rgb, backend: used };
            if (!ok) res.ok = false;

            // Keep the raw frame for visual review when asked.
            if (opts.keep) {
              fs.writeFileSync(path.join(opts.keep, `${backend}_${name}.jpg`),
                Buffer.from(String(probe.url).split(',', 2)[1] ?? '', 'base64'));
            }
          } catch (e) {
            out[name] = { ok: false, error: String(e).slice(0, 200) };
            res.ok = false;
            res.errors.push(`${backend}/${name}: ${e} | ${logs.slice(-3)}`);
          }
          i++;
        }
      } finally {
        await browser.close();
      }
    } finally {
      server.close();
    }
    res.backends[backend] = out;
  }

  if (opts.requireBabylon && !('babylon' in res.backends)) {
    res.ok = false;
    res.errors.push('Babylon.js tidak tersedia');
  }
  return res;
}

export async function main(argv: string[] = []): Promise<number> {
  const requireBabylon = argv.includes('--babylon') || argv.includes('--three');
  const ki = argv.indexOf('--keep');
  const keep = ki >= 0 ? argv[ki + 1] : null;

  const td = fs.mkdtempSync(path.join(os.tmpdir(), 'sa_layer_'));
  try {
    if (keep) fs.mkdirSync(keep, { recursive: true });
    const res = await runLayertest(keep ? path.resolve(keep) : td, { requireBabylon, keep: keep ? path.resolve(keep) : null });
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  } finally {
    fs.rmSync(td, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => { console.error(e?.stack ?? String(e)); process.exit(1); },
  );
}
