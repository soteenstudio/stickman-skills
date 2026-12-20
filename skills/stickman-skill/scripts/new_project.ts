#!/usr/bin/env node
/**
 * Buat folder project baru + siapkan audio, transkrip, caption.
 *
 *   node scripts/new_project.ts <nama> --audio narasi.mp3 [--transcript t.json | --script naskah.txt]
 *                        [--aspect 9:16] [--res 1080p] [--fps 30] [--root ./stickman_projects]
 *
 * Struktur:
 *   <root>/<nama>/
 *     audio/          suara narasi (asli, tidak diubah)
 *     references/     video/gambar referensi visual dari user
 *     scenes/         kode animasi per adegan (sXX.ts)
 *     storyboard.json rencana adegan (diisi AI) → timeline.json (dibuat timeline.ts build)
 *     words.json, sentences.json, captions.json
 *     render/         klip per adegan, chunk, state resume, stills, qc
 *     exports/        MP4 final berversi (_v1, _v2, ...)
 *     NOTES.md        catatan konsep & riwayat revisi
 */
import fs from 'node:fs';
import path from 'node:path';
import { SKILL_ROOT, findBabylon, loadJson, saveJson, eprint, isMain } from './common.ts';
import { findBlender } from './blender_bridge.ts';

function defaultBackend(): string {
  // Claude.ai chat → lite. Lainnya → blender bila `check --test` membuktikan Blender Eevee mumpuni di komputer ini,
  // lalu babylon bila Babylon.js terpasang, selain itu lite (AI wajib mencoba instal dulu, lihat SKILL.md).
  if (fs.existsSync('/mnt/user-data') || fs.existsSync('/mnt/skills')) return 'lite';
  try {
    const probe = loadJson<any>(path.join(SKILL_ROOT, '.blender_probe.json'));
    if (probe && probe.verified && findBlender()) return 'blender';
  } catch { /* lanjut */ }
  return findBabylon() ? 'babylon' : 'lite';
}

interface Opts { _: string[]; [k: string]: any }

function parseOpts(argv: string[]): Opts | null {
  const specs: Record<string, 'string' | 'int' | 'flag'> = {
    audio: 'string', transcript: 'string', script: 'string', aspect: 'string',
    res: 'string', fps: 'int', root: 'string', backend: 'string',
  };
  const out: Opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const name = a.slice(2);
      const type = specs[name];
      if (type === undefined) { eprint(`opsi tidak dikenal: ${a}`); return null; }
      const v = argv[++i];
      if (v === undefined) { eprint(`opsi butuh nilai: ${a}`); return null; }
      out[name] = type === 'int' ? parseInt(v, 10) : v;
    } else out._.push(a);
  }
  return out;
}

export async function main(argv: string[]): Promise<number> {
  const a = parseOpts(argv);
  if (!a) return 1;
  const name = a._[0];
  if (!name) { eprint('pakai: new_project.ts <nama> --audio narasi.mp3'); return 1; }
  const aspect = a.aspect ?? '9:16';
  const res = a.res ?? '1080p';
  const fps = a.fps ?? 30;
  const root = a.root ?? 'stickman_projects';
  const backendArg: string | undefined = a.backend;
  if (backendArg && !['blender', 'babylon', 'three', 'lite'].includes(backendArg)) {
    eprint(`--backend harus salah satu dari: blender|babylon|lite (diterima juga: three)`);
    return 1;
  }
  if (!['9:16', '16:9', '1:1'].includes(aspect)) { eprint(`--aspect harus salah satu dari: 9:16|16:9|1:1`); return 1; }
  if (!['720p', '1080p'].includes(res)) { eprint(`--res harus salah satu dari: 720p|1080p`); return 1; }

  const proj = path.resolve(root, name);
  for (const d of ['audio', 'references', 'scenes', 'render', 'exports']) {
    fs.mkdirSync(path.join(proj, d), { recursive: true });
  }
  let audioRel: string | null = null;
  if (a.audio) {
    const src = path.resolve(a.audio);
    const dst = path.join(proj, 'audio', 'narration' + path.extname(src).toLowerCase());
    fs.copyFileSync(src, dst);
    audioRel = `audio/${path.basename(dst)}`;
  }
  if (a.script) fs.copyFileSync(path.resolve(a.script), path.join(proj, 'script.txt'));

  const { main: timelineMain } = await import('./timeline.ts');
  let timing: string;
  if (a.transcript) {
    fs.copyFileSync(path.resolve(a.transcript), path.join(proj, 'transcript.json'));
    const rc = await timelineMain(['words', proj, '--transcript', path.join(proj, 'transcript.json')]);
    if (rc) return rc;
    timing = 'transcript';
  } else if (a.script && audioRel) {
    const { main: alignMain } = await import('./audio_align.ts');
    const rc = await alignMain([proj, '--audio', audioRel, '--script', path.join(proj, 'script.txt')]);
    if (rc) return rc;
    timing = 'estimated';
  } else timing = 'none';

  if (timing !== 'none') {
    const rc = await timelineMain(['captions', proj]);
    if (rc) return rc;
  }

  const sb = path.join(proj, 'storyboard.json');
  if (!fs.existsSync(sb)) {
    saveJson(sb, {
      title: name, fps, aspect, resolution: res, audio: audioRel,
      timingSource: timing, backend3d: backendArg ? (backendArg === 'three' ? 'babylon' : backendArg) : defaultBackend(), mode: '3d',
      defaultTransition: { type: 'whip', dur: 0.35, dir: 'left' },
      captionStyle: {}, grade: { vignette: 0.22 },
      scenes: [{ id: 's01', startWord: 0, notes: 'HOOK' }],
    });
  }
  const tpl = path.join(SKILL_ROOT, 'templates', 'project', 'scenes', 'example_3d.ts');
  const sceneDir = path.join(proj, 'scenes');
  if (fs.existsSync(tpl) && fs.readdirSync(sceneDir).length === 0) {
    fs.copyFileSync(tpl, path.join(sceneDir, '_example_3d.ts'));
    fs.copyFileSync(path.join(SKILL_ROOT, 'templates', 'project', 'scenes', 'example_2d.ts'), path.join(sceneDir, '_example_2d.ts'));
  }
  const notes = path.join(proj, 'NOTES.md');
  if (!fs.existsSync(notes)) {
    fs.writeFileSync(notes, `# ${name}\n\n## Konsep\n\n## Pembagian adegan\n\n## Riwayat revisi\n- v1: dibuat\n`, 'utf8');
  }
  console.log(`OK project: ${proj}\n  timing: ${timing}\n  lanjut: isi storyboard.json + scenes/*.ts lalu \`node scripts/make_video.ts ${proj}\``);
  return 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String((err as any)?.stack ?? err)); process.exit(1); },
  );
}
