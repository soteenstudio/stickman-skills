#!/usr/bin/env node
/**
 * Build the skill package for Claude.ai (upload format: the skill folder at
 * the top level of the ZIP).
 *
 *   dist/stickman-skill.skill   MAIN - send this file to the user in Claude.ai
 *                               chat; its file card has a **Save plugin**
 *                               button (when the org allows it) and download.
 *   dist/stickman-skill.zip     BACKUP - identical content, for manual upload:
 *                               Customize → Skills → + → Create skill → Upload a skill.
 *
 *     node build_skill_zip.ts                    # from skills/stickman-skill
 *     node build_skill_zip.ts --require-babylon  # fail if engine/vendor/babylon.module.js is missing (CI)
 *
 * (legacy alias: --require-three)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO, SRC, buildPackages } from './install.ts';

interface Opts { src: string; requireBabylon: boolean }

function fail(message: string, code: number): never {
  console.error(message);
  process.exit(code);
}

function parseArgs(argv: string[]): Opts {
  const opts: Opts = { src: SRC, requireBabylon: false };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '--src') {
      if (i + 1 >= argv.length) fail('build_skill_zip: option --src needs a value', 2);
      opts.src = argv[++i];
    } else if (arg.startsWith('--src=')) {
      opts.src = arg.slice(6);
    } else if (arg === '--require-babylon' || arg === '--require-three') {
      opts.requireBabylon = true;
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        'Usage: node build_skill_zip.ts [--src DIR] [--require-babylon]\n' +
        '  --src DIR            skill folder (default: skills/stickman-skill)\n' +
        '  --require-babylon    fail when engine/vendor/babylon.module.js is missing (used by CI)\n' +
        '  --require-three      legacy alias of --require-babylon',
      );
      process.exit(0);
    } else {
      fail(`build_skill_zip: unknown option: ${arg}`, 2);
    }
  }
  return opts;
}

function main(argv: string[]): number {
  const opts = parseArgs(argv);
  const src = path.resolve(opts.src);

  // CI guard: refuse to ship a package without the vendored engine.
  if (opts.requireBabylon && !fs.existsSync(path.join(src, 'engine', 'vendor', 'babylon.module.js'))) {
    fail('Babylon.js is not vendored. Run: pnpm install (in the skill folder)', 1);
  }

  const { skill, zip } = buildPackages(src, path.join(REPO, 'dist'));
  console.log(`OK ${skill} (${(fs.statSync(skill).size / 1e6).toFixed(2)} MB)  ← utama (Save plugin)`);
  console.log(`OK ${zip} (${(fs.statSync(zip).size / 1e6).toFixed(2)} MB)  ← cadangan (upload manual)`);
  return 0;
}

const self = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (self === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e: any) {
    console.error(e?.stack ?? String(e));
    process.exit(1);
  }
}
