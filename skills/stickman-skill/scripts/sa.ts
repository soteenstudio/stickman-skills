#!/usr/bin/env node
/**
 * Stickman Skill (SoTeen Studio) - one entry point for every command (100% TypeScript).
 *
 *   node scripts/sa.ts check [--test]                     environment check (+ real render test)
 *   node scripts/sa.ts blender [--test]                   detect Blender + Eevee render test
 *   node scripts/sa.ts selftest [--babylon]               full technical foundation test (incl. layers)
 *   node scripts/sa.ts layertest [--babylon] [--keep D]   layer/occlusion accuracy test
 *   node scripts/sa.ts layercompare [--n 40 --seed 5]     full-screen layer test Lite3D vs Babylon.js
 *   node scripts/sa.ts layerfuzz [--n 60 --seed 1]        random layer test (raycast)
 *   node scripts/sa.ts sharptest [--babylon] [--keep D]   close-up SHARPNESS (anti-blur) test
 *   node scripts/sa.ts gaittest                          walk/run PHYSICS test
 *   node scripts/sa.ts holdtest                          HOLD/REACH hand IK, board & hair test
 *   node scripts/sa.ts perftest [--babylon]               heavy-scene render SPEED test
 *   node scripts/sa.ts new <name> --audio a.mp3 [--transcript t.json | --script script.txt]
 *                              [--aspect 9:16 --res 1080p --fps 30 --root DIR --backend blender|babylon|lite]
 *   node scripts/sa.ts words <project> --transcript t.json
 *   node scripts/sa.ts align <project> --audio audio/narration.mp3 --script script.txt
 *   node scripts/sa.ts captions <project> [--max-words 2]
 *   node scripts/sa.ts show <project> [--from 0 --to 20]
 *   node scripts/sa.ts build <project>                    storyboard.json → timeline.json
 *   node scripts/sa.ts stills <project> 1.2,4,9.5 [--overview] [--res 720p]
 *   node scripts/sa.ts render <project> [--scenes s02,s04] [--res 720p]
 *   node scripts/sa.ts encode <project> [--name title] [--res 720p]
 *   node scripts/sa.ts qc <project> [--video file.mp4]
 *   node scripts/sa.ts make <project> [--res 720p] [--scenes s03] [--name title] [--budget 270]
 *   node scripts/sa.ts preview <project>                  interactive preview server in the browser
 *
 * Prerequisites: Node.js ≥ 22.18 (native TypeScript), FFmpeg, and the skill dependencies (`pnpm install`).
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SKILL_ROOT, startServer, isMain, eprint } from './common.ts';

type MainFn = (argv: string[]) => Promise<number> | number;

const HELP = `Stickman Skill (SoTeen Studio) - one entry point for every command.

  node scripts/sa.ts check [--test]                     environment check (+ real render test)
  node scripts/sa.ts blender [--test]                   detect Blender + Eevee render test (semi-realistic mode)
  node scripts/sa.ts selftest [--babylon]               full technical foundation test (incl. layer test)
  node scripts/sa.ts layertest [--babylon] [--keep DIR] layer/occlusion accuracy (floor, wall, character)
  node scripts/sa.ts layercompare [--n 40 --seed 5]     full-screen layer test Lite3D vs Babylon.js
  node scripts/sa.ts layerfuzz [--n 60 --seed 1]        random layer test (raycast) across conditions
  node scripts/sa.ts sharptest [--babylon] [--keep DIR] close-up SHARPNESS (anti-blur): character/poster/wall
  node scripts/sa.ts gaittest                           walk/run PHYSICS (soles planted, no sliding)
  node scripts/sa.ts holdtest                           hand HOLD/REACH (IK), character board, head & hair
  node scripts/sa.ts perftest [--babylon]               heavy-scene render SPEED (catches drastic slowdown)
  node scripts/sa.ts new <name> --audio a.mp3 [--transcript t.json | --script script.txt]
                                 [--aspect 9:16 --res 1080p --fps 30 --root DIR]
  node scripts/sa.ts words <project> --transcript t.json
  node scripts/sa.ts align <project> --audio audio/narration.mp3 --script script.txt
  node scripts/sa.ts captions <project> [--max-words 2]
  node scripts/sa.ts show <project> [--from 0 --to 20]   word+time table for picking scene cuts
  node scripts/sa.ts build <project>                    storyboard.json → timeline.json
  node scripts/sa.ts stills <project> 1.2,4,9.5 [--overview] [--res 720p]
  node scripts/sa.ts render <project> [--scenes s02,s04] [--res 720p]
  node scripts/sa.ts encode <project> [--name title] [--res 720p]
  node scripts/sa.ts qc <project> [--video file.mp4]
  node scripts/sa.ts make <project> [--res 720p] [--scenes s03] [--name title]   full pipeline
  node scripts/sa.ts preview <project>                  interactive preview server in the browser

Every command runs on Node.js (native TypeScript) - no Python is involved
(except the Blender render script, which runs inside Blender).
`;

/** Command → module map (every module exports `main(argv): Promise<number>`). */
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

const TESTS = new Set([
  'selftest', 'holdtest', 'gaittest', 'perftest',
  'sharptest', 'layercompare', 'layerfuzz', 'layertest',
]);

/** Serve the project and keep running until Ctrl+C. */
async function preview(rest: string[]): Promise<number> {
  const projectArg = rest[0];
  if (!projectArg) { eprint('usage: sa.ts preview <project>'); return 1; }

  const { server, port } = await startServer(path.resolve(projectArg));
  console.log(`Open: http://127.0.0.1:${port}/skill/engine/player.html?project=/project/&preview=1  ` +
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

  // `stills` is sugar over render.ts.
  if (cmd === 'stills') {
    if (rest.length < 2) { eprint('usage: sa.ts stills <project> 1.0,2.5 [--overview]'); return 1; }
    const { main: renderMain } = await import('./render.ts');
    return (await renderMain([rest[0], '--stills', rest[1], ...rest.slice(2)])) ?? 0;
  }

  if (cmd === 'preview') return preview(rest);

  // Test suites live in ../tests/<name>.ts.
  if (TESTS.has(cmd)) {
    const { main: testMain } = await import(`../tests/${cmd}.ts`);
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
