#!/usr/bin/env node
/**
 * Render frame-by-frame (Chromium + Playwright) → klip MP4 per adegan, dengan resume & render ulang selektif.
 *
 *   node scripts/render.ts <project>                      render semua adegan yang berubah (cache berbasis hash)
 *   node scripts/render.ts <project> --scenes s03,s05     paksa render ulang adegan tertentu
 *   node scripts/render.ts <project> --stills 1.2,4,9.5   render frame diam (cek visual cepat) → render/stills/
 *   node scripts/render.ts <project> --res 720p           override resolusi (draft cepat)
 *
 * Setiap adegan dipecah menjadi chunk (default 30 frame). Progres tersimpan di render/state.json,
 * sehingga proses yang terhenti bisa dilanjutkan dengan menjalankan perintah yang sama.
 * Klip adegan N mencakup [start_N, start_N+1) termasuk transisi masuknya, jadi hash klip juga bergantung pada adegan sebelumnya.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Browser, Page } from 'playwright';
import { ENGINE, eprint, frameSize, isMain, launchBrowser, loadJson, openPlayer, run, saveJson, shaFiles, startServer } from './common.ts';
import { ensureForClip, ensureForTimes, quality as blenderQuality, sceneBackend, RENDER_PY } from './blender_bridge.ts';

const CHUNK = 30; // frame per potongan (1 dtk @30fps): progres tersimpan sering → aman bila proses dihentikan

/** Anggaran waktu (--budget) hampir habis: berhenti rapi, progres tersimpan, jalankan lagi untuk melanjutkan. */
class BudgetStop extends Error {}

const BUDGET: { t0: number; sec: number; per_frame: number | null } = { t0: Date.now() / 1000, sec: 0, per_frame: null };

function budgetLeft(): number {
  return BUDGET.sec ? BUDGET.sec - (Date.now() / 1000 - BUDGET.t0) : Infinity;
}

function encoderCmd(out: string, fps: number, crf = 17, preset = 'veryfast'): string[] {
  return ['ffmpeg', '-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(fps), '-i', '-',
    '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p', '-r', String(fps),
    '-movflags', '+faststart', out];
}

/** JSON stabil (kunci terurut) — pengganti json.dumps(..., sort_keys=True). */
function stableJson(v: any): string {
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stableJson(v[k])).join(',') + '}';
  }
  return JSON.stringify(v) ?? 'null';
}

/** Rep r Python untuk dict kecil (dipakai di pesan OK render). */
function pyDict(o: Record<string, unknown>): string {
  return '{' + Object.entries(o).map(([k, v]) => `'${k}': ${String(v)}`).join(', ') + '}';
}

function clipHash(project: string, tl: any, k: number): string {
  const sc = tl.scenes[k];
  const files: string[] = [path.join(project, sc.file), ENGINE, path.join(project, 'captions.json'), path.join(project, 'words.json')];
  if (k > 0 && (sc.transition?.type ?? 'cut') !== 'cut') files.push(path.join(project, tl.scenes[k - 1].file));
  const win = tl.scenes.slice(Math.max(0, k - 1), k + 1);
  const blend = win.some((s: any) => sceneBackend(tl, s) === 'blender');
  if (blend) { // frame Blender ikut menentukan isi klip
    files.push(RENDER_PY);
    const lib = path.join(project, 'scenes', 'lib');
    if (fs.existsSync(lib)) files.push(lib);
  }
  const sig = stableJson({
    sc, prev: k ? tl.scenes[k - 1] : null, w: tl.width, h: tl.height, fps: tl.fps,
    cap: tl.captionStyle ?? null, grade: tl.grade ?? null, b: tl.backend3d ?? null,
    bq: blend ? blenderQuality(project) : null,
  });
  return shaFiles(files, sig);
}

/** Tutup stdin ffmpeg dan tunggu keluar (opsional paksa bunuh). */
function endProc(proc: ChildProcess, kill = false): Promise<number> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill(); } catch { /* abaikan */ }
      resolve(-1);
    }, 5000);
    proc.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(code ?? -1);
    });
    try { proc.stdin?.end(); } catch { /* sudah tertutup */ }
    if (kill) { try { proc.kill(); } catch { /* abaikan */ } }
  });
}

async function renderClip(page: Page, tl: any, sc: any, outDir: string, h: string, state: any, jpegQuality: number, logs: string[]): Promise<string> {
  const fps = tl.fps;
  const f0: number = sc.startFrame, f1: number = sc.endFrame;
  const cdir = path.join(outDir, 'chunks', sc.id);
  fs.mkdirSync(cdir, { recursive: true });
  state.chunks ??= {};
  state.chunks[sc.id] ??= {};
  const st = state.chunks[sc.id];
  if (st.hash !== h) {
    for (const f of fs.readdirSync(cdir)) if (f.endsWith('.mp4')) { try { fs.unlinkSync(path.join(cdir, f)); } catch { /* abaikan */ } }
    st.hash = h;
    st.done = [];
  }
  const chunks: Array<[number, number]> = [];
  for (let a = f0; a < f1; a += CHUNK) chunks.push([a, Math.min(a + CHUNK, f1)]);
  const tStart = Date.now();
  for (let ci = 0; ci < chunks.length; ci++) {
    const [a, b] = chunks[ci];
    const cf = path.join(cdir, `${String(ci).padStart(4, '0')}.mp4`);
    if (Array.isArray(st.done) && st.done.includes(ci) && fs.existsSync(cf)) continue;
    // cukupkah sisa anggaran untuk potongan ini? (perkiraan dari kecepatan frame sebelumnya + 8 dtk cadangan)
    if (BUDGET.per_frame !== null && budgetLeft() < BUDGET.per_frame * (b - a) + 8) throw new BudgetStop();
    const proc = spawn('ffmpeg', encoderCmd(cf, fps), { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    const tc = Date.now();
    try {
      for (let fi = a; fi < b; fi++) {
        const dataUrl: string = await page.evaluate('([i,q]) => window.__frame(i,q)', [fi, jpegQuality]);
        proc.stdin?.write(Buffer.from(String(dataUrl).split(',', 2)[1] ?? '', 'base64'));
        if (budgetLeft() < 4) throw new BudgetStop(); // darurat: potongan ini dibuang, potongan sebelumnya aman
      }
    } catch (e) {
      await endProc(proc, true);
      try { fs.unlinkSync(cf); } catch { /* abaikan */ }
      throw e;
    }
    const code = await endProc(proc);
    if (code !== 0) throw new Error(`ffmpeg gagal pada ${cf}`);
    const pf = (Date.now() - tc) / 1000 / Math.max(1, b - a);
    BUDGET.per_frame = BUDGET.per_frame === null ? pf : 0.5 * BUDGET.per_frame + 0.5 * pf;
    st.done.push(ci);
    saveJson(path.join(outDir, 'state.json'), state);
    const el = (Date.now() - tStart) / 1000;
    eprint(`  ${sc.id}: chunk ${ci + 1}/${chunks.length} (${b - f0}/${f1 - f0} frame, ${el.toFixed(0)}s)`);
    const errs = logs.filter((l) => l.toLowerCase().includes('error') && !l.toLowerCase().includes('babylon') && !l.includes('404'));
    if (errs.length) {
      eprint('  ⚠ log browser:' + errs.slice(-5).map((l) => '\n    ' + l).join(''));
      logs.length = 0;
    }
  }
  const lst = path.join(cdir, 'list.txt');
  fs.writeFileSync(lst, chunks.map((_, i) => `file '${path.join(cdir, `${String(i).padStart(4, '0')}.mp4`).replace(/\\/g, '/')}'\n`).join(''), 'utf8');
  const clip = path.join(outDir, 'clips', `${sc.id}.mp4`);
  fs.mkdirSync(path.dirname(clip), { recursive: true });
  run(['ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', clip], { check: true });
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
    const a = argv[i];
    if (a.startsWith('--')) {
      const name = a.slice(2);
      const type = specs[name];
      if (type === undefined) { eprint(`opsi tidak dikenal: ${a}`); return null; }
      if (type === 'flag') { out[name] = true; continue; }
      const v = argv[++i];
      if (v === undefined) { eprint(`opsi butuh nilai: ${a}`); return null; }
      out[name] = type === 'float' ? parseFloat(v) : v;
    } else out._.push(a);
  }
  return out;
}

export async function main(argv: string[]): Promise<number> {
  const a = parseOpts(argv);
  if (!a) return 1;
  const projectArg = a._[0];
  if (!projectArg) { eprint('pakai: render.ts <project> [--scenes s03] [--stills 1.2,4] [--res 720p]'); return 1; }
  BUDGET.sec = Number(a.budget ?? Number(process.env.SA_BUDGET || 0)) || 0;
  const project = path.resolve(projectArg);
  const tl = loadJson<any>(path.join(project, 'timeline.json'));
  if (!tl) { eprint('timeline.json belum ada. Jalankan: node scripts/sa.ts build <project>'); return 1; }
  let width: number | null = null, height: number | null = null;
  if (a.res) [width, height] = frameSize(tl.aspect, a.res);
  const outDir = path.join(project, 'render', a.res || 'main');
  const { server, port } = await startServer(project);
  let browser: Browser | null = null;
  try {
    browser = await launchBrowser();
    const { page, logs } = await openPlayer(browser, port, width, height);
    if (width) { tl.width = width; tl.height = height; }

    if (a.stills) {
      const sdir = path.join(project, 'render', 'stills');
      fs.mkdirSync(sdir, { recursive: true });
      const times = String(a.stills).split(',').map((s) => s.trim()).filter(Boolean).map(Number);
      if (a.overview) await page.evaluate('() => { window.__overview = {}; }');
      else await ensureForTimes(page, project, tl, times); // adegan backend 'blender': render dulu frame yang dibutuhkan di Blender
      for (const tt of times) {
        const r: any = await page.evaluate('t => window.__renderTime(t)', tt);
        const url: string = await page.evaluate("() => (window.__state.out || window.__state.main).toDataURL('image/jpeg', 0.92)");
        const p = path.join(sdir, `${a.overview ? 'ov_' : ''}t${tt.toFixed(2).padStart(7, '0')}.jpg`);
        fs.writeFileSync(p, Buffer.from(String(url).split(',', 2)[1] ?? '', 'base64'));
        console.log(`still ${tt.toFixed(2)}s [${r.scene}/${r.backend}] → ${p}`);
      }
      for (const l of logs) if (l.toLowerCase().includes('error') || l.toLowerCase().includes('warn')) eprint(l);
      return 0;
    }

    const state = loadJson<any>(path.join(outDir, 'state.json'), {}) ?? {};
    const force = new Set(String(a.scenes ?? '').split(',').filter(Boolean));
    const clips: string[] = [];
    const t0 = Date.now();
    for (let k = 0; k < tl.scenes.length; k++) {
      const sc = tl.scenes[k];
      const h = clipHash(project, tl, k);
      const clip = path.join(outDir, 'clips', `${sc.id}.mp4`);
      const prev = state.clips?.[sc.id];
      if (!force.has(sc.id) && prev === h && fs.existsSync(clip)) {
        eprint(`✓ ${sc.id} tidak berubah (cache)`);
        clips.push(clip);
        continue;
      }
      if (force.has(sc.id) && state.chunks) delete state.chunks[sc.id];
      eprint(`▶ render ${sc.id} [${sc.start.toFixed(2)}–${sc.end.toFixed(2)}s]`);
      await ensureForClip(page, project, tl, k); // no-op bila bukan backend 'blender'
      let out: string;
      try {
        out = await renderClip(page, tl, sc, outDir, h, state, Number(a.quality ?? 0.95), logs);
      } catch (e) {
        if (!(e instanceof BudgetStop)) throw e;
        saveJson(path.join(outDir, 'state.json'), state);
        await browser.close();
        browser = null;
        const total = tl.scenes.reduce((s: number, x: any) => s + (x.endFrame - x.startFrame), 0);
        let done = 0;
        for (const x of tl.scenes) {
          if (state.clips?.[x.id] && fs.existsSync(path.join(outDir, 'clips', `${x.id}.mp4`))) done += x.endFrame - x.startFrame;
        }
        for (const [sid, c] of Object.entries(state.chunks ?? {})) {
          if (!state.clips?.[sid]) done += Math.min(CHUNK * ((c as any)?.done?.length ?? 0), 1e9);
        }
        console.log(`BELUM SELESAI (batas waktu ${Number(a.budget ?? 0).toFixed(0)} dtk): ±${Math.min(done, total)}/${total} frame tersimpan. ` +
          'Jalankan perintah yang SAMA lagi untuk melanjutkan.');
        return 3;
      }
      state.clips ??= {};
      state.clips[sc.id] = h;
      saveJson(path.join(outDir, 'state.json'), state);
      clips.push(out);
    }
    const backendsArr: Array<[string, number]> = await page.evaluate('() => Object.entries(window.__state.backendUsed || {})');
    await browser.close();
    browser = null;
    const backends: Record<string, number> = Object.fromEntries(backendsArr ?? []);
    saveJson(path.join(outDir, 'manifest.json'), { clips, fps: tl.fps, width: tl.width, height: tl.height, backends });
    console.log(`OK render selesai dalam ${((Date.now() - t0) / 1000).toFixed(0)}s → ${path.join(outDir, 'clips')} | backend: ${pyDict(backends)}`);
    return 0;
  } finally {
    if (browser) { try { await browser.close(); } catch { /* abaikan */ } }
    server.close();
  }
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String((err as any)?.stack ?? err)); process.exit(1); },
  );
}
