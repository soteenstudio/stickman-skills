// Subtitle timing + text validation against the FINAL narration audio.
// Pure functions: no filesystem, no ffprobe - callers pass the duration.

import { matchPhrases, norm, tokens, type Glossary } from './glossary.ts';
import type { Issue } from './audit.ts';

export interface TimedWord { i?: number; text: string; start?: number; end?: number; speaker?: string }

export interface Caption { text: string; start: number; end: number; words?: number[]; hl?: boolean; speaker?: string; color?: string }

export interface SpeakerStyle { name?: string; captionColor?: string }

/** Timing, text/word-range agreement, length, speaker color and glossary check. */
export function auditCaptions(captions: Caption[], words: TimedWord[], duration: number,
  glossary: Glossary, speakers: Record<string, SpeakerStyle> = {}): Issue[] {
  const issues: Issue[] = [];
  const maxWords = glossary.maxCaptionWords ?? 2;
  const maxChars = glossary.maxCaptionChars ?? 16;
  let prevEnd = -1;

  captions.forEach((cap, index) => {
    const text = String(cap.text ?? '');
    const start = Number(cap.start), end = Number(cap.end);

    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      issues.push({ severity: 'error', code: 'caption.time', text, word: index, message: 'start/end bukan angka' });
      return;
    }
    if (start < -0.001) issues.push({ severity: 'error', code: 'caption.time', text, at: start, message: 'caption mulai sebelum 0' });
    if (end <= start) issues.push({ severity: 'error', code: 'caption.time', text, at: start, message: 'caption selesai sebelum mulai' });
    if (start < prevEnd - 0.02) {
      issues.push({ severity: 'error', code: 'caption.overlap', text, at: start, message: `tumpang tindih dengan caption sebelumnya (${prevEnd.toFixed(2)})` });
    }
    if (duration > 0 && end > duration + 0.06) {
      issues.push({ severity: 'error', code: 'caption.outOfAudio', text, at: end, message: `caption lewat durasi audio (${duration.toFixed(2)}s)` });
    }
    if (end - start < 0.08) issues.push({ severity: 'warn', code: 'caption.short', text, at: start, message: 'caption < 80 ms - tidak terbaca' });

    if (cap.words?.length) {
      const slice = cap.words.map((i) => words[i]?.text ?? '').join(' ');
      if (slice && norm(slice) !== norm(text)) {
        issues.push({ severity: 'error', code: 'caption.textDrift', text, at: start, suggestion: slice,
          message: 'teks caption tidak cocok dengan kata pada rentangnya - re-run captions setelah audio final' });
      }
      if (cap.words.length > maxWords) {
        issues.push({ severity: 'warn', code: 'caption.words', text, at: start, message: `${cap.words.length} kata (maks ${maxWords})` });
      }
    }
    if (text.length > maxChars) {
      issues.push({ severity: 'warn', code: 'caption.chars', text, at: start, message: `${text.length} karakter (maks ${maxChars})` });
    }

    if (cap.speaker) {
      const sp = speakers[cap.speaker];
      if (speakers && Object.keys(speakers).length && !sp) {
        issues.push({ severity: 'error', code: 'caption.speaker.unknown', text, at: start,
          suggestion: cap.speaker, message: `speaker "${cap.speaker}" tidak ada di continuity.characters` });
      }
      if (sp?.captionColor && cap.color && cap.color.toLowerCase() !== sp.captionColor.toLowerCase()) {
        issues.push({ severity: 'warn', code: 'caption.color.mismatch', text, at: start,
          suggestion: sp.captionColor, message: `warna caption ${cap.color} ≠ warna karakter ${sp.captionColor}` });
      }
    }
    if (cap.color && !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(cap.color)) {
      issues.push({ severity: 'warn', code: 'caption.color', text, at: start, message: `warna caption tidak valid: ${cap.color}` });
    }

    for (const hit of matchPhrases(tokens(text), glossary)) {
      if (hit.kind === 'alias') {
        issues.push({ severity: 'warn', code: 'glossary.alias', text, at: start, suggestion: hit.canonical,
          message: `caption memakai ejaan "${hit.text}" - pakai "${hit.canonical}"` });
      } else if (hit.kind === 'forbidden' || hit.kind === 'hazard') {
        issues.push({ severity: 'error', code: `glossary.${hit.kind}`, text, at: start, suggestion: hit.canonical,
          message: hit.reason ?? `caption memuat "${hit.text}"` });
      }
    }
    prevEnd = Math.max(prevEnd, end);
  });

  if (captions.length && duration > 0) {
    const lastEnd = captions[captions.length - 1].end;
    if (lastEnd < duration - 0.5) {
      issues.push({ severity: 'info', code: 'caption.endsEarly', text: '', at: lastEnd,
        message: `caption berhenti ${(duration - lastEnd).toFixed(2)}s sebelum audio selesai` });
    }
  }
  return issues;
}

/** Deterministically clamp captions to the final audio and re-derive their text. */
export function syncCaptions(captions: Caption[], words: TimedWord[], duration: number): Caption[] {
  const out: Caption[] = [];
  let prevEnd = 0;

  for (const cap of captions) {
    const c: Caption = { ...cap };
    if (c.words?.length) {
      c.text = c.words.map((i) => words[i]?.text ?? '').filter(Boolean).join(' ') || c.text;
      if (!c.speaker) c.speaker = words[c.words[0]]?.speaker;
    }

    let start = Math.max(0, Math.min(Number(c.start) || 0, duration || Infinity));
    let end = Math.max(start, Math.min(Number(c.end) || start, duration || Infinity));
    if (start < prevEnd) start = prevEnd;
    if (end <= start) end = Math.min(duration || start + 0.12, start + 0.12);
    if (duration > 0) end = Math.min(end, duration);

    c.start = Math.round(start * 1000) / 1000;
    c.end = Math.round(end * 1000) / 1000;
    out.push(c);
    prevEnd = c.end;
  }
  return out;
}
