#!/usr/bin/env node
/**
 * Proofreading gate for the script, TTS text and subtitles.
 *
 *   node pipeline/sa.ts scriptqc <project> [--script script.txt] [--strict] [--fix] [--json]
 *
 * Runs BEFORE TTS rendering and subtitle rendering:
 *   - glossary check (canonical spelling, aliases, forbidden forms, known hazards)
 *   - proper names that are not in the glossary
 *   - TTS hazards (digits, acronyms, foreign characters, unpronounceable tokens)
 *   - repeated words, missing sentence punctuation
 *   - transcript drift: ASR words that disagree with the final script
 *   - caption timing: monotonic, inside the final audio duration, text matches
 *     its word range (a re-aligned audio can never leave stale captions)
 *
 * `--fix` only applies safe one-to-one glossary normalizations and re-syncs
 * caption timing; a hazard or a forbidden phrase is always left for a human.
 */

import fs from 'node:fs';
import path from 'node:path';
import { eprint, isMain, loadJson, mediaDuration, saveJson } from './shared.ts';
import { loadGlossary, matchPhrases, norm, similarity, tokens, type Glossary } from './glossary.ts';
import { lcsBlocks } from './align.ts';
import type { Word } from './cue.ts';
import { printIssues, summarize, type Audit, type Issue } from './audit.ts';
import { auditCaptions, syncCaptions, type Caption, type TimedWord } from './captions.ts';

const sentenceStart = (prev: string | null): boolean => !prev || /[.!?][\u2026]?["')\]]*$/.test(prev);
const stripEdge = (s: string): string => String(s).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
const vowel = /[aeiouy\u00e0-\u00ff]/i;

/** Tokens that read badly through TTS unless the glossary gives a `say` form. */
function ttsIssues(word: TimedWord, index: number): Issue[] {
  const raw = stripEdge(word.text);
  const out: Issue[] = [];
  if (!raw) return out;

  if (/\d/.test(raw)) {
    out.push({
      severity: 'info', code: 'tts.number', text: raw, word: index,
      message: 'angka: tulis bentuk ucapan di glossary (`say`) agar TTS tidak salah baca',
    });
  }
  if (/^[A-Z]{2,6}$/.test(raw)) {
    out.push({
      severity: 'info', code: 'tts.acronym', text: raw, word: index,
      message: 'akronim: beri `say` di glossary bila TTS mengejanya salah',
    });
  }
  if (/[^\p{L}\p{N}'-]/u.test(raw)) {
    out.push({
      severity: 'warn', code: 'tts.foreign', text: raw, word: index,
      message: 'karakter non-latin: TTS bisa salah ucap - tambahkan ke glossary',
    });
  }
  if (raw.length > 3 && !vowel.test(raw)) {
    out.push({
      severity: 'warn', code: 'tts.unpronounceable', text: raw, word: index,
      message: 'tanpa huruf vokal: kemungkinan typo atau istilah asing',
    });
  }
  if (/(.)\1{2,}/.test(raw)) {
    out.push({
      severity: 'warn', code: 'tts.unpronounceable', text: raw, word: index,
      message: 'huruf berulang 3x: kemungkinan typo',
    });
  }
  return out;
}

/** Glossary + language audit over timed words (or plain script tokens). */
export function auditText(words: TimedWord[], glossary: Glossary): Issue[] {
  const issues: Issue[] = [];
  const tok: string[] = [];
  for (const w of words) tok.push(...tokens(w.text));

  for (const hit of matchPhrases(tok, glossary)) {
    const text = hit.text;
    if (hit.kind === 'alias') {
      issues.push({
        severity: 'warn', code: 'glossary.alias', text, at: hit.at,
        suggestion: hit.canonical,
        message: `ejaan tidak konsisten - pakai "${hit.canonical}"`,
      });
    } else if (hit.kind === 'forbidden') {
      issues.push({
        severity: 'error', code: 'glossary.forbidden', text, at: hit.at,
        suggestion: hit.canonical,
        message: hit.canonical ? `bentuk terlarang - pakai "${hit.canonical}"` : 'bentuk terlarang',
      });
    } else if (hit.kind === 'hazard') {
      issues.push({
        severity: 'error', code: 'glossary.hazard', text, at: hit.at,
        message: hit.reason ?? 'istilah bermasalah - periksa naskah',
      });
    }
  }

  const ignore = new Set((glossary.ignore ?? []).map(norm));
  let prev: string | null = null;
  let repeat = 0;
  words.forEach((word, index) => {
    const raw = stripEdge(word.text);
    if (!raw) return;

    if (/^\p{Lu}/u.test(raw) && !sentenceStart(prev) && !ignore.has(norm(raw))) {
      const known = matchPhrases(tokens(raw), glossary).some((h) => h.kind === 'canonical' || h.kind === 'alias');
      if (!known) {
        issues.push({
          severity: 'warn', code: 'name.unknown', text: raw, word: index,
          message: 'nama/istilah kapital tidak ada di glossary - tambahkan canonical + `say`',
        });
      }
    }

    issues.push(...ttsIssues(word, index));

    const n = norm(raw);
    repeat = n && n === norm(stripEdge(prev ?? '')) ? repeat + 1 : 0;
    if (repeat >= 2) {
      issues.push({
        severity: 'error', code: 'text.repeat', text: raw, word: index,
        message: `kata "${raw}" diulang ${repeat + 1}x berturut-turut`,
      });
    }
    prev = word.text;
  });

  const last = words[words.length - 1];
  if (last && !/[.!?][\u2026]?["')\]]*$/.test(last.text.trim())) {
    issues.push({
      severity: 'warn', code: 'text.punctuation', text: last.text,
      message: 'kalimat terakhir tanpa tanda akhir (. ! ?) - intonasi TTS jadi datar',
    });
  }
  return issues;
}

/**
 * Compare the final script (authoritative) with ASR words (may contain
 * misheard words). Equal-length gaps are compared pairwise; a very different
 * token is an error, a close one a warning.
 */
export function compareScript(script: string, words: TimedWord[]): Issue[] {
  const a = tokens(script);
  const b: string[] = [];
  for (const w of words) b.push(...tokens(w.text));

  const issues: Issue[] = [];
  const blocks = lcsBlocks(a, b);
  let ai = 0, bi = 0;

  const gaps: Array<{ a0: number; a1: number; b0: number; b1: number }> = [];
  for (const block of blocks) {
    if (block.a > ai || block.b > bi) gaps.push({ a0: ai, a1: block.a, b0: bi, b1: block.b });
    ai = block.a + block.size;
    bi = block.b + block.size;
  }
  if (ai < a.length || bi < b.length) gaps.push({ a0: ai, a1: a.length, b0: bi, b1: b.length });

  for (const gap of gaps) {
    const ga = a.slice(gap.a0, gap.a1);
    const gb = b.slice(gap.b0, gap.b1);

    if (ga.length && ga.length === gb.length) {
      for (let k = 0; k < ga.length; k++) {
        if (ga[k] === gb[k]) continue;
        const sim = similarity(ga[k], gb[k]);
        issues.push({
          severity: sim < 0.5 ? 'error' : 'warn',
          code: 'script.drift', text: gb[k], at: gap.b0 + k, suggestion: ga[k],
          message: `kata ASR berbeda dari naskah (${sim.toFixed(2)}) - naskah: "${ga[k]}"`,
        });
      }
    } else if (gb.length) {
      issues.push({
        severity: 'warn', code: 'script.extra', text: gb.join(' '), at: gap.b0,
        suggestion: ga.join(' ') || undefined,
        message: `ASR punya ${gb.length} kata yang tidak ada di naskah${ga.length ? ` (naskah: "${ga.join(' ')}")` : ''}`,
      });
    } else if (ga.length) {
      issues.push({
        severity: 'warn', code: 'script.missing', text: ga.join(' '), at: gap.a0,
        message: `naskah punya ${ga.length} kata yang tidak terdengar ASR`,
      });
    }
  }
  return issues;
}


// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

interface Opts { _: string[]; [k: string]: any }

function parseOpts(argv: string[]): Opts | null {
  const specs: Record<string, 'string' | 'flag'> = {
    script: 'string', transcript: 'string', strict: 'flag', fix: 'flag', json: 'flag',
  };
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

/** Apply only 1:1 alias->canonical replacements (token count never changes). */
function canonicalize(words: Word[], glossary: Glossary): number {
  const map = new Map<string, string>();
  for (const term of glossary.terms ?? []) {
    for (const alias of term.aliases ?? []) {
      if (tokens(alias).length === 1 && tokens(term.canonical).length === 1) map.set(norm(alias), term.canonical);
    }
  }
  let changed = 0;
  for (const word of words) {
    const m = word.text.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u);
    if (!m) continue;
    const fixed = map.get(norm(m[2]));
    if (!fixed) continue;
    const next = m[1] + fixed + m[3];
    if (next !== word.text) { word.text = next; changed++; }
  }
  return changed;
}

export async function main(argv: string[]): Promise<number> {
  const a = parseOpts(argv);
  if (!a) return 1;
  const projectArg = a._[0];
  if (!projectArg) { eprint('usage: scriptqc.ts <project> [--script script.txt] [--strict] [--fix] [--json]'); return 1; }

  const project = path.resolve(projectArg);
  const glossary = loadGlossary(project);
  const issues: Issue[] = [];

  let words = loadJson<Word[]>(path.join(project, 'words.json'));
  if (!words && a.transcript) {
    const { parseTranscript } = await import('./cue.ts');
    try { words = parseTranscript(path.resolve(a.transcript)); }
    catch (e) { eprint(String((e as Error)?.message ?? e)); return 1; }
  }
  let captions = loadJson<Caption[]>(path.join(project, 'captions.json'));
  const scriptFile = a.script
    ? path.resolve(a.script)
    : fs.existsSync(path.join(project, 'script.txt')) ? path.join(project, 'script.txt') : null;
  const script = scriptFile && fs.existsSync(scriptFile) ? fs.readFileSync(scriptFile, 'utf8') : null;

  if (!words && !captions && !script) {
    eprint('scriptqc: tidak ada words.json, captions.json, atau script.txt di proyek.');
    return 1;
  }

  // Audio duration is authoritative when the narration exists.
  const storyboard = loadJson<any>(path.join(project, 'storyboard.json'));
  const audioRel = storyboard?.audio;
  let duration = 0;
  if (audioRel && fs.existsSync(path.join(project, audioRel))) {
    try { duration = mediaDuration(path.join(project, audioRel)); } catch { duration = 0; }
  }

  // Character names declared in the storyboard are valid proper nouns.
  const speakers: Record<string, { name?: string; captionColor?: string }> =
    storyboard?.continuity?.characters ?? {};
  for (const def of Object.values(speakers)) {
    const name = String(def?.name ?? '').trim();
    if (!name) continue;
    if (!(glossary.terms ?? []).some((term) => norm(term.canonical) === norm(name))) {
      (glossary.terms ??= []).push({ canonical: name, kind: 'name' });
    }
  }

  // Fix first, then audit the fixed data (so the report matches what was written).
  let fixed = 0;
  if (a.fix) {
    if (words?.length) {
      fixed = canonicalize(words, glossary);
      if (fixed) {
        saveJson(path.join(project, 'words.json'), words);
        const { sentences } = await import('./cue.ts');
        saveJson(path.join(project, 'sentences.json'), sentences(words));
      }
    }
    if (captions?.length && words?.length) {
      captions = syncCaptions(captions, words, duration);
      saveJson(path.join(project, 'captions.json'), captions);
    }
    if (fixed) console.log(`OK ${fixed} kata dinormalkan ke ejaan canonical.`);
  }

  if (words?.length) issues.push(...auditText(words, glossary));
  if (script) issues.push(...auditText(script.trim().split(/\s+/).filter(Boolean).map((text) => ({ text })), glossary));
  if (script && words?.length) issues.push(...compareScript(script, words));

  if (words?.length && duration > 0) {
    const lastEnd = words[words.length - 1].end ?? 0;
    if (Math.abs(lastEnd - duration) > Math.max(1.0, duration * 0.03)) {
      issues.push({
        severity: 'warn', code: 'words.durationDrift', text: `${lastEnd.toFixed(2)}s vs ${duration.toFixed(2)}s`, at: lastEnd,
        message: 'timing kata tidak cocok dengan audio final - re-align (sa.ts words/align) sebelum render subtitle',
      });
    }
  }

  if (captions?.length && words?.length) {
    issues.push(...auditCaptions(captions, words, duration, glossary, speakers));
  }

  const audit: Audit = { ok: !issues.some((i) => i.severity === 'error'), issues, stats: summarize(issues) };
  saveJson(path.join(project, 'script_audit.json'), audit);

  if (a.json) console.log(JSON.stringify(audit, null, 2));
  else {
    console.log(`scriptqc: ${audit.stats.error} error, ${audit.stats.warn} warning, ${audit.stats.info} info -> script_audit.json`);
    printIssues(issues);
  }

  if (!audit.ok) return 1;
  if (a.strict && audit.stats.warn > 0) return 1;
  return 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String((err as any)?.stack ?? err)); process.exit(1); },
  );
}
