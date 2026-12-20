#!/usr/bin/env node
/**
 * Perkiraan timing per kata TANPA transkrip JSON: dari file suara + naskah.
 *
 * Urutan metode (otomatis memakai yang tersedia):
 *   1. ASR lokal via CLI `whisper` bila ada di PATH (word timestamps) → dicocokkan ke kata naskah (LCS).
 *   2. Analisis gelombang (murni JS): deteksi jeda/hening → batas kalimat dipetakan ke jeda terpanjang,
 *      kata dalam kalimat dibagi proporsional jumlah suku kata di sepanjang waktu bicara (hening dilewati).
 *
 * Hasil: words.json (+ align_meta.json berisi metode & tingkat keyakinan). Timing metode 2 adalah PERKIRAAN —
 * akurasinya lebih rendah daripada transkrip per kata. Caption & sinkronisasi tetap dibuat, tetapi beri tahu user.
 *
 * Pakai:  node scripts/audio_align.ts <project> --audio audio/narasi.mp3 --script naskah.txt
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eprint, isMain, run, saveJson, which } from './common.ts';
import { sentences, type Word } from './timeline.ts';

const SR = 16000;

function round3(x: number): number {
  const v = Math.round(x * 1000);
  return v / 1000;
}

function loadPcm(file: string): Float32Array {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(SR), '-f', 's16le', '-'], {
    encoding: 'buffer', maxBuffer: 512 * 1024 * 1024, windowsHide: true,
  });
  if (r.error) throw new Error(`gagal menjalankan ffmpeg: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`ffmpeg gagal membaca audio: ${String(r.stderr ?? '').slice(0, 400)}`);
  const raw = r.stdout;
  const n = Math.floor(raw.length / 2);
  const pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) pcm[i] = raw.readInt16LE(i * 2) / 32768;
  return pcm;
}

function tokenize(script: string): string[] {
  return script.trim().split(/\s+/).filter(Boolean);
}

function syllables(word: string): number {
  const w = word.toLowerCase().replace(/[^a-zà-ɏ0-9]/g, '');
  if (!w) return 1;
  if (/^\d+$/.test(w)) return Math.max(2, w.length);
  const n = (w.match(/[aiueoy]+/g) ?? []).length;
  return Math.max(1, n);
}

/** ASR opsional: CLI `whisper` bila tersedia di PATH (model base, word timestamps, output JSON). */
function tryWhisper(audio: string): Array<[string, number, number]> | null {
  const bin = which('whisper');
  if (!bin) return null;
  let td = '';
  try {
    td = fs.mkdtempSync(path.join(os.tmpdir(), 'sa_asr_'));
    const r = run([bin, audio, '--model', 'base', '--word_timestamps', 'True', '--output_format', 'json', '--output_dir', td],
      { capture: true, timeout: 600000, check: false });
    if (r.status !== 0) return null;
    const f = fs.readdirSync(td).find((x) => x.endsWith('.json'));
    if (!f) return null;
    const data = JSON.parse(fs.readFileSync(path.join(td, f), 'utf8'));
    const out: Array<[string, number, number]> = [];
    for (const s of data?.segments ?? []) {
      for (const w of s?.words ?? []) {
        const t = String(w?.word ?? '').trim();
        if (!t) continue;
        out.push([t, Number(w?.start ?? 0), Number(w?.end ?? 0)]);
      }
    }
    return out.length ? out : null;
  } catch {
    return null;
  } finally {
    if (td) { try { fs.rmSync(td, { recursive: true, force: true }); } catch { /* abaikan */ } }
  }
}

/** LCS/DP sederhana pengganti difflib.SequenceMatcher: blok kesamaan token naskah ↔ kata ASR. */
function lcsBlocks(a: string[], b: string[]): Array<{ a: number; b: number; size: number }> {
  const n = a.length, m = b.length;
  const W = m + 1;
  const dp = new Int32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * W + j] = a[i] === b[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
    }
  }
  const blocks: Array<{ a: number; b: number; size: number }> = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      let size = 0;
      while (i < n && j < m && a[i] === b[j]) { i++; j++; size++; }
      blocks.push({ a: i - size, b: j - size, size });
    } else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) i++;
    else j++;
  }
  return blocks;
}

function mapAsrToScript(tokens: string[], asr: Array<[string, number, number]>): Array<[number, number]> {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}_]/gu, '');
  const a = tokens.map(norm);
  const b = asr.map((w) => norm(w[0]));
  const blocks = lcsBlocks(a, b);
  const times: Array<[number, number] | null> = new Array(tokens.length).fill(null);
  for (const blk of blocks) {
    for (let k = 0; k < blk.size; k++) times[blk.a + k] = [asr[blk.b + k][1], asr[blk.b + k][2]];
  }
  // interpolasi kata yang tidak cocok
  const known: number[] = [];
  for (let i = 0; i < times.length; i++) if (times[i]) known.push(i);
  for (let i = 0; i < times.length; i++) {
    if (times[i]) continue;
    let prev: number | null = null;
    for (const k of known) if (k < i) prev = k;
    let nxt: number | null = null;
    for (const k of known) if (k > i && (nxt === null || k < nxt)) nxt = k;
    const s = prev !== null ? (times[prev] as [number, number])[1] : 0.0;
    const e = nxt !== null ? (times[nxt] as [number, number])[0] : s + 0.4;
    const span = prev !== null && nxt !== null ? nxt - prev : 2;
    const off = i - (prev !== null ? prev : i - 1);
    const st = s + ((e - s) * (off - 1)) / Math.max(1, span - 1);
    times[i] = [st, st + Math.max(0.12, (e - s) / Math.max(1, span - 1))];
  }
  return times as Array<[number, number]>;
}

function percentile(arr: ArrayLike<number>, q: number): number {
  const s = Array.from(arr as ArrayLike<number>).sort((x, y) => x - y);
  if (!s.length) return 0;
  const pos = (q / 100) * (s.length - 1);
  const lo = Math.floor(pos);
  const frac = pos - lo;
  return lo + 1 < s.length ? s[lo] + frac * (s[lo + 1] - s[lo]) : s[lo];
}

function energyAlign(tokens: string[], pcm: Float32Array): { times: Array<[number, number] | null>; meta: any } {
  const hop = Math.floor(SR * 0.01);
  const n = Math.floor(pcm.length / hop);
  if (!n) throw new Error('Audio tampak hening.');
  const db = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = 0; k < hop; k++) { const v = pcm[i * hop + k]; sum += v * v; }
    db[i] = 20 * Math.log10(Math.sqrt(sum / hop + 1e-12));
  }
  const floor = percentile(db, 10), peak = percentile(db, 95);
  const thr = floor + (peak - floor) * 0.28;
  const v = new Uint8Array(n);
  for (let i = 0; i < n; i++) v[i] = db[i] > thr ? 1 : 0;
  // haluskan: tutup celah < 80ms
  let i = 0;
  while (i < n) {
    if (!v[i]) {
      let j = i;
      while (j < n && !v[j]) j++;
      if (j - i < 8 && i > 0 && j < n) for (let k = i; k < j; k++) v[k] = 1;
      i = j;
    } else i++;
  }
  const idx: number[] = [];
  for (i = 0; i < n; i++) if (v[i]) idx.push(i);
  if (!idx.length) throw new Error('Audio tampak hening.');
  const s0 = idx[0], s1 = idx[idx.length - 1] + 1;
  // jeda (hening) di dalam rentang bicara
  const pauses: Array<[number, number]> = [];
  i = s0;
  while (i < s1) {
    if (!v[i]) {
      let j = i;
      while (j < s1 && !v[j]) j++;
      pauses.push([i, j]);
      i = j;
    } else i++;
  }
  // kalimat dari naskah
  const sentBreaks: number[] = [];
  const softBreaks: number[] = [];
  for (let k = 0; k < tokens.length - 1; k++) {
    if (/[.!?…]['")]*$/.test(tokens[k])) sentBreaks.push(k);
    if (/[,;:]['")]*$/.test(tokens[k])) softBreaks.push(k);
  }
  const speechAll: number[] = [];
  for (i = s0; i < s1; i++) if (v[i]) speechAll.push(i);
  const softSet = new Set(softBreaks), sentSet = new Set(sentBreaks);
  const weights = tokens.map((tk, k) => syllables(tk) + (softSet.has(k) ? 1.0 : 0) + (sentSet.has(k) ? 1.6 : 0));
  const wsum = weights.reduce((x, y) => x + y, 0) || 1;
  const cumAll: number[] = [0];
  {
    let acc = 0;
    for (const w of weights) { acc += w; cumAll.push(acc / wsum); }
  }
  const frameAt = (frac: number, speech: number[]) => speech[Math.min(speech.length - 1, Math.floor(frac * (speech.length - 1)))];

  // 1) estimasi proporsional global; 2) snap batas kalimat ke jeda terdekat (bila dekat dengan perkiraan)
  const anchors: Array<[number, number]> = [[0, s0]];
  let snapped = 0;
  for (const k of sentBreaks) {
    const te = frameAt(cumAll[k + 1], speechAll);
    let best: [number, number] | null = null;
    for (const [p0, p1] of pauses) {
      if (p1 - p0 < 12) continue; // < 120 ms bukan jeda kalimat
      const c = (p0 + p1) / 2;
      if (Math.abs(c - te) <= 120 && (!best || Math.abs(c - te) < Math.abs((best[0] + best[1]) / 2 - te))) best = [p0, p1];
    }
    if (best && best[1] > anchors[anchors.length - 1][1]) { anchors.push([k + 1, best[1]]); snapped++; }
    else anchors.push([k + 1, te]);
  }
  anchors.push([tokens.length, s1]);
  const times: Array<[number, number] | null> = new Array(tokens.length).fill(null);
  for (let ai = 0; ai + 1 < anchors.length; ai++) {
    const [ka, fa] = anchors[ai];
    const [kb, fb] = anchors[ai + 1];
    if (kb <= ka) continue;
    let speech: number[] = [];
    for (i = fa; i < fb; i++) if (v[i]) speech.push(i);
    if (speech.length < 2) { speech = []; for (i = fa; i < Math.max(fb, fa + 2); i++) speech.push(i); }
    const w = weights.slice(ka, kb);
    const w2 = w.reduce((x, y) => x + y, 0) || 1;
    const cum: number[] = [0];
    {
      let acc = 0;
      for (const x of w) { acc += x; cum.push(acc / w2); }
    }
    for (let j = 0; j < w.length; j++) {
      const k = ka + j;
      const i0 = frameAt(cum[j], speech);
      const i1 = Math.max(i0 + 8, frameAt(cum[j + 1], speech));
      times[k] = [i0 * 0.01, i1 * 0.01];
    }
  }
  return { times, meta: { pauses: pauses.length, sentenceBreaks: sentBreaks.length, snappedToPauses: snapped } };
}

interface Opts { _: string[]; [k: string]: any }

function parseOpts(argv: string[]): Opts | null {
  const specs: Record<string, 'string' | 'flag'> = { audio: 'string', script: 'string', 'no-asr': 'flag' };
  const out: Opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const name = a.slice(2);
      const type = specs[name];
      if (type === undefined) { eprint(`opsi tidak dikenal: ${a}`); return null; }
      if (type === 'flag') { out[name] = true; continue; }
      const v = argv[++i];
      if (v === undefined) { eprint(`opsi butuh nilai: ${a}`); return null; }
      out[name] = v;
    } else out._.push(a);
  }
  return out;
}

export async function main(argv: string[]): Promise<number> {
  const a = parseOpts(argv);
  if (!a) return 1;
  const projectArg = a._[0];
  if (!projectArg) { eprint('pakai: audio_align.ts <project> --audio audio/narasi.mp3 --script naskah.txt'); return 1; }
  if (!a.audio || !a.script) { eprint('butuh --audio <file> dan --script <file.txt>'); return 1; }
  const project = path.resolve(projectArg);
  const audio = path.isAbsolute(a.audio) ? a.audio : path.join(project, a.audio);
  let tokens: string[];
  try { tokens = tokenize(fs.readFileSync(a.script, 'utf8')); }
  catch (e) { eprint(`naskah tidak terbaca: ${a.script}`); return 1; }

  let method: string | null = null;
  let meta: any = {};
  let times: Array<[number, number] | null> | null = null;
  let isAsr = false;
  if (!a['no-asr']) {
    const asr = tryWhisper(audio);
    if (asr) {
      times = mapAsrToScript(tokens, asr);
      method = 'whisper';
      meta = { confidence: 'tinggi (ASR lokal)' };
      isAsr = true;
    }
  }
  if (!times) {
    try {
      const r = energyAlign(tokens, loadPcm(audio));
      times = r.times;
      meta = r.meta;
    } catch (e) { eprint(String((e as Error)?.message ?? e)); return 1; }
    method = 'energy-pauses';
    meta.confidence = 'perkiraan — umumnya meleset ±0.25s (median), kadang hingga ~1–1.5s; batas kalimat di-snap ke jeda';
  }

  const words: Word[] = tokens.map((t, i) => {
    const tt = times![i] ?? [0, 0.4];
    const s = tt[0];
    const e = Math.max(tt[1], s + 0.08);
    return { i, text: t, start: round3(s), end: round3(e), estimated: !isAsr };
  });
  saveJson(path.join(project, 'words.json'), words);
  saveJson(path.join(project, 'align_meta.json'), { method, ...meta });
  saveJson(path.join(project, 'sentences.json'), sentences(words));
  console.log(`OK ${words.length} kata via ${method}. Keyakinan: ${meta.confidence}`);
  return 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String((err as any)?.stack ?? err)); process.exit(1); },
  );
}
