#!/usr/bin/env node
/**
 * Technical foundation self-test: 2D engine, 3D Lite3D, 3D Babylon.js (when
 * available), camera motion, audio sync (timeline + captions), 3 aspect
 * ratios, MP4 export + QC.
 *
 *   node specs/suite.ts              full test (720p, a few seconds)
 *   node specs/suite.ts --babylon    require the Babylon.js backend (CI)
 *   node specs/suite.ts --keep DIR   keep the test projects in DIR
 *   node specs/suite.ts --quick      skip the heavy sub-suites
 *
 * Also runs the layer/occlusion suites unless quick.
 * A mode only counts as passing if a frame was actually rendered and it
 * differs from an empty frame.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain, findBabylon, launchBrowser, openPlayer, saveJson, startServer, which } from '../pipeline/shared.ts';
import { main as timelineMain } from '../pipeline/cue.ts';
import { main as rasterMain } from '../pipeline/raster.ts';
import { main as muxMain } from '../pipeline/mux.ts';
import { main as inspectMain } from '../pipeline/inspect.ts';

// Two scene files exercising exactly what the suite measures.
const SCENE_2D = `export const meta = { mode: '2d' };
export default function (S) {
  const L = S.layer({ parallax: 1 });
  L.draw((ctx) => { S.props2d.ground2d(ctx, 300); S.props2d.house2d(ctx, 0, 300); });
  const c = L.character({ pos: [-250, 330], style: { shirt: '#e0503a' } });
  c.act([{ t: 0, pose: 'walk', speed: 1.5 }]); c.move([{ t: 0, v: [-250, 330] }, { t: S.duration, v: [150, 330] }]); c.turn([{ t: 0, v: 90 }]);
  S.cam.shot(0, { x: 0, y: 0, zoom: 1 }); S.cam.shot(S.duration, { x: 0, y: 100, zoom: 1.5 });
}`;

const SCENE_3D = `export const meta = { mode: '3d', world: { sky: { top: '#9fd0ff', bottom: '#eaf6ff' } } };
export default function (S) {
  const { W, cam, props } = S;
  const r = props.room(W, { w: 6, d: 6, h: 3 });
  props.windowOn(W, r.back, { x: 1, y: 1, size: [1.2, 1.1] });
  props.couch(W, { pos: [0, 0, -2.2] });
  const h = W.character({ pos: [0, 0, 0], yaw: 30, style: { shirt: '#2fa39a', hat: 'cap' } });
  h.act([{ t: 0, pose: 'wave' }]); h.talk([[0, S.duration]]);
  W.particles({ origin: [0, 1.5, 0], spread: [2, 1, 2], count: 30, velocity: [0, 0.3, 0], gravity: 0 });
  cam.shot(0, { target: h, yaw: -40, pitch: 10, dist: 3.5 });
  cam.shot(S.duration, { target: h, yaw: 40, pitch: 5, dist: 2.2 });
}`;

/** Build a small two-scene project (3D + 2D) for one backend. */
async function makeProject(dir: string, backend: string): Promise<string> {
  const project = path.join(dir, `proj_${backend}`);
  fs.mkdirSync(path.join(project, 'scenes'), { recursive: true });
  fs.mkdirSync(path.join(project, 'audio'), { recursive: true });

  // A short narration tone keeps the whole audio/export path realistic.
  let hasAudio = false;
  if (Boolean(which('ffmpeg'))) {
    const rc = await import('../pipeline/shared.ts').then(({ run }) => {
      try {
        run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=3',
          '-c:a', 'libmp3lame', path.join(project, 'audio', 'narration.mp3')], { check: true });
        return 0;
      } catch { return 1; }
    });
    hasAudio = rc === 0;
  }

  const words = 'Ini uji sinkron narasi dan kamera bergerak.'.split(/\s+/)
    .map((w, i) => ({ i, text: w, start: 0.2 + i * 0.4, end: 0.5 + i * 0.4 }));
  saveJson(path.join(project, 'words.json'), words);

  fs.writeFileSync(path.join(project, 'scenes', 'a.ts'), SCENE_3D, 'utf8');
  fs.writeFileSync(path.join(project, 'scenes', 'b.ts'), SCENE_2D, 'utf8');

  saveJson(path.join(project, 'storyboard.json'), {
    title: 'selftest', fps: 30, aspect: '9:16', resolution: '720p',
    ...(hasAudio ? { audio: 'audio/narration.mp3' } : { duration: 3 }),
    backend3d: backend,
    scenes: [
      { id: 'a', file: 'scenes/a.ts', startWord: 0 },
      { id: 'b', file: 'scenes/b.ts', start: 1.6, mode: '2d', transition: { type: 'whip', dur: 0.3 } },
    ],
  });

  await timelineMain(['captions', project]);
  await timelineMain(['build', project]);
  return project;
}

export interface SuiteOptions { quick?: boolean; requireBabylon?: boolean }

export async function runSelftest(work: string, opts: SuiteOptions = {}): Promise<any> {
  const res: any = {
    '2d': false, lite3d: false, babylon: false, camera_motion: false,
    aspects: {}, export_mp4: false, audio_sync: false, errors: [],
  };

  const backends = ['lite', ...((findBabylon() || opts.requireBabylon) ? ['babylon'] : [])];

  for (const backend of backends) {
    const project = await makeProject(work, backend);
    const { server, port } = await startServer(project);

    try {
      const browser = await launchBrowser();
      try {
        const { page, logs } = await openPlayer(browser, port);
        try {
          // Render three probe frames and measure them in-page.
          const probe = await page.evaluate(async () => {
            const grab = async (i: number) => {
              const url = await (window as any).__frame(i, 0.9);
              const im = new Image();
              im.src = url;
              await im.decode();
              const c = document.createElement('canvas');
              c.width = im.width;
              c.height = im.height;
              const x = c.getContext('2d', { willReadFrequently: true })!;
              x.drawImage(im, 0, 0);
              return { data: x.getImageData(0, 0, im.width, im.height).data, w: im.width, h: im.height };
            };
            const std = (d: Uint8ClampedArray) => {
              let n = 0, s = 0, s2 = 0;
              for (let i = 0; i < d.length; i += 4) {
                for (let k = 0; k < 3; k++) { const v = d[i + k]; n++; s += v; s2 += v * v; }
              }
              const mean = s / n;
              return Math.sqrt(Math.max(0, s2 / n - mean * mean));
            };
            const a0 = await grab(6);
            const used = (window as any).__state.scenes[0].inst.backend;
            const a1 = await grab(40);
            const b0 = await grab(70);
            let diff = 0, count = 0;
            for (let i = 0; i < a0.data.length; i += 4) {
              for (let k = 0; k < 3; k++) { diff += Math.abs(a0.data[i + k] - a1.data[i + k]); count++; }
            }
            return { s0: std(a0.data), sb: std(b0.data), moved: diff / count, used, size: [a0.w, a0.h] };
          });

          const ok3d = probe.s0 > 10 && probe.used === backend;
          if (backend === 'lite') res.lite3d = ok3d;
          else res.babylon = ok3d;

          res['2d'] = res['2d'] || probe.sb > 10;
          res.camera_motion = res.camera_motion || probe.moved > 3;

          if (backend === 'babylon' && probe.used !== 'babylon') {
            res.errors.push(`babylon diminta tetapi dipakai ${probe.used}: ${logs.filter((l) => /babylon/i.test(l)).slice(0, 2)}`);
          }

          // Aspect ratios (Lite3D only, as before).
          if (backend === 'lite' && !opts.quick) {
            for (const asp of ['16:9', '1:1']) {
              try {
                const [w, h] = asp === '16:9' ? [1280, 720] : [720, 720];
                const second = await openPlayer(browser, port, w, h);
                const info = await second.page.evaluate(async () => {
                  const url = await (window as any).__frame(20, 0.9);
                  const im = new Image();
                  im.src = url;
                  await im.decode();
                  const c = document.createElement('canvas');
                  c.width = im.width;
                  c.height = im.height;
                  const x = c.getContext('2d', { willReadFrequently: true })!;
                  x.drawImage(im, 0, 0);
                  const d = x.getImageData(0, 0, im.width, im.height).data;
                  let n = 0, s = 0, s2 = 0;
                  for (let i = 0; i < d.length; i += 4) {
                    for (let k = 0; k < 3; k++) { const v = d[i + k]; n++; s += v; s2 += v * v; }
                  }
                  const mean = s / n;
                  return { std: Math.sqrt(Math.max(0, s2 / n - mean * mean)), w: im.width, h: im.height };
                });
                res.aspects[asp] = info.std > 10 && info.w === w && info.h === h;
              } catch (e) {
                res.aspects[asp] = false;
                res.errors.push(`aspect ${asp}: ${e}`);
              }
            }
            res.aspects['9:16'] = res.lite3d;
          }
        } catch (e) {
          res.errors.push(`${backend}: ${e} | ${logs.slice(-5)}`);
        }
      } finally {
        await browser.close();
      }
    } finally {
      server.close();
    }

    // Full export path once, on Lite3D.
    if (backend === 'lite') {
      try {
        const r1 = await rasterMain([project]);
        const r2 = await muxMain([project]);
        const r3 = await inspectMain([project]);
        const report = JSON.parse(fs.readFileSync(path.join(project, 'render', 'qc', 'qc_report.json'), 'utf8'));
        res.export_mp4 = r1 === 0 && r2 === 0 && report?.info?.codec === 'h264';
        res.audio_sync = r3 === 0 && report?.info?.audio_streams === 1;
        res.qc = { ok: report?.ok, issues: report?.issues };
      } catch (e) {
        res.errors.push(`render/encode/qc: ${e}`);
      }
    }
  }

  if (opts.quick) return res;

  // ---- deeper suites ----
  try {
    const { runLayertest } = await import('./layers.ts');
    const lt = await runLayertest(path.join(work, 'layers'), { requireBabylon: opts.requireBabylon });
    res.layers = lt.ok;
    res.layer_cases = Object.fromEntries(Object.entries(lt.backends).map(([be, o]: [string, any]) =>
      [be, Object.fromEntries(Object.entries(o).map(([k, v]: [string, any]) => [k, v.ok]))]));
    if (!lt.ok) res.errors.push(`layertest gagal: ${JSON.stringify(res.layer_cases)}`);

    const { runSharp } = await import('./sharpness.ts');
    const sh = await runSharp(path.join(work, 'sharp'), { requireBabylon: opts.requireBabylon });
    res.sharp = sh.ok;
    res.sharp_cases = Object.fromEntries(Object.entries(sh.backends).map(([be, o]: [string, any]) =>
      [be, Object.fromEntries(Object.entries(o).map(([k, v]: [string, any]) => [k, v.edge_px]))]));
    if (!sh.ok) res.errors.push(`sharptest (buram) gagal: ${JSON.stringify(res.sharp_cases)}`);

    const { runGait } = await import('./gait.ts');
    const gt = await runGait();
    res.gait = gt.ok;
    if (!gt.ok) res.errors.push(`gaittest (jalan melayang/meluncur) gagal: ${JSON.stringify(gt)}`);

    const { runHold } = await import('./grasp.ts');
    const ht = await runHold();
    res.hold = ht.ok;
    if (!ht.ok) res.errors.push(`holdtest (tangan memegang/meraih, papan, kepala/rambut) gagal: ${JSON.stringify(ht)}`);

    const { runPerf } = await import('./speed.ts');
    const pf = await runPerf(path.join(work, 'perf'), opts.requireBabylon);
    res.perf = pf.ok;
    res.perf_sec_per_frame = Object.fromEntries(Object.entries(pf.backends).map(([be, v]: [string, any]) => [be, v.sec_per_frame]));
    if (!pf.ok) res.errors.push(`perftest (render terlalu lambat) gagal: ${JSON.stringify(res.perf_sec_per_frame)}`);

    if (findBabylon()) {
      const { runCompare } = await import('./parity.ts');
      const lc = await runCompare(path.join(work, 'compare'), { n: 20, seed: 5 });
      res.layer_compare = lc.summary;
      if (!lc.ok) { res.layers = false; res.errors.push(`layercompare (layer terbalik) gagal: ${JSON.stringify(lc.summary)}`); }
    }

    const { runFuzz } = await import('./fuzz.ts');
    const fz = await runFuzz(path.join(work, 'fuzz'), { n: 40, seed: 7, requireBabylon: opts.requireBabylon });
    res.layer_fuzz = Object.fromEntries(Object.entries(fz.backends).map(([be, v]: [string, any]) => [be, `${v.passed}/${v.total}`]));
    if (!fz.ok) {
      res.layers = false;
      res.errors.push(`layerfuzz gagal: ${JSON.stringify(Object.entries(fz.backends).filter(([, v]: [string, any]) => v.fails.length > 0).map(([be, v]: [string, any]) => [be, v.fails.slice(0, 3)]))}`);
    }
  } catch (e) {
    res.layers = false;
    res.errors.push(`layertest: ${e}`);
  }

  return res;
}

export async function main(argv: string[] = []): Promise<number> {
  const requireBabylon = argv.includes('--babylon') || argv.includes('--three');
  const quick = argv.includes('--quick');
  const ki = argv.indexOf('--keep');
  const keep = ki >= 0 ? argv[ki + 1] : null;

  const workDir = keep ? path.resolve(keep) : fs.mkdtempSync(path.join(os.tmpdir(), 'sa_selftest_'));
  try {
    if (keep) fs.mkdirSync(workDir, { recursive: true });
    const res = await runSelftest(workDir, { quick, requireBabylon });
    console.log(JSON.stringify(res, null, 2));

    const ok = res['2d'] && res.lite3d && res.export_mp4 && res.audio_sync
      && (res.layers ?? true) && (res.sharp ?? true) && (res.perf ?? true)
      && (res.gait ?? true) && (res.hold ?? true)
      && (res.babylon || !requireBabylon);
    return ok ? 0 : 1;
  } finally {
    if (!keep) fs.rmSync(workDir, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => { console.error(e?.stack ?? String(e)); process.exit(1); },
  );
}
