#!/usr/bin/env node
/**
 * Sistem timeline & sinkronisasi audio.
 *
 * Subcommand:
 *   words     <project> --transcript file.json      → words.json (waktu per kata) dari transkrip JSON
 *   captions  <project> [--max-words 2]             → captions.json (chunk 1–2 kata)
 *   show      <project> [--from 0 --to 999]          → tabel indeks kata + waktu (untuk memilih titik potong adegan)
 *   build     <project>                              → timeline.json dari storyboard.json (dikuantisasi ke frame)
 *
 * Format transkrip yang didukung:
 *   - ElevenLabs: {"segments":[{"words":[{"text","start_time","end_time"}...]}]} (spasi & tag [..] diabaikan)
 *   - Whisper/umum: {"words":[{"word"|"text","start","end"}]} atau {"segments":[{"words":[...]}]} atau list kata.
 */
import fs from 'node:fs';
import path from 'node:path';
import { frameSize, isMain, loadJson, mediaDuration, saveJson, eprint } from './common.ts';

export interface Word { i: number; text: string; start: number; end: number }
export interface Sentence { text: string; start: number; end: number; w0: number; w1: number }

const PUNCT_END = /[.!?…]+["')\]]*$/;
const PUNCT_SOFT = /[,;:—–-]+["')\]]*$/;

/** Pembulatan ala Python (round-half-to-even) — dipakai untuk kuantisasi frame. */
function pyRound(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** Pembulatan ala Python `round(x, 3)`. */
function round3(x: number): number {
  return pyRound(x * 1000) / 1000;
}

/** backend3d lama "three" diperlakukan sebagai alias "babylon". */
function normBackend(v: unknown): unknown {
  return v === 'three' ? 'babylon' : v;
}

function wtxt(w: any): string {
  return String(w?.text ?? w?.word ?? '').trim();
}

function wstart(w: any): number {
  return Number(w?.start_time ?? w?.start ?? 0);
}

function wend(w: any): number {
  return Number(w?.end_time ?? w?.end ?? wstart(w));
}

export function parseTranscript(file: string): Word[] {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  let raw: any[] = [];
  if (Array.isArray(data)) raw = data;
  else if (data && Array.isArray(data.segments)) for (const s of data.segments) raw.push(...(s?.words ?? []));
  else if (data && Array.isArray(data.words)) raw = data.words;
  const words: Word[] = [];
  for (const w of raw) {
    const t = wtxt(w);
    if (!t || (t.startsWith('[') && t.endsWith(']')) || ['spacing', 'audio_event'].includes(w?.type)) continue;
    words.push({ i: words.length, text: t, start: round3(wstart(w)), end: round3(wend(w)) });
  }
  if (!words.length) throw new Error('Transkrip tidak berisi kata dengan timing.');
  return words;
}

export function makeCaptions(words: Word[], maxWords = 2, maxChars = 16, gapHold = 0.6): any[] {
  const chunks: any[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (cur.length) {
      chunks.push({
        text: cur.map((w) => w.text).join(' '),
        start: cur[0].start,
        lastEnd: cur[cur.length - 1].end,
        words: cur.map((w) => w.i),
      });
      cur = [];
    }
  };
  for (const w of words) {
    const clean = w.text;
    if (cur.length) {
      const joined = cur.map((x) => x.text).join(' ') + ' ' + clean;
      if (cur.length >= maxWords || joined.length > maxChars || w.start - cur[cur.length - 1].end > 0.35) flush();
    }
    cur.push(w);
    if (PUNCT_END.test(clean) || PUNCT_SOFT.test(clean) || clean.length >= 9) flush();
  }
  flush();
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    const nxt = i + 1 < chunks.length ? chunks[i + 1].start : c.lastEnd + 0.4;
    c.end = round3(nxt - c.lastEnd <= gapHold ? nxt : c.lastEnd + 0.25);
    c.start = round3(c.start);
    delete c.lastEnd;
  }
  return chunks;
}

export function sentences(words: Word[]): Sentence[] {
  const out: Sentence[] = [];
  let cur: Word[] = [];
  const push = () => {
    if (!cur.length) return;
    out.push({
      text: cur.map((x) => x.text).join(' '),
      start: cur[0].start,
      end: cur[cur.length - 1].end,
      w0: cur[0].i,
      w1: cur[cur.length - 1].i,
    });
    cur = [];
  };
  for (const w of words) {
    cur.push(w);
    if (PUNCT_END.test(w.text)) push();
  }
  push();
  return out;
}

export function findPhrase(words: Word[], phrase: string, after = -1): number {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}_']/gu, '');
  const toks = phrase.split(/\s+/).map(norm).filter(Boolean);
  for (let i = 0; i <= words.length - toks.length; i++) {
    if (words[i].start < after) continue;
    if (toks.every((tk, j) => norm(words[i + j].text) === tk)) return i;
  }
  throw new Error(`Frasa tidak ditemukan di transkrip: '${phrase}'`);
}

export function buildTimeline(project: string): any {
  const sb = loadJson<any>(path.join(project, 'storyboard.json'));
  if (!sb) throw new Error('storyboard.json tidak ditemukan.');
  const words = loadJson<Word[]>(path.join(project, 'words.json'), []) ?? [];
  const fps = Number(sb.fps ?? 30);
  const aspect = sb.aspect ?? '9:16';
  const res = sb.resolution ?? '1080p';
  const [w, h] = frameSize(aspect, res);
  const audio = sb.audio;
  let duration: number;
  if (audio && fs.existsSync(path.join(project, audio))) {
    duration = mediaDuration(path.join(project, audio));
  } else {
    duration = Number(sb.duration || (words.length ? words[words.length - 1].end + 0.6 : 10));
  }
  const totalFrames = pyRound(duration * fps);
  const q = (t: number) => pyRound(t * fps) / fps;
  const scenes: any[] = [];
  let last = -1.0;
  const rawScenes: any[] = sb.scenes ?? [];
  for (let k = 0; k < rawScenes.length; k++) {
    const s = rawScenes[k];
    let st: number;
    if (k === 0) st = 0.0;
    else if ('start' in s) st = Number(s.start);
    else if ('startWord' in s) st = words[Number(s.startWord)].start - Number(s.lead ?? 0.12);
    else if ('startAt' in s) st = words[findPhrase(words, s.startAt, last)].start - Number(s.lead ?? 0.12);
    else throw new Error(`Adegan ${s.id} butuh start / startWord / startAt`);
    st = k ? Math.max(q(st), last + 1 / fps) : Math.max(q(st), 0.0);
    last = st;
    scenes.push({
      id: s.id,
      file: s.file ?? `scenes/${s.id}.ts`,
      start: st,
      mode: s.mode ?? sb.mode ?? '3d',
      transition: s.transition ?? (k === 0 ? { type: 'cut' } : sb.defaultTransition ?? { type: 'whip', dur: 0.35, dir: 'left' }),
      notes: s.notes ?? '',
      ...(s.backend !== undefined ? { backend: normBackend(s.backend) } : {}),
    });
  }
  for (let k = 0; k < scenes.length; k++) {
    const s = scenes[k];
    s.end = k + 1 < scenes.length ? scenes[k + 1].start : totalFrames / fps;
    s.startFrame = pyRound(s.start * fps);
    s.endFrame = pyRound(s.end * fps);
    if (s.endFrame <= s.startFrame) throw new Error(`Adegan ${s.id} berdurasi nol — cek titik potong.`);
  }
  const tl = {
    title: sb.title ?? path.basename(project),
    fps,
    aspect,
    resolution: res,
    width: w,
    height: h,
    duration: totalFrames / fps,
    totalFrames,
    audio,
    words: words.length ? 'words.json' : null,
    captions: fs.existsSync(path.join(project, 'captions.json')) ? 'captions.json' : null,
    captionStyle: sb.captionStyle ?? {},
    grade: sb.grade ?? null,
    backend3d: normBackend(sb.backend3d ?? 'auto'),
    timingSource: sb.timingSource ?? 'transcript',
    scenes,
  };
  saveJson(path.join(project, 'timeline.json'), tl);
  return tl;
}

// ---------------------------------------------------------------- parser argumen kecil (argparse → manual)
interface Opts { _: string[]; [k: string]: any }

function parseOpts(argv: string[], specs: Record<string, 'string' | 'int' | 'float' | 'flag'>): Opts | null {
  const out: Opts = { _: [] };
  for (const [k, t] of Object.entries(specs)) out[k] = t === 'flag' ? false : undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const name = a.slice(2);
      const type = specs[name];
      if (type === undefined) { eprint(`opsi tidak dikenal: ${a}`); return null; }
      if (type === 'flag') { out[name] = true; continue; }
      const v = argv[++i];
      if (v === undefined) { eprint(`opsi butuh nilai: ${a}`); return null; }
      out[name] = type === 'int' ? parseInt(v, 10) : type === 'float' ? parseFloat(v) : v;
    } else out._.push(a);
  }
  return out;
}

const pad6 = (s: string) => s.padStart(6, ' ');

export async function main(argv: string[]): Promise<number> {
  const cmd = argv[0];
  const rest = argv.slice(1);
  if (!cmd || !['words', 'captions', 'show', 'build'].includes(cmd)) {
    eprint('pakai: timeline.ts words|captions|show|build <project> … (lihat `node scripts/sa.ts --help`)');
    return 1;
  }
  const specs: Record<string, 'string' | 'int' | 'float' | 'flag'> =
    cmd === 'words' ? { transcript: 'string' } :
    cmd === 'captions' ? { 'max-words': 'int', 'max-chars': 'int' } :
    cmd === 'show' ? { from: 'float', to: 'float' } : {};
  const a = parseOpts(rest, specs);
  if (!a) return 1;
  const projectArg = a._[0];
  if (!projectArg) { eprint(`pakai: timeline.ts ${cmd} <project>`); return 1; }
  const project = path.resolve(projectArg);

  if (cmd === 'words') {
    if (!a.transcript) { eprint('words: butuh --transcript <file.json>'); return 1; }
    let words: Word[];
    try { words = parseTranscript(path.resolve(a.transcript)); }
    catch (e) { eprint(String((e as Error)?.message ?? e)); return 1; }
    saveJson(path.join(project, 'words.json'), words);
    saveJson(path.join(project, 'sentences.json'), sentences(words));
    console.log(`OK ${words.length} kata, ${words[words.length - 1].end.toFixed(2)}s → words.json, sentences.json`);
    return 0;
  }

  if (cmd === 'captions') {
    const words = loadJson<Word[]>(path.join(project, 'words.json'));
    if (!words) { eprint('words.json belum ada — jalankan `words`/`align` dulu.'); return 1; }
    const caps = makeCaptions(words, a['max-words'] ?? 2, a['max-chars'] ?? 16);
    saveJson(path.join(project, 'captions.json'), caps);
    console.log(`OK ${caps.length} chunk caption → captions.json`);
    return 0;
  }

  if (cmd === 'show') {
    const words = loadJson<Word[]>(path.join(project, 'words.json'));
    if (!words) { eprint('words.json belum ada — jalankan `words`/`align` dulu.'); return 1; }
    const f = a.from ?? 0;
    const to = a.to ?? 1e9;
    const stored = loadJson<Sentence[]>(path.join(project, 'sentences.json'));
    for (const s of (stored && stored.length ? stored : sentences(words))) {
      if (s.end < f || s.start > to) continue;
      console.log(`\n[${pad6(s.start.toFixed(2))}–${pad6(s.end.toFixed(2))}] ${s.text}`);
      console.log('   ' + words.slice(s.w0, s.w1 + 1).map((w) => `${w.i}:${w.text}@${w.start.toFixed(2)}`).join('  '));
    }
    return 0;
  }

  // build
  let tl: any;
  try { tl = buildTimeline(project); }
  catch (e) { eprint(String((e as Error)?.message ?? e)); return 1; }
  console.log(`OK timeline: ${tl.scenes.length} adegan, ${tl.duration.toFixed(2)}s, ${tl.width}x${tl.height} @${tl.fps}fps`);
  for (const s of tl.scenes) {
    console.log(`  ${pad6(String(s.id))}  ${pad6(s.start.toFixed(2))} → ${pad6(s.end.toFixed(2))}  (${(s.end - s.start).toFixed(2)}s)  ${s.transition?.type}`);
  }
  return 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String((err as any)?.stack ?? err)); process.exit(1); },
  );
}
