#!/usr/bin/env node
/**
 * Frame-by-frame renderer (Chromium + Playwright) → one MP4 clip per scene,
 * with resume support and selective re-rendering.
 *
 *   node pipeline/raster.ts <project>                      render all changed scenes (hash cache)
 *   node pipeline/raster.ts <project> --scenes s03,s05     force re-render of specific scenes
 *   node pipeline/raster.ts <project> --stills 1.2,4,9.5   render still frames (quick visual check) → render/stills/
 *   node pipeline/raster.ts <project> --res 720p           override resolution (fast draft)
 *
 * Each scene is rendered in chunks (default 30 frames). Progress is stored in
 * render/state.json, so an interrupted process resumes by re-running the same
 * command. Scene N's clip covers [start_N, start_N+1) including its incoming
 * transition - hence the clip hash also depends on the previous scene.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Browser, Page } from 'playwright';
import {
  ENGINE, eprint, frameSize, isMain, launchBrowser, loadJson,
  openPlayer, run, saveJson, shaFiles, startServer,
} from './shared.ts';
import { ensureForClip, ensureForTimes, quality as blenderQuality, sceneBackend, RENDER_PY } from './blender.ts';

// Frames per chunk (1 s @ 30 fps): progress is saved often, so stopping the
// process never loses more than one chunk.
const CHUNK = 30;

/** Thrown when the --budget time allowance is nearly exhausted. */
class BudgetStop extends Error {}

const BUDGET: { t0: number; sec: number; perFrame: number | null } = {
  t0: Date.now() / 1000,
  sec: 0,
  perFrame: null,
};

const budgetLeft = (): number =>
  BUDGET.sec ? BUDGET.sec - (Date.now() / 1000 - BUDGET.t0) : Infinity;

/** ffmpeg command that turns a JPEG pipe into an H.264 clip. */
function encoderCmd(out: string, fps: number, crf = 17, preset = 'veryfast'): string[] {
  return [
    'ffmpeg', '-v', 'error', '-y',
    '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(fps), '-i', '-',
    '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p',
    '-r', String(fps), '-movflags', '+faststart', out,
  ];
}

/** Key-sorted JSON (stable across runs) - the cache signature format. */
function stableJson(value: any): string {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort()
      .map((k) => JSON.stringify(k) + ':' + stableJson(value[k]))
      .join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}

/** Python-style dict repr for the OK message. */
function pyDict(o: Record<string, unknown>): string {
  return '{' + Object.entries(o).map(([k, v]) => `'${k}': ${String(v)}`).join(', ') + '}';
}

/** Hash of everything a scene clip depends on. */
function clipHash(project: string, tl: any, k: number): string {
  const sc = tl.scenes[k];
  const files: string[] = [
    path.join(project, sc.file),
    ENGINE,
    path.join(project, 'captions.json'),
    path.join(project, 'words.json'),
  ];
  // The incoming transition renders the previous scene too.
  if (k > 0 && (sc.transition?.type ?? 'cut') !== 'cut') {
    files.push(path.join(project, tl.scenes[k - 1].file));
  }
  const window = tl.scenes.slice(Math.max(0, k - 1), k + 1);
  const usesBlender = window.some((s: any) => sceneBackend(tl, s) === 'blender');
  if (usesBlender) {
    // Blender-rendered frames are part of the clip content.
    files.push(RENDER_PY);
    const lib = path.join(project, 'scenes', 'lib');
    if (fs.existsSync(lib)) files.push(lib);
  }
  const signature = stableJson({
    sc,
    prev: k ? tl.scenes[k - 1] : null,
    w: tl.width, h: tl.height, fps: tl.fps,
    cap: tl.captionStyle ?? null,
    grade: tl.grade ?? null,
    b: tl.backend3d ?? null,
    bq: usesBlender ? blenderQuality(project) : null,
  });
  return shaFiles(files, signature);
}

/** Close ffmpeg's stdin and wait for exit (optionally kill after a grace period). */
function endProc(proc: ChildProcess, kill = false): Promise<number> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill(); } catch { /* ignore */ }
      resolve(-1);
    }, 5000);

    proc.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(code ?? -1);
    });

    try { proc.stdin?.end(); } catch { /* already closed */ }
    if (kill) { try { proc.kill(); } catch { /* ignore */ } }
  });
}

/** Render one scene into chunk files, then concatenate them into the clip. */
async function renderClip(
  page: Page, tl: any, sc: any, outDir: string, hash: string,
  state: any, jpegQuality: number, logs: string[],
): Promise<string> {
  const fps = tl.fps;
  const f0: number = sc.startFrame, f1: number = sc.endFrame;

  const chunkDir = path.join(outDir, 'chunks', sc.id);
  fs.mkdirSync(chunkDir, { recursive: true });

  state.chunks ??= {};
  state.chunks[sc.id] ??= {};
  const st = state.chunks[sc.id];
  if (st.hash !== hash) { // invalidate stale chunks
    for (const file of fs.readdirSync(chunkDir)) {
      if (!file.endsWith('.mp4')) continue;
      try { fs.unlinkSync(path.join(chunkDir, file)); } catch { /* ignore */ }
    }
    st.hash = hash;
    st.done = [];
  }

  const chunks: Array<[number, number]> = [];
  for (let a = f0; a < f1; a += CHUNK) chunks.push([a, Math.min(a + CHUNK, f1)]);

  const tStart = Date.now();

  for (let ci = 0; ci < chunks.length; ci++) {
    const [a, b] = chunks[ci];
    const chunkFile = path.join(chunkDir, `${String(ci).padStart(4, '0')}.mp4`);
    if (Array.isArray(st.done) && st.done.includes(ci) && fs.existsSync(chunkFile)) continue;

    // Enough budget left for this chunk? (previous speed + 8 s headroom)
    if (BUDGET.perFrame !== null && budgetLeft() < BUDGET.perFrame * (b - a) + 8) throw new BudgetStop();

    const enc = encoderCmd(chunkFile, fps);
    const proc = spawn(enc[0], enc.slice(1), {
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
    });
    // Keep ffmpeg's stderr so a failed chunk reports WHY it failed.
    let ffErr = '';
    proc.stderr?.on('data', (d) => { ffErr = (ffErr + String(d)).slice(-4000); });
    const tChunk = Date.now();

    try {
      for (let fi = a; fi < b; fi++) {
        // Function form: Playwright awaits the returned promise (string form does not).
        const dataUrl: string = await page.evaluate(
          ([i, q]: [number, number]) => (window as any).__frame(i, q), [fi, jpegQuality] as [number, number]);
        proc.stdin?.write(Buffer.from(String(dataUrl).split(',', 2)[1] ?? '', 'base64'));
        if (budgetLeft() < 4) throw new BudgetStop(); // emergency: this chunk is dropped, earlier ones are safe
      }
    } catch (e) {
      await endProc(proc, true);
      try { fs.unlinkSync(chunkFile); } catch { /* ignore */ }
      throw e;
    }

    const code = await endProc(proc);
    if (code !== 0) throw new Error(`ffmpeg failed on ${chunkFile}: ${ffErr.trim() || `exit ${code}`}`);

    // Track render speed for budget estimation (EMA).
    const perFrame = (Date.now() - tChunk) / 1000 / Math.max(1, b - a);
    BUDGET.perFrame = BUDGET.perFrame === null ? perFrame : 0.5 * BUDGET.perFrame + 0.5 * perFrame;

    st.done.push(ci);
    saveJson(path.join(outDir, 'state.json'), state);

    const elapsed = (Date.now() - tStart) / 1000;
    eprint(`  ${sc.id}: chunk ${ci + 1}/${chunks.length} (${b - f0}/${f1 - f0} frame, ${elapsed.toFixed(0)}s)`);

    const errors = logs.filter((l) =>
      l.toLowerCase().includes('error') && !l.toLowerCase().includes('babylon') && !l.includes('404'));
    if (errors.length) {
      eprint('  ⚠ log browser:' + errors.slice(-5).map((l) => '\n    ' + l).join(''));
      logs.length = 0;
    }
  }

  // Concatenate chunks losslessly.
  const listFile = path.join(chunkDir, 'list.txt');
  fs.writeFileSync(
    listFile,
    chunks.map((_, i) =>
      `file '${path.join(chunkDir, `${String(i).padStart(4, '0')}.mp4`).replace(/\\/g, '/')}'\n`).join(''),
    'utf8',
  );
  const clip = path.join(outDir, 'clips', `${sc.id}.mp4`);
  fs.mkdirSync(path.dirname(clip), { recursive: true });
  run(['ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', clip], { check: true });
  return clip;
}

interface Opts { _: string[]; [k: string]: any }

function parseOpts(argv: string[]): Opts | null {
  const specs: Record<string, 'string' | 'float' | 'flag'> = {
    scenes: 'string', stills: 'string', res: 'string', overview: 'flag', quality: 'float', budget: 'float',
  };
  const out: Opts = { _: [] };
  for (const [k, t] of Object.entries(specs)) out[k] = t === 'flag' ? false : undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const name = arg.slice(2);
    const type = specs[name];
    if (type === undefined) { eprint(`unknown option: ${arg}`); return null; }
    if (type === 'flag') { out[name] = true; continue; }
    const value = argv[++i];
    if (value === undefined) { eprint(`option needs a value: ${arg}`); return null; }
    out[name] = type === 'float' ? parseFloat(value) : value;
  }
  return out;
}

export async function main(argv: string[]): Promise<number> {
  const a = parseOpts(argv);
  if (!a) return 1;

  const projectArg = a._[0];
  if (!projectArg) { eprint('usage: raster.ts <project> [--scenes s03] [--stills 1.2,4] [--res 720p]'); return 1; }

  BUDGET.sec = Number(a.budget ?? Number(process.env.SA_BUDGET || 0)) || 0;

  const project = path.resolve(projectArg);
  const tl = loadJson<any>(path.join(project, 'timeline.json'));
  if (!tl) { eprint('timeline.json missing. Run: node pipeline/sa.ts build <project>'); return 1; }

  let width: number | null = null;
  let height: number | null = null;
  if (a.res) [width, height] = frameSize(tl.aspect, a.res);

  const outDir = path.join(project, 'render', a.res || 'main');
  const { server, port } = await startServer(project);

  let browser: Browser | null = null;
  try {
    browser = await launchBrowser();
    const { page, logs } = await openPlayer(browser, port, width, height);
    if (width) { tl.width = width; tl.height = height; }

    // ---- still frames mode ----
    if (a.stills) {
      const stillDir = path.join(project, 'render', 'stills');
      fs.mkdirSync(stillDir, { recursive: true });
      const times = String(a.stills).split(',').map((s) => s.trim()).filter(Boolean).map(Number);

      if (a.overview) await page.evaluate(() => { (window as any).__overview = {}; });
      // Scenes on the Blender backend render their frames first.
      else await ensureForTimes(page, project, tl, times);

      for (const tt of times) {
        // Function form: Playwright awaits the returned promise (string form does not).
        const r: any = await page.evaluate((t: number) => (window as any).__renderTime(t), tt);
        const url: string = await page.evaluate(() => ((window as any).__state.out || (window as any).__state.main).toDataURL('image/jpeg', 0.92));
        const file = path.join(stillDir, `${a.overview ? 'ov_' : ''}t${tt.toFixed(2).padStart(7, '0')}.jpg`);
        fs.writeFileSync(file, Buffer.from(String(url).split(',', 2)[1] ?? '', 'base64'));
        console.log(`still ${tt.toFixed(2)}s [${r.scene}/${r.backend}] → ${file}`);
      }
      for (const l of logs) {
        if (l.toLowerCase().includes('error') || l.toLowerCase().includes('warn')) eprint(l);
      }
      return 0;
    }

    // ---- full clip render ----
    const state = loadJson<any>(path.join(outDir, 'state.json'), {}) ?? {};
    const force = new Set(String(a.scenes ?? '').split(',').filter(Boolean));
    const clips: string[] = [];
    const t0 = Date.now();

    for (let k = 0; k < tl.scenes.length; k++) {
      const sc = tl.scenes[k];
      const hash = clipHash(project, tl, k);
      const clip = path.join(outDir, 'clips', `${sc.id}.mp4`);
      const prevHash = state.clips?.[sc.id];

      if (!force.has(sc.id) && prevHash === hash && fs.existsSync(clip)) {
        eprint(`✓ ${sc.id} unchanged (cache)`);
        clips.push(clip);
        continue;
      }
      if (force.has(sc.id) && state.chunks) delete state.chunks[sc.id];

      eprint(`▶ render ${sc.id} [${sc.start.toFixed(2)}–${sc.end.toFixed(2)}s]`);

      // Blender-backed scenes must have their 3D frames ready first (no-op otherwise).
      await ensureForClip(page, project, tl, k);

      let out: string;
      try {
        out = await renderClip(page, tl, sc, outDir, hash, state, Number(a.quality ?? 0.95), logs);
      } catch (e) {
        if (!(e instanceof BudgetStop)) throw e;

        // Budget hit: save progress and report how much is done.
        saveJson(path.join(outDir, 'state.json'), state);
        await browser.close();
        browser = null;

        const total = tl.scenes.reduce((s: number, x: any) => s + (x.endFrame - x.startFrame), 0);
        let done = 0;
        for (const x of tl.scenes) {
          if (state.clips?.[x.id] && fs.existsSync(path.join(outDir, 'clips', `${x.id}.mp4`))) {
            done += x.endFrame - x.startFrame;
          }
        }
        for (const [sid, c] of Object.entries(state.chunks ?? {})) {
          if (!state.clips?.[sid]) done += Math.min(CHUNK * ((c as any)?.done?.length ?? 0), 1e9);
        }

        console.log(`NOT FINISHED (time budget ${Number(a.budget ?? 0).toFixed(0)}s): ±${Math.min(done, total)}/${total} frames saved. ` +
          'Run the SAME command again to continue.');
        return 3;
      }

      state.clips ??= {};
      state.clips[sc.id] = hash;
      saveJson(path.join(outDir, 'state.json'), state);
      clips.push(out);
    }

    const backendsArr: Array<[string, number]> = await page.evaluate('() => Object.entries(window.__state.backendUsed || {})');
    await browser.close();
    browser = null;

    const backends: Record<string, number> = Object.fromEntries(backendsArr ?? []);
    saveJson(path.join(outDir, 'manifest.json'), {
      clips, fps: tl.fps, width: tl.width, height: tl.height, backends,
    });

    console.log(`OK render selesai dalam ${((Date.now() - t0) / 1000).toFixed(0)}s → ${path.join(outDir, 'clips')} | backend: ${pyDict(backends)}`);
    return 0;
  } finally {
    if (browser) { try { await browser.close(); } catch { /* ignore */ } }
    server.close();
  }
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String((err as any)?.stack ?? err)); process.exit(1); },
  );
}
