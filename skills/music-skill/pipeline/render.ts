#!/usr/bin/env node
/**
 * Render a Tone.js score to a WAV file using headless Chromium (Playwright).
 *
 *   node pipeline/render.ts <score.js> [--out music.wav] [--duration 30]
 *                           [--hits-from timeline.json | --hits 0,2.5,7]
 *                           [--sample-rate 44100] [--channels 2] [--bpm 120]
 *                           [--seed 1] [--mp3]
 *
 * The score is a small ES module executed inside the browser page:
 *
 *   export default {
 *     bpm: 96,                 // optional, default 120 (--bpm overrides)
 *     duration: 45,            // optional, required unless --duration is given
 *     build({ Tone, transport, duration, bpm, hits }) {
 *       const synth = new Tone.PolySynth(Tone.Synth).toDestination();
 *       synth.triggerAttackRelease(['C4', 'E4', 'G4'], '2n', 0);
 *       // transport.schedule(time => { ... }, '4:0:0');
 *       // transport.start(0) is called automatically after build() resolves
 *     },
 *   };
 *
 * `hits` = scene-cut times in seconds (from `--hits 0,2.5,7` or `--hits-from
 * <stickman project>/timeline.json`) so accents can land exactly on cuts.
 *
 * A plain function export is also accepted: `export default ({ Tone }) => { ... }`.
 *
 * Rendering happens fully offline (Tone.Offline → OfflineAudioContext), so it is
 * deterministic and much faster than real time. No audio device is needed.
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);

interface Opts {
  _: string[];
  out?: string;
  duration?: number;
  'sample-rate': number;
  channels: number;
  bpm?: number;
  seed: number;
  mp3: boolean;
  hits?: string;
  'hits-from'?: string;
}

function parseOpts(argv: string[]): Opts | null {
  const out: Opts = { _: [], 'sample-rate': 44100, channels: 2, seed: 1, mp3: false };
  const specs: Record<string, 'string' | 'number' | 'flag'> = {
    out: 'string', duration: 'number', 'sample-rate': 'number', channels: 'number',
    bpm: 'number', seed: 'number', mp3: 'flag', hits: 'string', 'hits-from': 'string',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const name = arg.slice(2);
    const type = specs[name];
    if (!type) { console.error(`unknown option: ${arg}`); return null; }
    if (type === 'flag') { (out as any)[name] = true; continue; }
    const value = argv[++i];
    if (value === undefined) { console.error(`option needs a value: ${arg}`); return null; }
    (out as any)[name] = type === 'number' ? Number(value) : value;
  }
  if (!out._[0]) {
    console.error('usage: render.ts <score.js> [--out music.wav] [--duration 30] [--hits-from timeline.json] [--mp3]');
    return null;
  }
  if (out['sample-rate'] < 8000 || out['sample-rate'] > 192000) { console.error('--sample-rate must be 8000..192000'); return null; }
  if (out.channels < 1 || out.channels > 2) { console.error('--channels must be 1 or 2'); return null; }
  if (out.duration !== undefined && !(out.duration > 0)) { console.error('--duration must be > 0'); return null; }
  return out;
}

/** Locate Tone.js UMD build shipped in node_modules (works with pnpm symlinks). */
function toneUmdPath(): string {
  const main = require.resolve('tone'); // .../tone/build/esm/index.js
  const root = path.resolve(path.dirname(main), '..', '..');
  const umd = path.join(root, 'build', 'Tone.js');
  if (!fs.existsSync(umd)) throw new Error(`Tone.js UMD build not found at ${umd} - run: pnpm install`);
  return umd;
}

interface RenderResult {
  wavBase64: string;
  seconds: number;
  sampleRate: number;
  channels: number;
  bpm: number;
  peakDb: number;
  rmsDb: number;
}

/** Function executed in the browser page: import score, render offline, encode WAV. */
function pageRun({ source, opts }: { source: string; opts: { duration?: number; bpm?: number; sampleRate: number; channels: number; seed: number; hits: number[] } }): Promise<RenderResult> {
  return (async () => {
    // Deterministic Math.random for reproducible music.
    let s = opts.seed >>> 0;
    Math.random = () => {
      s |= 0; s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    let mod: any;
    try {
      mod = await import(url);
    } finally {
      URL.revokeObjectURL(url);
    }

    const def = mod?.default ?? mod?.score;
    let build: (ctx: any) => any;
    let meta: any = {};
    if (typeof def === 'function') build = def;
    else if (def && typeof def.build === 'function') { meta = def; build = def.build; }
    else throw new Error('score must `export default` a function or an object with a build() method');

    const duration = opts.duration ?? meta.duration;
    if (!(duration > 0)) throw new Error('duration missing: export `duration` from the score or pass --duration <seconds>');
    const bpm = opts.bpm ?? meta.bpm ?? 120;

    const Tone = (window as any).Tone;

    const buffer = await Tone.Offline(async ({ transport }: any) => {
      transport.bpm.value = bpm;
      await build({ Tone, transport, duration, bpm, hits: opts.hits });
      transport.start(0);
    }, duration, opts.channels, opts.sampleRate);

    // Encode 16-bit PCM WAV and measure level.
    const channels = buffer.numberOfChannels;
    const frames = buffer.length;
    const sampleRate = buffer.sampleRate;
    const data = new DataView(new ArrayBuffer(44 + frames * channels * 2));
    const str = (offset: number, text: string) => { for (let i = 0; i < text.length; i++) data.setUint8(offset + i, text.charCodeAt(i)); };
    str(0, 'RIFF'); data.setUint32(4, 36 + frames * channels * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true);
    data.setUint16(22, channels, true); data.setUint32(24, sampleRate, true);
    data.setUint32(28, sampleRate * channels * 2, true); data.setUint16(32, channels * 2, true);
    data.setUint16(34, 16, true); str(36, 'data'); data.setUint32(40, frames * channels * 2, true);

    let peak = 0;
    let sumSq = 0;
    const channelData: Float32Array[] = [];
    for (let c = 0; c < channels; c++) channelData.push(buffer.getChannelData(c));

    let offset = 44;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < channels; c++) {
        const v = Math.max(-1, Math.min(1, channelData[c][i]));
        peak = Math.max(peak, Math.abs(v));
        sumSq += v * v;
        data.setInt16(offset, v < 0 ? v * 0x8000 : v * 0x7fff, true);
        offset += 2;
      }
    }

    const bytes = new Uint8Array(data.buffer);
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)) as any);
    }

    const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
    return {
      wavBase64: btoa(binary),
      seconds: frames / sampleRate,
      sampleRate,
      channels,
      bpm,
      peakDb: db(peak),
      rmsDb: db(Math.sqrt(sumSq / (frames * channels))),
    };
  })();
}

async function main(argv: string[]): Promise<number> {
  const opts = parseOpts(argv);
  if (!opts) return 1;

  const scorePath = path.resolve(opts._[0]);
  if (!fs.existsSync(scorePath)) { console.error(`score not found: ${scorePath}`); return 1; }
  const source = fs.readFileSync(scorePath, 'utf8');

  const out = path.resolve(opts.out ?? path.join(path.dirname(scorePath), 'music.wav'));

  // Hit points: scene starts from a stickman timeline.json and/or --hits 0,2.5,7
  let hits: number[] = [];
  if (opts['hits-from']) {
    const timelinePath = path.resolve(opts['hits-from']);
    if (!fs.existsSync(timelinePath)) {
      console.error(`timeline not found: ${timelinePath} (run: node pipeline/sa.ts build <project> first)`);
      return 1;
    }
    const timeline = JSON.parse(fs.readFileSync(timelinePath, 'utf8').replace(/^\uFEFF/, ''));
    hits.push(...(timeline.scenes ?? []).map((s: any) => Number(s.start)).filter((t: number) => Number.isFinite(t)));
    if (opts.duration === undefined && timeline.duration > 0) opts.duration = Number(timeline.duration);
    if (timeline.duration > 0) hits.push(Number(timeline.duration));
  }
  if (opts.hits) {
    hits.push(...opts.hits.split(',').map((v) => Number(v.trim())).filter((t) => Number.isFinite(t)));
  }
  hits = [...new Set(hits.map((t) => Math.round(t * 1000) / 1000))].sort((a, b) => a - b);

  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (e: any) {
    console.error(`cannot launch Chromium: ${String(e?.message ?? e).split('\n')[0]}\nInstall it with: pnpm exec playwright install chromium`);
    return 1;
  }
  // Tone.js needs a secure, same-origin page for AudioWorklet: serve over http://127.0.0.1.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'music-skill-'));
  const pageFile = path.join(tmpDir, 'render.html');
  fs.writeFileSync(pageFile, '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>', 'utf8');
  const server = http.createServer((req, res) => {
    fs.readFile(pageFile, (err, html) => {
      if (err) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as any).port;

  try {
    const page = await browser.newPage();
    const logs: string[] = [];
    page.on('console', (msg) => {
      if (msg.text().includes('Tone.js v')) return; // library banner
      logs.push(`[${msg.type()}] ${msg.text()}`);
    });
    page.on('pageerror', (err) => logs.push(`[pageerror] ${err.message}`));

    await page.goto(`http://127.0.0.1:${port}/`);
    await page.addScriptTag({ path: toneUmdPath() });
    if (process.env.MUSIC_DEBUG_WARN) {
      await page.evaluate(() => {
        const warn = console.warn.bind(console);
        console.warn = (...args: any[]) => warn(args.join(' '), '\nTRACE:', new Error('warn').stack);
      });
    }

    let result: RenderResult;
    try {
      result = await page.evaluate(pageRun as any, {
        source,
        opts: {
          duration: opts.duration,
          bpm: opts.bpm,
          sampleRate: opts['sample-rate'],
          channels: opts.channels,
          seed: opts.seed,
          hits,
        },
      });
    } catch (e: any) {
      if (logs.length) console.error(logs.join('\n'));
      throw e;
    }
    if (logs.length) console.error(logs.join('\n'));

    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, Buffer.from(result.wavBase64, 'base64'));
    console.log(
      `OK ${out} ${result.seconds.toFixed(2)}s ${result.sampleRate}Hz ${result.channels === 2 ? 'stereo' : 'mono'} ` +
      `bpm ${result.bpm} peak ${result.peakDb.toFixed(1)} dBFS rms ${result.rmsDb.toFixed(1)} dBFS`,
    );

    if (result.peakDb > -0.1) {
      console.error('! peak is at/over 0 dBFS - the mix may clip. Lower instrument volumes or add Tone.Limiter(-1).');
    }

    if (opts.mp3) {
      const mp3 = out.replace(/\.wav$/i, '') + '.mp3';
      const rc = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', out, '-codec:a', 'libmp3lame', '-qscale:a', '2', mp3], { stdio: 'inherit' });
      if (rc.status !== 0) { console.error('! ffmpeg mp3 encode failed (is FFmpeg installed?)'); return 1; }
      console.log(`OK ${mp3}`);
    }
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => { console.error(String(err?.stack ?? err)); process.exit(1); },
);
