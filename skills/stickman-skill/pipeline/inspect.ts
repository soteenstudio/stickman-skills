#!/usr/bin/env node
/**
 * Automated quality control for rendered output.
 *
 *   node pipeline/inspect.ts <project> [--video exports/x_v1.mp4]
 *
 * Checks (FFprobe/FFmpeg): valid file, H.264 + yuv420p, resolution, fps,
 * video vs audio duration, audio stream present, black frames, frozen screen
 * longer than 1.5 s (this style demands a constantly moving camera).
 * Builds a contact sheet (composited in a Playwright browser): 3 labeled
 * frames per scene → render/qc/sheet_XX.jpg for visual AI review.
 * Report: render/qc/qc_report.json. Exit code 1 on any ERROR.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  SKILL_ROOT, eprint, ffprobeJson, isMain, launchBrowser,
  loadJson, mediaDuration, run, saveJson,
} from './shared.ts';

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const pyStr = (v: unknown) => (v === null || v === undefined ? 'None' : String(v));
/** Python repr of a float that happens to be whole (30.0, not 30). */
const pyFloat = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));

/** Grab a single frame as PNG through ffmpeg → data URL. */
function grab(video: string, t: number, width: number): string {
  const res = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-ss', Math.max(0, t).toFixed(3), '-i', String(video),
      '-frames:v', '1', '-vf', `scale=${width}:-2`, '-f', 'image2', '-c:v', 'png', '-'],
    { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, windowsHide: true },
  );
  if (res.error) throw new Error(`failed to run ffmpeg: ${res.error.message}`);
  if (res.status !== 0) throw new Error(`ffmpeg failed to grab frame @${t}s: ${String(res.stderr ?? '').slice(0, 300)}`);
  return 'data:image/png;base64,' + Buffer.from(res.stdout).toString('base64');
}

interface SheetRow { s: any; ts: number[]; ims: string[] }

/**
 * Contact sheets: 3 frames per scene, same layout and colors as the
 * original Pillow version.
 */
async function contactSheets(video: string, tl: any, out: string, thumbW = 240, perSheet = 8): Promise<string[]> {
  fs.mkdirSync(out, { recursive: true });

  // Sample the first, middle and last moment of each scene.
  const rows: SheetRow[] = [];
  for (const s of tl.scenes) {
    const d = s.end - s.start;
    const ts = [
      s.start + Math.min(0.15, d * 0.1),
      s.start + d / 2,
      s.end - Math.min(0.15, d * 0.1) - 1 / tl.fps,
    ];
    rows.push({ s, ts, ims: ts.map((t) => grab(video, t, thumbW)) });
  }

  let fontB64: string | null = null;
  try {
    fontB64 = fs.readFileSync(path.join(SKILL_ROOT, 'assets', 'fonts', 'Poppins-Bold.ttf')).toString('base64');
  } catch {
    fontB64 = null; // fall back to the browser default font
  }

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
          // Decode all thumbnails first.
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

          const thumbH = loaded[0][0].height;
          const H = chunk.length * (thumbH + 12) + 12;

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
            const y = 12 + ri * (thumbH + 12);

            ctx.fillStyle = 'rgb(255,210,63)'; // scene id
            ctx.fillText(String(r.s.id), 10, y + 4);
            ctx.fillStyle = 'rgb(200,200,200)'; // time range
            ctx.fillText(`${Number(r.s.start).toFixed(1)}-${Number(r.s.end).toFixed(1)}s`, 10, y + 26);
            ctx.fillStyle = 'rgb(140,180,255)'; // transition
            ctx.fillText(r.s.transition?.type ?? '', 10, y + 48);

            for (let ci = 0; ci < 3; ci++) {
              const x = 110 + ci * (thumbW + 10);
              ctx.drawImage(loaded[ri][ci], x, y);
              ctx.lineWidth = 2;
              ctx.strokeStyle = 'rgb(0,0,0)';
              ctx.fillStyle = 'rgb(255,255,255)';
              strokeThenFill(ctx, `${r.ts[ci].toFixed(2)}s`, x + 6, y + 4);
            }
          }
        })();
      }, { chunk, thumbW, hasFont: !!fontB64 });

      const el = await page.$('#c');
      if (!el) throw new Error('contact sheet canvas not found');
      const buf = await el.screenshot({ type: 'jpeg', quality: 88 });
      const file = path.join(out, `sheet_${String(Math.floor(si / perSheet) + 1).padStart(2, '0')}.jpg`);
      fs.writeFileSync(file, buf);
      sheets.push(file);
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
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const name = arg.slice(2);
    const type = specs[name];
    if (type === undefined) { eprint(`unknown option: ${arg}`); return null; }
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
  if (!projectArg) { eprint('usage: inspect.ts <project> [--video exports/x_v1.mp4]'); return 1; }
  const project = path.resolve(projectArg);

  const tl = loadJson<any>(path.join(project, 'timeline.json'));
  if (!tl) { eprint('timeline.json missing. Run: node pipeline/sa.ts build <project>'); return 1; }

  const freezeSec = a['freeze-sec'] ?? 1.5;

  // Locate the video: explicit --video or the newest export.
  let video: string | null = null;
  if (a.video) video = path.resolve(a.video);
  else {
    const latest = path.join(project, 'exports', 'LATEST.txt');
    if (!fs.existsSync(latest)) { eprint('No video found. Pass --video or run mux.ts first.'); return 1; }
    video = path.join(project, 'exports', fs.readFileSync(latest, 'utf8').trim());
  }

  const issues: Array<[string, string]> = [];
  const info: any = {};

  let probe: any;
  try { probe = ffprobeJson(video); }
  catch (e) { console.log(JSON.stringify({ ok: false, error: `invalid file: ${e}` })); return 1; }

  const videoStreams = (probe.streams ?? []).filter((s: any) => s.codec_type === 'video');
  const audioStreams = (probe.streams ?? []).filter((s: any) => s.codec_type === 'audio');
  if (!videoStreams.length) {
    console.log(JSON.stringify({ ok: false, error: 'invalid file: no video stream' }));
    return 1;
  }

  const v = videoStreams[0];
  const [num, den] = String(v.r_frame_rate).split('/').map((x: string) => parseInt(x, 10));
  const fps = num / den;
  const videoDuration = Number(v.duration ?? probe.format?.duration);

  info.file = String(video);
  info.width = v.width;
  info.height = v.height;
  info.fps = round3(fps);
  info.codec = v.codec_name;
  info.pix_fmt = v.pix_fmt ?? null;
  info.video_duration = round3(videoDuration);
  info.container_duration = round3(Number(probe.format?.duration));
  info.audio_streams = audioStreams.length;

  if (v.codec_name !== 'h264') issues.push(['ERROR', `codec ${v.codec_name} (harus h264)`]);
  if (v.pix_fmt !== 'yuv420p') issues.push(['WARN', `pix_fmt ${pyStr(v.pix_fmt)}`]);

  // Resolution must match the timeline (unless the export is a named draft).
  const expW = tl.width, expH = tl.height;
  if ((v.width !== expW || v.height !== expH) && !video.includes('_720p') && !video.includes('_1080p')) {
    issues.push(['ERROR', `resolusi ${v.width}x${v.height} ≠ ${expW}x${expH}`]);
  }
  if (Math.abs(fps - tl.fps) > 0.01) issues.push(['ERROR', `fps ${pyFloat(fps)} ≠ ${pyFloat(Number(tl.fps))}`]);

  // Audio: present and matching the source duration.
  const audio = tl.audio;
  if (audio && fs.existsSync(path.join(project, audio))) {
    const audioDuration = mediaDuration(path.join(project, audio));
    info.source_audio_duration = round3(audioDuration);
    if (!audioStreams.length) issues.push(['ERROR', 'stream audio tidak ada di video']);
    else info.audio_duration_in_video = round3(Number(audioStreams[0].duration ?? 0));
    if (Math.abs(videoDuration - audioDuration) > 1.5 / tl.fps + 0.05) {
      issues.push(['ERROR', `durasi video ${videoDuration.toFixed(3)}s ≠ audio ${audioDuration.toFixed(3)}s`]);
    }
  }

  // Black frames and frozen screen.
  const scan = run(
    ['ffmpeg', '-v', 'info', '-i', String(video),
      '-vf', `blackdetect=d=0.25:pix_th=0.06,freezedetect=n=0.0015:d=${freezeSec}`,
      '-an', '-f', 'null', '-'],
    { capture: true, check: false, timeout: 600000 },
  );
  const blacks = Array.from(scan.stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g));
  const freezes = Array.from(scan.stderr.matchAll(/freeze_start: ([\d.]+)/g));
  for (const m of blacks) issues.push(['WARN', `frame hitam ${m[1]}–${m[2]}s`]);
  for (const m of freezes) {
    issues.push(['WARN', `layar beku ≥${freezeSec}s mulai ${Number(m[1]).toFixed(2)}s — tambahkan gerak kamera/karakter`]);
  }

  // Contact sheets for visual review.
  const sheets = await contactSheets(String(video), tl, path.join(project, 'render', 'qc'));

  const ok = !issues.some(([level]) => level === 'ERROR');
  const report = {
    ok,
    info,
    issues: issues.map(([level, msg]) => ({ level, msg })),
    contact_sheets: sheets,
    next: 'Buka setiap contact sheet dengan Read tool dan periksa: komposisi, karakter terpotong, objek tembus, caption tertutup, adegan cocok dengan narasi.',
  };

  saveJson(path.join(project, 'render', 'qc', 'qc_report.json'), report);
  console.log(JSON.stringify(report, null, 2));
  return ok ? 0 : 1;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String((err as any)?.stack ?? err)); process.exit(1); },
  );
}
