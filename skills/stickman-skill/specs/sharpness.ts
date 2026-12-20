#!/usr/bin/env node
/**
 * SHARPNESS (anti-blur) test for Lite3D & Babylon.js at a 1080p render.
 *
 * Each case shows one object very close to the camera (close-up) containing
 * hard black/white edges:
 *   char_closeup        character face/head fills the screen
 *   char_extreme        extreme close-up (head bigger than the screen)
 *   sprite_fixed        striped poster/decal (W.sprite mode 'fixed')
 *   sprite_billboard    striped billboard sprite
 *   wall_texture        striped textured wall
 *   char_far            small character in the distance (must stay sharp, not mushy)
 *
 * Metric: width of the edge transition (pixels between dark < 60 and bright > 195)
 * measured on many horizontal scan lines, then the median. A sharp vector image
 * is ≈ 1-2 px; a 4x upscaled texture is ≈ 4-6 px.
 * Passes when the median is ≤ MAX_EDGE_PX for every case.
 *
 *   node specs/sharpness.ts [--babylon] [--keep DIR] [--res 1080p]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain, findBabylon, launchBrowser, openPlayer, saveJson, startServer } from '../pipeline/shared.ts';
import { main as timelineMain } from '../pipeline/cue.ts';

const MAX_EDGE_PX = 2.6;

// Shared header: pure white world, no handheld, no shadow, no vignette.
const META = `export const meta = { mode: '3d', camera: { handheld: { amp: 0, rot: 0 } }, grade: { vignette: 0 },
  world: { sky: { top: '#ffffff', bottom: '#ffffff' }, ambient: 1, shadow: 0 } };
const STRIPES = (w, h) => (ctx) => { ctx.fillStyle = '#ffffff'; ctx.fillRect(-w / 2, -h, w, h); ctx.fillStyle = '#000000';
  for (let i = 0; i < 12; i++) { ctx.save(); ctx.translate(-w / 2 + (i + 0.5) * w / 12, -h / 2); ctx.rotate(0.35); ctx.fillRect(-w / 60, -h, w / 30, h * 2); ctx.restore(); } };
`;

// Each body uses `W` and `cam` from S.
const CASES: Record<string, string> = {
  char_closeup: `
  W.character({ pos: [0, 0, 0], yaw: 0, shadow: false, style: { shirt: '#000000', shirtShade: false } });
  cam.at(0, { pos: [0, 1.45, 1.1], target: [0, 1.4, 0], fov: 40 }); cam.at(S.duration + 1, { pos: [0, 1.45, 1.1], target: [0, 1.4, 0], fov: 40 });`,

  char_extreme: `
  W.character({ pos: [0, 0, 0], yaw: 0, shadow: false, style: { shirt: '#000000', shirtShade: false } });
  cam.at(0, { pos: [0.05, 1.42, 0.55], target: [0.05, 1.42, 0], fov: 40 }); cam.at(S.duration + 1, { pos: [0.05, 1.42, 0.55], target: [0.05, 1.42, 0], fov: 40 });`,

  sprite_fixed: `
  W.sprite({ mode: 'fixed', pos: [0, 1, 0], size: [2, 2], anchor: 'center', draw: STRIPES(2, 2) });
  cam.at(0, { pos: [0, 1, 1.4], target: [0, 1, 0], fov: 40 }); cam.at(S.duration + 1, { pos: [0, 1, 1.4], target: [0, 1, 0], fov: 40 });`,

  sprite_billboard: `
  W.sprite({ pos: [0, 1, 0], size: [2, 2], anchor: 'center', draw: STRIPES(2, 2) });
  cam.at(0, { pos: [0, 1, 1.4], target: [0, 1, 0], fov: 40 }); cam.at(S.duration + 1, { pos: [0, 1, 1.4], target: [0, 1, 0], fov: 40 });`,

  wall_texture: `
  W.wall({ from: [-3, 0], to: [3, 0], h: 3, emissive: true, outline: false, color: '#ffffff', texture: (ctx, t, o, w, h) => {
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h); ctx.fillStyle = '#000000';
    for (let i = 0; i < 40; i++) { ctx.save(); ctx.translate((i + 0.5) * w / 40, h / 2); ctx.rotate(0.35); ctx.fillRect(-w / 400, -h, w / 200, h * 2); ctx.restore(); } } });
  cam.at(0, { pos: [0, 1.5, 1.1], target: [0, 1.5, 0], fov: 40 }); cam.at(S.duration + 1, { pos: [0, 1.5, 1.1], target: [0, 1.5, 0], fov: 40 });`,

  char_far: `
  for (let i = -3; i <= 3; i++) W.character({ pos: [i * 0.9, 0, -2], yaw: 0, shadow: false, style: { shirt: '#000000', shirtShade: false } });
  cam.at(0, { pos: [0, 1.0, 7], target: [0, 0.9, -2], fov: 40 }); cam.at(S.duration + 1, { pos: [0, 1.0, 7], target: [0, 0.9, -2], fov: 40 });`,
};

/** Build the sharpness project for one backend. */
async function makeProject(dir: string, backend: string, res: string): Promise<string> {
  const project = path.join(dir, `sharp_${backend}`);
  fs.mkdirSync(path.join(project, 'scenes'), { recursive: true });
  saveJson(path.join(project, 'words.json'), []);

  const scenes: any[] = [];
  let i = 0;
  for (const [name, body] of Object.entries(CASES)) {
    fs.writeFileSync(path.join(project, 'scenes', `${name}.ts`),
      META + `export default function (S) {\n  const { W, cam } = S;` + body + '\n}\n', 'utf8');
    scenes.push({ id: name, file: `scenes/${name}.ts`, start: i, transition: { type: 'cut' } });
    i++;
  }

  saveJson(path.join(project, 'storyboard.json'), {
    title: 'sharptest', fps: 30, aspect: '9:16', resolution: res,
    duration: Object.keys(CASES).length, // no audio needed
    backend3d: backend,
    captionStyle: { enabled: false },
    grade: { vignette: 0 },
    scenes,
  });

  if (await timelineMain(['build', project]) !== 0) throw new Error('timeline build failed');
  return project;
}

export interface SharpOptions {
  requireBabylon?: boolean;
  keep?: string | null;
  res?: string;
}

export async function runSharp(work: string, opts: SharpOptions = {}): Promise<any> {
  const res = opts.res ?? '1080p';
  const out: any = { max_edge_px: MAX_EDGE_PX, backends: {}, ok: true, errors: [] };
  const backends = ['lite', ...((findBabylon() || opts.requireBabylon) ? ['babylon'] : [])];

  for (const backend of backends) {
    const project = await makeProject(work, backend, res);
    const { server, port } = await startServer(project);
    const perCase: any = {};

    try {
      const browser = await launchBrowser();
      try {
        const { page } = await openPlayer(browser, port);

        let i = 0;
        for (const name of Object.keys(CASES)) {
          // Render the middle frame and measure edge widths entirely in-page
          // (no image library needed in Node).
          const probe = await page.evaluate(async (frame: number) => {
            const url = await (window as any).__frame(frame, 1.0);
            const im = new Image();
            im.src = url;
            await im.decode();

            const c = document.createElement('canvas');
            c.width = im.width;
            c.height = im.height;
            const x = c.getContext('2d', { willReadFrequently: true })!;
            x.drawImage(im, 0, 0);
            const { width: w, height: h } = im;
            const data = x.getImageData(0, 0, w, h).data;

            // Grayscale (luma) buffer.
            const gray = new Float32Array(w * h);
            for (let p = 0, q = 0; p < data.length; p += 4, q++) {
              gray[q] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
            }

            const widths: number[] = [];
            const step = Math.max(1, Math.floor(h / 120));
            for (let y = Math.floor(h * 0.1); y < Math.floor(h * 0.9); y += step) {
              let state: number | null = null;
              let start = 0;
              for (let xx = 0; xx < w; xx++) {
                const v = gray[y * w + xx];
                const cls = v < 60 ? 0 : v > 195 ? 2 : 1;
                if (cls === 1) continue;
                if (state !== null && cls !== state) {
                  const n = xx - start - 1; // transition pixels between classes
                  if (n <= 12) widths.push(n);
                }
                state = cls;
                start = xx;
              }
            }
            widths.sort((a, b) => a - b);
            return { url, edge: widths.length < 10 ? null : widths[widths.length >> 1] };
          }, i * 30 + 15);

          if (opts.keep) {
            fs.writeFileSync(path.join(opts.keep, `${backend}_${name}.jpg`),
              Buffer.from(String(probe.url).split(',', 2)[1] ?? '', 'base64'));
          }

          const ok = probe.edge !== null && probe.edge <= MAX_EDGE_PX;
          perCase[name] = { ok, edge_px: probe.edge };
          if (!ok) out.ok = false;
          i++;
        }
      } finally {
        await browser.close();
      }
    } finally {
      server.close();
    }
    out.backends[backend] = perCase;
  }

  if (opts.requireBabylon && !('babylon' in out.backends)) {
    out.ok = false;
    out.errors.push('Babylon.js tidak tersedia');
  }
  return out;
}

export async function main(argv: string[] = []): Promise<number> {
  const requireBabylon = argv.includes('--babylon') || argv.includes('--three');
  const ki = argv.indexOf('--keep');
  const keep = ki >= 0 ? argv[ki + 1] : null;
  const ri = argv.indexOf('--res');
  const res = ri >= 0 ? (argv[ri + 1] ?? '1080p') : '1080p';

  const td = fs.mkdtempSync(path.join(os.tmpdir(), 'sa_sharp_'));
  try {
    const work = keep ? path.resolve(keep) : td;
    if (keep) fs.mkdirSync(work, { recursive: true });
    const result = await runSharp(work, { requireBabylon, keep: keep ? work : null, res });
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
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
