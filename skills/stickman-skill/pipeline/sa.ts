#!/usr/bin/env node
/**
 * Stickman Skill (SoTeen Studio) - one entry point for every command (100% TypeScript).
 *
 *   node pipeline/sa.ts check [--test]                     environment check (+ real render test)
 *   node pipeline/sa.ts blender [--test]                   detect Blender + Eevee render test
 *   node pipeline/sa.ts selftest [--babylon]               full technical foundation test (incl. layers)
 *   node pipeline/sa.ts layertest [--babylon] [--keep D]   layer/occlusion accuracy test
 *   node pipeline/sa.ts layercompare [--n 40 --seed 5]     full-screen layer test Lite3D vs Babylon.js
 *   node pipeline/sa.ts layerfuzz [--n 60 --seed 1]        random layer test (raycast)
 *   node pipeline/sa.ts sharptest [--babylon] [--keep D]   close-up SHARPNESS (anti-blur) test
 *   node pipeline/sa.ts gaittest                          walk/run PHYSICS test
 *   node pipeline/sa.ts holdtest                          HOLD/REACH hand IK, board & hair test
 *   node pipeline/sa.ts perftest [--babylon]               heavy-scene render SPEED test
 *   node pipeline/sa.ts qatest [--no-engine]               quality-gate self-test (script, storyboard, camera, spatial)
 *   node pipeline/sa.ts new <name> --audio a.mp3 [--transcript t.json | --script script.txt]
 *                              [--aspect 9:16 --res 1080p --fps 30 --root DIR --backend blender|babylon|lite]
 *   node pipeline/sa.ts words <project> --transcript t.json
 *   node pipeline/sa.ts align <project> --audio audio/narration.mp3 --script script.txt
 *   node pipeline/sa.ts captions <project> [--max-words 2]
 *   node pipeline/sa.ts scriptqc <project> [--script script.txt] [--strict] [--fix]   proofread + caption sync
 *   node pipeline/sa.ts storyqc <project> [--strict]        continuity / style guide / transition gate
 *   node pipeline/sa.ts sceneaudit <project> [--scenes s03] [--intersections]
 *                                                          live camera framing + spatial audit
 *   node pipeline/sa.ts show <project> [--from 0 --to 20]
 *   node pipeline/sa.ts build <project>                    storyboard.json → timeline.json
 *   node pipeline/sa.ts stills <project> 1.2,4,9.5 [--overview] [--res 720p]
 *   node pipeline/sa.ts render <project> [--scenes s02,s04] [--res 720p]
 *   node pipeline/sa.ts encode <project> [--name title] [--res 720p] [--music music.wav] [--music-db -22]
 *   node pipeline/sa.ts qc <project> [--video file.mp4]
 *   node pipeline/sa.ts make <project> [--res 720p] [--scenes s03] [--name title] [--budget 270] [--music music.wav] [--music-db -22]
 *   node pipeline/sa.ts preview <project>                  interactive preview server in the browser
  node pipeline/sa.ts visuals                           (legacy) list optional reference sheets
 *
 * Prerequisites: Node.js ≥ 22.18 (native TypeScript), FFmpeg, and the skill dependencies (`pnpm install`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SKILL_ROOT, startServer, isMain, eprint } from './shared.ts';

type MainFn = (argv: string[]) => Promise<number> | number;

const HELP = `Stickman Skill (SoTeen Studio) - one entry point for every command.

  node pipeline/sa.ts check [--test]                     environment check (+ real render test)
  node pipeline/sa.ts blender [--test]                   detect Blender + Eevee render test (semi-realistic mode)
  node pipeline/sa.ts selftest [--babylon]               full technical foundation test (incl. layer test)
  node pipeline/sa.ts layertest [--babylon] [--keep DIR] layer/occlusion accuracy (floor, wall, character)
  node pipeline/sa.ts layercompare [--n 40 --seed 5]     full-screen layer test Lite3D vs Babylon.js
  node pipeline/sa.ts layerfuzz [--n 60 --seed 1]        random layer test (raycast) across conditions
  node pipeline/sa.ts sharptest [--babylon] [--keep DIR] close-up SHARPNESS (anti-blur): character/poster/wall
  node pipeline/sa.ts gaittest                           walk/run PHYSICS (soles planted, no sliding)
  node pipeline/sa.ts holdtest                           hand HOLD/REACH (IK), character board, head & hair
  node pipeline/sa.ts perftest [--babylon]               heavy-scene render SPEED (catches drastic slowdown)
  node pipeline/sa.ts qatest [--no-engine]               quality-gate self-test (script, storyboard, camera, spatial)
  node pipeline/sa.ts new <name> --audio a.mp3 [--transcript t.json | --script script.txt]
                                 [--aspect 9:16 --res 1080p --fps 30 --root DIR]
  node pipeline/sa.ts words <project> --transcript t.json
  node pipeline/sa.ts align <project> --audio audio/narration.mp3 --script script.txt
  node pipeline/sa.ts captions <project> [--max-words 2]
  node pipeline/sa.ts scriptqc <project> [--script script.txt] [--strict] [--fix]   proofread + caption sync
  node pipeline/sa.ts storyqc <project> [--strict]        continuity / style guide / transition gate
  node pipeline/sa.ts sceneaudit <project> [--scenes s03] [--intersections]
                                                         live camera framing + spatial audit
  node pipeline/sa.ts show <project> [--from 0 --to 20]   word+time table for picking scene cuts
  node pipeline/sa.ts build <project>                    storyboard.json → timeline.json
  node pipeline/sa.ts stills <project> 1.2,4,9.5 [--overview] [--res 720p]
  node pipeline/sa.ts render <project> [--scenes s02,s04] [--res 720p]
  node pipeline/sa.ts encode <project> [--name title] [--res 720p] [--music music.wav] [--music-db -22]
  node pipeline/sa.ts qc <project> [--video file.mp4]
  node pipeline/sa.ts make <project> [--res 720p] [--scenes s03] [--name title] [--budget 270] [--music music.wav] [--music-db -22]   full pipeline
  node pipeline/sa.ts preview <project>                  interactive preview server in the browser
  node pipeline/sa.ts visuals                           (legacy) list optional reference sheets

Every command runs on Node.js (native TypeScript) - no Python is involved
(except the Blender render script, which runs inside Blender).
`;

/** Command → module map (every module exports `main(argv): Promise<number>`). */
const MODULES: Record<string, { mod: string; prepend?: string[] }> = {
  check: { mod: './doctor.ts' },
  new: { mod: './scaffold.ts' },
  words: { mod: './cue.ts', prepend: ['words'] },
  captions: { mod: './cue.ts', prepend: ['captions'] },
  show: { mod: './cue.ts', prepend: ['show'] },
  build: { mod: './cue.ts', prepend: ['build'] },
  align: { mod: './align.ts' },
  scriptqc: { mod: './scriptqc.ts' },
  storyqc: { mod: './storyqc.ts' },
  sceneaudit: { mod: './sceneaudit.ts' },
  blender: { mod: './blender.ts' },
  render: { mod: './raster.ts' },
  encode: { mod: './mux.ts' },
  qc: { mod: './inspect.ts' },
  make: { mod: './produce.ts' },
};

// CLI command name → spec file. The command names are part of the public CLI
// and never change; the files themselves are free to have clearer names.
const TESTS: Record<string, string> = {
  selftest: 'suite',
  holdtest: 'grasp',
  gaittest: 'gait',
  perftest: 'speed',
  sharptest: 'sharpness',
  layercompare: 'parity',
  layerfuzz: 'fuzz',
  layertest: 'layers',
  qatest: 'qa',
};

/** Print the visual reference sheets so the AI knows exactly what to open. */
function visuals(): number {
  const dir = path.join(SKILL_ROOT, 'assets', 'visuals');
  if (!fs.existsSync(dir)) { eprint(`visuals folder not found: ${dir}`); return 1; }
  const files = fs.readdirSync(dir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).sort();
  console.log('Gambar referensi lama (OPSIONAL - bukan sumber gaya):');
  for (const f of files) console.log(`  ${path.join(dir, f)}`);
  console.log('Acuan resmi: art-direction/style.md § Hardcoded Art Style + art-direction/visual-lock.json.');
  return 0;
}

/** Serve the project and keep running until Ctrl+C. */
async function preview(rest: string[]): Promise<number> {
  const projectArg = rest[0];
  if (!projectArg) { eprint('usage: sa.ts preview <project>'); return 1; }

  const { server, port } = await startServer(path.resolve(projectArg));
  console.log(`Open: http://127.0.0.1:${port}/skill/src/viewer.html?project=/project/&preview=1  ` +
    '(Ctrl+C to stop; Space = play/pause)');

  await new Promise<void>((resolve) => {
    const keepAlive = setInterval(() => { /* keep the event loop busy */ }, 3600_000);
    const stop = () => { clearInterval(keepAlive); server.close(); resolve(); };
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

  // `stills` is sugar over raster.ts.
  if (cmd === 'stills') {
    if (rest.length < 2) { eprint('usage: sa.ts stills <project> 1.0,2.5 [--overview]'); return 1; }
    const { main: renderMain } = await import('./raster.ts');
    return (await renderMain([rest[0], '--stills', rest[1], ...rest.slice(2)])) ?? 0;
  }

  if (cmd === 'preview') return preview(rest);
  if (cmd === 'visuals') return visuals();

  // Test suites live in ../specs/.
  const testFile = TESTS[cmd];
  if (testFile) {
    const { main: testMain } = await import(`../specs/${testFile}.ts`);
    return (await testMain(rest)) ?? 0;
  }

  const entry = MODULES[cmd];
  if (!entry) {
    eprint(`unknown command: ${cmd}\n`);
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
