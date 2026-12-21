#!/usr/bin/env node
/**
 * Timeline & audio synchronization system.
 *
 * Subcommands:
 *   words     <project> --transcript file.json      → words.json (per-word timing)
 *   captions  <project> [--max-words 2]             → captions.json (1-2 word chunks)
 *   show      <project> [--from 0 --to 999]          → word index + time table (for picking cut points)
 *   build     <project>                              → timeline.json from storyboard.json (frame-quantized)
 *
 * Supported transcript formats:
 *   - ElevenLabs: {"segments":[{"words":[{"text","start_time","end_time"}...]}]} (spaces & [tags] ignored)
 *   - Whisper/generic: {"words":[{"word"|"text","start","end"}]} or {"segments":[{"words":[...]}]} or a word list.
 */

import fs from 'node:fs';
import path from 'node:path';
import { frameSize, isMain, loadJson, mediaDuration, saveJson, eprint } from './shared.ts';
import { loadGlossary } from './glossary.ts';
import { auditCaptions, syncCaptions } from './captions.ts';
import { printIssues } from './audit.ts';

export interface Word { i: number; text: string; start: number; end: number; speaker?: string }
export interface Sentence { text: string; start: number; end: number; w0: number; w1: number }

const SENTENCE_END = /[.!?…]+["')\]]*$/;
const SOFT_BREAK = /[,;:—–-]+["')\]]*$/;

/**
 * Python-style rounding (half to even) - used for frame quantization so the
 * timeline matches what the original pipeline produced.
 */
function pyRound(x: number): number {
  const floor = Math.floor(x);
  const frac = x - floor;
  if (frac > 0.5) return floor + 1;
  if (frac < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** Python-style round(x, 3). */
function round3(x: number): number {
  return pyRound(x * 1000) / 1000;
}

/** Legacy backend3d "three" is an alias of "babylon". */
function normBackend(value: unknown): unknown {
  return value === 'three' ? 'babylon' : value;
}

const wordText = (w: any): string => String(w?.text ?? w?.word ?? '').trim();
const wordStart = (w: any): number => Number(w?.start_time ?? w?.start ?? 0);
const wordEnd = (w: any): number => Number(w?.end_time ?? w?.end ?? wordStart(w));

/** Parse any supported transcript JSON into a normalized word list. */
export function parseTranscript(file: string): Word[] {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));

  let raw: any[] = [];
  if (Array.isArray(data)) raw = data;
  else if (data && Array.isArray(data.segments)) {
    for (const segment of data.segments) raw.push(...(segment?.words ?? []));
  } else if (data && Array.isArray(data.words)) raw = data.words;

  const words: Word[] = [];
  for (const w of raw) {
    const text = wordText(w);
    // Skip empty entries, [sound tags] and non-speech event tokens.
    if (!text || (text.startsWith('[') && text.endsWith(']'))) continue;
    if (['spacing', 'audio_event'].includes(w?.type)) continue;
    const speaker = w?.speaker ?? w?.speaker_id ?? w?.spk;
    words.push({
      i: words.length, text, start: round3(wordStart(w)), end: round3(wordEnd(w)),
      ...(speaker ? { speaker: String(speaker) } : {}),
    });
  }
  if (!words.length) throw new Error('Transcript contains no words with timing.');
  return words;
}

/**
 * Group words into caption chunks (1-2 words): split on max words, max
 * characters, long pauses, punctuation or long words.
 */
export function makeCaptions(words: Word[], maxWords = 2, maxChars = 16, gapHold = 0.6): any[] {
  const chunks: any[] = [];
  let current: Word[] = [];

  const flush = () => {
    if (!current.length) return;
    const speaker = current[0].speaker;
    chunks.push({
      text: current.map((w) => w.text).join(' '),
      start: current[0].start,
      lastEnd: current[current.length - 1].end,
      words: current.map((w) => w.i),
      ...(speaker ? { speaker } : {}),
    });
    current = [];
  };

  for (const w of words) {
    if (current.length) {
      const joined = current.map((x) => x.text).join(' ') + ' ' + w.text;
      const longPause = w.start - current[current.length - 1].end > 0.35;
      const speakerChange = w.speaker !== current[0].speaker;
      if (current.length >= maxWords || joined.length > maxChars || longPause || speakerChange) flush();
    }
    current.push(w);
    if (SENTENCE_END.test(w.text) || SOFT_BREAK.test(w.text) || w.text.length >= 9) flush();
  }
  flush();

  // End of a caption = start of the next one (when close) or a short tail.
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    const next = i + 1 < chunks.length ? chunks[i + 1].start : c.lastEnd + 0.4;
    c.end = round3(next - c.lastEnd <= gapHold ? next : c.lastEnd + 0.25);
    c.start = round3(c.start);
    delete c.lastEnd;
  }
  return chunks;
}

/** Split words into sentences at terminal punctuation. */
export function sentences(words: Word[]): Sentence[] {
  const out: Sentence[] = [];
  let current: Word[] = [];

  const push = () => {
    if (!current.length) return;
    out.push({
      text: current.map((x) => x.text).join(' '),
      start: current[0].start,
      end: current[current.length - 1].end,
      w0: current[0].i,
      w1: current[current.length - 1].i,
    });
    current = [];
  };

  for (const w of words) {
    current.push(w);
    if (SENTENCE_END.test(w.text)) push();
  }
  push();
  return out;
}

/** Index of the first word of a phrase, optionally after a given time. */
export function findPhrase(words: Word[], phrase: string, after = -1): number {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}_']/gu, '');
  const tokens = phrase.split(/\s+/).map(norm).filter(Boolean);

  for (let i = 0; i <= words.length - tokens.length; i++) {
    if (words[i].start < after) continue;
    if (tokens.every((tk, j) => norm(words[i + j].text) === tk)) return i;
  }
  throw new Error(`Phrase not found in transcript: '${phrase}'`);
}

/** storyboard.json + words.json + audio → timeline.json */
export function buildTimeline(project: string): any {
  const sb = loadJson<any>(path.join(project, 'storyboard.json'));
  if (!sb) throw new Error('storyboard.json not found.');

  const words = loadJson<Word[]>(path.join(project, 'words.json'), []) ?? [];
  const fps = Number(sb.fps ?? 30);
  const aspect = sb.aspect ?? '9:16';
  const res = sb.resolution ?? '1080p';
  const [width, height] = frameSize(aspect, res);

  // Duration: the real audio length when available, else the storyboard value.
  const audio = sb.audio;
  let duration: number;
  if (audio && fs.existsSync(path.join(project, audio))) {
    duration = mediaDuration(path.join(project, audio));
  } else {
    duration = Number(sb.duration || (words.length ? words[words.length - 1].end + 0.6 : 10));
  }

  const totalFrames = pyRound(duration * fps);
  const quantize = (t: number) => pyRound(t * fps) / fps;

  const scenes: any[] = [];
  let last = -1.0;
  const rawScenes: any[] = sb.scenes ?? [];

  for (let k = 0; k < rawScenes.length; k++) {
    const s = rawScenes[k];
    let start: number;
    if (k === 0) start = 0.0;
    else if ('start' in s) start = Number(s.start);
    else if ('startWord' in s) start = words[Number(s.startWord)].start - Number(s.lead ?? 0.12);
    else if ('startAt' in s) start = words[findPhrase(words, s.startAt, last)].start - Number(s.lead ?? 0.12);
    else throw new Error(`Scene ${s.id} needs start / startWord / startAt`);

    start = k ? Math.max(quantize(start), last + 1 / fps) : Math.max(quantize(start), 0.0);
    last = start;

    scenes.push({
      id: s.id,
      file: s.file ?? `scenes/${s.id}.ts`,
      start,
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
    if (s.endFrame <= s.startFrame) throw new Error(`Scene ${s.id} has zero duration - check the cut points.`);
  }

  const timeline = {
    title: sb.title ?? path.basename(project),
    fps,
    aspect,
    resolution: res,
    width,
    height,
    duration: totalFrames / fps,
    totalFrames,
    audio,
    words: words.length ? 'words.json' : null,
    captions: fs.existsSync(path.join(project, 'captions.json')) ? 'captions.json' : null,
    captionStyle: sb.captionStyle ?? {},
    grade: sb.grade ?? null,
    styleGuide: sb.styleGuide ?? null,
    continuity: sb.continuity ?? null,
    backend3d: normBackend(sb.backend3d ?? 'auto'),
    timingSource: sb.timingSource ?? 'transcript',
    scenes,
  };

  saveJson(path.join(project, 'timeline.json'), timeline);
  return timeline;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

interface Opts { _: string[]; [k: string]: any }

/** Minimal argparse replacement: long options only, typed values. */
function parseOpts(argv: string[], specs: Record<string, 'string' | 'int' | 'float' | 'flag'>): Opts | null {
  const out: Opts = { _: [] };
  for (const [name, type] of Object.entries(specs)) out[name] = type === 'flag' ? false : undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }

    const name = arg.slice(2);
    const type = specs[name];
    if (type === undefined) { eprint(`unknown option: ${arg}`); return null; }
    if (type === 'flag') { out[name] = true; continue; }

    const value = argv[++i];
    if (value === undefined) { eprint(`option needs a value: ${arg}`); return null; }
    out[name] = type === 'int' ? parseInt(value, 10) : type === 'float' ? parseFloat(value) : value;
  }
  return out;
}

const pad6 = (s: string) => s.padStart(6, ' ');

export async function main(argv: string[]): Promise<number> {
  const cmd = argv[0];
  const rest = argv.slice(1);

  if (!cmd || !['words', 'captions', 'show', 'build'].includes(cmd)) {
    eprint('usage: cue.ts words|captions|show|build <project> … (see `node pipeline/sa.ts --help`)');
    return 1;
  }

  const specs: Record<string, 'string' | 'int' | 'float' | 'flag'> =
    cmd === 'words' ? { transcript: 'string' }
      : cmd === 'captions' ? { 'max-words': 'int', 'max-chars': 'int', 'no-check': 'flag' }
        : cmd === 'show' ? { from: 'float', to: 'float' }
          : {};

  const args = parseOpts(rest, specs);
  if (!args) return 1;

  const projectArg = args._[0];
  if (!projectArg) { eprint(`usage: cue.ts ${cmd} <project>`); return 1; }
  const project = path.resolve(projectArg);

  if (cmd === 'words') {
    if (!args.transcript) { eprint('words: --transcript <file.json> required'); return 1; }
    let words: Word[];
    try { words = parseTranscript(path.resolve(args.transcript)); }
    catch (e) { eprint(String((e as Error)?.message ?? e)); return 1; }
    saveJson(path.join(project, 'words.json'), words);
    saveJson(path.join(project, 'sentences.json'), sentences(words));
    console.log(`OK ${words.length} words, ${words[words.length - 1].end.toFixed(2)}s → words.json, sentences.json`);
    return 0;
  }

  if (cmd === 'captions') {
    const words = loadJson<Word[]>(path.join(project, 'words.json'));
    if (!words) { eprint('words.json missing - run `words`/`align` first.'); return 1; }
    const caps = makeCaptions(words, args['max-words'] ?? 2, args['max-chars'] ?? 16);

    // The narration audio is authoritative: clamp to it, then validate the
    // text against its own word range so stale captions can never ship.
    const sb = loadJson<any>(path.join(project, 'storyboard.json'));
    const audioRel = sb?.audio;
    let duration = 0;
    if (audioRel && fs.existsSync(path.join(project, audioRel))) {
      try { duration = mediaDuration(path.join(project, audioRel)); } catch { duration = 0; }
    }
    const synced = duration > 0 ? syncCaptions(caps, words, duration) : caps;
    saveJson(path.join(project, 'captions.json'), synced);

    const issues = auditCaptions(synced, words, duration, loadGlossary(project), sb?.continuity?.characters ?? {});
    if (issues.length) printIssues(issues);
    // Glossary hits are a script problem (scriptqc gates them); captions only
    // hard-fails on timing/text problems that would desync the video.
    if (issues.some((i) => i.severity === 'error' && i.code.startsWith('caption.')) && !args['no-check']) {
      eprint('captions: ada error sinkronisasi - perbaiki script/glossary lalu ulangi (atau --no-check).');
      return 1;
    }
    console.log(`OK ${synced.length} caption chunks → captions.json${duration ? ` (audio ${duration.toFixed(2)}s)` : ''}`);
    return 0;
  }

  if (cmd === 'show') {
    const words = loadJson<Word[]>(path.join(project, 'words.json'));
    if (!words) { eprint('words.json missing - run `words`/`align` first.'); return 1; }
    const from = args.from ?? 0;
    const to = args.to ?? 1e9;
    const stored = loadJson<Sentence[]>(path.join(project, 'sentences.json'));
    for (const s of (stored && stored.length ? stored : sentences(words))) {
      if (s.end < from || s.start > to) continue;
      console.log(`\n[${pad6(s.start.toFixed(2))}–${pad6(s.end.toFixed(2))}] ${s.text}`);
      console.log('   ' + words.slice(s.w0, s.w1 + 1).map((w) => `${w.i}:${w.text}@${w.start.toFixed(2)}`).join('  '));
    }
    return 0;
  }

  // build
  let timeline: any;
  try { timeline = buildTimeline(project); }
  catch (e) { eprint(String((e as Error)?.message ?? e)); return 1; }

  console.log(`OK timeline: ${timeline.scenes.length} scenes, ${timeline.duration.toFixed(2)}s, ${timeline.width}x${timeline.height} @${timeline.fps}fps`);
  for (const s of timeline.scenes) {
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
