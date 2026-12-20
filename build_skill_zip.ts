#!/usr/bin/env node
/**
 * Buat paket skill untuk Claude.ai (format upload: folder skill di level teratas ZIP).
 *
 *   dist/stickman-skill.skill   UTAMA — kirim file ini ke user di chat Claude.ai; kartu filenya
 *                               punya tombol **Save plugin** (bila diizinkan organisasi) & unduh.
 *   dist/stickman-skill.zip     CADANGAN — isi identik, untuk upload manual:
 *                               Customize → Skills → + → Create skill → Upload a skill.
 *
 *     node build_skill_zip.ts                 # dari skills/stickman-skill
 *     node build_skill_zip.ts --require-babylon  # gagal bila engine/vendor/babylon.module.js belum ada (dipakai CI)
 *
 * (alias lama: --require-three)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO, SRC, buildPackages } from './install.ts';

interface Opts { src: string; requireBabylon: boolean }

function eprintExit(msg: string, code: number): never {
  console.error(msg);
  process.exit(code);
}

function parseArgs(argv: string[]): Opts {
  const o: Opts = { src: SRC, requireBabylon: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--src') {
      if (i + 1 >= argv.length) eprintExit('build_skill_zip: opsi --src butuh nilai', 2);
      o.src = argv[++i];
    } else if (a.startsWith('--src=')) o.src = a.slice(6);
    else if (a === '--require-babylon' || a === '--require-three') o.requireBabylon = true;
    else if (a === '-h' || a === '--help') {
      console.log(
        'Penggunaan: node build_skill_zip.ts [--src DIR] [--require-babylon]\n' +
          '  --src DIR            folder skill (default: skills/stickman-skill)\n' +
          '  --require-babylon    gagal bila engine/vendor/babylon.module.js belum ada (dipakai CI)\n' +
          '  --require-three      alias lama dari --require-babylon',
      );
      process.exit(0);
    } else eprintExit(`build_skill_zip: opsi tidak dikenal: ${a}`, 2);
  }
  return o;
}

function main(argv: string[]): number {
  const a = parseArgs(argv);
  const src = path.resolve(a.src);
  if (a.requireBabylon && !fs.existsSync(path.join(src, 'engine', 'vendor', 'babylon.module.js'))) {
    eprintExit('Babylon.js belum di-vendor. Jalankan: pnpm install (di folder skill)', 1);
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
