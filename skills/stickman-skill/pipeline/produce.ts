#!/usr/bin/env node
/* Pipeline lengkap: timeline build → render (cache/resume) → encode + audio → QC.

   node produce.ts <project> [--res 720p] [--scenes s02,s04] [--name judul] [--budget 270] [--no-check]

   Aman dijalankan berulang: adegan yang tidak berubah tidak dirender ulang.
   --budget DETIK: berhenti rapi sebelum batas waktu (progres tersimpan, exit code 3) → jalankan perintah yang SAMA
   lagi sampai selesai. Wajib di lingkungan dengan batas waktu per perintah (Claude.ai: --budget 270).
*/

import path from 'node:path';
import { eprint, isMain } from './shared.ts';

interface Opts { _: string[]; [k: string]: any }

function parseOpts(argv: string[]): Opts | null {
  const specs: Record<string, 'string' | 'flag'> = {
    res: 'string', scenes: 'string', name: 'string', budget: 'string', 'no-check': 'flag',
    music: 'string', 'music-db': 'string',
  };
  const out: Opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const name = arg.slice(2);
    const type = specs[name];
    if (!type) { eprint(`unknown option: ${arg}`); return null; }
    if (type === 'flag') { out[name] = true; continue; }
    const value = argv[++i];
    if (value === undefined) { eprint(`option needs a value: ${arg}`); return null; }
    out[name] = value;
  }
  return out;
}

export async function main(argv: string[]): Promise<number> {
  const a = parseOpts(argv);
  if (!a) return 1;

  const projectArg = a._[0];
  if (!projectArg) {
    eprint('usage: produce.ts <project> [--res 720p] [--scenes s02,s04] [--name judul] [--budget 270] [--music music.wav] [--music-db -22]');
    return 1;
  }

  const project = path.resolve(projectArg);
  const res: string = a.res ?? '720p';
  const name: string = a.name ?? 'video';

  const { main: cueMain } = await import('./cue.ts');
  const { main: rasterMain } = await import('./raster.ts');
  const { main: muxMain } = await import('./mux.ts');
  const { main: inspectMain } = await import('./inspect.ts');

  // 0) Quality gates: script/glossary/subtitles, then storyboard continuity.
  if (!a['no-check']) {
    const { main: scriptMain } = await import('./scriptqc.ts');
    let rc = await scriptMain([project]);
    if (rc) { eprint('produce: scriptqc gagal - perbaiki naskah/glossary (script_audit.json) atau pakai --no-check.'); return rc; }
    const { main: storyMain } = await import('./storyqc.ts');
    rc = await storyMain([project]);
    if (rc) { eprint('produce: storyqc gagal - perbaiki storyboard (story_audit.json) atau pakai --no-check.'); return rc; }
  }

  // 1) storyboard + words → timeline.json
  let rc = await cueMain(['build', project]);
  if (rc) return rc;

  // 2) render every scene clip (hash cache: unchanged scenes are skipped)
  const renderArgs = [project, '--res', res];
  if (a.scenes) renderArgs.push('--scenes', a.scenes);
  if (a.budget) renderArgs.push('--budget', String(a.budget));
  rc = await rasterMain(renderArgs);
  if (rc === 3) {
    eprint('NOT DONE - render budget reached. Re-run the same command to continue.');
    return 3;
  }
  if (rc) return rc;

  // 3) merge clips + narration audio (+ optional music) → exports/<name>_vN.mp4
  const muxArgs = [project, '--res', res, '--name', name];
  if (a.music) {
    muxArgs.push('--music', String(a.music));
    if (a['music-db'] !== undefined) muxArgs.push('--music-db', String(a['music-db']));
  }
  rc = await muxMain(muxArgs);
  if (rc) return rc;

  // 4) QC: resolution, fps, durations, audio, black/frozen frames + contact sheet
  return await inspectMain([project]);
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String(err?.stack ?? err)); process.exit(1); },
  );
}
