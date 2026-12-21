#!/usr/bin/env node
/**
 * Glossary for script / TTS / subtitle proofreading.
 *
 * One JSON format, two locations:
 *   art-direction/glossary.id.json   built-in fallback (ships with the skill)
 *   <project>/glossary.json         project override (merged on top)
 *
 * A term declares ONE canonical spelling plus every alias seen in the wild,
 * the forbidden forms and an optional TTS pronunciation hint (`say`).
 * Hazards are phrases that are known to be wrong but whose correction needs a
 * human decision (a machine must never guess the intended sentence).
 *
 * Matching is token based, longest phrase first, and deterministic.
 */

import path from 'node:path';
import { SKILL_ROOT, loadJson } from './shared.ts';

export interface GlossaryTerm {
  canonical: string;
  aliases?: string[];
  forbidden?: string[];
  say?: string;
  kind?: string;
  note?: string;
}

export interface GlossaryHazard {
  text: string;
  reason?: string;
  severity?: 'error' | 'warn';
}

export interface Glossary {
  language?: string;
  version?: number;
  maxCaptionWords?: number;
  maxCaptionChars?: number;
  terms?: GlossaryTerm[];
  hazards?: GlossaryHazard[];
  ignore?: string[];
}

export type HitKind = 'canonical' | 'alias' | 'forbidden' | 'hazard';

export interface PhraseHit {
  kind: HitKind;
  text: string;
  canonical?: string;
  reason?: string;
  at: number;
  len: number;
}

const DEFAULT_FILE = path.join(SKILL_ROOT, 'art-direction', 'glossary.id.json');

/** Lowercase, unify quotes and keep only letters/digits/apostrophes. */
export function norm(s: string): string {
  return String(s)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .trim();
}

/** Normalized token list of a text. */
export function tokens(text: string): string[] {
  const n = norm(text);
  return n ? n.split(' ') : [];
}

/** Merge a project glossary over the built-in fallback (project wins). */
export function mergeGlossary(base: Glossary, over: Glossary): Glossary {
  const key = (s: string) => norm(s);
  const terms = [...(base.terms ?? [])];
  for (const term of over.terms ?? []) {
    const i = terms.findIndex((x) => key(x.canonical) === key(term.canonical));
    if (i >= 0) terms[i] = { ...terms[i], ...term };
    else terms.push(term);
  }
  const hazards = [...(base.hazards ?? [])];
  for (const hazard of over.hazards ?? []) {
    if (!hazards.some((x) => key(x.text) === key(hazard.text))) hazards.push(hazard);
  }
  return {
    ...base,
    ...over,
    terms,
    hazards,
    ignore: [...new Set([...(base.ignore ?? []), ...(over.ignore ?? [])])],
  };
}

/** Built-in glossary, optionally merged with `<project>/glossary.json`. */
export function loadGlossary(project?: string | null): Glossary {
  const base = loadJson<Glossary>(DEFAULT_FILE) ?? { terms: [] };
  if (!project) return base;
  const over = loadJson<Glossary>(path.join(project, 'glossary.json'));
  return over ? mergeGlossary(base, over) : base;
}

/** True when a token is a declared name (canonical or alias). */
export function isKnownName(token: string, glossary: Glossary): boolean {
  const t = norm(token);
  for (const term of glossary.terms ?? []) {
    if (norm(term.canonical) === t) return true;
    if ((term.aliases ?? []).some((a) => norm(a) === t)) return true;
  }
  return false;
}

/** Compact prompt for ASR decoders (canonical spellings, never aliases). */
export function glossaryPrompt(glossary: Glossary, maxChars = 220): string {
  const names: string[] = [];
  for (const term of glossary.terms ?? []) {
    if (term.kind !== 'name') continue;
    names.push(term.canonical);
  }
  let out = '';
  for (const name of names) {
    if (out.length + name.length + 2 > maxChars) break;
    out += (out ? ', ' : '') + name;
  }
  return out;
}

interface Entry {
  kind: HitKind;
  phrase: string[];
  canonical?: string;
  reason?: string;
  priority: number;
}

const PRIORITY: Record<HitKind, number> = { hazard: 3, forbidden: 3, alias: 2, canonical: 1 };

function entries(glossary: Glossary): Entry[] {
  const out: Entry[] = [];
  const push = (kind: HitKind, text: string, canonical?: string, reason?: string) => {
    const phrase = tokens(text);
    if (phrase.length) out.push({ kind, phrase, canonical, reason, priority: PRIORITY[kind] });
  };
  for (const term of glossary.terms ?? []) {
    push('canonical', term.canonical, term.canonical);
    for (const alias of term.aliases ?? []) push('alias', alias, term.canonical);
    for (const bad of term.forbidden ?? []) push('forbidden', bad, term.canonical);
  }
  for (const hazard of glossary.hazards ?? []) push('hazard', hazard.text, undefined, hazard.reason);
  return out;
}

/** Longest-phrase glossary hits over a token list (non-overlapping). */
export function matchPhrases(tok: string[], glossary: Glossary): PhraseHit[] {
  const list = entries(glossary);
  const hits: PhraseHit[] = [];

  for (let i = 0; i < tok.length;) {
    let best: Entry | null = null;
    for (const e of list) {
      if (i + e.phrase.length > tok.length) continue;
      let ok = true;
      for (let j = 0; j < e.phrase.length; j++) {
        if (tok[i + j] !== e.phrase[j]) { ok = false; break; }
      }
      if (!ok) continue;
      if (!best || e.phrase.length > best.phrase.length
        || (e.phrase.length === best.phrase.length && e.priority > best.priority)) best = e;
    }
    if (!best) { i++; continue; }
    hits.push({
      kind: best.kind,
      text: tok.slice(i, i + best.phrase.length).join(' '),
      canonical: best.canonical,
      reason: best.reason,
      at: i,
      len: best.phrase.length,
    });
    i += best.phrase.length;
  }
  return hits;
}

/** Levenshtein similarity in [0,1] (1 = identical). */
export function similarity(a: string, b: string): number {
  a = norm(a); b = norm(b);
  if (a === b) return 1;
  const n = a.length, m = b.length;
  if (!n || !m) return 0;
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return 1 - prev[m] / Math.max(n, m);
}
