#!/usr/bin/env node
/**
 * Installer for the "Stickman Skill" (SoTeen Studio).
 *
 * Run from the root of a freshly cloned repo:
 *
 *     node install.ts            # show the plan, then ask for confirmation
 *     node install.ts --yes      # run immediately (use AFTER the user agreed in chat)
 *
 * Options:
 *     --scope user|project   user    → ~/.claude/skills/ (default; active in every Claude Code project)
 *                            project → <project-dir>/.claude/skills/
 *     --project-dir PATH     project folder for --scope project (default: current directory)
 *     --system-deps          allow FFmpeg/Node.js/pnpm installation via the official OS package manager
 *     --no-babylon           skip Babylon.js (3D falls back to the built-in Lite3D); --no-three = legacy alias
 *     --blender              allow Blender install/update (Eevee, semi-realistic) from official sources when capable
 *     --plan                 print the plan + status (including Blender feasibility and why), then exit
 *     --skip-test            skip the self-test (including the Blender render test)
 *
 * 3D engine on Claude Code: Blender Eevee (installed & render-tested) → Babylon.js → Lite3D.
 * Main prerequisites: Node.js ≥ 22.18 (native TypeScript) + pnpm.
 * Optional: Python ≥ 3.10 + pip → installs requirements.txt of every skill that has one.
 *
 * Every download comes from official sources only:
 *     Node deps   → official npm registry via pnpm, into the skill's own node_modules
 *     Chromium    → official Playwright installer (`pnpm exec playwright install chromium`)
 *     Babylon.js  → bundled from the official `@babylonjs/core` package by `pipeline/bundle.ts`
 *     FFmpeg/Node → only with --system-deps: winget (Gyan.FFmpeg, OpenJS.NodeJS.LTS), Homebrew or apt
 *     Blender     → only with --blender: winget (BlenderFoundation.Blender), Homebrew cask or snap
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
export const SKILLS_ROOT = path.join(REPO, 'skills');
export const SRC = path.join(SKILLS_ROOT, NAME);
export const EXCLUDE_DIRS = new Set(['.git', 'node_modules', 'stickman_projects', 'dist']);

/** Every skill folder under skills/ (a folder is a skill when it contains SKILL.md). */
export function skillDirs(root = SKILLS_ROOT): string[] {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root)
    .map((name) => path.join(root, name))
    .filter((p) => fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, 'SKILL.md')))
    .sort();
}

const MIN_BLENDER_VERSION = [4, 2]; // Eevee Next
const MAX_SEC_PER_FRAME = 6.0; // 720p normal-quality test; slower = machine underpowered for Blender

export function say(message = ''): void {
  console.log(message);
}

// ---------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------

/** Quote an argument for cmd.exe when running through the shell on Windows. */
function shellQuote(arg: string): string {
  const s = String(arg);
  if (process.platform !== 'win32') return s;
  if (!/[\s"&|<>^()]/.test(s)) return s;
  return '"' + s.replace(/"/g, '\\"') + '"';
}

/** Run a command with inherited stdio (progress visible). Returns the exit code. */
function runCmd(cmd: string[], opts: { cwd?: string } = {}): number {
  say('  $ ' + cmd.join(' '));
  const useShell = process.platform === 'win32';
  const args = useShell ? cmd.slice(1).map(shellQuote) : cmd.slice(1);
  const res = spawnSync(cmd[0], args, { cwd: opts.cwd, stdio: 'inherit', shell: useShell });
  if (res.error) {
    say(`  ! failed: ${res.error.message}`);
    return 1;
  }
  return res.status ?? 1;
}

/** Locate an executable on PATH (first hit). */
function whichSync(name: string): string | null {
  const res = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8' });
  if (res.status !== 0) return null;
  const line = (res.stdout || '').split(/\r?\n/).find((l) => l.trim().length > 0);
  return line ? line.trim() : null;
}

/** Python + pip command line (null when neither is available). */
function pipCmd(): string[] | null {
  for (const py of ['python', 'python3', 'py']) {
    if (whichSync(py)) return [py, '-m', 'pip'];
  }
  for (const pip of ['pip', 'pip3']) {
    if (whichSync(pip)) return [pip];
  }
  return null;
}

// ---------------------------------------------------------------------------
// Minimal ZIP writer (no dependencies)
// ---------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  crc: number;
  method: number;
  comp: Buffer;
  usize: number;
  offset: number;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** DOS timestamp fields used by the ZIP header. */
function dosDateTime(d: Date): { time: number; date: number } {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (Math.floor(d.getSeconds() / 2) & 0x1f);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/** Write a ZIP archive (raw deflate) - same format as Python's zipfile.ZIP_DEFLATED. */
function writeZip(entries: ZipEntry[], out: string): void {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const { time, date } = dosDateTime(new Date());

    // Local file header.
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // flags: UTF-8 names
    local.writeUInt16LE(entry.method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(entry.crc, 14);
    local.writeUInt32LE(entry.comp.length, 18);
    local.writeUInt32LE(entry.usize, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, entry.comp);

    // Central directory record.
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4); // version made by
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(entry.method, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(entry.crc, 16);
    cd.writeUInt32LE(entry.comp.length, 20);
    cd.writeUInt32LE(entry.usize, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(entry.offset, 42);
    centralParts.push(cd, nameBuf);
  }

  const central = Buffer.concat(centralParts);

  // End of central directory.
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(localParts.reduce((n, b) => n + b.length, 0), 16);

  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.concat([...localParts, central, eocd]));
}

// ---------------------------------------------------------------------------
// Packaging
// ---------------------------------------------------------------------------

/** Every file under dir (recursive), skipping excluded folders and project outputs. */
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

/** Build `<NAME>.zip` from a skill folder (skill folder at the top level of the archive). */
export function buildZip(skillDir: string, out: string): string {
  const entries: ZipEntry[] = [];
  const name = path.basename(path.resolve(skillDir));

  for (const file of collectFiles(skillDir).sort()) {
    const rel = path.relative(skillDir, file);
    const data = fs.readFileSync(file);
    entries.push({
      name: `${name}/${rel.split(path.sep).join('/')}`,
      crc: crc32(data),
      method: 8, // deflate
      comp: zlib.deflateRawSync(data, { level: 6 }),
      usize: data.length,
      offset: 0,
    });
  }

  // Local header offsets depend on the final order.
  let offset = 0;
  for (const entry of entries) {
    entry.offset = offset;
    offset += 30 + Buffer.byteLength(entry.name, 'utf8') + entry.comp.length;
  }

  writeZip(entries, out);
  return out;
}

export interface Packages { skill: string; zip: string }

/**
 * Build the Claude.ai packages: `<name>.skill` (MAIN - sent in chat, the file
 * card has a **Save plugin** button) and `<name>.zip` (BACKUP - manual upload).
 * Both are identical ZIP archives with the skill folder at the top level.
 */
export function buildPackages(skillDir: string, outDir: string): Packages {
  const name = path.basename(path.resolve(skillDir));
  const zip = buildZip(skillDir, path.join(outDir, `${name}.zip`));
  const skill = path.join(outDir, `${name}.skill`);
  fs.copyFileSync(zip, skill);
  return { skill, zip };
}

// ---------------------------------------------------------------------------
// Blender status (before installation)
// ---------------------------------------------------------------------------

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

/** Extract the balanced {...} object that contains "blender" from sa.ts stdout. */
function saBlender(skillDir: string, test: boolean): { blender?: any; hardware?: any } | null {
  const sa = path.join(skillDir, 'pipeline', 'sa.ts');
  if (!fs.existsSync(sa)) return null;

  const res = spawnSync(
    process.execPath,
    [sa, 'blender', ...(test ? ['--test'] : [])],
    { encoding: 'utf8', timeout: 20 * 60 * 1000, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  if (res.status !== 0 || !res.stdout) return null;

  // stdout may contain progress lines before the JSON - find the object by key.
  const key = res.stdout.indexOf('"blender"');
  if (key < 0) return null;

  let start = res.stdout.lastIndexOf('{', key);
  while (start >= 0) {
    const end = matchingBrace(res.stdout, start);
    if (end > start) {
      try {
        const obj = JSON.parse(res.stdout.slice(start, end + 1));
        if (obj && typeof obj === 'object' && 'blender' in obj) return obj;
      } catch {
        /* try an earlier candidate */
      }
    }
    start = res.stdout.lastIndexOf('{', start - 1);
  }
  return null;
}

/** Index of the closing brace matching the opening one (string-aware). */
function matchingBrace(s: string, open: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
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

/** Feasibility summary of Blender BEFORE anything is installed. */
function blenderStatus(report: any, hardware: any): BlenderStatus {
  const binPath = report?.path ?? null;
  const versionStr: string | null = report?.version ?? null;
  const version = parseVersion(versionStr);

  const hwOk = Boolean(hardware?.hardware_ok);
  const gpus: any[] = hardware?.gpus ?? [];
  const gpuNames = gpus.map((g: any) => g?.name ?? '').filter(Boolean);
  const gpuText = gpuNames.join(', ') || 'not detected';
  const ram: number | null = typeof hardware?.ram_gb === 'number' ? hardware.ram_gb : null;

  // Explain WHY the hardware is judged insufficient.
  const reasons: string[] = [];
  if (!hwOk) {
    const soft = /basic render|llvmpipe|swiftshader|software|virtual|vmware|virtualbox|parallels/i;
    if (!gpus.length || gpus.every((g: any) => soft.test(String(g?.name ?? '')))) {
      reasons.push('no real GPU (software/virtual adapter only) - Eevee needs a GPU');
    }
    if (ram !== null && ram < 8) reasons.push(`RAM ${ram} GB < 8 GB`);
  }

  const st: BlenderStatus = {
    path: binPath,
    version: versionStr,
    hw_ok: hwOk,
    gpus: gpuText,
    ram,
    why_hw: reasons.join('; ') || null,
    case: 'weak',
    text: '',
  };

  const minText = `${MIN_BLENDER_VERSION[0]}.${MIN_BLENDER_VERSION[1]}`;

  if (binPath && version && versionGte(version, MIN_BLENDER_VERSION)) {
    st.case = 'ready';
    st.text = `Blender ${st.version} terdeteksi → diuji render Eevee setelah instal; lolos = engine 3D default`;
  } else if (binPath) {
    st.case = 'old';
    st.text = `Blender ${st.version || '?'} is too old (requires ≥ ${minText} for Eevee Next) → ` +
      (st.hw_ok ? 'update with --blender' : `computer is underpowered (${st.why_hw}) → Babylon.js`);
  } else if (st.hw_ok) {
    st.case = 'install';
    st.text = `Blender not installed; the computer is CAPABLE (GPU: ${gpuText}; RAM: ${ram} GB) → installing Blender is RECOMMENDED ` +
      '(add --blender, ±400 MB from the official source). Without Blender → Babylon.js';
  } else {
    st.case = 'weak';
    st.text = `Blender not recommended: computer is underpowered (${st.why_hw || 'hardware not detected'}) → Babylon.js`;
  }

  return st;
}

// ---------------------------------------------------------------------------
// System package installation (official package managers only)
// ---------------------------------------------------------------------------

function systemInstall(tool: 'ffmpeg' | 'node' | 'blender'): boolean {
  const platform = process.platform;
  let cmd: string[];

  if (platform === 'win32' && whichSync('winget')) {
    const pkg = {
      ffmpeg: 'Gyan.FFmpeg',
      node: 'OpenJS.NodeJS.LTS',
      blender: 'BlenderFoundation.Blender',
    }[tool];
    cmd = ['winget', 'install', '--id', pkg, '-e', '--accept-source-agreements', '--accept-package-agreements'];
  } else if (platform === 'darwin' && whichSync('brew')) {
    cmd = ['brew', 'install', ...(tool === 'blender' ? ['--cask', 'blender'] : [tool])];
  } else if (platform === 'linux' && tool === 'blender') {
    // Distro apt packages are often < 4.2 → prefer snap, else point at blender.org.
    if (!whichSync('snap')) return false;
    cmd = ['sudo', 'snap', 'install', 'blender', '--classic'];
  } else if (platform === 'linux' && whichSync('apt-get')) {
    const pkgs = { ffmpeg: ['ffmpeg'], node: ['nodejs', 'npm'], blender: [] }[tool];
    if (!pkgs.length) return false;
    cmd = ['sudo', 'apt-get', 'install', '-y', ...pkgs];
  } else {
    return false;
  }

  const rc = runCmd(cmd);
  if (rc !== 0) {
    say(`  ! failed (code ${rc})`);
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Copying the skill
// ---------------------------------------------------------------------------

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * Copy one skill folder to dest. An existing install is moved to a timestamped
 * backup folder first; its node_modules is preserved to avoid re-downloading.
 */
function copySkill(src: string, dest: string): void {
  const destRoot = path.dirname(path.dirname(dest)); // ~/.claude (above skills/)
  const name = path.basename(dest);

  let preserved: Array<{ name: string; from: string; to: string }> = [];
  if (fs.existsSync(dest)) {
    const backup = path.join(destRoot, 'skill-backups', `${name}-${stamp()}`);
    fs.mkdirSync(path.dirname(backup), { recursive: true });

    // Move node_modules aside so it survives the swap.
    preserved = ['node_modules']
      .map((d) => ({
        name: d,
        from: path.join(dest, d),
        to: path.join(path.dirname(dest), `.${name}-${d}-keep`),
      }))
      .filter((k) => fs.existsSync(k.from));

    for (const k of preserved) {
      if (fs.existsSync(k.to)) fs.rmSync(k.to, { recursive: true, force: true });
      fs.renameSync(k.from, k.to);
    }

    fs.renameSync(dest, backup);
    say(`  old version moved to ${backup}`);
  }

  fs.cpSync(src, dest, {
    recursive: true,
    filter: (file) => !file.split(path.sep).some((p) => EXCLUDE_DIRS.has(p)),
  });

  for (const k of preserved) fs.renameSync(k.to, k.from);
}

// ---------------------------------------------------------------------------
// CLI arguments
// ---------------------------------------------------------------------------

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

const HELP = `Stickman Skill installer (SoTeen Studio).

Run from the root of a freshly cloned repo:

    node install.ts            # show the plan, then ask for confirmation
    node install.ts --yes      # run immediately (use AFTER the user agreed in chat)

Options:
    --scope user|project   user    → ~/.claude/skills/ (default; active in every Claude Code project)
                           project → <project-dir>/.claude/skills/
    --project-dir PATH     project folder for --scope project (default: current directory)
    --system-deps          allow FFmpeg/Node.js/pnpm installation via the official OS package manager
    --no-babylon           skip Babylon.js (3D falls back to the built-in Lite3D); --no-three = legacy alias
    --blender              allow Blender install/update from official sources when the computer is capable
    --plan                 print the plan & status, then exit
    --skip-test            skip the self-test (including the Blender render test)

Prerequisites: Node.js ≥ 22.18 (native TypeScript) + pnpm, FFmpeg, optional Blender ≥ 4.2.
3D engine: Blender Eevee (installed & tested) → Babylon.js → Lite3D.
`;

function parseArgs(argv: string[]): Opts {
  const opts: Opts = {
    yes: false, scope: 'user', projectDir: '.', systemDeps: false,
    noBabylon: false, skipTest: false, blender: false, plan: false,
  };

  /** Read `--flag value` or `--flag=value`. Returns [value, newIndex]. */
  const value = (flag: string, i: number): [string, number] => {
    const arg = argv[i];
    const eq = arg.indexOf('=');
    if (eq > 0) return [arg.slice(eq + 1), i];
    if (i + 1 >= argv.length) fail(`installer: option ${flag} needs a value`, 2);
    return [argv[i + 1], i + 1];
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '--yes') opts.yes = true;
    else if (arg === '--scope') {
      const [v, ni] = value('--scope', i);
      i = ni;
      if (v !== 'user' && v !== 'project') fail('installer: --scope must be user|project', 2);
      opts.scope = v;
    } else if (arg.startsWith('--scope=')) {
      opts.scope = arg.slice(8) as 'user' | 'project';
    } else if (arg === '--project-dir') {
      const [v, ni] = value('--project-dir', i);
      i = ni;
      opts.projectDir = v;
    } else if (arg.startsWith('--project-dir=')) {
      opts.projectDir = arg.slice(14);
    } else if (arg === '--system-deps') opts.systemDeps = true;
    else if (arg === '--no-babylon' || arg === '--no-three') opts.noBabylon = true;
    else if (arg === '--skip-test') opts.skipTest = true;
    else if (arg === '--blender') opts.blender = true;
    else if (arg === '--plan') opts.plan = true;
    else if (arg === '-h' || arg === '--help') {
      say(HELP);
      process.exit(0);
    } else fail(`installer: unknown option: ${arg}`, 2);
  }
  return opts;
}

function fail(message: string, code: number): never {
  console.error(message);
  process.exit(code);
}

/** Read one line from stdin (null when the stream closes without input). */
function ask(question: string): Promise<string | null> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    let settled = false;
    rl.on('close', () => {
      if (settled) return;
      settled = true;
      resolve(null);
    });
    rl.question(question, (answer) => {
      if (!settled) {
        settled = true;
        resolve(answer);
      }
      rl.close();
    });
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function main(argv: string[]): Promise<number> {
  const opts = parseArgs(argv);

  // Native TypeScript needs Node 22.18+.
  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj < 22 || (maj === 22 && min < 18)) {
    fail(
      `Node.js ≥ 22.18 required (installed: ${process.versions.node}). Download from https://nodejs.org ` +
      '(atau winget install OpenJS.NodeJS.LTS).',
      1,
    );
  }

  const skills = skillDirs();
  if (!skills.length) {
    fail(`installer: no skills found in ${SKILLS_ROOT} (each skill folder needs SKILL.md)`, 1);
  }

  const destRoot = opts.scope === 'user'
    ? path.join(os.homedir(), '.claude', 'skills')
    : path.join(path.resolve(opts.projectDir), '.claude', 'skills');
  const hasStickman = skills.some((s) => path.basename(s) === NAME);
  const stickmanDest = path.join(destRoot, NAME);

  const have: Record<string, boolean> = {
    ffmpeg: Boolean(whichSync('ffmpeg')),
    ffprobe: Boolean(whichSync('ffprobe')),
    node: Boolean(whichSync('node')),
    pnpm: Boolean(whichSync('pnpm')),
    npm: Boolean(whichSync('npm')),
  };
  const pip = pipCmd();

  say('=== Stickman Skills - installer ===');
  say(`Skills           : ${skills.map((s) => path.basename(s)).join(', ')}`);
  say(`Skill destination: ${destRoot}`);
  say(`Node.js          : ${process.versions.node} (${process.execPath})`);
  say(`FFmpeg/FFprobe   : ${have.ffmpeg && have.ffprobe ? 'present' : 'MISSING'}`);
  say(`pnpm             : ${have.pnpm ? 'present' : 'missing (Babylon.js skipped → Lite3D)'}`);
  say(`Python/pip       : ${pip ? 'present' : 'missing (pip dependencies skipped)'}`);

  // Blender status BEFORE installing: detection only, no render.
  let bl: BlenderStatus | null = null;
  if (hasStickman) {
    const pre = saBlender(SRC, false);
    bl = blenderStatus(pre?.blender, pre?.hardware);
    say(`Blender (Eevee)  : ${bl.text}`);
  }

  say('Will do:');
  say(`  1. copy ${skills.length} skill(s) to the destination folder (old versions → skill-backups/)`);
  say('  2. pnpm install (official npm registry) in every skill that has package.json → dependencies');
  say('  2b. pip install -r requirements.txt (official PyPI) in every skill that has requirements.txt');
  if (hasStickman) {
    say('  3. pnpm exec playwright install chromium (official Playwright installer)');
    if (!opts.noBabylon) say('  4. prepare Babylon.js → src/vendor/ (if missing)');
  }
  if (opts.systemDeps) say('  +  install missing FFmpeg/Node.js/pnpm via the official OS package manager');
  if (bl && opts.blender && ['install', 'old'].includes(bl.case) && bl.hw_ok) {
    say('  +  install/update Blender via the official OS package manager (winget / Homebrew cask / snap)');
  } else if (bl && opts.blender && !bl.hw_ok && bl.case !== 'ready') {
    say(`  (--blender ignored: ${bl.why_hw || 'computer is underpowered'})`);
  }
  if (hasStickman) {
    say('  5. render self-test (2D, 3D Lite, 3D Babylon.js, audio, MP4 export) + Blender Eevee render test (if available)');
  }
  say('  6. build dist/<skill>.skill (+ .zip backup) for each skill → Claude.ai');

  if (opts.plan) {
    say(
      '\n(--plan: nothing was changed. Present the plan above to the user; after approval run with --yes' +
      (bl && opts.blender && ['install', 'old'].includes(bl.case) && bl.hw_ok ? ' --blender' : '') +
      ')',
    );
    return 0;
  }

  if (!opts.yes) {
    const answer = await ask('\nContinue? [y/N] ');
    if (answer === null) {
      fail('\nCancelled: no input. Once the user agrees, run with --yes.', 1);
    }
    if (!['y', 'ya', 'yes'].includes(answer.trim().toLowerCase())) {
      say('Cancelled.');
      return 1;
    }
  }

  // ---- system prerequisites ----

  if (!(have.ffmpeg && have.ffprobe)) {
    if (opts.systemDeps && systemInstall('ffmpeg')) {
      say('  FFmpeg installed - you may need a new terminal for PATH to refresh.');
      have.ffmpeg = Boolean(whichSync('ffmpeg'));
      have.ffprobe = Boolean(whichSync('ffprobe'));
    } else {
      say('\n! FFmpeg is missing. Install from the official source: https://ffmpeg.org/download.html');
      say('  Windows: winget install --id Gyan.FFmpeg -e   |  macOS: brew install ffmpeg  |  Linux: sudo apt install ffmpeg');
      say('  (or re-run the installer with --system-deps)\n');
    }
  }

  if (!have.pnpm) {
    if (opts.systemDeps && have.npm) {
      say('\n[+] pnpm (registry npm resmi)…');
      runCmd(['npm', 'install', '--global', 'pnpm']);
      have.pnpm = Boolean(whichSync('pnpm'));
    }
    if (!have.pnpm) {
      say('\n! pnpm is missing. Install from the official source: `npm install -g pnpm` or `corepack enable`');
      say('  (Node.js: https://nodejs.org - or re-run the installer with --system-deps)\n');
    }
  }

  // ---- optional Blender install ----
  if (bl && opts.blender && ['install', 'old'].includes(bl.case) && bl.hw_ok) {
    say('\n[0] Blender (official source)…');
    if (systemInstall('blender')) {
      say('  Blender installed.');
    } else {
      say(
        '  ! Blender cannot be installed automatically on this system. Download manually: https://www.blender.org/download/ ' +
        'then re-run the installer. Meanwhile the 3D engine uses Babylon.js.',
      );
    }
  }

  // ---- copy + dependencies ----
  say('\n[1] Copying skills…');
  fs.mkdirSync(destRoot, { recursive: true });
  for (const src of skills) {
    const name = path.basename(src);
    say(`  ${name} → ${path.join(destRoot, name)}`);
    copySkill(src, path.join(destRoot, name));
  }

  say('\n[2] Menyiapkan dependensi Node (pnpm)…');
  const withDeps = skills.filter((s) => fs.existsSync(path.join(s, 'package.json')));
  if (have.pnpm) {
    if (!withDeps.length) say('  (no skill has package.json - nothing to install)');
    for (const src of withDeps) {
      const name = path.basename(src);
      say(`  ${name}…`);
      runCmd(['pnpm', 'install'], { cwd: path.join(destRoot, name) });
    }
  } else {
    say('  ! pnpm missing → dependencies not installed (Lite3D still works).');
  }

  say('\n[2b] Menyiapkan dependensi Python (pip)…');
  const withPipDeps = skills.filter((s) => fs.existsSync(path.join(s, 'requirements.txt')));
  if (!withPipDeps.length) {
    say('  (no skill has requirements.txt - nothing to install)');
  } else if (!pip) {
    say('  ! Python/pip missing → install from https://www.python.org, then: pip install -r requirements.txt');
  } else {
    for (const src of withPipDeps) {
      const name = path.basename(src);
      say(`  ${name}…`);
      runCmd([...pip, 'install', '-r', path.join(destRoot, name, 'requirements.txt')], { cwd: path.join(destRoot, name) });
    }
  }

  let babylonOk = false;
  let testOk: boolean | null = null;
  let blenderProbe: any = null;
  let engine: string | null = null;

  if (hasStickman) {
    say('\n[3] Chromium for Playwright (official installer)…');
    const playRc = have.pnpm ? runCmd(['pnpm', 'exec', 'playwright', 'install', 'chromium'], { cwd: stickmanDest }) : 1;
    if (playRc !== 0) {
      say('  ! Chromium download failed. Rendering will try an already-installed Chrome/Edge.');
    }
    if (process.platform === 'linux' && opts.systemDeps && have.pnpm) {
      runCmd(['pnpm', 'exec', 'playwright', 'install-deps', 'chromium'], { cwd: stickmanDest });
    }

    // ---- Babylon.js vendor bundle ----
    const vendorFile = path.join(stickmanDest, 'src', 'vendor', 'babylon.module.js');
    if (!opts.noBabylon) {
      say('\n[4] Babylon.js (registry npm resmi)…');
      if (!fs.existsSync(vendorFile) && have.pnpm) {
        const vendorRc = runCmd([process.execPath, path.join(stickmanDest, 'pipeline', 'bundle.ts')], { cwd: stickmanDest });
        if (vendorRc !== 0) say('  ! vendor failed - run: pnpm install (in the skill folder)');
      }
      babylonOk = fs.existsSync(vendorFile);
      if (!babylonOk) say('  ! Babylon.js not installed - the 3D engine uses Lite3D.');
    } else if (!have.pnpm) {
      say('\n[4] pnpm missing → Babylon.js skipped (Lite3D is used).');
    }

    // ---- self-test ----
    if (!opts.skipTest && have.ffmpeg) {
      say('\n[5] Self-test…');
      const args = [path.join(stickmanDest, 'pipeline', 'sa.ts'), 'selftest', ...(babylonOk ? ['--babylon'] : [])];
      testOk = runCmd([process.execPath, ...args], { cwd: stickmanDest }) === 0;
    }

    // Real Blender render test → decides the default 3D engine (saved for `sa.ts new`).
    if (!opts.skipTest) {
      say('\n[5b] Blender Eevee render test…');
      try {
        const out = saBlender(stickmanDest, true);
        blenderProbe = out?.blender ?? null;
        if (blenderProbe?.tested) {
          fs.writeFileSync(
            path.join(stickmanDest, '.blender_probe.json'),
            JSON.stringify({ ...blenderProbe, verified: Boolean(blenderProbe.ok) }, null, 2),
            'utf8',
          );
        }
        say(`  ${blenderProbe?.reason ?? 'Blender test produced no reason'}`);
      } catch (e: any) {
        say(`  ! Blender test failed: ${e?.message ?? e}`);
      }
    }

    // ---- engine summary ----
    if (blenderProbe?.ok) {
      engine = `Blender Eevee (semi-realistis) — ${blenderProbe.reason}`;
    } else {
      let why: string;
      if (blenderProbe?.path) why = blenderProbe.reason;
      else if (bl?.case === 'install') why = 'Blender not installed (computer is capable - re-run with --blender to install it)';
      else if (bl && opts.skipTest && bl.case === 'ready') why = 'not tested (--skip-test) - run: node pipeline/sa.ts check --test';
      else why = bl?.why_hw || bl?.text || 'Blender not checked';
      engine = `${babylonOk ? 'Babylon.js' : 'Lite3D'} - Blender not used: ${why}`;
    }
  }

  // ---- Claude.ai packages ----
  say('\n[6] Building the Claude.ai packages…');
  const packages = skills.map((src) => {
    const name = path.basename(src);
    const out = buildPackages(path.join(destRoot, name), path.join(REPO, 'dist'));
    return { name, ...out, sizeMb: fs.statSync(out.skill).size / 1e6 };
  });

  say('\n=== SELESAI ===');
  say(`Claude Code : ${skills.length} skill terpasang di ${destRoot}`);
  for (const src of skills) say(`              - ${path.basename(src)}`);
  say('              open a new Claude Code session and type: Start  (or /skills to list them)');
  say('Claude.ai   : kirim/buka file berikut di chat Claude.ai → klik \'Save plugin\' pada kartu filenya:');
  for (const p of packages) say(`              - ${p.skill} (${p.sizeMb.toFixed(1)} MB)`);
  say('              cadangan: upload file .zip di Customize → Skills → + → Create skill → Upload a skill');
  say("              (pastikan 'Code execution and file creation' aktif di Settings → Capabilities)");
  if (hasStickman) {
    say(`Babylon.js  : ${babylonOk ? 'installed & included in the package' : 'not installed (Lite3D is used)'}`);
    say(`Engine 3D   : ${engine ?? '-'}`);
    if (testOk !== null) say(`Self-test   : ${testOk ? 'LULUS' : 'GAGAL — lihat log di atas'}`);
  }
  if (!have.ffmpeg) say('WARNING     : FFmpeg is missing - MP4 rendering will not work until it is installed.');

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
