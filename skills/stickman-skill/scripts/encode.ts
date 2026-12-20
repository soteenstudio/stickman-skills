#!/usr/bin/env node
/**
 * Concatenate scene clips into one video, mux the narration audio (FFmpeg)
 * and export a versioned MP4.
 *
 *   node scripts/encode.ts <project> [--res 720p] [--name judul] [--music musik.mp3 --music-db -22]
 *
 * Output files are NEVER overwritten: exports/<name>_v1.mp4, _v2.mp4, ...
 * Video duration = original audio duration (quantized to frames).
 */

import fs from 'node:fs';
import path from 'node:path';
import { eprint, isMain, loadJson, run } from './common.ts';

/** Next free `<stem>_vN.mp4` path in a folder. */
function nextVersion(folder: string, stem: string): string {
  fs.mkdirSync(folder, { recursive: true });
  const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escaped}_v(\\d+)\\.mp4$`);
  let max = 0;
  for (const file of fs.readdirSync(folder)) {
    const m = pattern.exec(file);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return path.join(folder, `${stem}_v${max + 1}.mp4`);
}

interface Opts { _: string[]; [k: string]: any }

function parseOpts(argv: string[]): Opts | null {
  const specs: Record<string, 'string' | 'float'> = {
    res: 'string', name: 'string', music: 'string', 'music-db': 'float',
  };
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
  if (!projectArg) { eprint('usage: encode.ts <project> [--res 720p] [--name title]'); return 1; }
  const project = path.resolve(projectArg);

  const tl = loadJson<any>(path.join(project, 'timeline.json'));
  if (!tl) { eprint('timeline.json missing. Run: node scripts/sa.ts build <project>'); return 1; }

  const outDir = path.join(project, 'render', a.res || 'main');
  const clips = tl.scenes.map((s: any) => path.join(outDir, 'clips', `${s.id}.mp4`));
  const missing = clips.filter((c: string) => !fs.existsSync(c)).map((c: string) => path.basename(c));
  if (missing.length) {
    eprint(`Clips not rendered yet: ${missing.join(', ')}. Run render.ts first.`);
    return 1;
  }

  // Concatenate the clips losslessly first.
  const listFile = path.join(outDir, 'concat.txt');
  fs.writeFileSync(
    listFile,
    clips.map((c: string) => `file '${c.replace(/\\/g, '/')}'\n`).join(''),
    'utf8',
  );
  const silent = path.join(outDir, 'video_noaudio.mp4');
  run(['ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', silent], { check: true });

  let stem = (a.name || tl.title || path.basename(project))
    .replace(/[^\w\-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'video';
  if (a.res) stem += `_${a.res}`;

  const out = nextVersion(path.join(project, 'exports'), stem);
  const duration = Number(tl.duration).toFixed(3);

  const cmd: string[] = ['ffmpeg', '-v', 'error', '-y', '-i', silent];
  const audio = tl.audio;

  if (audio && fs.existsSync(path.join(project, audio))) {
    cmd.push('-i', path.join(project, audio));

    if (a.music) {
      // Loop the music, duck it to --music-db and mix under the narration.
      cmd.push('-stream_loop', '-1', '-i', path.resolve(a.music));
      cmd.push(
        '-filter_complex',
        `[2:a]volume=${a['music-db'] ?? -22}dB[m];[1:a][m]amix=inputs=2:duration=first:dropout_transition=0[aout]`,
        '-map', '0:v', '-map', '[aout]',
      );
    } else {
      cmd.push('-map', '0:v', '-map', '1:a');
    }
    cmd.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', duration, '-movflags', '+faststart', out);
  } else {
    cmd.push('-c:v', 'copy', '-t', duration, '-movflags', '+faststart', out);
  }

  run(cmd, { check: true });
  console.log(`OK export → ${out}`);
  fs.writeFileSync(path.join(project, 'exports', 'LATEST.txt'), path.basename(out), 'utf8');
  return 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String((err as any)?.stack ?? err)); process.exit(1); },
  );
}
