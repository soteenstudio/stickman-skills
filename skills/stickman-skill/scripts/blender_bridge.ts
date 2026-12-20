#!/usr/bin/env node
/**
 * Jembatan Chromium ↔ Blender (Python bpy + Eevee) untuk backend3d "blender".
 *
 * Alur untuk satu adegan 3D:
 *   1. Adegan dijalankan di Chromium (runtime.ts, mode ekspor) → data statis + data per frame (engine/3d/blender_export.ts)
 *   2. Gambar kanvas (tekstur, papan karakter, sprite, langit) ditulis sebagai PNG ke folder kerja
 *   3. Blender dijalankan di latar belakang:  blender -b --factory-startup -P scripts/blender_render.py -- dump.json
 *      → render/blender/<WxH>/<adegan>/f<frame>.jpg (lapisan 3D semi-realistis, Eevee)
 *   4. render.ts lalu memakai frame itu seperti backend lain (overlay, transisi, grading, caption tetap di Chromium)
 *
 * Frame yang sudah ada tidak dirender ulang (resume). Bila adegan/engine berubah (hash), folder adegan dikosongkan.
 *
 * Juga dipakai check_env.ts:  findBlender(), probeBlender(test=true), hardwareInfo()
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { ENGINE, eprint, isMain, loadJson, run, saveJson, shaFiles, spawnStream, which } from './common.ts';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
export const RENDER_PY = path.join(HERE, 'blender_render.py');
const MIN_VERSION: [number, number] = [4, 2]; // Eevee Next
const MAX_SEC_PER_FRAME = 6.0; // uji 720p kualitas normal; lebih lambat = komputer kurang mumpuni → Babylon.js

// ------------------------------------------------------------------ deteksi
/** Glob sederhana (tanpa dependensi): hanya mendukung `*` dan `?` per segmen. */
export function globSync(pattern: string): string[] {
  const norm = pattern.replace(/\\/g, '/');
  const segs = norm.split('/').filter((s) => s.length > 0);
  let roots: string[];
  if (norm.startsWith('/')) roots = ['/'];
  else if (/^[A-Za-z]:/.test(norm)) { roots = [segs.shift() + '/']; }
  else roots = ['.'];
  const out: string[] = [];
  const walk = (dir: string, idx: number) => {
    if (idx >= segs.length) return;
    const seg = segs[idx];
    const last = idx === segs.length - 1;
    const isGlob = /[*?]/.test(seg);
    if (!isGlob) {
      const next = path.join(dir, seg);
      if (last) { if (fs.existsSync(next)) out.push(next); }
      else { try { if (fs.statSync(next).isDirectory()) walk(next, idx + 1); } catch { /* lanjut */ } }
      return;
    }
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    const re = new RegExp('^' + seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + '$');
    for (const n of names) {
      if (!re.test(n)) continue;
      const next = path.join(dir, n);
      if (last) out.push(next);
      else { try { if (fs.statSync(next).isDirectory()) walk(next, idx + 1); } catch { /* lanjut */ } }
    }
  };
  for (const r of roots) walk(r, 0);
  return out;
}

/** Cari blender: BLENDER_PATH → PATH → lokasi instal umum (Windows/macOS/Linux). Versi terbaru dipilih. */
export function findBlender(): string | null {
  const env = process.env.BLENDER_PATH;
  if (env && fs.existsSync(env)) return env;
  const w = which('blender');
  if (w) return w;
  const cands: string[] = [];
  const sysname = os.platform();
  if (sysname === 'win32') {
    for (const root of [process.env.ProgramFiles ?? 'C:\\Program Files', process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)']) {
      cands.push(...globSync(path.join(root, 'Blender Foundation', 'Blender*', 'blender.exe')));
    }
    if (process.env.LOCALAPPDATA) {
      cands.push(...globSync(path.join(process.env.LOCALAPPDATA, 'Programs', 'Blender Foundation', 'Blender*', 'blender.exe')));
    }
    cands.push(...globSync('C:\\Program Files (x86)\\Steam\\steamapps\\common\\Blender\\blender.exe'));
  } else if (sysname === 'darwin') {
    cands.push('/Applications/Blender.app/Contents/MacOS/Blender', path.join(os.homedir(), 'Applications/Blender.app/Contents/MacOS/Blender'));
  } else {
    cands.push('/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender', '/var/lib/flatpak/exports/bin/org.blender.Blender');
    cands.push(...globSync(path.join(os.homedir(), 'blender*', 'blender')));
    cands.push(...globSync('/opt/blender*/blender'));
  }
  const key = (p: string): [number, number] => {
    const m = /(\d+)\.(\d+)/.exec(p);
    return m ? [parseInt(m[1], 10), parseInt(m[2], 10)] : [0, 0];
  };
  const ok = cands.filter((c) => { try { return !!c && fs.existsSync(c); } catch { return false; } });
  if (!ok.length) return null;
  ok.sort((a, b) => { const ka = key(a), kb = key(b); return ka[0] - kb[0] || ka[1] - kb[1]; });
  return ok[ok.length - 1];
}

export function blenderVersion(p: string): [number, number] | null {
  try {
    const r = run([p, '-b', '--factory-startup', '--version'], { capture: true, timeout: 60000, check: false });
    const m = /Blender (\d+)\.(\d+)/.exec(r.stdout);
    return m ? [parseInt(m[1], 10), parseInt(m[2], 10)] : null;
  } catch {
    return null;
  }
}

/** GPU & RAM (tanpa dependensi tambahan). Dipakai untuk menilai apakah layak memasang Blender. */
export function hardwareInfo(): any {
  const info: any = { gpus: [], ram_gb: null };
  try {
    if (which('nvidia-smi')) {
      const r = run(['nvidia-smi', '--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], { capture: true, timeout: 20000, check: false });
      for (const line of r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
        const parts = line.split(',').map((x) => x.trim());
        info.gpus.push({ name: parts[0], vram_gb: Math.round((Number(parts[1]) / 1024) * 10) / 10 });
      }
    }
    const sysname = os.platform();
    if (sysname === 'win32') {
      const ps = ('Get-CimInstance Win32_VideoController | Select-Object Name | ConvertTo-Json -Compress; ' +
        '(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory');
      const r = run(['powershell', '-NoProfile', '-Command', ps], { capture: true, timeout: 30000, check: false });
      const lines = r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (lines.length) {
        let js: any = null;
        try { js = JSON.parse(lines[0]); } catch { js = null; }
        const arr = Array.isArray(js) ? js : js ? [js] : [];
        const names = new Set(info.gpus.map((g: any) => g.name));
        for (const g of arr) if (g?.Name && !names.has(g.Name)) info.gpus.push({ name: g.Name });
        const ram = Number(lines[lines.length - 1]);
        if (Number.isFinite(ram)) info.ram_gb = Math.round((ram / 2 ** 30) * 10) / 10;
      }
    } else if (sysname === 'darwin') {
      const r = run(['system_profiler', 'SPDisplaysDataType'], { capture: true, timeout: 30000, check: false });
      for (const m of r.stdout.matchAll(/Chipset Model:(.*)/g)) info.gpus.push({ name: m[1].trim() });
      const r2 = run(['sysctl', '-n', 'hw.memsize'], { capture: true, timeout: 20000, check: false });
      const mem = Number(r2.stdout.trim());
      if (Number.isFinite(mem) && mem > 0) info.ram_gb = Math.round((mem / 2 ** 30) * 10) / 10;
    } else {
      if (which('lspci')) {
        const r = run(['lspci'], { capture: true, timeout: 20000, check: false });
        for (const l of r.stdout.split(/\r?\n/)) {
          if (/VGA|3D|Display/.test(l)) info.gpus.push({ name: l.split(':').slice(2).join(':').trim() });
        }
      }
      let m: RegExpExecArray | null = null;
      if (fs.existsSync('/proc/meminfo')) m = /MemTotal:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'));
      if (m) info.ram_gb = Math.round((Number(m[1]) / 2 ** 20) * 10) / 10;
    }
  } catch (e) {
    info.error = String((e as Error)?.message ?? e).slice(0, 200);
  }
  const soft = /basic render|llvmpipe|swiftshader|software|virtual|vmware|virtualbox|parallels/i;
  const real = info.gpus.filter((g: any) => !soft.test(String(g?.name ?? '')));
  info.hardware_ok = real.length > 0 && (info.ram_gb === null || info.ram_gb >= 8);
  return info;
}

// Skrip Python (dijalankan DI DALAM Blender lewat --python-expr) — sengaja tetap Python.
const BENCH = `
import bpy, time, math, json
for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)
sc = bpy.context.scene
eng = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
sc.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in eng else "BLENDER_EEVEE"
sc.render.resolution_x, sc.render.resolution_y = 720, 1280
sc.eevee.taa_render_samples = 32
for k in ("use_raytracing", "use_shadows", "use_fast_gi"):
    if hasattr(sc.eevee, k): setattr(sc.eevee, k, True)
bpy.ops.mesh.primitive_plane_add(size=20)
for i in range(30):
    bpy.ops.mesh.primitive_cube_add(size=0.6, location=(math.sin(i) * 4, math.cos(i * 1.3) * 4, 0.3))
bpy.ops.mesh.primitive_uv_sphere_add(radius=1, location=(0, 0, 1))
bpy.ops.object.light_add(type="SUN"); bpy.context.object.rotation_euler = (0.7, 0.2, 0.5)
bpy.ops.object.light_add(type="POINT", location=(1, -2, 2)); bpy.context.object.data.energy = 300
bpy.ops.object.camera_add(location=(0, -8, 3), rotation=(math.radians(75), 0, 0)); sc.camera = bpy.context.object
sc.camera.data.dof.use_dof = True; sc.camera.data.dof.focus_distance = 8
sc.render.image_settings.file_format = "JPEG"
sc.render.filepath = OUT
times = []
for f in range(3):
    t = time.time(); bpy.ops.render.render(write_still=True); times.append(time.time() - t)
gpu = None
try:
    import gpu as _g; gpu = _g.platform.renderer_get() + " | " + _g.platform.backend_type_get()
except Exception as e: gpu = "?"
print("BENCH_JSON " + json.dumps({"times": times, "gpu": gpu}))
`;

/** {path, version, ok_version, tested, ok, sec_per_frame, gpu, reason} */
export async function probeBlender(test = false): Promise<any> {
  const p = findBlender();
  const rep: any = { path: p, version: null, ok: false };
  if (!p) { rep.reason = 'Blender tidak ditemukan'; return rep; }
  const v = blenderVersion(p);
  rep.version = v ? v.join('.') : null;
  if (!v || v[0] < MIN_VERSION[0] || (v[0] === MIN_VERSION[0] && v[1] < MIN_VERSION[1])) {
    rep.reason = `Blender ${rep.version} terlalu lama (butuh ≥ ${MIN_VERSION.join('.')} untuk Eevee Next)`;
    return rep;
  }
  if (!test) { rep.reason = 'belum diuji (jalankan check --test)'; return rep; }
  const td = fs.mkdtempSync(path.join(os.tmpdir(), 'sa_bench_'));
  try {
    const out = path.join(td, 'bench.jpg');
    const code = 'OUT = ' + JSON.stringify(out) + '\n' + BENCH;
    let stdout = '', stderr = '';
    try {
      const r = run([p, '-b', '--factory-startup', '--python-expr', code], { capture: true, timeout: 600000, check: false });
      stdout = r.stdout; stderr = r.stderr;
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (/ETIMEDOUT|timed?\s*out/i.test(msg)) { rep.reason = 'uji render Eevee > 10 menit (terlalu lambat)'; return rep; }
      stderr = msg;
    }
    const m = /^BENCH_JSON (.*)$/m.exec(stdout);
    if (!m || !fs.existsSync(out)) {
      rep.reason = 'uji render Eevee gagal: ' + (stdout.slice(-300) + stderr.slice(-300)).trim().replace(/\s*\n\s*/g, ' | ');
      return rep;
    }
    let js: any;
    try { js = JSON.parse(m[1]); } catch { rep.reason = 'uji render Eevee gagal: BENCH_JSON tidak valid'; return rep; }
    rep.tested = true;
    rep.gpu = js?.gpu ?? null;
    const times: number[] = Array.isArray(js?.times) ? js.times : [];
    if (!times.length) { rep.reason = 'uji render Eevee gagal: tidak ada timing'; return rep; }
    const spf = times.length > 1 ? Math.min(...times.slice(1)) : times[0];
    rep.sec_per_frame_720p = Math.round(spf * 100) / 100;
    if (/llvmpipe|swiftshader|basic render|software/i.test(String(rep.gpu))) {
      rep.reason = `Eevee berjalan di GPU software (${rep.gpu}) → terlalu lambat`;
    } else if (spf > MAX_SEC_PER_FRAME) {
      rep.reason = `render ${spf.toFixed(1)} dtk/frame (720p) > batas ${MAX_SEC_PER_FRAME} → komputer kurang mumpuni`;
    } else {
      rep.ok = true;
      rep.reason = `OK (${spf.toFixed(2)} dtk/frame 720p uji)`;
    }
    return rep;
  } finally {
    try { fs.rmSync(td, { recursive: true, force: true }); } catch { /* abaikan */ }
  }
}

// ------------------------------------------------------------------ render frame adegan
export function sceneBackend(tl: any, sc: any): string {
  return sc.backend || tl.backend3d || 'lite';
}

export function quality(project: string): string {
  const q = process.env.SA_BLENDER_QUALITY;
  if (q) return q;
  const sb = loadJson<any>(path.join(project, 'storyboard.json'), {}) ?? {};
  return (sb.blender?.quality) ?? 'normal';
}

function frameDir(project: string, tl: any, sc: any): string {
  return path.join(project, 'render', 'blender', `${tl.width}x${tl.height}`, sc.id);
}

/** JSON stabil (kunci terurut) — pengganti json.dumps(..., sort_keys=True). */
function stableJson(v: any): string {
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stableJson(v[k])).join(',') + '}';
  }
  return JSON.stringify(v) ?? 'null';
}

function sceneHash(project: string, tl: any, sc: any, q: string): string {
  const files: string[] = [path.join(project, sc.file), ENGINE, RENDER_PY];
  const lib = path.join(project, 'scenes', 'lib');
  if (fs.existsSync(lib)) files.push(lib);
  const sig = stableJson({
    start: sc.start, w: tl.width, h: tl.height, fps: tl.fps, q,
    blender: loadJson<any>(path.join(project, 'storyboard.json'), {})?.blender ?? null,
  });
  return shaFiles(files, sig);
}

function writeImages(dirp: string, images: Record<string, string>): void {
  for (const [k, url] of Object.entries(images ?? {})) {
    fs.writeFileSync(path.join(dirp, `${k}.png`), Buffer.from(String(url).split(',')[1] ?? '', 'base64'));
  }
}

/** Windows: Blender gagal membuka/menulis file bila path > 260 karakter (mis. project di folder bertingkat dalam).
 * Bila path folder frame panjang, kerja & render Blender dilakukan di folder temp pendek, lalu JPG dipindah ke d. */
function shortDir(d: string): string {
  if (os.platform() === 'win32' && d.length > 120) {
    const sd = path.join(os.tmpdir(), 'sa_bl', createHash('md5').update(d, 'utf8').digest('hex').slice(0, 10));
    fs.mkdirSync(sd, { recursive: true });
    return sd;
  }
  return d;
}

const frameName = (f: number) => `f${String(Math.trunc(f)).padStart(6, '0')}.jpg`;

/** Pastikan frame Blender (global) untuk adegan sc tersedia. Return jumlah frame yang dirender. */
export async function ensureFrames(page: Page, project: string, tl: any, sc: any, frames: Iterable<number>, label = ''): Promise<number> {
  const blender = findBlender();
  if (!blender) {
    throw new Error("backend3d 'blender' dipilih tetapi Blender tidak ditemukan. Instal dari https://www.blender.org/download/ " +
      'atau set BLENDER_PATH, lalu jalankan sa.ts check --test. (Atau ganti backend3d ke \'babylon\'.)');
  }
  const q = quality(project);
  const d = frameDir(project, tl, sc);
  fs.mkdirSync(d, { recursive: true });
  const h = sceneHash(project, tl, sc, q);
  let meta = loadJson<any>(path.join(d, 'blender.json'), {}) ?? {};
  if (meta.hash !== h) {
    for (const f of fs.readdirSync(d)) if (/^f.*\.jpg$/.test(f)) { try { fs.unlinkSync(path.join(d, f)); } catch { /* abaikan */ } }
    meta = { hash: h };
    saveJson(path.join(d, 'blender.json'), meta);
  }
  if (meta.mode2d) return 0;
  const need = Array.from(new Set(Array.from(frames).map((f) => Math.trunc(f))))
    .filter((f) => !fs.existsSync(path.join(d, frameName(f))))
    .sort((x, y) => x - y);
  if (!need.length) return 0;
  const wd = shortDir(d); // == d kecuali path Windows terlalu panjang
  const work = path.join(wd, '_work');
  if (fs.existsSync(work)) fs.rmSync(work, { recursive: true, force: true });
  const img = path.join(work, 'img');
  fs.mkdirSync(img, { recursive: true });
  const t0 = Date.now();
  const el = () => ((Date.now() - t0) / 1000).toFixed(0);
  let st: any;
  try {
    st = await page.evaluate('id => window.__blenderOpen(id)', sc.id);
  } catch (e) {
    if (String((e as Error)?.message ?? e).includes('bukan adegan 3D')) {
      meta.mode2d = true;
      saveJson(path.join(d, 'blender.json'), meta);
      return 0;
    }
    throw e;
  }
  const staticImages = st?.images ?? {};
  delete st.images;
  writeImages(img, staticImages);
  const dumpFrames: any[] = [];
  for (let k = 0; k < need.length; k++) {
    const gi = need[k];
    const fr: any = await page.evaluate('i => window.__blenderFrame(i)', gi);
    const frImages = fr?.images ?? {};
    delete fr.images;
    writeImages(img, frImages);
    fr.gi = gi;
    dumpFrames.push(fr);
    if ((k + 1) % 30 === 0) eprint(`  [blender] ${sc.id}${label}: ekspor ${k + 1}/${need.length} frame (${el()}s)`);
  }
  const sb = loadJson<any>(path.join(project, 'storyboard.json'), {}) ?? {};
  const gopts: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sb.blender ?? {})) if (k !== 'quality') gopts[k] = v;
  const dump = {
    width: tl.width, height: tl.height, fps: tl.fps, quality: q, outDir: String(wd), imgDir: 'img',
    globalOpts: gopts, static: st, frames: dumpFrames,
  };
  fs.writeFileSync(path.join(work, 'dump.json'), JSON.stringify(dump), 'utf8');
  eprint(`  [blender] ${sc.id}${label}: ekspor ${need.length} frame selesai (${el()}s) → render Eevee [${q}]`);
  let rpy = RENDER_PY;
  if (os.platform() === 'win32' && RENDER_PY.length > 200) { // skill terpasang di folder bertingkat dalam → Blender gagal membuka skrip
    rpy = path.join(work, 'blender_render.py');
    fs.copyFileSync(RENDER_PY, rpy);
  }
  const proc = spawnStream([blender, '-b', '--factory-startup', '-noaudio', '-P', rpy, '--', path.join(work, 'dump.json')]);
  const tail: string[] = [];
  const t1 = Date.now();
  let rc = 0;
  await new Promise<void>((resolve, reject) => {
    let buf = '';
    const handle = (data: Buffer | string) => {
      buf += String(data);
      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        tail.push(line);
        if (tail.length > 40) tail.shift();
        const m = /^BLENDER_FRAME (\d+)\/(\d+)/.exec(line);
        if (m) {
          const i = Number(m[1]), n = Number(m[2]);
          if (i === 1 || i % 15 === 0 || i === n) {
            const secs = (Date.now() - t1) / 1000;
            eprint(`  [blender] ${sc.id}${label}: frame ${i}/${n} (${secs.toFixed(0)}s, ±${(secs / i).toFixed(2)} dtk/frame)`);
          }
        } else if (line.includes('[blender]') || line.includes('Error') || line.includes('Traceback')) {
          eprint('  ' + line);
        }
      }
    };
    proc.stdout.on('data', handle);
    proc.stderr.on('data', handle);
    proc.on('error', reject);
    proc.on('close', (code) => { rc = code ?? 0; resolve(); });
  });
  if (wd !== d) { // pindahkan frame selesai dari folder temp pendek ke folder project
    for (const f of fs.readdirSync(wd)) {
      if (/^f.*\.jpg$/.test(f) && !f.endsWith('.tmp.jpg')) fs.renameSync(path.join(wd, f), path.join(d, f));
    }
  }
  if (rc !== 0) throw new Error(`Blender gagal merender adegan ${sc.id}:\n${tail.join('\n')}`);
  const missing = need.filter((gi) => !fs.existsSync(path.join(d, frameName(gi))));
  if (missing.length) {
    throw new Error(`Blender selesai tetapi ${missing.length} frame tidak ada (mis. ${missing.slice(0, 3)}). Log:\n${tail.join('\n')}`);
  }
  if (!process.env.SA_BLENDER_KEEP) {
    if (wd !== d) fs.rmSync(wd, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true }); // PNG antara bisa besar; hasil JPG tetap disimpan (SA_BLENDER_KEEP=1 menyimpannya)
  }
  return need.length;
}

/** Frame global yang dibutuhkan klip adegan k dari adegan k sendiri + transisi masuk adegan berikutnya. */
export function clipFrames(tl: any, k: number): number[] {
  const sc = tl.scenes[k];
  const fr: number[] = [];
  for (let f = sc.startFrame; f < sc.endFrame; f++) fr.push(f);
  if (k + 1 < tl.scenes.length) {
    const tr = tl.scenes[k + 1].transition ?? { type: 'cut' };
    if ((tr.type ?? 'cut') !== 'cut') {
      const n = Math.ceil(Number(tr.dur ?? 0.4) * tl.fps) + 1;
      for (let f = sc.endFrame; f < sc.endFrame + n; f++) fr.push(f);
    }
  }
  return fr;
}

export async function ensureForClip(page: Page, project: string, tl: any, k: number): Promise<void> {
  const sc = tl.scenes[k];
  if (sceneBackend(tl, sc) === 'blender' && (sc.mode ?? '3d') === '3d') {
    await ensureFrames(page, project, tl, sc, clipFrames(tl, k));
  }
  // transisi masuk klip ini juga butuh frame adegan sebelumnya
  const tr = sc.transition ?? { type: 'cut' };
  if (k > 0 && (tr.type ?? 'cut') !== 'cut') {
    const pv = tl.scenes[k - 1];
    if (sceneBackend(tl, pv) === 'blender' && (pv.mode ?? '3d') === '3d') {
      const n = Math.ceil(Number(tr.dur ?? 0.4) * tl.fps) + 1;
      const rng: number[] = [];
      for (let f = sc.startFrame; f < sc.startFrame + n; f++) rng.push(f);
      await ensureFrames(page, project, tl, pv, rng, ' (transisi)');
    }
  }
}

export async function ensureForTimes(page: Page, project: string, tl: any, times: number[]): Promise<void> {
  for (const t of times) {
    const gi = Math.round(t * tl.fps);
    const scList = tl.scenes;
    let i = scList.findIndex((s: any) => s.start <= t && t < s.end);
    if (i < 0) i = t >= scList[scList.length - 1].start ? scList.length - 1 : 0;
    const sc = scList[i];
    if (sceneBackend(tl, sc) === 'blender' && (sc.mode ?? '3d') === '3d') {
      await ensureFrames(page, project, tl, sc, [gi]);
    }
    const tr = sc.transition ?? { type: 'cut' };
    if (i > 0 && (tr.type ?? 'cut') !== 'cut' && t - sc.start < Number(tr.dur ?? 0.4)) {
      const pv = scList[i - 1];
      if (sceneBackend(tl, pv) === 'blender' && (pv.mode ?? '3d') === '3d') {
        await ensureFrames(page, project, tl, pv, [gi]);
      }
    }
  }
}

export async function main(argv: string[]): Promise<number> {
  for (const a of argv) {
    if (a === '-h' || a === '--help') {
      console.log('pakai: blender_bridge.ts [--test]   (deteksi & uji Blender untuk backend3d \'blender\')');
      return 0;
    }
    if (a !== '--test') { eprint(`opsi tidak dikenal: ${a}`); return 1; }
  }
  const test = argv.includes('--test');
  console.log(JSON.stringify({ blender: await probeBlender(test), hardware: hardwareInfo() }, null, 2));
  return 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String((err as any)?.stack ?? err)); process.exit(1); },
  );
}
