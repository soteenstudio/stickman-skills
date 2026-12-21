/**
 * Shared utilities (100% TypeScript): skill paths, ffmpeg/ffprobe, the local static server for the player
 * (with on-the-fly TypeScript transpilation for the browser canvas), and the Chromium launcher.
 *
 * Catatan arsitektur:
 *  - Semua source memakai ekspansi impor `.ts` (contoh: `import { x } from './lib/num.ts'`).
 *    Node (≥ 22.18) runs `.ts` natively; the browser receives type-stripped code from this server.
 *  - Only erasable syntax (type annotations, `import type`) may be used: enums and namespaces are
 *    `enum`, `namespace`, `declare`, parameter properties (`constructor(private x)`).
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawnSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Browser, Page } from 'playwright';

// The ExperimentalWarning from stripTypeScriptTypes is one line of stderr noise
// that neither the user nor the AI needs to see.
const _emitWarning = process.emitWarning.bind(process);
(process as unknown as { emitWarning: (w: unknown, ...r: unknown[]) => void }).emitWarning = (w, ...r) => {
  const msg = typeof w === 'string' ? w : String((w as Error)?.message ?? '');
  if (msg.includes('stripTypeScriptTypes')) return;
  _emitWarning(w as never, ...(r as never[]));
};

const HERE = path.dirname(fileURLToPath(import.meta.url)); // <skill>/scripts
export const SKILL_ROOT = path.resolve(HERE, '..');
export const ENGINE = path.join(SKILL_ROOT, 'src');
export const REPO_ROOT = path.resolve(SKILL_ROOT, '..', '..');

export const ASPECTS: Record<string, [number, number]> = { '9:16': [9, 16], '16:9': [16, 9], '1:1': [1, 1] };
export const RES: Record<string, number> = { '720p': 720, '1080p': 1080 };

/** Sisi pendek = 720/1080. 9:16 @1080p → [1080, 1920]. */
export function frameSize(aspect = '9:16', resolution = '1080p'): [number, number] {
  const [a, b] = ASPECTS[aspect] ?? ASPECTS['9:16'];
  const short = RES[resolution] ?? 1080;
  let w: number, h: number;
  if (a <= b) { w = short; h = Math.round((short * b) / a); } else { w = Math.round((short * a) / b); h = short; }
  return [w - (w % 2), h - (h % 2)];
}

/** Cari executable di PATH (mirip shutil.which). */
export function which(name: string): string | null {
  const isWin = process.platform === 'win32';
  const exts = isWin ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';') : [''];
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, name + (isWin && !path.extname(name) ? ext.toLowerCase() : ''));
      try {
        if (fs.statSync(full).isFile()) return full;
      } catch { /* lanjut */ }
    }
    if (!isWin) {
      const full = path.join(dir, name);
      try { if (fs.statSync(full).isFile()) return full; } catch { /* lanjut */ }
    }
  }
  return null;
}

export interface RunResult { status: number; stdout: string; stderr: string }

/** Run a process synchronously; `check` (default true) throws when the exit status is non-zero. */
export function run(cmd: string[], opts: { cwd?: string; capture?: boolean; timeout?: number; env?: NodeJS.ProcessEnv; check?: boolean } = {}): RunResult {
  const r = spawnSync(cmd[0], cmd.slice(1), {
    cwd: opts.cwd, encoding: 'utf8', timeout: opts.timeout, env: opts.env ?? process.env,
    stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
    windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) throw new Error(`failed to run ${cmd[0]}: ${r.error.message}`);
  const res: RunResult = { status: r.status ?? -1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  if (opts.check !== false && res.status !== 0) {
    throw new Error(`${cmd.join(' ')} → status ${res.status}\n${res.stderr || res.stdout}`.slice(0, 4000));
  }
  return res;
}

/** Run a process streaming stdout line by line (Blender progress and friends). */
export function spawnStream(cmd: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): ChildProcessWithoutNullStreams {
  return spawn(cmd[0], cmd.slice(1), { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }) as ChildProcessWithoutNullStreams;
}

export function ffprobeJson(p: string): any {
  const r = run(['ffprobe', '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', String(p)], { capture: true });
  return JSON.parse(r.stdout);
}

export function mediaDuration(p: string): number {
  return Number(ffprobeJson(p)?.format?.duration ?? 0);
}

/** Locate the Babylon.js bundle: src/vendor/babylon.module.js → node_modules (when not yet bundled). */
export function findBabylon(): string | null {
  const cands = [
    path.join(ENGINE, 'vendor', 'babylon.module.js'),
    path.join(SKILL_ROOT, 'node_modules', '@babylonjs', 'core', 'index.js'),
    path.join(REPO_ROOT, 'node_modules', '@babylonjs', 'core', 'index.js'),
    path.join(process.cwd(), 'node_modules', '@babylonjs', 'core', 'index.js'),
  ];
  for (const c of cands) if (fs.existsSync(c)) return c;
  return null;
}

const HASH_EXTS = new Set(['.ts', '.js', '.mjs', '.json', '.ttf', '.html', '.md']);

/** Hash SHA-256 (16 hex) of files/folders + string ekstra — the render cache key. */
export function shaFiles(paths: Array<string | URL>, extra = ''): string {
  const h = createHash('sha256');
  h.update(extra, 'utf8');
  const files: string[] = [];
  for (const p of paths) {
    const s = typeof p === 'string' ? p : fileURLToPath(p);
    let st: fs.Stats;
    try { st = fs.statSync(s); } catch { continue; }
    if (st.isDirectory()) {
      const walk = (dir: string) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          const f = path.join(dir, e.name);
          if (e.isDirectory()) walk(f);
          else if (HASH_EXTS.has(path.extname(e.name))) files.push(f);
        }
      };
      walk(s);
    } else files.push(s);
  }
  for (const f of files.sort()) { try { h.update(fs.readFileSync(f)); } catch { /* abaikan */ } }
  return h.digest('hex').slice(0, 16);
}

export function loadJson<T = any>(p: string, def: T | null = null): T | null {
  try {
    let text = fs.readFileSync(p, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // Windows editors often add a BOM
    return JSON.parse(text) as T;
  } catch { return def; }
}

export function saveJson(p: string, data: unknown): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf8');
}

export function eprint(...a: unknown[]): void {
  console.error(...a);
}

// ---------------------------------------------------------------- server statis + transpile TS
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.map': 'application/json',
};

/** Strip type TypeScript → JavaScript (tanpa transform lain; sintaks non-erasable akan dilempar). */
export function transpileTs(code: string): string {
  return stripTypeScriptTypes(code, { mode: 'strip' });
}

function resolveRoute(urlPath: string, routes: Array<[string, string]>): string | null {
  for (const [prefix, root] of routes) {
    if (urlPath.startsWith(prefix)) {
      const rel = urlPath.slice(prefix.length).replace(/^\/+/, '');
      const full = path.resolve(root, rel);
      if (!full.startsWith(path.resolve(root) + path.sep) && full !== path.resolve(root)) return null;
      return full;
    }
  }
  return null;
}

function send(res: ServerResponse, code: number, body: Buffer | string, type: string): void {
  res.writeHead(code, {
    'Content-Type': type, 'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*', 'Content-Length': Buffer.byteLength(body as any),
  });
  res.end(body);
}

/**
 * Server statis lokal: /skill/ → folder skill, /project/ → folder project, /vendor/ → src/vendor.
 * File `.ts` di-strip tipenya on-the-fly; permintaan `.js` yang tidak ada jatuh ke sumber `.ts`-nya
 * (sehingga proyek lama berbasis `.js` tetap jalan).
 */
export async function startServer(projectDir: string): Promise<{ server: Server; port: number }> {
  const routes: Array<[string, string]> = [
    ['/vendor/', path.join(ENGINE, 'vendor')],
    ['/skill/', SKILL_ROOT],
    ['/project/', projectDir],
  ];
  const server = createServer((req, res) => {
    try {
      const raw = (req.url ?? '/').split('?')[0].split('#')[0];
      let decoded: string;
      try { decoded = decodeURIComponent(raw); } catch { decoded = raw; }
      const file = resolveRoute(decoded, routes);
      if (!file) { send(res, 404, 'not found', 'text/plain; charset=utf-8'); return; }
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) { send(res, 404, 'directory', 'text/plain; charset=utf-8'); return; }
      let target = file;
      if (!fs.existsSync(target) && target.endsWith('.js')) target = target.slice(0, -3) + '.ts';
      if (!fs.existsSync(target)) { send(res, 404, `404 ${decoded}`, 'text/plain; charset=utf-8'); return; }
      const ext = path.extname(target).toLowerCase();
      if (ext === '.ts') {
        const js = transpileTs(fs.readFileSync(target, 'utf8'));
        send(res, 200, js, MIME['.js']);
        return;
      }
      send(res, 200, fs.readFileSync(target), MIME[ext] ?? 'application/octet-stream');
    } catch (e) {
      send(res, 500, String((e as Error)?.stack ?? e), 'text/plain; charset=utf-8');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

// ---------------------------------------------------------------- Chromium via Playwright
export const CHROME_ARGS = [
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
  '--disable-web-security', '--autoplay-policy=no-user-gesture-required',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
];

/** Coba Chromium bawaan Playwright, lalu Chrome/Chromium/Edge sistem. */
export async function launchBrowser(): Promise<Browser> {
  const errors: string[] = [];
  let pw: typeof import('playwright');
  try {
    pw = await import('playwright');
  } catch (e) {
    throw new Error('Playwright not installed. Run: pnpm install (in the skill folder)\n' + String(e).slice(0, 200));
  }
  try {
    return await pw.chromium.launch({ args: CHROME_ARGS });
  } catch (e) {
    errors.push(`playwright-chromium: ${String(e).slice(0, 160)}`);
  }
  const cands = [
    process.env.CHROME_PATH, which('google-chrome'), which('chromium'), which('chromium-browser'),
    which('chrome'), which('msedge'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean) as string[];
  for (const c of cands) {
    if (fs.existsSync(c)) {
      try { return await pw.chromium.launch({ executablePath: c, args: CHROME_ARGS }); }
      catch (e) { errors.push(`${c}: ${String(e).slice(0, 160)}`); }
    }
  }
  for (const ch of ['chrome', 'msedge'] as const) {
    try { return await pw.chromium.launch({ channel: ch, args: CHROME_ARGS }); }
    catch (e) { errors.push(`channel ${ch}: ${String(e).slice(0, 120)}`); }
  }
  throw new Error('Tidak bisa meluncurkan Chromium. Jalankan: pnpm exec playwright install chromium\n' + errors.join('\n'));
}

export interface PlayerPage { page: Page; info: any; logs: string[] }

/** Buka viewer.html, tunggu siap, lalu panggil window.__init(opts). */
export async function openPlayer(browser: Browser, port: number, width?: number | null, height?: number | null): Promise<PlayerPage> {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
  const logs: string[] = [];
  page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  await page.goto(`http://127.0.0.1:${port}/skill/src/viewer.html?project=/project/`);
  await page.waitForFunction('window.__ready === true', null, { timeout: 30000 });
  const opts: Record<string, unknown> = { skillBase: '/skill/' };
  if (width && height) { opts.width = width; opts.height = height; }
  // Function form: Playwright awaits the returned promise (string form does not).
  const info = await page.evaluate((o) => (window as any).__init(o), opts);
  return { page, info, logs };
}

/** Run a promise-returning function with a timeout (ms). */
export async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`timeout ${ms}ms: ${label}`)), ms); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

/** true when executed directly (`node pipeline/x.ts`), rather than imported. */
export function isMain(metaUrl: string): boolean {
  const a = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
  return metaUrl === a;
}
