#!/usr/bin/env node
/**
 * Estimate per-word timing WITHOUT a JSON transcript: audio file + script.
 *
 * Methods, in order of preference (the best available is used):
 *   1. Local ASR through the `whisper` CLI when present in PATH (word
 *      timestamps) → matched against the script words (LCS).
 *   2. Waveform analysis (pure JS): detect pauses/silence → sentence
 *      boundaries snap to the longest pauses, words inside a sentence are
 *      distributed proportionally to syllable count across speech time
 *      (silence is skipped).
 *
 * Output: words.json (+ align_meta.json with the method and confidence).
 * Method-2 timing is an ESTIMATE - less accurate than a real word
 * transcript. Captions and sync are still produced, but tell the user.
 *
 * Usage:  node pipeline/align.ts <project> --audio audio/narration.mp3 --script script.txt
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eprint, isMain, run, saveJson, which } from './shared.ts';
import { sentences, type Word } from './cue.ts';
import { glossaryPrompt, loadGlossary } from './glossary.ts';

const SR = 16000;
const HOP_SECONDS = 0.01;

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

// ---------------------------------------------------------------------------
// Audio input
// ---------------------------------------------------------------------------

/** Decode any audio file to 16 kHz mono float32 through ffmpeg. */
function loadPcm(file: string): Float32Array {
  const res = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(SR), '-f', 's16le', '-'],
    { encoding: 'buffer', maxBuffer: 512 * 1024 * 1024, windowsHide: true },
  );
  if (res.error) throw new Error(`failed to run ffmpeg: ${res.error.message}`);
  if (res.status !== 0) throw new Error(`ffmpeg could not read the audio: ${String(res.stderr ?? '').slice(0, 400)}`);

  const raw = res.stdout;
  const n = Math.floor(raw.length / 2);
  const pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) pcm[i] = raw.readInt16LE(i * 2) / 32768;
  return pcm;
}

// ---------------------------------------------------------------------------
// Script tokens
// ---------------------------------------------------------------------------

const tokenize = (script: string): string[] => script.trim().split(/\s+/).filter(Boolean);

/** Rough syllable count - drives proportional timing. */
function syllables(word: string): number {
  const w = word.toLowerCase().replace(/[^a-zà-ɏ0-9]/g, '');
  if (!w) return 1;
  if (/^\d+$/.test(w)) return Math.max(2, w.length);
  const groups = (w.match(/[aiueoy]+/g) ?? []).length;
  return Math.max(1, groups);
}

// ---------------------------------------------------------------------------
// Method 1: local ASR (optional)
// ---------------------------------------------------------------------------

/** Run the `whisper` CLI if installed. Returns [text, start, end] tuples or null. */
function tryWhisper(audio: string, prompt: string | null = null): Array<[string, number, number]> | null {
  const bin = which('whisper');
  if (!bin) return null;

  let tmpDir = '';
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa_asr_'));
    const args = [bin, audio, '--model', 'base', '--word_timestamps', 'True', '--output_format', 'json', '--output_dir', tmpDir];
    if (prompt) args.push('--initial_prompt', prompt);
    const res = run(args, { capture: true, timeout: 600000, check: false });
    if (res.status !== 0) return null;

    const file = fs.readdirSync(tmpDir).find((x) => x.endsWith('.json'));
    if (!file) return null;

    const data = JSON.parse(fs.readFileSync(path.join(tmpDir, file), 'utf8'));
    const out: Array<[string, number, number]> = [];
    for (const seg of data?.segments ?? []) {
      for (const w of seg?.words ?? []) {
        const text = String(w?.word ?? '').trim();
        if (!text) continue;
        out.push([text, Number(w?.start ?? 0), Number(w?.end ?? 0)]);
      }
    }
    return out.length ? out : null;
  } catch {
    return null;
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

/** Longest-common-subsequence blocks between two token lists. */
export function lcsBlocks(a: string[], b: string[]): Array<{ a: number; b: number; size: number }> {
  const n = a.length, m = b.length, width = m + 1;
  const dp = new Int32Array((n + 1) * width);

  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] = a[i] === b[j]
        ? dp[(i + 1) * width + j + 1] + 1
        : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }

  const blocks: Array<{ a: number; b: number; size: number }> = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      let size = 0;
      while (i < n && j < m && a[i] === b[j]) { i++; j++; size++; }
      blocks.push({ a: i - size, b: j - size, size });
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return blocks;
}

/** Assign ASR times to script tokens, interpolating unmatched words. */
function mapAsrToScript(tokens: string[], asr: Array<[string, number, number]>): Array<[number, number]> {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}_]/gu, '');
  const a = tokens.map(norm);
  const b = asr.map((w) => norm(w[0]));

  const times: Array<[number, number] | null> = new Array(tokens.length).fill(null);
  for (const block of lcsBlocks(a, b)) {
    for (let k = 0; k < block.size; k++) {
      times[block.a + k] = [asr[block.b + k][1], asr[block.b + k][2]];
    }
  }

  // Interpolate between matched anchors.
  const known: number[] = [];
  for (let i = 0; i < times.length; i++) if (times[i]) known.push(i);

  for (let i = 0; i < times.length; i++) {
    if (times[i]) continue;

    let prev: number | null = null;
    for (const k of known) if (k < i) prev = k;
    let next: number | null = null;
    for (const k of known) if (k > i && (next === null || k < next)) next = k;

    const start = prev !== null ? (times[prev] as [number, number])[1] : 0.0;
    const end = next !== null ? (times[next] as [number, number])[0] : start + 0.4;
    const span = prev !== null && next !== null ? next - prev : 2;
    const offset = i - (prev !== null ? prev : i - 1);
    const st = start + ((end - start) * (offset - 1)) / Math.max(1, span - 1);
    times[i] = [st, st + Math.max(0.12, (end - start) / Math.max(1, span - 1))];
  }
  return times as Array<[number, number]>;
}

// ---------------------------------------------------------------------------
// Method 2: energy / pause analysis
// ---------------------------------------------------------------------------

function percentile(values: ArrayLike<number>, q: number): number {
  const sorted = Array.from(values as ArrayLike<number>).sort((x, y) => x - y);
  if (!sorted.length) return 0;
  const pos = (q / 100) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const frac = pos - lo;
  return lo + 1 < sorted.length ? sorted[lo] + frac * (sorted[lo + 1] - sorted[lo]) : sorted[lo];
}

function energyAlign(tokens: string[], pcm: Float32Array): { times: Array<[number, number] | null>; meta: any } {
  const hop = Math.floor(SR * HOP_SECONDS);
  const n = Math.floor(pcm.length / hop);
  if (!n) throw new Error('Audio tampak hening.');

  // 10 ms RMS in dB.
  const db = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = 0; k < hop; k++) { const v = pcm[i * hop + k]; sum += v * v; }
    db[i] = 20 * Math.log10(Math.sqrt(sum / hop + 1e-12));
  }

  // Adaptive threshold between the noise floor and speech peaks.
  const floor = percentile(db, 10);
  const peak = percentile(db, 95);
  const threshold = floor + (peak - floor) * 0.28;

  const voiced = new Uint8Array(n);
  for (let i = 0; i < n; i++) voiced[i] = db[i] > threshold ? 1 : 0;

  // Close gaps shorter than 80 ms (breaths inside a word).
  for (let i = 0; i < n;) {
    if (voiced[i]) { i++; continue; }
    let j = i;
    while (j < n && !voiced[j]) j++;
    if (j - i < 8 && i > 0 && j < n) voiced.fill(1, i, j);
    i = j;
  }

  const speechIdx: number[] = [];
  for (let i = 0; i < n; i++) if (voiced[i]) speechIdx.push(i);
  if (!speechIdx.length) throw new Error('Audio tampak hening.');

  const first = speechIdx[0];
  const last = speechIdx[speechIdx.length - 1] + 1;

  // Internal pauses.
  const pauses: Array<[number, number]> = [];
  for (let i = first; i < last;) {
    if (voiced[i]) { i++; continue; }
    let j = i;
    while (j < last && !voiced[j]) j++;
    pauses.push([i, j]);
    i = j;
  }

  // Sentence and clause boundaries from punctuation.
  const sentenceBreaks: number[] = [];
  const softBreaks: number[] = [];
  for (let k = 0; k < tokens.length - 1; k++) {
    if (/[.!?…]['")]*$/.test(tokens[k])) sentenceBreaks.push(k);
    if (/[,;:]['")]*$/.test(tokens[k])) softBreaks.push(k);
  }

  const speechAll: number[] = [];
  for (let i = first; i < last; i++) if (voiced[i]) speechAll.push(i);

  const softSet = new Set(softBreaks);
  const sentenceSet = new Set(sentenceBreaks);
  // Punctuation adds weight: a sentence end implies a bigger pause.
  const weights = tokens.map((tk, k) =>
    syllables(tk) + (softSet.has(k) ? 1.0 : 0) + (sentenceSet.has(k) ? 1.6 : 0));
  const weightSum = weights.reduce((x, y) => x + y, 0) || 1;

  const cumulative: number[] = [0];
  {
    let acc = 0;
    for (const w of weights) { acc += w; cumulative.push(acc / weightSum); }
  }

  /** Fraction of total weight → a real speech frame index. */
  const frameAt = (frac: number, speech: number[]) =>
    speech[Math.min(speech.length - 1, Math.floor(frac * (speech.length - 1)))];

  // Anchors: start, each sentence boundary (snapped to a nearby pause), end.
  const anchors: Array<[number, number]> = [[0, first]];
  let snapped = 0;

  for (const k of sentenceBreaks) {
    const expected = frameAt(cumulative[k + 1], speechAll);

    let best: [number, number] | null = null;
    for (const [p0, p1] of pauses) {
      if (p1 - p0 < 12) continue; // < 120 ms is not a sentence pause
      const center = (p0 + p1) / 2;
      if (Math.abs(center - expected) > 120) continue;
      if (!best || Math.abs(center - expected) < Math.abs((best[0] + best[1]) / 2 - expected)) best = [p0, p1];
    }

    if (best && best[1] > anchors[anchors.length - 1][1]) {
      anchors.push([k + 1, best[1]]);
      snapped++;
    } else {
      anchors.push([k + 1, expected]);
    }
  }
  anchors.push([tokens.length, last]);

  // Distribute each sentence across its speech frames by weight.
  const times: Array<[number, number] | null> = new Array(tokens.length).fill(null);
  for (let ai = 0; ai + 1 < anchors.length; ai++) {
    const [tokenA, frameA] = anchors[ai];
    const [tokenB, frameB] = anchors[ai + 1];
    if (tokenB <= tokenA) continue;

    let speech: number[] = [];
    for (let i = frameA; i < frameB; i++) if (voiced[i]) speech.push(i);
    if (speech.length < 2) {
      speech = [];
      for (let i = frameA; i < Math.max(frameB, frameA + 2); i++) speech.push(i);
    }

    const w = weights.slice(tokenA, tokenB);
    const wSum = w.reduce((x, y) => x + y, 0) || 1;
    const cum: number[] = [0];
    {
      let acc = 0;
      for (const x of w) { acc += x; cum.push(acc / wSum); }
    }

    for (let j = 0; j < w.length; j++) {
      const i0 = frameAt(cum[j], speech);
      const i1 = Math.max(i0 + 8, frameAt(cum[j + 1], speech));
      times[tokenA + j] = [i0 * HOP_SECONDS, i1 * HOP_SECONDS];
    }
  }

  return {
    times,
    meta: { pauses: pauses.length, sentenceBreaks: sentenceBreaks.length, snappedToPauses: snapped },
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

interface Opts { _: string[]; [k: string]: any }

function parseOpts(argv: string[]): Opts | null {
  const specs: Record<string, 'string' | 'flag'> = { audio: 'string', script: 'string', 'no-asr': 'flag' };
  const out: Opts = { _: [] };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const name = arg.slice(2);
    const type = specs[name];
    if (type === undefined) { eprint(`unknown option: ${arg}`); return null; }
    if (type === 'flag') { out[name] = true; continue; }
    const value = argv[++i];
    if (value === undefined) { eprint(`option needs a value: ${arg}`); return null; }
    out[name] = value;
  }
  return out;
}

export async function main(argv: string[]): Promise<number> {
  const a = parseOpts(argv);
  if (!a) return 1;

  const projectArg = a._[0];
  if (!projectArg) { eprint('usage: align.ts <project> --audio audio/narration.mp3 --script script.txt'); return 1; }
  if (!a.audio || !a.script) { eprint('--audio <file> and --script <file.txt> are required'); return 1; }

  const project = path.resolve(projectArg);
  const audio = path.isAbsolute(a.audio) ? a.audio : path.join(project, a.audio);

  let tokens: string[];
  try { tokens = tokenize(fs.readFileSync(a.script, 'utf8')); }
  catch { eprint(`script not readable: ${a.script}`); return 1; }

  let method: string | null = null;
  let meta: any = {};
  let times: Array<[number, number] | null> | null = null;
  let fromAsr = false;

  // 1) ASR-based alignment when the whisper CLI exists.
  if (!a['no-asr']) {
    const prompt = glossaryPrompt(loadGlossary(project)) || null;
    const asr = tryWhisper(audio, prompt);
    if (asr) {
      times = mapAsrToScript(tokens, asr);
      method = 'whisper';
      meta = { confidence: 'tinggi (ASR lokal)' };
      fromAsr = true;
    }
  }

  // 2) Energy / pause analysis.
  if (!times) {
    try {
      const result = energyAlign(tokens, loadPcm(audio));
      times = result.times;
      meta = result.meta;
    } catch (e) {
      eprint(String((e as Error)?.message ?? e));
      return 1;
    }
    method = 'energy-pauses';
    meta.confidence = 'perkiraan — umumnya meleset ±0.25s (median), kadang hingga ~1–1.5s; batas kalimat di-snap ke jeda';
  }

  const words: Word[] = tokens.map((text, i) => {
    const tt = times![i] ?? [0, 0.4];
    const start = tt[0];
    const end = Math.max(tt[1], start + 0.08);
    return { i, text, start: round3(start), end: round3(end), estimated: !fromAsr };
  });

  saveJson(path.join(project, 'words.json'), words);
  saveJson(path.join(project, 'align_meta.json'), { method, ...meta });
  saveJson(path.join(project, 'sentences.json'), sentences(words));

  console.log(`OK ${words.length} words via ${method}. Confidence: ${meta.confidence}`);
  return 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String((err as any)?.stack ?? err)); process.exit(1); },
  );
}
