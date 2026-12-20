#!/usr/bin/env node
/* Cek kemampuan lingkungan secara otomatis (tidak menginstal apa pun).
   node check_env.ts            ringkasan cepat
   node check_env.ts --test     + uji render nyata: engine 2D, 3D Lite, 3D Babylon (bila ada), Blender Eevee (bila ada).

   Output JSON: tools yang ada, mode yang TERBUKTI berjalan, dan rekomendasi.
*/

import fs from 'fs';
import path from 'path';
import os from 'os';
import { execSync } from 'child_process';
import { once } from 'events';

// Simpan hasil ke file lokal (mirip save_json dari common.ts)
function saveJson(filePath: string, data: unknown) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), { encoding: 'utf8' });
}

// Jalankan perintah dan ambil output baris pertama
function ver(cmd: string[]): string | null {
  try {
    return execSync(cmd, { encoding: 'utf8', timeout: 20, cwd: path.resolve() })
      .splitlines()[0]
      .trim();
  } catch {
    return null;
  }
}

function which(cmd: string): boolean {
  try { execSync(`where ${cmd}`, { encoding: 'utf8', timeout: 5 }); return true; }
  catch { return false; }
}

// Deteksi surface (mirip fungsi di check_env.py)
function detectSurface(): string {
  const userData = path.exists('/mnt/user-data') || path.exists('/mnt/skills');
  if (userData) return 'claude-ai-sandbox';
  if (process.env.CLAUDECODE || process.env.CLAUDE_CODE_ENTRYPOINT) return 'claude-code';
  return 'local';
}

// Cek apakah file/direktori ada
function fileExists(p: string): boolean { return fs.existsSync(p); }

function main() {
  const surface = detectSurface();
  const rep: any = {
    surface,
    os: os.platform(),
    node: ver(['node', '-v']),
    npm: ver(['npm', '-v']),
    ffmpeg: ver(['ffmpeg', '-version']),
    ffprobe: ver(['ffprobe', '-version']),
    python_modules: {
      playwright: fileExists(path.join(process.cwd(), 'node_modules', 'playwright')) ||
        !!tryImport('playwright'),
      pil: tryImport('PIL'),
      numpy: tryImport('numpy'),
      scipy: tryImport('scipy'),
      'faster-whisper': tryImport('faster-whisper'),
      whisper: tryImport('whisper'),
    },
    three_js: false,
    missing: [] as string[],
    verified: {},
    blender: null,
    hardware: null,
    note_blender: null,
    note: '',
    note_test: '',
    mode: '2d' as string | null,
    recommended: '' as string,
  };

  // Cek Three.js (Babylon.js vendor)
  try {
    const threePath = path.resolve(process.cwd(), 'engine', 'vendor', 'babylon.module.js');
    rep.three_js = fileExists(threePath);
  } catch { rep.three_js = false; }

  // Cek missing tools
  if (!rep.ffmpeg || !rep.ffprobe) rep.missing.push('ffmpeg/ffprobe');
  for (const m of ['playwright', 'pil', 'numpy']) {
    if (!rep.python_modules[m as keyof any]?.toString().includes('true')) {
      rep.missing.push(m);
    }
  }

  // Cek Blender (hanya komputer user, bukan Claude.ai chat)
  if (surface !== 'claude-ai-sandbox') {
    // Probe blender via bridge (asumsi ada scripts/blender_bridge.ts)
    try {
      const bridgePath = path.resolve(process.cwd(), 'scripts', 'blender_bridge.ts');
      if (fileExists(bridgePath)) {
        // coba import dan panggil probe
        const mod = await import(bridgePath);
        if (mod.probeBlender) {
          rep.blender = await mod.probeBlender({ test: false });
          rep.hardware = await mod.hardwareInfo ? await mod.hardwareInfo() : null;
        }
      }
    } catch { /* abaikan error, biarkan null */ }
  }

  // Logika backend3d & rekomendasi (sesuai three.js versi tapi diadaptasi)
  const canNpm = !!ver(['npm', '-v']);
  const threePresent = rep.three_js;

  // Claude.ai chat: pakai Lite3D saja
  if (surface === 'claude-ai-sandbox') {
    rep.backend3d = 'lite';
    rep.recommended = '3D Lite3D (rekomendasi untuk Claude.ai chat — tidak bisa instal software tambahan)';
    rep.mode = '2d';
  }
  // Jika punya uji render (selftest) dan tidak ada lite3d/three
  else if (rep.verified && !rep.verified.lite3d && !rep.verified.three && rep.backend3d !== 'blender') {
    rep.backend3d = null;
    rep.recommended = '2D (kedua mode 3D tidak bisa dipakai)';
    rep.mode = '2d';
  }
  // Jika punya three.js
  else if (threePresent) {
    rep.backend3d = 'babylon';
    rep.recommended = '3D Babylon.js (default setelah port dari Three.js)';
  }
  // Jika Blender ok
  else if (rep.blender && rep.blender.ok) {
    rep.backend3d = 'blender';
    rep.recommended = `3D Blender Eevee semi-realistis (default komputer mumpuni) — ${rep.blender.reason}`;
  }
  // Jika ada catatan blender tapi blender tidak ok
  else if (rep.blender && rep.blender.path) {
    rep.blender_note = `Blender ada tetapi tidak dipakai: ${rep.blender.reason}`;
    rep.backend3d = 'three';
    rep.recommended = '3D Three.js (default)';
  }
  // Fallback
  else if (rep.blender_note) {
    rep.backend3d = 'three';
    rep.recommended = '3D Three.js (default)';
  }
  else if (rep.missing.length > 0) {
    rep.recommended = `lengkapi dulu: ${rep.missing.join(', ')}`;
    rep.mode = '2d';
  }
  else {
    rep.recommended = 'tidak ada mode yang lolos uji — perbaiki Chromium/Playwright dulu';
    rep.mode = '2d';
  }

  // Catatan test
  if (!rep.verified && rep.missing) {
    rep.note_test = 'jalankan dengan --test untuk verifikasi nyata';
  }

  // Print JSON hasil
  console.log(JSON.stringify(rep, null, 2));
  // Simpan ke file lokal
  saveJson(path.join(process.cwd(), '.check_env.json'), rep);
}

// Helper: coba import modul (mirip importlib di Python)
function tryImport(moduleName: string): boolean {
  try {
    // @ts-expect-error dynamic import
    // @ts-ignore
    require.resolve(moduleName);
    return true;
  } catch {
    return false;
  }
}

main();