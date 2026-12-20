/**
 * Vendor engine 3D: bundel `@babylonjs/core` (registry npm resmi) menjadi satu file ESM
 * `engine/vendor/babylon.module.js` yang disajikan ke browser oleh server render (`/vendor/`).
 *
 *   node scripts/vendor.ts        (atau: pnpm vendor)
 *
 * Berjalan saat `pnpm install` (postinstall) dan di CI. Bila gagal, engine 3D jatuh ke Lite3D
 * (lihat `sa.ts check`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { ENGINE, SKILL_ROOT, eprint, isMain } from './common.ts';

export async function vendorBabylon(): Promise<boolean> {
  const out = path.join(ENGINE, 'vendor', 'babylon.module.js');
  const entry = path.join(SKILL_ROOT, 'node_modules', '@babylonjs', 'core', 'index.js');
  if (!fs.existsSync(entry)) {
    eprint('[vendor] @babylonjs/core belum terpasang → jalankan: pnpm install');
    return false;
  }
  let esbuild: typeof import('esbuild');
  try {
    esbuild = await import('esbuild');
  } catch {
    eprint('[vendor] esbuild belum terpasang → jalankan: pnpm install');
    return false;
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const res = await esbuild.build({
    entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser',
    target: 'es2022', outfile: out, minify: true, legalComments: 'none', logLevel: 'warning',
    banner: { js: '/* Babylon.js (Apache-2.0) — dibundel dari @babylonjs/core oleh SoTeen Stickman Skill */' },
  });
  if (res.errors.length) return false;
  const mb = fs.statSync(out).size / 1e6;
  console.log(`OK vendor babylon → engine/vendor/babylon.module.js (${mb.toFixed(2)} MB)`);
  return true;
}

if (isMain(import.meta.url)) {
  vendorBabylon().then((ok) => process.exit(ok ? 0 : 1), (e) => { eprint(String(e)); process.exit(1); });
}
