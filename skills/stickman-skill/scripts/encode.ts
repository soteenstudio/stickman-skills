#!/usr/bin/env node
/**
 * Gabungkan klip adegan → satu video, masukkan audio narasi (FFmpeg), ekspor MP4 berversi.
 *
 *   node scripts/encode.ts <project> [--res 720p] [--name judul] [--music musik.mp3 --music-db -22]
 *
 * Nama file TIDAK pernah ditimpa: exports/<nama>_v1.mp4, _v2.mp4, dst.
 * Durasi video = durasi audio asli (dikuantisasi ke frame).
 */
import fs from 'node:fs';
import path from 'node:path';
import { eprint, isMain, loadJson, run } from './common.ts';

function nextVersion(folder: string, stem: string): string {
  fs.mkdirSync(folder, { recursive: true });
  let max = 0;
  for (const f of fs.readdirSync(folder)) {
    const m = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_v(\\d+)\\.mp4$`).exec(f);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return path.join(folder, `${stem}_v${max + 1}.mp4`);
}

interface Opts { _: string[]; [k: string]: any }

function parseOpts(argv: string[]): Opts | null {
  const specs: Record<string, 'string' | 'float'> = { res: 'string', name: 'string', music: 'string', 'music-db': 'float' };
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
  if (!projectArg) { eprint('pakai: encode.ts <project> [--res 720p] [--name judul]'); return 1; }
  const project = path.resolve(projectArg);
  const tl = loadJson<any>(path.join(project, 'timeline.json'));
  if (!tl) { eprint('timeline.json belum ada. Jalankan: node scripts/sa.ts build <project>'); return 1; }
  const outDir = path.join(project, 'render', a.res || 'main');
  const clips = tl.scenes.map((s: any) => path.join(outDir, 'clips', `${s.id}.mp4`));
  const missing = clips.filter((c: string) => !fs.existsSync(c)).map((c: string) => path.basename(c));
  if (missing.length) { eprint(`Klip belum dirender: ${missing.join(', ')}. Jalankan render.ts dulu.`); return 1; }
  const lst = path.join(outDir, 'concat.txt');
  fs.writeFileSync(lst, clips.map((c: string) => `file '${c.replace(/\\/g, '/')}'\n`).join(''), 'utf8');
  const silent = path.join(outDir, 'video_noaudio.mp4');
  run(['ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', silent], { check: true });
  let stem = (a.name || tl.title || path.basename(project)).replace(/[^\w\-]+/g, '_').replace(/^_+|_+$/g, '') || 'video';
  if (a.res) stem += `_${a.res}`;
  const out = nextVersion(path.join(project, 'exports'), stem);
  const dur = Number(tl.duration).toFixed(3);
  const cmd: string[] = ['ffmpeg', '-v', 'error', '-y', '-i', silent];
  const audio = tl.audio;
  if (audio && fs.existsSync(path.join(project, audio))) {
    cmd.push('-i', path.join(project, audio));
    if (a.music) {
      cmd.push('-stream_loop', '-1', '-i', path.resolve(a.music));
      cmd.push('-filter_complex', `[2:a]volume=${a['music-db'] ?? -22}dB[m];[1:a][m]amix=inputs=2:duration=first:dropout_transition=0[aout]`,
        '-map', '0:v', '-map', '[aout]');
    } else {
      cmd.push('-map', '0:v', '-map', '1:a');
    }
    cmd.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', dur, '-movflags', '+faststart', out);
  } else {
    cmd.push('-c:v', 'copy', '-t', dur, '-movflags', '+faststart', out);
  }
  run(cmd, { check: true });
  console.log(`OK ekspor → ${out}`);
  fs.writeFileSync(path.join(project, 'exports', 'LATEST.txt'), path.basename(out), 'utf8');
  return 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String((err as any)?.stack ?? err)); process.exit(1); },
  );
}
