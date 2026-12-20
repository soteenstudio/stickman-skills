#!/usr/bin/env node
/**
 * FULL-SCREEN layer parity test: Lite3D compared with Babylon.js (the GPU
 * depth buffer is the per-pixel ground truth).
 *
 * The same random scene (floor, walls, partition, boxes, cylinder, sphere,
 * characters, an occluder on the line of sight; see specs/fuzz.ts) is rendered
 * by both backends with a unique flat color per object. Every pixel is
 * classified to its nearest color; pixels near a color edge (≤ 3 px,
 * antialiasing/outline) are ignored. The percentage of pixels whose object
 * DIFFERS = draw-order error (an object covering one that should be in front).
 *
 *   node specs/parity.ts [--n 40 --seed 5] [--keep DIR] [--max-err 0.5]
 *
 * Passes when every case is wrong by ≤ --max-err percent of pixels.
 * Requires Babylon.js as the reference.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain, findBabylon, launchBrowser, openPlayer, startServer } from '../pipeline/shared.ts';
import { rng } from '../src/lib/num.ts';
import { genCase, makeProject, SKY } from './fuzz.ts';

const COMPARE_W = 360;
const COMPARE_H = 640;

/** Camera-valid random cases with |pitch| ≤ 38° (character view matches across backends). */
function genCases(n: number, seed: number): any[] {
  const next = rng(seed);
  const out: any[] = [];
  let guard = 0;
  while (out.length < n && guard++ < n * 200) {
    const c = genCase(next, out.length);
    const o = c.cam;
    if (o[1] < 0.15 || o[2] < -4.8 || Math.abs(o[0]) > 6.8 || Math.abs(o[2]) > 6.8) continue;

    let ok = true;
    for (const ob of c.objs) {
      if (ob.kind === 'char') {
        const ang = Math.atan2(Math.abs(o[1] - 0.9), Math.hypot(o[0] - ob.pos[0], o[2] - ob.pos[2])) * 180 / Math.PI;
        if (ang > 38) ok = false;
      }
      if (ob.kind === 'box' && [0, 1, 2].every((i) => ob.min[i] - 0.15 < o[i] && o[i] < ob.max[i] + 0.15)) ok = false;
      if (ob.kind === 'sphere' && Math.hypot(o[0] - ob.c[0], o[1] - ob.c[1], o[2] - ob.c[2]) < ob.r + 0.15) ok = false;
      if (ob.kind === 'cyl') {
        const ai = ob.axis === 'y' ? 1 : 0;
        const pi = [0, 1, 2].filter((i) => i !== ai);
        if (Math.abs(o[ai] - ob.c[ai]) < ob.h / 2 + 0.15
          && Math.hypot(o[pi[0]] - ob.c[pi[0]], o[pi[1]] - ob.c[pi[1]]) < ob.r + 0.15) ok = false;
      }
    }
    if (!ok) continue;
    c.idx = out.length;
    out.push(c);
  }
  return out;
}

/** Render every case of one backend and return the frame data URLs. */
async function renderAll(work: string, backend: string, cases: any[]): Promise<string[]> {
  const project = await makeProject(work, backend, cases);
  const { server, port } = await startServer(project);
  const urls: string[] = [];
  try {
    const browser = await launchBrowser();
    try {
      const { page } = await openPlayer(browser, port);
      for (const c of cases) {
        urls.push(await page.evaluate(async (frame: number) => (window as any).__frame(frame, 1.0), c.idx * 30 + 15));
      }
    } finally {
      await browser.close();
    }
  } finally {
    server.close();
  }
  return urls;
}

/**
 * Compare two frames in a browser page: classify pixels to the nearest
 * palette color, ignore pixels near class edges, and return the percentage
 * of wrongly covered pixels. A side-by-side diff image is produced on `keep`.
 */
async function compare(page: any, urlLite: string, urlBabylon: string, cols: string[], keep: boolean): Promise<{ errPct: number; diffUrl: string | null }> {
  return page.evaluate(async ({ urlLite, urlBabylon, cols, keep, CW, CH }) => {
    const load = async (url: string) => {
      const im = new Image();
      im.src = url;
      await im.decode();
      const c = document.createElement('canvas');
      c.width = CW;
      c.height = CH;
      const x = c.getContext('2d', { willReadFrequently: true })!;
      x.drawImage(im, 0, 0, CW, CH);
      return x.getImageData(0, 0, CW, CH).data;
    };

    const hexrgb = (hex: string) => {
      const h = hex.replace('#', '');
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    };
    const palette = [...cols.map(hexrgb), [0, 0, 0], [255, 255, 255], [238, 238, 238]];

    const a = await load(urlLite);
    const b = await load(urlBabylon);
    const n = CW * CH;

    const classify = (data: Uint8ClampedArray) => {
      const cls = new Int32Array(n);
      for (let i = 0; i < n; i++) {
        const r = data[i * 4], g = data[i * 4 + 1], bl = data[i * 4 + 2];
        let best = -1, bestD = Infinity;
        for (let k = 0; k < palette.length; k++) {
          const dr = r - palette[k][0], dg = g - palette[k][1], db = bl - palette[k][2];
          const d = dr * dr + dg * dg + db * db;
          if (d < bestD) { bestD = d; best = k; }
        }
        cls[i] = bestD > 3600 ? -1 : best; // > 60^2 → unknown
      }
      return cls;
    };

    const cl = classify(a);
    const ct = classify(b);

    // Edge mask: pixels adjacent to a different class, dilated 3 times.
    const edges = (c: Int32Array) => {
      let e = new Uint8Array(n);
      for (let y = 1; y < CH; y++) {
        for (let x = 0; x < CW; x++) {
          const i = y * CW + x;
          if (c[i] !== c[i - CW]) { e[i] = 1; e[i - CW] = 1; }
        }
      }
      for (let y = 0; y < CH; y++) {
        for (let x = 1; x < CW; x++) {
          const i = y * CW + x;
          if (c[i] !== c[i - 1]) { e[i] = 1; e[i - 1] = 1; }
        }
      }
      for (let it = 0; it < 3; it++) {
        const e2 = e.slice();
        for (let y = 0; y < CH; y++) {
          for (let x = 0; x < CW; x++) {
            const i = y * CW + x;
            if (!e[i]) continue;
            if (y > 0) e2[i - CW] = 1;
            if (y < CH - 1) e2[i + CW] = 1;
            if (x > 0) e2[i - 1] = 1;
            if (x < CW - 1) e2[i + 1] = 1;
          }
        }
        e = e2;
      }
      return e;
    };

    const eL = edges(cl), eB = edges(ct);
    const nc = cols.length;

    let maskCount = 0, wrongCount = 0;
    const wrongMask = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const inMask = !(eL[i] || eB[i]) && cl[i] >= 0 && ct[i] >= 0 && cl[i] < nc && ct[i] < nc;
      if (!inMask) continue;
      maskCount++;
      if (cl[i] !== ct[i]) { wrongCount++; wrongMask[i] = 1; }
    }

    let diffUrl: string | null = null;
    if (keep) {
      const out = document.createElement('canvas');
      out.width = CW * 3;
      out.height = CH;
      const ox = out.getContext('2d')!;
      const put = (data: Uint8ClampedArray, dx: number) => {
        const tmp = document.createElement('canvas');
        tmp.width = CW; tmp.height = CH;
        tmp.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(data), CW, CH), 0, 0);
        ox.drawImage(tmp, dx, 0);
      };
      put(a, 0);
      put(b, CW);
      const diff = new Uint8ClampedArray(a);
      for (let i = 0; i < n; i++) {
        if (!wrongMask[i]) continue;
        diff[i * 4] = 255; diff[i * 4 + 1] = 0; diff[i * 4 + 2] = 255;
      }
      put(diff, CW * 2);
      diffUrl = out.toDataURL('image/png');
    }

    return { errPct: (wrongCount / Math.max(1, maskCount)) * 100, diffUrl };
  }, { urlLite, urlBabylon, cols, keep, CW: COMPARE_W, CH: COMPARE_H });
}

export interface ParityOptions {
  n?: number;
  seed?: number;
  keep?: string | null;
  maxErr?: number;
}

export async function runCompare(work: string, opts: ParityOptions = {}): Promise<any> {
  if (!findBabylon()) {
    return { ok: false, errors: ['Babylon.js tidak tersedia (dibutuhkan sebagai acuan)'] };
  }
  const n = opts.n ?? 40;
  const seed = opts.seed ?? 5;
  const maxErr = opts.maxErr ?? 0.5;

  const cases = genCases(n, seed);
  const lite = await renderAll(work, 'lite', cases);
  const babylon = await renderAll(work, 'babylon', cases);

  const res: any = { seed, n: cases.length, max_err_pct: maxErr, cases: [], ok: true };

  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const cols = [...c.objs.map((ob: any) => ob.color), SKY];
      const { errPct, diffUrl } = await compare(page, lite[i], babylon[i], cols, Boolean(opts.keep));
      res.cases.push({ case: c.idx, err_pct: Math.round(errPct * 100) / 100 });

      if (errPct > maxErr) {
        res.ok = false;
        if (opts.keep && diffUrl) {
          fs.writeFileSync(path.join(opts.keep, `cmp_c${String(c.idx).padStart(3, '0')}.png`),
            Buffer.from(diffUrl.split(',', 2)[1] ?? '', 'base64'));
        }
      }
    }
  } finally {
    await browser.close();
  }

  const errs = res.cases.map((x: any) => x.err_pct);
  res.summary = {
    avg_err_pct: Math.round((errs.reduce((a: number, b: number) => a + b, 0) / Math.max(1, errs.length)) * 1000) / 1000,
    max_err_pct: Math.max(...errs),
    failed_cases: errs.filter((e: number) => e > maxErr).length,
  };
  return res;
}

export async function main(argv: string[] = []): Promise<number> {
  const ni = argv.indexOf('--n');
  const n = ni >= 0 ? parseInt(argv[ni + 1] ?? '40', 10) : 40;
  const si = argv.indexOf('--seed');
  const seed = si >= 0 ? parseInt(argv[si + 1] ?? '5', 10) : 5;
  const ei = argv.indexOf('--max-err');
  const maxErr = ei >= 0 ? parseFloat(argv[ei + 1] ?? '0.5') : 0.5;
  const ki = argv.indexOf('--keep');
  const keep = ki >= 0 ? argv[ki + 1] : null;

  const workDir = keep ? path.resolve(keep) : fs.mkdtempSync(path.join(os.tmpdir(), 'sa_parity_'));
  try {
    if (keep) fs.mkdirSync(workDir, { recursive: true });
    const res = await runCompare(workDir, { n, seed, keep, maxErr });
    const { cases, ...out } = res;
    console.log(JSON.stringify(out, null, 2));
    return res.ok ? 0 : 1;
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
