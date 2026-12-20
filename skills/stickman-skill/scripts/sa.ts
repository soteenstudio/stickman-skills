#!/usr/bin/env node
/**
 * Stickman Skill (SoTeen Studio) — satu pintu untuk semua perintah (100% TypeScript).
 *
 *   node scripts/sa.ts check [--test]                     cek lingkungan (+ uji render nyata)
 *   node scripts/sa.ts blender [--test]                   deteksi Blender + uji render Eevee
 *   node scripts/sa.ts selftest [--babylon]               uji fondasi teknis lengkap (termasuk uji layer)
 *   node scripts/sa.ts layertest [--babylon] [--keep DIR] uji akurasi layer/occlusion
 *   node scripts/sa.ts layercompare [--n 40 --seed 5]     uji layer SELURUH layar Lite3D vs Babylon.js
 *   node scripts/sa.ts layerfuzz [--n 60 --seed 1]        uji ACAK layer (raycast)
 *   node scripts/sa.ts sharptest [--babylon] [--keep DIR] uji KETAJAMAN (anti-buram) close-up
 *   node scripts/sa.ts gaittest                           uji FISIKA jalan/lari
 *   node scripts/sa.ts holdtest                           uji tangan MEMEGANG/MERAIH (IK), papan & rambut
 *   node scripts/sa.ts perftest [--babylon]               uji KECEPATAN render adegan berat
 *   node scripts/sa.ts new <nama> --audio a.mp3 [--transcript t.json | --script naskah.txt]
 *                              [--aspect 9:16 --res 1080p --fps 30 --root DIR --backend blender|babylon|lite]
 *   node scripts/sa.ts words <project> --transcript t.json
 *   node scripts/sa.ts align <project> --audio audio/narration.mp3 --script script.txt
 *   node scripts/sa.ts captions <project> [--max-words 2]
 *   node scripts/sa.ts show <project> [--from 0 --to 20]
 *   node scripts/sa.ts build <project>                    storyboard.json → timeline.json
 *   node scripts/sa.ts stills <project> 1.2,4,9.5 [--overview] [--res 720p]
 *   node scripts/sa.ts render <project> [--scenes s02,s04] [--res 720p]
 *   node scripts/sa.ts encode <project> [--name judul] [--res 720p]
 *   node scripts/sa.ts qc <project> [--video file.mp4]
 *   node scripts/sa.ts make <project> [--res 720p] [--scenes s03] [--name judul] [--budget 270]
 *   node scripts/sa.ts preview <project>                  server pratinjau interaktif di browser
 *
 * Prasyarat: Node.js ≥ 22.18 (TypeScript native), FFmpeg, dan dependensi skill (`pnpm install`).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SKILL_ROOT, startServer, isMain, eprint } from './common.ts';

type MainFn = (argv: string[]) => Promise<number> | number;

const COMMANDS = 'check|blender|selftest|holdtest|gaittest|perftest|sharptest|layercompare|layerfuzz|layertest|' +
  'new|words|captions|show|build|align|render|encode|qc|make|stills|preview';

const HELP = `Stickman Skill (SoTeen Studio) — satu pintu untuk semua perintah.

  node scripts/sa.ts check [--test]                     cek lingkungan (+ uji render nyata)
  node scripts/sa.ts blender [--test]                   deteksi Blender + uji render Eevee (mode semi-realistis)
  node scripts/sa.ts selftest [--babylon]               uji fondasi teknis lengkap (termasuk uji layer)
  node scripts/sa.ts layertest [--babylon] [--keep DIR] uji akurasi layer/occlusion (lantai, dinding, karakter)
  node scripts/sa.ts layercompare [--n 40 --seed 5]     uji layer SELURUH layar Lite3D vs Babylon.js
  node scripts/sa.ts layerfuzz [--n 60 --seed 1]        uji ACAK layer (raycast) berbagai kondisi
  node scripts/sa.ts sharptest [--babylon] [--keep DIR] uji KETAJAMAN (anti-buram) close-up karakter/poster/dinding
  node scripts/sa.ts gaittest                           uji FISIKA jalan/lari (telapak menapak, tidak meluncur)
  node scripts/sa.ts holdtest                           uji tangan MEMEGANG/MERAIH (IK), papan karakter, kepala & rambut
  node scripts/sa.ts perftest [--babylon]               uji KECEPATAN render adegan berat (cegah perlambatan drastis)
  node scripts/sa.ts new <nama> --audio a.mp3 [--transcript t.json | --script naskah.txt]
                                 [--aspect 9:16 --res 1080p --fps 30 --root DIR]
  node scripts/sa.ts words <project> --transcript t.json
  node scripts/sa.ts align <project> --audio audio/narration.mp3 --script naskah.txt
  node scripts/sa.ts captions <project> [--max-words 2]
  node scripts/sa.ts show <project> [--from 0 --to 20]   tabel kata+waktu untuk memilih titik potong adegan
  node scripts/sa.ts build <project>                    storyboard.json → timeline.json
  node scripts/sa.ts stills <project> 1.2,4,9.5 [--overview] [--res 720p]
  node scripts/sa.ts render <project> [--scenes s02,s04] [--res 720p]
  node scripts/sa.ts encode <project> [--name judul] [--res 720p]
  node scripts/sa.ts qc <project> [--video file.mp4]
  node scripts/sa.ts make <project> [--res 720p] [--scenes s03] [--name judul]   pipeline lengkap
  node scripts/sa.ts preview <project>                  server pratinjau interaktif di browser

Semua perintah memakai Node.js (TypeScript native) — tidak ada Python yang terlibat
(kecuali skrip render Blender yang dijalankan di dalam Blender).
`;

/** Peta perintah → modul (semua modul mengekspor `main(argv): Promise<number>`). */
const MODULES: Record<string, { mod: string; prepend?: string[] }> = {
  check: { mod: './check_env.ts' },
  new: { mod: './new_project.ts' },
  words: { mod: './timeline.ts', prepend: ['words'] },
  captions: { mod: './timeline.ts', prepend: ['captions'] },
  show: { mod: './timeline.ts', prepend: ['show'] },
  build: { mod: './timeline.ts', prepend: ['build'] },
  align: { mod: './audio_align.ts' },
  blender: { mod: './blender_bridge.ts' },
  render: { mod: './render.ts' },
  encode: { mod: './encode.ts' },
  qc: { mod: './qc.ts' },
  make: { mod: './make_video.ts' },
};

const TESTS = new Set(['selftest', 'holdtest', 'gaittest', 'perftest', 'sharptest', 'layercompare', 'layerfuzz', 'layertest']);

async function preview(rest: string[]): Promise<number> {
  const projectArg = rest[0];
  if (!projectArg) { eprint('pakai: sa.ts preview <project>'); return 1; }
  const { server, port } = await startServer(path.resolve(projectArg));
  console.log(`Buka: http://127.0.0.1:${port}/skill/engine/player.html?project=/project/&preview=1  ` +
    `(Ctrl+C untuk berhenti; Spasi = play/pause)`);
  await new Promise<void>((resolve) => {
    const keep = setInterval(() => { /* jaga proses tetap hidup */ }, 3600_000);
    const stop = () => { clearInterval(keep); server.close(); resolve(); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  return 0;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const rest = argv.slice(1);
  if (!cmd || cmd === '-h' || cmd === '--help') { console.log(HELP); return 0; }

  if (cmd === 'stills') {
    if (rest.length < 2) { eprint('pakai: sa.ts stills <project> 1.0,2.5 [--overview]'); return 1; }
    const { main: m } = await import('./render.ts');
    return (await m([rest[0], '--stills', rest[1], ...rest.slice(2)])) ?? 0;
  }
  if (cmd === 'preview') return preview(rest);

  if (TESTS.has(cmd)) {
    const { main: m } = await import(`../tests/${cmd}.ts`);
    return (await m(rest)) ?? 0;
  }

  const entry = MODULES[cmd];
  if (!entry) {
    eprint(`perintah tidak dikenal: ${cmd}\n`);
    console.log(HELP);
    return 1;
  }
  const mod: { main: MainFn } = await import(entry.mod);
  return (await mod.main([...(entry.prepend ?? []), ...rest])) ?? 0;
}

if (isMain(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err) => { eprint(String(err?.stack ?? err)); process.exit(1); },
  );
}

export { SKILL_ROOT, pathToFileURL };
