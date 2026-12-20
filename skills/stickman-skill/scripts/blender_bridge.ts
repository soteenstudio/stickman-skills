#!/usr/bin/env node
/**
 * Chromium ↔ Blender bridge (bpy + Eevee) for backend3d "blender".
 *
 * Flow for one 3D scene:
 *   1. The scene runs in Chromium (runtime.ts, export mode) → static data +
 *      per-frame data (engine/3d/blender_export.ts).
 *   2. Canvas images (textures, character boards, sprites, sky) are written
 *      as PNGs into a work folder.
 *   3. Blender runs headless:
 *        blender -b --factory-startup -P scripts/blender_render.py -- dump.json
 *      → render/blender/<WxH>/<scene>/f<frame>.jpg (semi-realistic Eevee layer).
 *   4. render.ts then treats those frames like any other backend (overlay,
 *      transitions, grading and captions stay in Chromium).
 *
 * Existing frames are never re-rendered (resume). When the scene or engine
 * changes (hash), the scene folder is cleared first.
 *
 * Also used by check_env.ts: findBlender(), probeBlender(test), hardwareInfo().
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
// 720p normal-quality test render; slower than this means the machine is not cut out for Blender.
const MAX_SEC_PER_FRAME = 6.0;

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

/**
 * Minimal glob (no dependencies): supports `*` and `?` per path segment.
 */
export function globSync(pattern: string): string[] {
  const normalized = pattern.replace(/\\/g, '/');
  const segments = normalized.split('/').filter((s) => s.length > 0);

  let roots: string[];
  if (normalized.startsWith('/')) roots = ['/'];
  else if (/^[A-Za-z]:/.test(normalized)) roots = [segments.shift() + '/'];
  else roots = ['.'];

  const out: string[] = [];

  const walk = (dir: string, idx: number) => {
    if (idx >= segments.length) return;
    const segment = segments[idx];
    const isLast = idx === segments.length - 1;

    if (!/[*?]/.test(segment)) {
      const next = path.join(dir, segment);
      if (isLast) {
        if (fs.existsSync(next)) out.push(next);
      } else {
        try { if (fs.statSync(next).isDirectory()) walk(next, idx + 1); } catch { /* skip */ }
      }
      return;
    }

    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { return; }

    const patternSrc = segment
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]');
    const re = new RegExp('^' + patternSrc + '$');

    for (const name of names) {
      if (!re.test(name)) continue;
      const next = path.join(dir, name);
      if (isLast) out.push(next);
      else {
        try { if (fs.statSync(next).isDirectory()) walk(next, idx + 1); } catch { /* skip */ }
      }
    }
  };

  for (const root of roots) walk(root, 0);
  return out;
}

/** Version pair from a path like "Blender 4.3" → [4, 3] (0,0 when absent). */
function versionFromPath(p: string): [number, number] {
  const m = /(\d+)\.(\d+)/.exec(p);
  return m ? [parseInt(m[1], 10), parseInt(m[2], 10)] : [0, 0];
}

/**
 * Locate Blender: BLENDER_PATH → PATH → common install locations
 * (Windows/macOS/Linux). Picks the newest version found.
 */
export function findBlender(): string | null {
  const fromEnv = process.env.BLENDER_PATH;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;

  const onPath = which('blender');
  if (onPath) return onPath;

  const candidates: string[] = [];
  const platform = os.platform();

  if (platform === 'win32') {
    const programRoots = [
      process.env.ProgramFiles ?? 'C:\\Program Files',
      process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
    ];
    for (const root of programRoots) {
      candidates.push(...globSync(path.join(root, 'Blender Foundation', 'Blender*', 'blender.exe')));
    }
    if (process.env.LOCALAPPDATA) {
      candidates.push(...globSync(path.join(process.env.LOCALAPPDATA, 'Programs', 'Blender Foundation', 'Blender*', 'blender.exe')));
    }
    candidates.push(...globSync('C:\\Program Files (x86)\\Steam\\steamapps\\common\\Blender\\blender.exe'));
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Blender.app/Contents/MacOS/Blender',
      path.join(os.homedir(), 'Applications/Blender.app/Contents/MacOS/Blender'),
    );
  } else {
    candidates.push(
      '/usr/bin/blender', '/usr/local/bin/blender',
      '/snap/bin/blender', '/var/lib/flatpak/exports/bin/org.blender.Blender',
    );
    candidates.push(...globSync(path.join(os.homedir(), 'blender*', 'blender')));
    candidates.push(...globSync('/opt/blender*/blender'));
  }

  const existing = candidates.filter((c) => {
    try { return !!c && fs.existsSync(c); } catch { return false; }
  });
  if (!existing.length) return null;

  existing.sort((a, b) => {
    const ka = versionFromPath(a), kb = versionFromPath(b);
    return ka[0] - kb[0] || ka[1] - kb[1];
  });
  return existing[existing.length - 1];
}

/** Major.minor version reported by the binary itself (null when unavailable). */
export function blenderVersion(bin: string): [number, number] | null {
  try {
    const res = run([bin, '-b', '--factory-startup', '--version'], { capture: true, timeout: 60000, check: false });
    const m = /Blender (\d+)\.(\d+)/.exec(res.stdout);
    return m ? [parseInt(m[1], 10), parseInt(m[2], 10)] : null;
  } catch {
    return null;
  }
}

/**
 * GPU and RAM (no extra dependencies). Used to judge whether Blender is
 * worth installing on this machine.
 */
export function hardwareInfo(): any {
  const info: any = { gpus: [], ram_gb: null };

  try {
    // NVIDIA first: reliable VRAM data when nvidia-smi exists.
    if (which('nvidia-smi')) {
      const res = run(['nvidia-smi', '--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], { capture: true, timeout: 20000, check: false });
      for (const line of res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
        const parts = line.split(',').map((x) => x.trim());
        info.gpus.push({ name: parts[0], vram_gb: Math.round((Number(parts[1]) / 1024) * 10) / 10 });
      }
    }

    const platform = os.platform();

    if (platform === 'win32') {
      const ps = 'Get-CimInstance Win32_VideoController | Select-Object Name | ConvertTo-Json -Compress; ' +
        '(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory';
      const res = run(['powershell', '-NoProfile', '-Command', ps], { capture: true, timeout: 30000, check: false });
      const lines = res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

      if (lines.length) {
        let parsed: any = null;
        try { parsed = JSON.parse(lines[0]); } catch { parsed = null; }
        const adapters = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
        const known = new Set(info.gpus.map((g: any) => g.name));
        for (const g of adapters) if (g?.Name && !known.has(g.Name)) info.gpus.push({ name: g.Name });

        const ramBytes = Number(lines[lines.length - 1]);
        if (Number.isFinite(ramBytes)) info.ram_gb = Math.round((ramBytes / 2 ** 30) * 10) / 10;
      }
    } else if (platform === 'darwin') {
      const res = run(['system_profiler', 'SPDisplaysDataType'], { capture: true, timeout: 30000, check: false });
      for (const m of res.stdout.matchAll(/Chipset Model:(.*)/g)) info.gpus.push({ name: m[1].trim() });

      const memRes = run(['sysctl', '-n', 'hw.memsize'], { capture: true, timeout: 20000, check: false });
      const memBytes = Number(memRes.stdout.trim());
      if (Number.isFinite(memBytes) && memBytes > 0) info.ram_gb = Math.round((memBytes / 2 ** 30) * 10) / 10;
    } else {
      if (which('lspci')) {
        const res = run(['lspci'], { capture: true, timeout: 20000, check: false });
        for (const line of res.stdout.split(/\r?\n/)) {
          if (/VGA|3D|Display/.test(line)) info.gpus.push({ name: line.split(':').slice(2).join(':').trim() });
        }
      }
      if (fs.existsSync('/proc/meminfo')) {
        const m = /MemTotal:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'));
        if (m) info.ram_gb = Math.round((Number(m[1]) / 2 ** 20) * 10) / 10;
      }
    }
  } catch (e) {
    info.error = String((e as Error)?.message ?? e).slice(0, 200);
  }

  // Ignore software / virtual adapters when deciding "real GPU present".
  const soft = /basic render|llvmpipe|swiftshader|software|virtual|vmware|virtualbox|parallels/i;
  const realGpus = info.gpus.filter((g: any) => !soft.test(String(g?.name ?? '')));
  info.hardware_ok = realGpus.length > 0 && (info.ram_gb === null || info.ram_gb >= 8);
  return info;
}

// ---------------------------------------------------------------------------
// Probe (benchmark render)
// ---------------------------------------------------------------------------

// Python executed INSIDE Blender via --python-expr (intentionally Python).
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

/**
 * Detect Blender and optionally benchmark an Eevee render.
 * Returns { path, version, ok, tested, sec_per_frame_720p, gpu, reason }.
 */
export async function probeBlender(test = false): Promise<any> {
  const bin = findBlender();
  const report: any = { path: bin, version: null, ok: false };
  if (!bin) { report.reason = 'Blender not found'; return report; }

  const version = blenderVersion(bin);
  report.version = version ? version.join('.') : null;

  const tooOld = !version
    || version[0] < MIN_VERSION[0]
    || (version[0] === MIN_VERSION[0] && version[1] < MIN_VERSION[1]);
  if (tooOld) {
    report.reason = `Blender ${report.version} is too old (requires ≥ ${MIN_VERSION.join('.')} for Eevee Next)`;
    return report;
  }

  if (!test) { report.reason = 'not tested yet (run check --test)'; return report; }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa_bench_'));
  try {
    const out = path.join(tmpDir, 'bench.jpg');
    const code = 'OUT = ' + JSON.stringify(out) + '\n' + BENCH;

    let stdout = '', stderr = '';
    try {
      const res = run([bin, '-b', '--factory-startup', '--python-expr', code], { capture: true, timeout: 600000, check: false });
      stdout = res.stdout;
      stderr = res.stderr;
    } catch (e) {
      const message = String((e as Error)?.message ?? e);
      if (/ETIMEDOUT|timed?\s*out/i.test(message)) {
        report.reason = 'Eevee test render took > 10 minutes (too slow)';
        return report;
      }
      stderr = message;
    }

    const jsonLine = /^BENCH_JSON (.*)$/m.exec(stdout);
    if (!jsonLine || !fs.existsSync(out)) {
      report.reason = 'Eevee test render failed: ' +
        (stdout.slice(-300) + stderr.slice(-300)).trim().replace(/\s*\n\s*/g, ' | ');
      return report;
    }

    let bench: any;
    try { bench = JSON.parse(jsonLine[1]); }
    catch { report.reason = 'Eevee test render failed: invalid BENCH_JSON'; return report; }

    report.tested = true;
    report.gpu = bench?.gpu ?? null;

    const times: number[] = Array.isArray(bench?.times) ? bench.times : [];
    if (!times.length) { report.reason = 'Eevee test render failed: no timings'; return report; }

    // First frame includes shader compilation - use the fastest of the rest.
    const secPerFrame = times.length > 1 ? Math.min(...times.slice(1)) : times[0];
    report.sec_per_frame_720p = Math.round(secPerFrame * 100) / 100;

    if (/llvmpipe|swiftshader|basic render|software/i.test(String(report.gpu))) {
      report.reason = `Eevee berjalan di GPU software (${report.gpu}) → terlalu lambat`;
    } else if (secPerFrame > MAX_SEC_PER_FRAME) {
      report.reason = `rendering ${secPerFrame.toFixed(1)} sec/frame (720p) > limit ${MAX_SEC_PER_FRAME} → computer is underpowered`;
    } else {
      report.ok = true;
      report.reason = `OK (${secPerFrame.toFixed(2)} sec/frame on the 720p test)`;
    }
    return report;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// Scene frame rendering
// ---------------------------------------------------------------------------

/** Effective backend of a scene (scene override beats the timeline default). */
export function sceneBackend(tl: any, sc: any): string {
  return sc.backend || tl.backend3d || 'lite';
}

/** Blender quality setting: env var beats storyboard beats "normal". */
export function quality(project: string): string {
  const env = process.env.SA_BLENDER_QUALITY;
  if (env) return env;
  const sb = loadJson<any>(path.join(project, 'storyboard.json'), {}) ?? {};
  return sb.blender?.quality ?? 'normal';
}

function frameDir(project: string, tl: any, sc: any): string {
  return path.join(project, 'render', 'blender', `${tl.width}x${tl.height}`, sc.id);
}

/** Key-sorted JSON (stable) - the cache signature format. */
function stableJson(value: any): string {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort()
      .map((k) => JSON.stringify(k) + ':' + stableJson(value[k]))
      .join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}

/** Hash of everything that changes the rendered frames of one scene. */
function sceneHash(project: string, tl: any, sc: any, q: string): string {
  const files: string[] = [path.join(project, sc.file), ENGINE, RENDER_PY];
  const lib = path.join(project, 'scenes', 'lib');
  if (fs.existsSync(lib)) files.push(lib);
  const signature = stableJson({
    start: sc.start,
    w: tl.width, h: tl.height, fps: tl.fps, q,
    blender: loadJson<any>(path.join(project, 'storyboard.json'), {})?.blender ?? null,
  });
  return shaFiles(files, signature);
}

/** Write base64 data URLs as PNG files into dirp. */
function writeImages(dirp: string, images: Record<string, string>): void {
  for (const [key, url] of Object.entries(images ?? {})) {
    fs.writeFileSync(path.join(dirp, `${key}.png`), Buffer.from(String(url).split(',')[1] ?? '', 'base64'));
  }
}

/**
 * Windows: Blender fails on paths > 260 chars. When the frame folder path is
 * long, Blender works in a short temp folder and finished JPGs are moved back.
 */
function shortDir(dir: string): string {
  if (os.platform() === 'win32' && dir.length > 120) {
    const short = path.join(os.tmpdir(), 'sa_bl', createHash('md5').update(dir, 'utf8').digest('hex').slice(0, 10));
    fs.mkdirSync(short, { recursive: true });
    return short;
  }
  return dir;
}

const frameName = (f: number) => `f${String(Math.trunc(f)).padStart(6, '0')}.jpg`;

/** Make sure Blender frames (global indices) for scene sc exist. Returns how many were rendered. */
export async function ensureFrames(page: Page, project: string, tl: any, sc: any, frames: Iterable<number>, label = ''): Promise<number> {
  const blender = findBlender();
  if (!blender) {
    throw new Error("backend3d 'blender' selected but Blender was not found. Install it from https://www.blender.org/download/ " +
      "or set BLENDER_PATH, then run sa.ts check --test. (Or switch backend3d to 'babylon'.)");
  }

  const q = quality(project);
  const dir = frameDir(project, tl, sc);
  fs.mkdirSync(dir, { recursive: true });

  // Invalidate all frames when anything in the hash changed.
  const hash = sceneHash(project, tl, sc, q);
  let meta = loadJson<any>(path.join(dir, 'blender.json'), {}) ?? {};
  if (meta.hash !== hash) {
    for (const file of fs.readdirSync(dir)) {
      if (!/^f.*\.jpg$/.test(file)) continue;
      try { fs.unlinkSync(path.join(dir, file)); } catch { /* ignore */ }
    }
    meta = { hash };
    saveJson(path.join(dir, 'blender.json'), meta);
  }
  if (meta.mode2d) return 0; // 2D scene: nothing for Blender to render

  const needed = Array.from(new Set(Array.from(frames).map((f) => Math.trunc(f))))
    .filter((f) => !fs.existsSync(path.join(dir, frameName(f))))
    .sort((x, y) => x - y);
  if (!needed.length) return 0;

  const workDir = shortDir(dir); // == dir unless the Windows path is too long
  const work = path.join(workDir, '_work');
  if (fs.existsSync(work)) fs.rmSync(work, { recursive: true, force: true });

  const imgDir = path.join(work, 'img');
  fs.mkdirSync(imgDir, { recursive: true });

  const t0 = Date.now();
  const elapsed = () => ((Date.now() - t0) / 1000).toFixed(0);

  // --- export from Chromium ---
  let stat: any;
  try {
    stat = await page.evaluate('id => window.__blenderOpen(id)', sc.id);
  } catch (e) {
    if (String((e as Error)?.message ?? e).includes('not a 3D scene')) {
      meta.mode2d = true;
      saveJson(path.join(dir, 'blender.json'), meta);
      return 0;
    }
    throw e;
  }

  const staticImages = stat?.images ?? {};
  delete stat.images;
  writeImages(imgDir, staticImages);

  const dumpFrames: any[] = [];
  for (let k = 0; k < needed.length; k++) {
    const gi = needed[k];
    const fr: any = await page.evaluate('i => window.__blenderFrame(i)', gi);
    const frameImages = fr?.images ?? {};
    delete fr.images;
    writeImages(imgDir, frameImages);
    fr.gi = gi;
    dumpFrames.push(fr);
    if ((k + 1) % 30 === 0) {
      eprint(`  [blender] ${sc.id}${label}: ekspor ${k + 1}/${needed.length} frame (${elapsed()}s)`);
    }
  }

  // --- dump.json consumed by blender_render.py ---
  const sb = loadJson<any>(path.join(project, 'storyboard.json'), {}) ?? {};
  const globalOpts: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sb.blender ?? {})) if (k !== 'quality') globalOpts[k] = v;

  const dump = {
    width: tl.width, height: tl.height, fps: tl.fps,
    quality: q,
    outDir: String(workDir),
    imgDir: 'img',
    globalOpts,
    static: stat,
    frames: dumpFrames,
  };
  fs.writeFileSync(path.join(work, 'dump.json'), JSON.stringify(dump), 'utf8');
  eprint(`  [blender] ${sc.id}${label}: ekspor ${needed.length} frame selesai (${elapsed()}s) → render Eevee [${q}]`);

  // --- run Blender ---
  let renderPy = RENDER_PY;
  if (os.platform() === 'win32' && RENDER_PY.length > 200) {
    // Deep install path → Blender cannot open the script; copy it next to the dump.
    renderPy = path.join(work, 'blender_render.py');
    fs.copyFileSync(RENDER_PY, renderPy);
  }

  const proc = spawnStream([blender, '-b', '--factory-startup', '-noaudio', '-P', renderPy, '--', path.join(work, 'dump.json')]);

  const tail: string[] = [];
  const t1 = Date.now();
  let exitCode = 0;

  await new Promise<void>((resolve, reject) => {
    let buffer = '';
    const handle = (data: Buffer | string) => {
      buffer += String(data);
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        tail.push(line);
        if (tail.length > 40) tail.shift();

        const m = /^BLENDER_FRAME (\d+)\/(\d+)/.exec(line);
        if (m) {
          const i = Number(m[1]), n = Number(m[2]);
          if (i === 1 || i % 15 === 0 || i === n) {
            const secs = (Date.now() - t1) / 1000;
            eprint(`  [blender] ${sc.id}${label}: frame ${i}/${n} (${secs.toFixed(0)}s, ±${(secs / i).toFixed(2)} sec/frame)`);
          }
        } else if (line.includes('[blender]') || line.includes('Error') || line.includes('Traceback')) {
          eprint('  ' + line);
        }
      }
    };
    proc.stdout.on('data', handle);
    proc.stderr.on('data', handle);
    proc.on('error', reject);
    proc.on('close', (code) => { exitCode = code ?? 0; resolve(); });
  });

  // Move finished frames back from the short temp folder.
  if (workDir !== dir) {
    for (const file of fs.readdirSync(workDir)) {
      if (/^f.*\.jpg$/.test(file) && !file.endsWith('.tmp.jpg')) {
        fs.renameSync(path.join(workDir, file), path.join(dir, file));
      }
    }
  }

  if (exitCode !== 0) throw new Error(`Blender failed to render scene ${sc.id}:\n${tail.join('\n')}`);

  const missing = needed.filter((gi) => !fs.existsSync(path.join(dir, frameName(gi))));
  if (missing.length) {
    throw new Error(`Blender finished but ${missing.length} frames are missing (e.g. ${missing.slice(0, 3)}). Log:\n${tail.join('\n')}`);
  }

  // Intermediate PNGs can be huge; keep them only on request.
  if (!process.env.SA_BLENDER_KEEP) {
    if (workDir !== dir) fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
  return needed.length;
}

/** Global frames needed by scene k's clip: own frames + the incoming transition of the next scene. */
export function clipFrames(tl: any, k: number): number[] {
  const sc = tl.scenes[k];
  const frames: number[] = [];
  for (let f = sc.startFrame; f < sc.endFrame; f++) frames.push(f);

  if (k + 1 < tl.scenes.length) {
    const tr = tl.scenes[k + 1].transition ?? { type: 'cut' };
    if ((tr.type ?? 'cut') !== 'cut') {
      const n = Math.ceil(Number(tr.dur ?? 0.4) * tl.fps) + 1;
      for (let f = sc.endFrame; f < sc.endFrame + n; f++) frames.push(f);
    }
  }
  return frames;
}

/** Prepare Blender frames needed before rendering clip k. */
export async function ensureForClip(page: Page, project: string, tl: any, k: number): Promise<void> {
  const sc = tl.scenes[k];
  if (sceneBackend(tl, sc) === 'blender' && (sc.mode ?? '3d') === '3d') {
    await ensureFrames(page, project, tl, sc, clipFrames(tl, k));
  }
  // The incoming transition also shows the previous scene.
  const tr = sc.transition ?? { type: 'cut' };
  if (k > 0 && (tr.type ?? 'cut') !== 'cut') {
    const prev = tl.scenes[k - 1];
    if (sceneBackend(tl, prev) === 'blender' && (prev.mode ?? '3d') === '3d') {
      const n = Math.ceil(Number(tr.dur ?? 0.4) * tl.fps) + 1;
      const range: number[] = [];
      for (let f = sc.startFrame; f < sc.startFrame + n; f++) range.push(f);
      await ensureFrames(page, project, tl, prev, range, ' (transisi)');
    }
  }
}

/** Prepare Blender frames for specific global times (stills mode). */
export async function ensureForTimes(page: Page, project: string, tl: any, times: number[]): Promise<void> {
  for (const t of times) {
    const gi = Math.round(t * tl.fps);

    const scenes = tl.scenes;
    let i = scenes.findIndex((s: any) => s.start <= t && t < s.end);
    if (i < 0) i = t >= scenes[scenes.length - 1].start ? scenes.length - 1 : 0;

    const sc = scenes[i];
    if (sceneBackend(tl, sc) === 'blender' && (sc.mode ?? '3d') === '3d') {
      await ensureFrames(page, project, tl, sc, [gi]);
    }

    // Inside an incoming transition, the previous scene is visible too.
    const tr = sc.transition ?? { type: 'cut' };
    if (i > 0 && (tr.type ?? 'cut') !== 'cut' && t - sc.start < Number(tr.dur ?? 0.4)) {
      const prev = scenes[i - 1];
      if (sceneBackend(tl, prev) === 'blender' && (prev.mode ?? '3d') === '3d') {
        await ensureFrames(page, project, tl, prev, [gi]);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// CLI (also the `sa.ts blender` command)
// ---------------------------------------------------------------------------

export async function main(argv: string[]): Promise<number> {
  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') {
      console.log("usage: blender_bridge.ts [--test]   (detect & test Blender for backend3d 'blender')");
      return 0;
    }
    if (arg !== '--test') { eprint(`unknown option: ${arg}`); return 1; }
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
