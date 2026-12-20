#!/usr/bin/env node
/**
 * RENDER SPEED test (catches drastic slowdowns) for Lite3D & Babylon.js at 1080p.
 *
 * Stress scene: 60 billboard sprites (clouds) very close to the camera,
 * 3 close-up characters, textured wall & floor, an ANIMATED textured poster
 * (texStatic:false) and a moving camera. Measures average time per frame
 * (excluding browser start & scene build). Passes when the average is
 * ≤ MAX_SEC_PER_FRAME - a loose bound that only catches gross slowdowns
 * (e.g. giant textures redrawn every frame), not machine-to-machine speed.
 *
 *   node tests/perftest.ts [--babylon] [--frames 12]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain, launchBrowser, openPlayer, saveJson, startServer, findBabylon } from '../scripts/common.ts';
import { main as timelineMain } from '../scripts/timeline.ts';

const MAX_SEC_PER_FRAME = 2.0;

// A scene with many expensive elements, deliberately close to the camera.
const SCENE = `export const meta = { mode: '3d', world: { sky: { top: '#7ec4ff', bottom: '#e9f6ff' }, ambient: 0.6, shadow: 0.2 } };
export default function (S) {
  const { W, cam, props } = S;
  const r = props.room(W, { w: 10, d: 10, h: 3.2, floorStyle: 'wood' });
  props.wallDecal(W, r.back, { x: 0, y: 0.8, size: [2.4, 1.6], static: false, draw: (ctx, t) => {
    ctx.fillStyle = '#20324f'; ctx.fillRect(-1.2, -1.6, 2.4, 1.6);
    for (let i = 0; i < 30; i++) { ctx.fillStyle = i % 2 ? '#ffd23f' : '#e0503a'; ctx.beginPath(); ctx.arc(-1.1 + ((i * 0.37 + t * 0.5) % 2.2), -0.2 - (i % 6) * 0.22, 0.08, 0, 7); ctx.fill(); }
  } });
  for (let i = 0; i < 60; i++) {
    const a = i * 2.399, rr = 0.6 + (i % 10) * 0.35;
    W.sprite({ pos: [Math.cos(a) * rr, 1.2 + (i % 5) * 0.2, 1.5 + Math.sin(a) * rr * 0.4], size: [1.6, 0.8], anchor: 'center', draw: (ctx) => {
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      for (const [x, y, q] of [[-0.45, 0, 0.3], [0, -0.12, 0.4], [0.45, 0, 0.3]]) { ctx.beginPath(); ctx.arc(x, y, q, 0, 7); ctx.fill(); }
    } });
  }
  for (const x of [-0.6, 0, 0.6]) W.character({ pos: [x, 0, 0], yaw: 0, style: { shirt: '#2f7fd1' } }).act([{ t: 0, pose: 'talk', speed: 1.5 }]);
  cam.shot(0, { target: [0, 1.4, 0], yaw: -20, pitch: 5, dist: 1.4, fov: 42 });
  cam.shot(S.duration, { target: [0.3, 1.3, 0], yaw: 25, pitch: 15, dist: 2.6, fov: 42 });
}
`;

/** Build a stress project for one backend inside `work`. */
async function makeProject(work: string, backend: string): Promise<string> {
  const project = path.join(work, `perf_${backend}`);
  fs.mkdirSync(path.join(project, 'scenes'), { recursive: true });

  saveJson(path.join(project, 'words.json'), []);
  fs.writeFileSync(path.join(project, 'scenes', 'stress.ts'), SCENE, 'utf8');
  saveJson(path.join(project, 'storyboard.json'), {
    title: 'perf', fps: 30, aspect: '9:16', resolution: '1080p',
    backend3d: backend,
    captionStyle: { enabled: false },
    scenes: [{ id: 'stress', file: 'scenes/stress.ts', start: 0 }],
  });

  const rc = await timelineMain(['build', project]);
  if (rc !== 0) throw new Error('timeline build failed');
  return project;
}

/** Average seconds per frame for each backend. */
export async function runPerf(work: string, requireBabylon = false, frames = 12): Promise<any> {
  const out: any = { max_sec_per_frame: MAX_SEC_PER_FRAME, backends: {}, ok: true, errors: [] };

  const backends = ['lite', ...((findBabylon() || requireBabylon) ? ['babylon'] : [])];

  for (const backend of backends) {
    const project = await makeProject(work, backend);
    const { server, port } = await startServer(project);

    let per: number;
    try {
      const browser = await launchBrowser();
      try {
        const { page } = await openPlayer(browser, port);

        // Warm-up frame builds the scene; timing starts after it.
        await page.evaluate((i: number) => (window as any).__frame(i, 0.9), 0);

        const t0 = Date.now();
        for (let i = 1; i <= frames; i++) {
          await page.evaluate((f: number) => (window as any).__frame(f, 0.9), i * 6);
        }
        per = (Date.now() - t0) / 1000 / frames;
      } finally {
        await browser.close();
      }
    } finally {
      server.close();
    }

    const ok = per <= MAX_SEC_PER_FRAME;
    out.backends[backend] = { sec_per_frame: Math.round(per * 1000) / 1000, ok };
    if (!ok) out.ok = false;
  }

  if (requireBabylon && !('babylon' in out.backends)) {
    out.ok = false;
    out.errors.push('Babylon.js tidak tersedia');
  }
  return out;
}

/** CLI entry used by sa.ts and by direct execution. */
export async function main(argv: string[] = []): Promise<number> {
  const requireBabylon = argv.includes('--babylon') || argv.includes('--three');
  const fi = argv.indexOf('--frames');
  const frames = fi >= 0 ? parseInt(argv[fi + 1] ?? '12', 10) : 12;

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa_perf_'));
  try {
    const res = await runPerf(work, requireBabylon, frames);
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => { console.error(e?.stack ?? String(e)); process.exit(1); },
  );
}
