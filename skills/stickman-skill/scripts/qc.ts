#!/usr/bin/env node
/**
 * Quality control otomatis untuk hasil render.
 *
 *   node scripts/qc.ts <project> [--video exports/x_v1.mp4]
 *
 * Memeriksa (FFprobe/FFmpeg): file valid, codec H.264 + yuv420p, resolusi, fps, durasi video vs audio,
 * ada stream audio, frame hitam, layar beku > 1.5 dtk (gaya ini menuntut kamera selalu bergerak).
 * Membuat contact sheet (komposisi di browser Playwright): 3 frame per adegan berlabel → render/qc/sheet_XX.jpg
 * untuk dicek AI secara visual. Hasil: render/qc/qc_report.json. Exit code 1 bila ada ERROR.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SKILL_ROOT, eprint, ffprobeJson, isMain, launchBrowser, loadJson, mediaDuration, run, saveJson } from './common.ts';

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const pyStr = (v: unknown) => (v === null || v === undefined ? 'None' : String(v));
/** Rep Python untuk float yang bernilai bulat (30.0, bukan 30). */
const pyFloat = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));

/** Ambil satu frame (PNG) lewat ffmpeg → data URL. */
function grab(video: string, t: number, w: number): string {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-ss', Math.max(0, t).toFixed(3), '-i', String(video),
    '-frames:v', '1', '-vf', `scale=${w}:-2`, '-f', 'image2', '-c:v', 'png', '-'], {
    encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
  if (r.error) throw new Error(`gagal menjalankan ffmpeg: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`ffmpeg gagal mengambil frame @${t}s: ${String(r.stderr ?? '').slice(0, 300)}`);
  return 'data:image/png;base64,' + Buffer.from(r.stdout).toString('base64');
}

interface SheetRow { s: any; ts: number[]; ims: string[] }

/** Contact sheet: 3 frame per adegan, layout & warna sama persis versi Pillow. */
async function contactSheets(video: string, tl: any, out: string, thumbW = 240, perSheet = 8): Promise<string[]> {
  fs.mkdirSync(out, { recursive: true });
  const rows: SheetRow[] = [];
  for (const s of tl.scenes) {
    const d = s.end - s.start;
    const ts = [s.start + Math.min(0.15, d * 0.1), s.start + d / 2, s.end - Math.min(0.15, d * 0.1) - 1 / tl.fps];
    rows.push({ s, ts, ims: ts.map((t) => grab(video, t, thumbW)) });
  }
  let fontB64: string | null = null;
  try { fontB64 = fs.readFileSync(path.join(SKILL_ROOT, 'assets', 'fonts', 'Poppins-Bold.ttf')).toString('base64'); }
  catch { fontB64 = null; } // font default browser bila aset tidak ada

  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent('<html><body style="margin:0;background:#18181c"><canvas id="c"></canvas></body></html>');
    if (fontB64) {
      await page.evaluate(async (b64: string) => {
        const ff = new (window as any).FontFace('Poppins', `url(data:font/ttf;base64,${b64})`);
        await ff.load();
        document.fonts.add(ff as FontFace);
      }, fontB64);
    }
    const sheets: string[] = [];
    for (let si = 0; si < rows.length; si += perSheet) {
      const chunk = rows.slice(si, si + perSheet);
      await page.evaluate(({ chunk, thumbW, hasFont }: { chunk: SheetRow[]; thumbW: number; hasFont: boolean }) => {
        const W = 110 + thumbW * 3 + 40;
        const fontCss = 'bold 16px ' + (hasFont ? 'Poppins' : 'sans-serif');
        const strokeThenFill = (ctx: CanvasRenderingContext2D, text: string, x: number, y: number) => {
          ctx.strokeText(text, x, y);
          ctx.fillText(text, x, y);
        };
        return (async () => {
          const loaded: HTMLImageElement[][] = [];
          for (const r of chunk) {
            const row: HTMLImageElement[] = [];
            for (const u of r.ims) {
              const im = new Image();
              im.src = u;
              await im.decode();
              row.push(im);
            }
            loaded.push(row);
          }
          const th = loaded[0][0].height;
          const H = chunk.length * (th + 12) + 12;
          const c = document.getElementById('c') as HTMLCanvasElement;
          c.width = W;
          c.height = H;
          const ctx = c.getContext('2d')!;
          ctx.fillStyle = 'rgb(24,24,28)';
          ctx.fillRect(0, 0, W, H);
          ctx.font = fontCss;
          ctx.textBaseline = 'top';
          for (let ri = 0; ri < chunk.length; ri++) {
            const r = chunk[ri];
            const y = 12 + ri * (th + 12);
            ctx.fillStyle = 'rgb(255,210,63)';
            ctx.fillText(String(r.s.id), 10, y + 4);
            ctx.fillStyle = 'rgb(200,200,200)';
            ctx.fillText(`${Number(r.s.start).toFixed(1)}-${Number(r.s.end).toFixed(1)}s`, 10, y + 26);
            ctx.fillStyle = 'rgb(140,180,255)';
            ctx.fillText(r.s.transition?.type ?? '', 10, y + 48);
            for (let ci = 0; ci < 3; ci++) {
              const x = 110 + ci * (thumbW + 10);
              ctx.drawImage(loaded[ri][ci], x, y);
              ctx.lineWidth = 2;
              ctx.strokeStyle = 'rgb(0,0,0)';
              ctx.fillStyle = 'rgb(255,255,255)';
              const label = `${r.ts[ci].toFixed(2)}s`;
              strokeThenFill(ctx, label, x + 6, y + 4);
            }
          }
        })();
      }, { chunk, thumbW, hasFont: !!fontB64 });
      const el = await page.$('#c');
      if (!el) throw new Error('canvas contact sheet tidak ditemukan');
      const buf = await el.screenshot({ type: 'jpeg', quality: 88 });
      const p = path.join(out, `sheet_${String(Math.floor(si / perSheet) + 1).padStart(2, '0')}.jpg`);
      fs.writeFileSync(p, buf);
      sheets.push(p);
    }
    return sheets;
  } finally {
    await browser.close();
  }
}

interface Opts { _: string[]; [k: string]: any }

function parseOpts(argv: string[]): Opts | null {
  const specs: Record<string, 'string' | 'float'> = { video: 'string', 'freeze-sec': 'float' };
  const out: Opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const name = a.slice(2);
      const type = specs[name];
      if (type === undefined) { eprint(`opsi tidak dikenal: ${a}`); return null; }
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
  if (!projectArg) { eprint('pakai: qc.ts <project> [--video exports/x_v1.mp4]'); return 1; }
  const project = path.resolve(projectArg);
  const tl = loadJson<any>(path.join(project, 'timeline.json'));
  if (!tl) { eprint('timeline.json belum ada. Jalankan: node scripts/sa.ts build <project>'); return 1; }
  const freezeSec = a['freeze-sec'] ?? 1.5;
  let video: string | null = null;
  if (a.video) video = path.resolve(a.video);
  else {
    const latest = path.join(project, 'exports', 'LATEST.txt');
    if (!fs.existsSync(latest)) { eprint('Tidak ada video. Beri --video atau jalankan encode.ts dulu.'); return 1; }
    video = path.join(project, 'exports', fs.readFileSync(latest, 'utf8').trim());
  }
  const issues: Array<[string, string]> = [];
  const info: any = {};
  let pj: any;
  try { pj = ffprobeJson(video); }
  catch (e) { console.log(JSON.stringify({ ok: false, error: `file tidak valid: ${e}` })); return 1; }
  const vs = (pj.streams ?? []).filter((s: any) => s.codec_type === 'video');
  const au = (pj.streams ?? []).filter((s: any) => s.codec_type === 'audio');
  if (!vs.length) { console.log(JSON.stringify({ ok: false, error: 'file tidak valid: stream video tidak ada' })); return 1; }
  const v = vs[0];
  const [num, den] = String(v.r_frame_rate).split('/').map((x: string) => parseInt(x, 10));
  const fps = num / den;
  const vdur = Number(v.duration ?? pj.format?.duration);
  info.file = String(video);
  info.width = v.width;
  info.height = v.height;
  info.fps = round3(fps);
  info.codec = v.codec_name;
  info.pix_fmt = v.pix_fmt ?? null;
  info.video_duration = round3(vdur);
  info.container_duration = round3(Number(pj.format?.duration));
  info.audio_streams = au.length;
  if (v.codec_name !== 'h264') issues.push(['ERROR', `codec ${v.codec_name} (harus h264)`]);
  if (v.pix_fmt !== 'yuv420p') issues.push(['WARN', `pix_fmt ${pyStr(v.pix_fmt)}`]);
  const expW = tl.width, expH = tl.height;
  if ((v.width !== expW || v.height !== expH) && !video.includes('_720p') && !video.includes('_1080p')) {
    issues.push(['ERROR', `resolusi ${v.width}x${v.height} ≠ ${expW}x${expH}`]);
  }
  if (Math.abs(fps - tl.fps) > 0.01) issues.push(['ERROR', `fps ${pyFloat(fps)} ≠ ${pyFloat(Number(tl.fps))}`]);
  const audio = tl.audio;
  if (audio && fs.existsSync(path.join(project, audio))) {
    const adur = mediaDuration(path.join(project, audio));
    info.source_audio_duration = round3(adur);
    if (!au.length) issues.push(['ERROR', 'stream audio tidak ada di video']);
    else info.audio_duration_in_video = round3(Number(au[0].duration ?? 0));
    if (Math.abs(vdur - adur) > 1.5 / tl.fps + 0.05) {
      issues.push(['ERROR', `durasi video ${vdur.toFixed(3)}s ≠ audio ${adur.toFixed(3)}s`]);
    }
  }
  // frame hitam & beku
  const r = run(['ffmpeg', '-v', 'info', '-i', String(video),
    '-vf', `blackdetect=d=0.25:pix_th=0.06,freezedetect=n=0.0015:d=${freezeSec}`, '-an', '-f', 'null', '-'],
    { capture: true, check: false, timeout: 600000 });
  const blacks = Array.from(r.stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g));
  const freezes = Array.from(r.stderr.matchAll(/freeze_start: ([\d.]+)/g));
  for (const m of blacks) issues.push(['WARN', `frame hitam ${m[1]}–${m[2]}s`]);
  for (const m of freezes) {
    issues.push(['WARN', `layar beku ≥${freezeSec}s mulai ${Number(m[1]).toFixed(2)}s — tambahkan gerak kamera/karakter`]);
  }
  const sheets = await contactSheets(String(video), tl, path.join(project, 'render', 'qc'));
  const ok = !issues.some(([lv]) => lv === 'ERROR');
  const rep = {
    ok, info,
    issues: issues.map(([lv, m]) => ({ level: lv, msg: m })),
    contact_sheets: sheets,
    next: 'Buka setiap contact sheet dengan Read tool dan periksa: komposisi, karakter terpotong, objek tembus, caption tertutup, adegan cocok dengan narasi.',
  };
  saveJson(path.join(project, 'render', 'qc', 'qc_report.json'), rep);
  console.log(JSON.stringify(rep, null, 2));
  return ok ? 0 : 1;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String((err as any)?.stack ?? err)); process.exit(1); },
  );
}
