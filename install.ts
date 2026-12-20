#!/usr/bin/env node
/**
 * Installer skill "Stickman Skill" (SoTeen Studio).
 *
 * Dijalankan dari root repo hasil `git clone`:
 *
 *     node install.ts            # tampilkan rencana lalu minta konfirmasi
 *     node install.ts --yes      # langsung jalan (pakai SETELAH user menyetujui di chat)
 *
 * Opsi:
 *     --scope user|project   user  → ~/.claude/skills/ (default, aktif di semua project Claude Code)
 *                            project → <project-dir>/.claude/skills/
 *     --project-dir PATH     folder project untuk --scope project (default: folder kerja saat ini)
 *     --system-deps          izinkan instal FFmpeg/Node.js/pnpm lewat package manager resmi OS (winget / Homebrew / apt)
 *     --no-babylon           lewati Babylon.js (engine 3D memakai Lite3D bawaan); --no-three = alias lama
 *     --blender              izinkan instal/perbarui Blender (Eevee, mode semi-realistis) dari sumber resmi bila komputer
 *                            mumpuni: winget BlenderFoundation.Blender / brew --cask blender / snap blender
 *     --plan                 hanya tampilkan rencana + status (termasuk kelayakan Blender & alasannya), lalu keluar
 *     --skip-test            lewati self-test (termasuk uji render Blender)
 *
 * Engine 3D di Claude Code: Blender Eevee (bila terpasang & lolos uji render) → Babylon.js → Lite3D.
 *
 * Prasyarat utama: Node.js ≥ 22.18 (menjalankan skrip TypeScript secara native) + pnpm.
 *
 * Semua unduhan HANYA dari sumber resmi:
 *     Dependensi Node   → registry npm resmi (registry.npmjs.org) lewat pnpm, di node_modules milik skill
 *     Chromium          → installer resmi Playwright (`pnpm exec playwright install chromium`)
 *     Babylon.js        → bundel dari paket resmi `@babylonjs/core` (registry npm) oleh `scripts/vendor.ts`
 *     FFmpeg / Node.js  → hanya dengan --system-deps, via winget (Gyan.FFmpeg yang ditautkan ffmpeg.org, OpenJS.NodeJS.LTS),
 *                        Homebrew, atau apt; atau unduh manual dari ffmpeg.org / nodejs.org
 *     Blender           → hanya dengan --blender, via winget (BlenderFoundation.Blender), Homebrew cask, atau snap;
 *                        atau unduh manual dari https://www.blender.org/download/
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const NAME = 'stickman-skill';
export const REPO = path.dirname(fileURLToPath(import.meta.url));
export const SRC = path.join(REPO, 'skills', NAME);
export const EXCLUDE_DIRS = new Set(['.git', 'node_modules', 'stickman_projects', 'dist']);

const MIN_VERSION = [4, 2]; // Eevee Next
const MAX_SEC_PER_FRAME = 6.0; // uji 720p kualitas normal; lebih lambat = komputer kurang mumpuni → Babylon.js

export function say(msg = ''): void {
  console.log(msg);
}

function shellQuote(arg: string): string {
  const s = String(arg);
  if (process.platform !== 'win32') return s;
  if (!/[\s"&|<>^()]/.test(s)) return s;
  return '"' + s.replace(/"/g, '\\"') + '"';
}

/** Jalankan perintah; `stdio` diwarisi (progres terlihat). Mengembalikan kode keluar. */
function runCmd(cmd: string[], opts: { cwd?: string } = {}): number {
  say('  $ ' + cmd.join(' '));
  const useShell = process.platform === 'win32';
  const file = useShell ? cmd[0] : cmd[0];
  const args = useShell ? cmd.slice(1).map(shellQuote) : cmd.slice(1);
  const r = spawnSync(file, args, { cwd: opts.cwd, stdio: 'inherit', shell: useShell });
  if (r.error) {
    say(`  ! gagal: ${r.error.message}`);
    return 1;
  }
  return r.status ?? 1;
}

function whichSync(name: string): string | null {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  const line = (r.stdout || '').split(/\r?\n/).find((l) => l.trim().length > 0);
  return line ? line.trim() : null;
}

// ------------------------------------------------------------------ zip (tanpa dependensi)
interface ZipEntry {
  name: string;
  crc: number;
  method: number;
  comp: Buffer;
  usize: number;
  offset: number;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d: Date): { time: number; date: number } {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (Math.floor(d.getSeconds() / 2) & 0x1f);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/** Tulis arsip ZIP (deflate mentah) — format sama dengan `zipfile.ZIP_DEFLATED`. */
function writeZip(entries: ZipEntry[], out: string): void {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const { time, date } = dosDateTime(new Date());
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // flags: UTF-8 names
    local.writeUInt16LE(e.method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(e.crc, 14);
    local.writeUInt32LE(e.comp.length, 18);
    local.writeUInt32LE(e.usize, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, e.comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4); // version made by
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(e.method, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(e.crc, 16);
    cd.writeUInt32LE(e.comp.length, 20);
    cd.writeUInt32LE(e.usize, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(e.offset, 42);
    central.push(cd, nameBuf);
  }
  const centralBuf = Buffer.concat(central);
  let offset = 0;
  for (const c of chunks) offset += c.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.concat([...chunks, centralBuf, eocd]));
}

// ------------------------------------------------------------------ paket
function collectFiles(dir: string, base = dir, acc: string[] = []): string[] {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const rel = path.relative(base, p);
    const parts = rel.split(path.sep);
    if (parts.some((x) => EXCLUDE_DIRS.has(x))) continue;
    const st = fs.statSync(p);
    if (st.isDirectory()) collectFiles(p, base, acc);
    else if (parts[0] === 'projects' && path.basename(p) !== 'README.md') continue;
    else acc.push(p);
  }
  return acc;
}

export function buildZip(skillDir: string, out: string): string {
  const entries: ZipEntry[] = [];
  for (const f of collectFiles(skillDir).sort()) {
    const rel = path.relative(skillDir, f);
    const data = fs.readFileSync(f);
    const comp = zlib.deflateRawSync(data, { level: 6 });
    entries.push({
      name: `${NAME}/${rel.split(path.sep).join('/')}`,
      crc: crc32(data),
      method: 8,
      comp,
      usize: data.length,
      offset: 0,
    });
  }
  // offset lokal dihitung saat penulisan → susun ulang berdasarkan urutan nyata
  let off = 0;
  for (const e of entries) {
    e.offset = off;
    off += 30 + Buffer.byteLength(e.name, 'utf8') + e.comp.length;
  }
  writeZip(entries, out);
  return out;
}

export interface Packages { skill: string; zip: string }

export function buildPackages(skillDir: string, outDir: string): Packages {
  /** Buat paket untuk Claude.ai: `<nama>.skill` (UTAMA — dikirim ke user di chat, kartunya punya tombol
   * **Save plugin**) dan `<nama>.zip` (CADANGAN — upload manual). Isinya identik (format ZIP, folder skill di level teratas). */
  const z = buildZip(skillDir, path.join(outDir, `${NAME}.zip`));
  const sk = path.join(outDir, `${NAME}.skill`);
  fs.copyFileSync(z, sk);
  return { skill: sk, zip: z };
}

// ------------------------------------------------------------------ status Blender
interface BlenderStatus {
  path: string | null;
  version: string | null;
  hw_ok: boolean;
  gpus: string;
  ram: number | null;
  why_hw: string | null;
  case: 'ready' | 'old' | 'install' | 'weak';
  text: string;
}

/** Ambil JSON `{blender, hardware}` dari `node scripts/sa.ts blender [--test]`. */
function saBlender(skillDir: string, test: boolean): { blender?: any; hardware?: any } | null {
  const sa = path.join(skillDir, 'scripts', 'sa.ts');
  if (!fs.existsSync(sa)) return null;
  const r = spawnSync(
    process.execPath,
    [sa, 'blender', ...(test ? ['--test'] : [])],
    { encoding: 'utf8', timeout: 20 * 60 * 1000, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  if (r.status !== 0 || !r.stdout) return null;
  // ambil objek JSON yang memuat kunci "blender" (stdout boleh diawali progres)
  const key = r.stdout.indexOf('"blender"');
  if (key < 0) return null;
  let start = r.stdout.lastIndexOf('{', key);
  while (start >= 0) {
    const end = matchBrace(r.stdout, start);
    if (end > start) {
      try {
        const obj = JSON.parse(r.stdout.slice(start, end + 1));
        if (obj && typeof obj === 'object' && 'blender' in obj) return obj;
      } catch {
        /* coba kandidat sebelumnya */
      }
    }
    start = r.stdout.lastIndexOf('{', start - 1);
  }
  return null;
}

function matchBrace(s: string, open: number): number {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseVersion(v: string | null): number[] | null {
  if (!v) return null;
  const m = v.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
}

function versionGte(a: number[], b: number[]): boolean {
  for (let i = 0; i < b.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

function blenderStatus(rep: any, hw: any): BlenderStatus {
  /** Status Blender SEBELUM instal: ada/tidak, versi, kelayakan hardware, dan alasan bila tidak dipakai. */
  const path_ = rep?.path ?? null;
  const verStr: string | null = rep?.version ?? null;
  const ver = parseVersion(verStr);
  const hwOk = Boolean(hw?.hardware_ok);
  const gpus: any[] = hw?.gpus ?? [];
  const gpuNames = gpus.map((g: any) => g?.name ?? '').filter(Boolean);
  const gpusTxt = gpuNames.join(', ') || 'tidak terdeteksi';
  const ram: number | null = typeof hw?.ram_gb === 'number' ? hw.ram_gb : null;
  const whyHw: string[] = [];
  if (!hwOk) {
    const soft = /basic render|llvmpipe|swiftshader|software|virtual|vmware|virtualbox|parallels/i;
    if (!gpus.length || gpus.every((g: any) => soft.test(String(g?.name ?? '')))) {
      whyHw.push('tidak ada GPU asli (hanya GPU software/virtual) — Eevee butuh GPU');
    }
    if (ram !== null && ram < 8) whyHw.push(`RAM ${ram} GB < 8 GB`);
  }
  const st: BlenderStatus = {
    path: path_,
    version: verStr,
    hw_ok: hwOk,
    gpus: gpusTxt,
    ram,
    why_hw: whyHw.join('; ') || null,
    case: 'weak',
    text: '',
  };
  const minTxt = `${MIN_VERSION[0]}.${MIN_VERSION[1]}`;
  if (path_ && ver && versionGte(ver, MIN_VERSION)) {
    st.case = 'ready';
    st.text = `Blender ${st.version} terdeteksi → diuji render Eevee setelah instal; lolos = engine 3D default`;
  } else if (path_) {
    st.case = 'old';
    st.text =
      `Blender ${st.version || '?'} terlalu lama (butuh ≥ ${minTxt} untuk Eevee Next) → ` +
      (st.hw_ok ? 'perbarui dengan --blender' : `komputer kurang mumpuni (${st.why_hw}) → Babylon.js`);
  } else if (st.hw_ok) {
    st.case = 'install';
    st.text =
      `Blender belum terpasang; komputer MUMPUNI (GPU: ${gpusTxt}; RAM: ${ram} GB) → DISARANKAN instal Blender ` +
      '(tambahkan --blender, ±400 MB dari sumber resmi). Tanpa Blender → Babylon.js';
  } else {
    st.case = 'weak';
    st.text = `Blender tidak disarankan: komputer kurang mumpuni (${st.why_hw || 'hardware tidak terdeteksi'}) → Babylon.js`;
  }
  return st;
}

// ------------------------------------------------------------------ instal sistem
function systemInstall(tool: 'ffmpeg' | 'node' | 'blender'): boolean {
  const osname = process.platform;
  let cmd: string[];
  if (osname === 'win32' && whichSync('winget')) {
    const pkg = { ffmpeg: 'Gyan.FFmpeg', node: 'OpenJS.NodeJS.LTS', blender: 'BlenderFoundation.Blender' }[tool];
    cmd = ['winget', 'install', '--id', pkg, '-e', '--accept-source-agreements', '--accept-package-agreements'];
  } else if (osname === 'darwin' && whichSync('brew')) {
    cmd = ['brew', 'install', ...(tool === 'blender' ? ['--cask', 'blender'] : [tool])];
  } else if (osname === 'linux' && tool === 'blender') {
    if (!whichSync('snap')) return false; // paket apt sering versi lama (< 4.2) → arahkan ke blender.org
    cmd = ['sudo', 'snap', 'install', 'blender', '--classic'];
  } else if (osname === 'linux' && whichSync('apt-get')) {
    const pkg = { ffmpeg: ['ffmpeg'], node: ['nodejs', 'npm'], blender: [] }[tool];
    if (!pkg.length) return false;
    cmd = ['sudo', 'apt-get', 'install', '-y', ...pkg];
  } else {
    return false;
  }
  const rc = runCmd(cmd);
  if (rc !== 0) {
    say(`  ! gagal (kode ${rc})`);
    return false;
  }
  return true;
}

// ------------------------------------------------------------------ salin skill
function copySkill(dest: string): void {
  const destRoot = path.dirname(path.dirname(dest)); // ~/.claude (di atas skills/)
  let keep: { name: string; from: string; to: string }[] = [];
  if (fs.existsSync(dest)) {
    const backup = path.join(destRoot, 'skill-backups', `${NAME}-${stamp()}`);
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    keep = ['node_modules']
      .map((d) => ({ name: d, from: path.join(dest, d), to: path.join(path.dirname(dest), `.${NAME}-${d}-keep`) }))
      .filter((k) => fs.existsSync(k.from));
    for (const k of keep) {
      if (fs.existsSync(k.to)) fs.rmSync(k.to, { recursive: true, force: true });
      fs.renameSync(k.from, k.to);
    }
    fs.renameSync(dest, backup);
    say(`  versi lama dipindah ke ${backup}`);
  }
  fs.cpSync(SRC, dest, {
    recursive: true,
    filter: (src) => !src.split(path.sep).some((p) => EXCLUDE_DIRS.has(p)),
  });
  for (const k of keep) fs.renameSync(k.to, k.from);
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ------------------------------------------------------------------ argumen
interface Opts {
  yes: boolean;
  scope: 'user' | 'project';
  projectDir: string;
  systemDeps: boolean;
  noBabylon: boolean;
  skipTest: boolean;
  blender: boolean;
  plan: boolean;
}

const HELP = `Installer skill "Stickman Skill" (SoTeen Studio).

Dijalankan dari root repo hasil \`git clone\`:

    node install.ts            # tampilkan rencana lalu minta konfirmasi
    node install.ts --yes      # langsung jalan (pakai SETELAH user menyetujui di chat)

Opsi:
    --scope user|project   user  → ~/.claude/skills/ (default, aktif di semua project Claude Code)
                           project → <project-dir>/.claude/skills/
    --project-dir PATH     folder project untuk --scope project (default: folder kerja saat ini)
    --system-deps          izinkan instal FFmpeg/Node.js/pnpm lewat package manager resmi OS (winget / Homebrew / apt)
    --no-babylon           lewati Babylon.js (engine 3D memakai Lite3D bawaan); --no-three = alias lama
    --blender              izinkan instal/perbarui Blender dari sumber resmi bila komputer mumpuni
    --plan                 hanya tampilkan rencana & status lalu keluar
    --skip-test            lewati self-test (termasuk uji render Blender)

Prasyarat: Node.js ≥ 22.18 (skrip TypeScript dijalankan native) + pnpm, FFmpeg, opsional Blender ≥ 4.2.
Engine 3D: Blender Eevee (bila terpasang & lolos uji) → Babylon.js → Lite3D.
`;

function parseArgs(argv: string[]): Opts {
  const o: Opts = {
    yes: false, scope: 'user', projectDir: '.', systemDeps: false,
    noBabylon: false, skipTest: false, blender: false, plan: false,
  };
  const value = (flag: string, i: number): [string, number] => {
    const a = argv[i];
    const eq = a.indexOf('=');
    if (eq > 0) return [a.slice(eq + 1), i];
    if (i + 1 >= argv.length) {
      eprintExit(`installer: opsi ${flag} butuh nilai`, 2);
    }
    return [argv[i + 1], i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--yes') o.yes = true;
    else if (a === '--scope') {
      const [v, ni] = value('--scope', i);
      i = ni;
      if (v !== 'user' && v !== 'project') eprintExit('installer: --scope harus user|project', 2);
      o.scope = v;
    } else if (a.startsWith('--scope=')) o.scope = a.slice(8) as 'user' | 'project';
    else if (a === '--project-dir') {
      const [v, ni] = value('--project-dir', i);
      i = ni;
      o.projectDir = v;
    } else if (a.startsWith('--project-dir=')) o.projectDir = a.slice(14);
    else if (a === '--system-deps') o.systemDeps = true;
    else if (a === '--no-babylon' || a === '--no-three') o.noBabylon = true;
    else if (a === '--skip-test') o.skipTest = true;
    else if (a === '--blender') o.blender = true;
    else if (a === '--plan') o.plan = true;
    else if (a === '-h' || a === '--help') {
      say(HELP);
      process.exit(0);
    } else eprintExit(`installer: opsi tidak dikenal: ${a}`, 2);
  }
  return o;
}

function eprintExit(msg: string, code: number): never {
  console.error(msg);
  process.exit(code);
}

function ask(question: string): Promise<string | null> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    let done = false;
    rl.on('close', () => {
      if (!done) {
        done = true;
        resolve(null);
      }
    });
    rl.question(question, (ans) => {
      if (!done) {
        done = true;
        resolve(ans);
      }
      rl.close();
    });
  });
}

// ------------------------------------------------------------------ main
export async function main(argv: string[]): Promise<number> {
  const a = parseArgs(argv);

  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj < 22 || (maj === 22 && min < 18)) {
    eprintExit(
      `Butuh Node.js ≥ 22.18 (terpasang: ${process.versions.node}). Unduh dari https://nodejs.org ` +
      '(atau winget install OpenJS.NodeJS.LTS).',
      1,
    );
  }

  const destRoot =
    a.scope === 'user'
      ? path.join(os.homedir(), '.claude', 'skills')
      : path.join(path.resolve(a.projectDir), '.claude', 'skills');
  const dest = path.join(destRoot, NAME);
  const have: Record<string, boolean> = {
    ffmpeg: Boolean(whichSync('ffmpeg')),
    ffprobe: Boolean(whichSync('ffprobe')),
    node: Boolean(whichSync('node')),
    pnpm: Boolean(whichSync('pnpm')),
    npm: Boolean(whichSync('npm')),
  };

  say('=== Stickman Skill — installer ===');
  say(`Tujuan skill     : ${dest}`);
  say(`Node.js          : ${process.versions.node} (${process.execPath})`);
  say(`FFmpeg/FFprobe   : ${have.ffmpeg && have.ffprobe ? 'ada' : 'TIDAK ADA'}`);
  say(`pnpm             : ${have.pnpm ? 'ada' : 'tidak ada (Babylon.js dilewati → Lite3D)'}`);

  // status Blender SEBELUM instal (deteksi saja, tanpa render)
  const pre = saBlender(SRC, false);
  const bl = blenderStatus(pre?.blender, pre?.hardware);
  say(`Blender (Eevee)  : ${bl.text}`);
  say('Akan dilakukan   :');
  say('  1. salin skill ke folder tujuan');
  say('  2. pnpm install (registry npm resmi) di folder skill → dependensi + vendor Babylon.js');
  say('  3. pnpm exec playwright install chromium (installer resmi Playwright)');
  if (!a.noBabylon) say('  4. siapkan Babylon.js → engine/vendor/ (bila belum ada)');
  if (a.systemDeps) say('  +  instal FFmpeg/Node.js/pnpm yang belum ada via package manager resmi OS');
  if (a.blender && ['install', 'old'].includes(bl.case) && bl.hw_ok) {
    say('  +  instal/perbarui Blender via package manager resmi OS (winget / Homebrew cask / snap)');
  } else if (a.blender && !bl.hw_ok && bl.case !== 'ready') {
    say(`  (--blender diabaikan: ${bl.why_hw || 'komputer kurang mumpuni'})`);
  }
  say('  5. self-test render (2D, 3D Lite, 3D Babylon.js, audio, ekspor MP4) + uji render Blender Eevee (bila ada)');
  say('  6. buat dist/stickman-skill.skill (+ .zip cadangan) untuk Claude.ai');
  if (a.plan) {
    say(
      '\n(--plan: tidak ada yang diubah. Sampaikan rencana di atas ke user; setelah setuju jalankan dengan --yes' +
        (a.blender && ['install', 'old'].includes(bl.case) && bl.hw_ok ? ' --blender' : '') +
        ')',
    );
    return 0;
  }
  if (!a.yes) {
    const ans = await ask('\nLanjutkan? [y/N] ');
    if (ans === null) {
      eprintExit('\nDibatalkan: tidak ada input. Setelah user setuju, jalankan dengan --yes.', 1);
    }
    if (!['y', 'ya', 'yes'].includes(ans.trim().toLowerCase())) {
      say('Dibatalkan.');
      return 1;
    }
  }

  if (!(have.ffmpeg && have.ffprobe)) {
    if (a.systemDeps && systemInstall('ffmpeg')) {
      say('  FFmpeg terpasang — mungkin perlu membuka terminal baru agar PATH terbaca.');
      have.ffmpeg = Boolean(whichSync('ffmpeg'));
      have.ffprobe = Boolean(whichSync('ffprobe'));
    } else {
      say('\n! FFmpeg belum ada. Instal dari sumber resmi: https://ffmpeg.org/download.html');
      say('  Windows: winget install --id Gyan.FFmpeg -e   |  macOS: brew install ffmpeg  |  Linux: sudo apt install ffmpeg');
      say('  (atau jalankan ulang installer dengan --system-deps)\n');
    }
  }
  if (!have.pnpm) {
    if (a.systemDeps && have.npm) {
      say('\n[+] pnpm (registry npm resmi)…');
      runCmd(['npm', 'install', '--global', 'pnpm']);
      have.pnpm = Boolean(whichSync('pnpm'));
    }
    if (!have.pnpm) {
      say('\n! pnpm belum ada. Instal dari sumber resmi: `npm install -g pnpm` atau `corepack enable`');
      say('  (Node.js: https://nodejs.org — atau jalankan ulang installer dengan --system-deps)\n');
    }
  }

  if (a.blender && ['install', 'old'].includes(bl.case) && bl.hw_ok) {
    say('\n[0] Blender (sumber resmi)…');
    if (systemInstall('blender')) {
      say('  Blender terpasang.');
    } else {
      say(
        '  ! Blender tidak bisa dipasang otomatis di sistem ini. Unduh manual: https://www.blender.org/download/ ' +
          'lalu jalankan ulang installer. Sementara itu engine 3D memakai Babylon.js.',
      );
    }
  }

  say('\n[1] Menyalin skill…');
  fs.mkdirSync(destRoot, { recursive: true });
  copySkill(dest);

  say('\n[2] Menyiapkan dependensi Node (pnpm)…');
  if (have.pnpm) {
    runCmd(['pnpm', 'install'], { cwd: dest });
  } else {
    say('  ! pnpm tidak ada → dependensi tidak dipasang (Lite3D tetap bisa dipakai).');
  }

  say('\n[3] Chromium untuk Playwright (installer resmi)…');
  const rcPlay = have.pnpm ? runCmd(['pnpm', 'exec', 'playwright', 'install', 'chromium'], { cwd: dest }) : 1;
  if (rcPlay !== 0) {
    say('  ! gagal mengunduh Chromium Playwright. Render akan mencoba Chrome/Edge yang sudah terpasang.');
  }
  if (process.platform === 'linux' && a.systemDeps && have.pnpm) {
    runCmd(['pnpm', 'exec', 'playwright', 'install-deps', 'chromium'], { cwd: dest });
  }

  let babylonOk = false;
  const vendorFile = path.join(dest, 'engine', 'vendor', 'babylon.module.js');
  if (!a.noBabylon) {
    say('\n[4] Babylon.js (registry npm resmi)…');
    if (!fs.existsSync(vendorFile) && have.pnpm) {
      const rcVendor = runCmd([process.execPath, path.join(dest, 'scripts', 'vendor.ts')], { cwd: dest });
      if (rcVendor !== 0) say('  ! vendor gagal — jalankan: pnpm install (di folder skill)');
    }
    babylonOk = fs.existsSync(vendorFile);
    if (!babylonOk) say('  ! Babylon.js tidak terpasang — engine 3D memakai Lite3D.');
  } else if (!have.pnpm) {
    say('\n[4] pnpm tidak ada → Babylon.js dilewati (Lite3D dipakai).');
  }

  let testOk: boolean | null = null;
  if (!a.skipTest && have.ffmpeg) {
    say('\n[5] Self-test…');
    const args = [path.join(dest, 'scripts', 'sa.ts'), 'selftest', ...(babylonOk ? ['--babylon'] : [])];
    testOk = runCmd([process.execPath, ...args], { cwd: dest }) === 0;
  }

  // uji Blender nyata → menentukan engine 3D default (disimpan untuk `sa.ts new`)
  let blp: any = null;
  if (!a.skipTest) {
    say('\n[5b] Uji render Blender Eevee…');
    try {
      const out = saBlender(dest, true);
      blp = out?.blender ?? null;
      if (blp?.tested) {
        fs.writeFileSync(
          path.join(dest, '.blender_probe.json'),
          JSON.stringify({ ...blp, verified: Boolean(blp.ok) }, null, 2),
          'utf8',
        );
      }
      say(`  ${blp?.reason ?? 'uji Blender tidak menghasilkan alasan'}`);
    } catch (e: any) {
      say(`  ! uji Blender gagal: ${e?.message ?? e}`);
    }
  }

  let engine: string;
  if (blp?.ok) {
    engine = `Blender Eevee (semi-realistis) — ${blp.reason}`;
  } else {
    let why: string;
    if (blp?.path) why = blp.reason;
    else if (bl.case === 'install') {
      why = 'Blender belum terpasang (komputer mumpuni — jalankan ulang dengan --blender untuk memasangnya)';
    } else if (a.skipTest && bl.case === 'ready') why = 'belum diuji (--skip-test) — jalankan: node scripts/sa.ts check --test';
    else why = bl.why_hw || bl.text;
    engine = `${babylonOk ? 'Babylon.js' : 'Lite3D'} — Blender tidak dipakai: ${why}`;
  }

  say('\n[6] Membuat paket untuk Claude.ai…');
  const { skill: sk, zip: z } = buildPackages(dest, path.join(REPO, 'dist'));
  const size = fs.statSync(sk).size / 1e6;

  say('\n=== SELESAI ===');
  say(`Claude Code : skill terpasang di ${dest}`);
  say('              buka sesi baru Claude Code lalu ketik: Mulai  (atau /skills untuk melihat daftar)');
  say(`Claude.ai   : kirim/buka ${sk} (${size.toFixed(1)} MB) di chat Claude.ai → klik 'Save plugin' pada kartu filenya`);
  say(`              cadangan: upload ${z} di Customize → Skills → + → Create skill → Upload a skill`);
  say("              (pastikan 'Code execution and file creation' aktif di Settings → Capabilities)");
  say(`Babylon.js  : ${babylonOk ? 'terpasang & ikut di paket' : 'tidak terpasang (Lite3D dipakai)'}`);
  say(`Engine 3D   : ${engine}`);
  if (testOk !== null) say(`Self-test   : ${testOk ? 'LULUS' : 'GAGAL — lihat log di atas'}`);
  if (!have.ffmpeg) say('PERHATIAN   : FFmpeg belum terpasang — render MP4 belum bisa jalan sampai FFmpeg diinstal.');
  return testOk === null || testOk ? 0 : 1;
}

const self = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (self === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e?.stack ?? String(e));
      process.exit(1);
    },
  );
}
