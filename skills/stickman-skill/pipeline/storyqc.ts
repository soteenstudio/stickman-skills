#!/usr/bin/env node
/**
 * Storyboard quality gate: continuity, style guide, transitions, scene beats.
 *
 *   node pipeline/sa.ts storyqc <project> [--strict] [--json]
 *
 * Everything is declarative and optional for old projects. Missing blocks are
 * warnings; a strict run turns them into a failed gate. New projects should
 * start from templates/project/storyboard.example.json.
 */

import fs from 'node:fs';
import path from 'node:path';
import { eprint, isMain, loadJson, saveJson, SKILL_ROOT } from './shared.ts';
import { printIssues, summarize, type Audit, type Issue } from './audit.ts';

const TRANSITIONS = ['cut', 'crossfade', 'dissolve', 'whip', 'zoom', 'slide', 'flash', 'iris', 'dip'];
const SMOOTH_EASES = ['inOutSine', 'inOutCubic', 'inOutQuart', 'cameraSmooth', 'smooth'];
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

const genericAction = (action: string): boolean =>
  /^(walk|walks|jalan|berjalan|look|looks|lihat|melihat|smile|smiles|senyum|talk|talks|bicara|idle|diam)$/i.test(action.trim());

/** Validate a storyboard document and return every issue found (never throws). */
export function auditStoryboard(sb: any): Issue[] {
  const issues: Issue[] = [];
  const add = (severity: Issue['severity'], code: string, text: string, message: string, extra: Partial<Issue> = {}) =>
    issues.push({ severity, code, text, message, ...extra });

  if (!sb || typeof sb !== 'object') {
    add('error', 'storyboard.missing', '', 'storyboard.json tidak ada / bukan objek');
    return issues;
  }

  if (!Array.isArray(sb.scenes) || !sb.scenes.length) {
    add('error', 'storyboard.scenes', '', 'storyboard kosong - tidak ada scene');
    return issues;
  }
  if (!['9:16', '16:9', '1:1'].includes(sb.aspect ?? '9:16')) {
    add('error', 'storyboard.aspect', String(sb.aspect), 'aspect harus 9:16, 16:9, atau 1:1');
  }
  if (![24, 25, 30, 60].includes(Number(sb.fps ?? 30))) {
    add('warn', 'storyboard.fps', String(sb.fps), 'fps tidak lazim - pastikan ffmpeg & timeline setuju');
  }

  const checkTransition = (tr: any, where: string) => {
    if (!tr) return;
    if (!TRANSITIONS.includes(tr.type)) {
      add('error', 'transition.type', String(tr.type), `${where}: transisi tidak dikenal`);
    }
    const dur = Number(tr.dur ?? 0.35);
    if (dur < 0.2 || dur > 0.6) {
      add('warn', 'transition.duration', `${where}:${dur}s`, 'durasi transisi di luar 0.2-0.6s - gerak terasa mendadak / lambat');
    }
    if (tr.type === 'whip' && !tr.dir) {
      add('warn', 'transition.dir', where, 'whip tanpa arah (dir) - kamera bisa balik arah');
    }
    if (tr.type === 'zoom' && !SMOOTH_EASES.includes(tr.ease ?? 'inOutCubic')) {
      add('warn', 'transition.ease', `${where}:${tr.ease}`, 'zoom pakai easing mendadak - pakai inOutCubic/inOutSine/cameraSmooth');
    }
    if (tr.ease && ![...SMOOTH_EASES, 'whip', 'inOutQuint'].includes(tr.ease)) {
      add('warn', 'transition.ease', `${where}:${tr.ease}`, 'easing transisi tidak dikenal / terlalu tajam');
    }
  };
  checkTransition(sb.defaultTransition, 'defaultTransition');

  const ids = new Set<string>();
  sb.scenes.forEach((s: any, k: number) => {
    if (!s.id) add('error', 'scene.id', `#${k}`, 'scene tanpa id');
    else if (ids.has(s.id)) add('error', 'scene.id', s.id, 'id scene duplikat');
    else ids.add(s.id);

    if (k === 0) {
      if (!('start' in s) && !('startWord' in s) && !('startAt' in s)) {
        add('warn', 'scene.start', String(s.id), 'scene pertama tanpa penanda start - dianggap 0');
      }
    } else if (!('start' in s) && !('startWord' in s) && !('startAt' in s)) {
      add('error', 'scene.start', String(s.id), 'scene butuh start / startWord / startAt');
    }
    checkTransition(s.transition, `scene ${s.id}`);

    if (s.location) {
      const prev = sb.scenes[k - 1];
      const tr = s.transition ?? sb.defaultTransition ?? { type: 'whip' };
      if (prev?.location && prev.location === s.location && tr.type === 'whip') {
        add('info', 'scene.transition.sameLocation', s.id, 'whip di lokasi yang sama - lebih tepat cut / perubahan angle kamera');
      }
      if (prev?.location && prev.location !== s.location && tr.type === 'cut') {
        add('info', 'scene.transition.newLocation', s.id, 'pindah lokasi dengan cut - pertimbangkan whip/zoom agar arah gerak menyambung');
      }
    }

    // Camera plan (optional, static pre-check; the live check is sceneaudit).
    for (const [i, shot] of (s.camera?.shots ?? []).entries()) {
      const at = shot.at ?? shot.atWord ?? shot.startAt;
      if (at === undefined) add('warn', 'camera.shot.at', `${s.id}#${i}`, 'shot tanpa at/atWord/startAt');
      if (shot.type === 'whip') add('error', 'camera.shot.whip', `${s.id}#${i}`, 'whip adalah transisi, bukan shot');
      if (shot.dur !== undefined && Number(shot.dur) < 0.2) {
        add('error', 'camera.shot.duration', `${s.id}#${i}:${shot.dur}s`, 'shot < 0.2s - potongan tidak terbaca');
      }
      if (shot.type === 'zoom' && !SMOOTH_EASES.includes(shot.ease ?? 'inOutCubic')) {
        add('warn', 'camera.shot.ease', `${s.id}#${i}:${shot.ease}`, 'zoom tanpa easing halus');
      }
      if (shot.type === 'hold' && Number(shot.dur ?? 0.3) > 0.5) {
        add('warn', 'camera.shot.hold', `${s.id}#${i}`, 'hold > 0.5s - kamera terasa mati');
      }
    }
  });

  // ---- continuity -----------------------------------------------------
  const c = sb.continuity;
  if (!c) {
    add('warn', 'continuity.missing', '', 'continuity belum didefinisikan - warna/ wardrobe karakter tidak terkunci');
  } else {
    const chars = c.characters ?? {};
    const seenNames = new Map<string, string>();
    const seenColors = new Map<string, string>();
    for (const [id, def] of Object.entries<any>(chars)) {
      if (!def?.palette || Object.keys(def.palette).length < 2) {
        add('error', 'continuity.palette', id, 'karakter butuh palette minimal 2 properti (shirt, hair, ...)');
      }
      if (def?.locked === false) {
        add('warn', 'continuity.locked', id, 'palette tidak dikunci - warna bisa berubah antar scene tanpa alasan');
      }

      // Identity: every character has a real name and its own subtitle color.
      const name = String(def?.name ?? '').trim();
      if (!name || /^stickman$/i.test(name)) {
        add('error', 'continuity.character.name', id, 'setiap karakter butuh nama unik - "stickman" adalah medium, bukan nama karakter');
      } else if (seenNames.has(name.toLowerCase())) {
        add('error', 'continuity.character.name', id, `nama "${name}" sudah dipakai ${seenNames.get(name.toLowerCase())}`);
      } else {
        seenNames.set(name.toLowerCase(), id);
      }

      const color = String(def?.captionColor ?? '').trim();
      if (!HEX.test(color)) {
        add('error', 'continuity.character.captionColor', id, 'captionColor wajib warna hex (mis. #ffd23f)');
      } else if (seenColors.has(color.toLowerCase())) {
        add('error', 'continuity.character.captionColor', id, `warna subtitle ${color} sama dengan ${seenColors.get(color.toLowerCase())} - setiap karakter harus beda`);
      } else {
        seenColors.set(color.toLowerCase(), id);
      }
    }

    // The renderer reads captionStyle.colors: keep it wired to the continuity data.
    const styleColors = sb.captionStyle?.colors ?? {};
    for (const [id, color] of Object.entries<any>(styleColors)) {
      if (!chars[id]) add('warn', 'caption.colors.unknown', id, 'warna caption untuk karakter yang tidak dideklarasikan');
      else if (String(color).toLowerCase() !== String(chars[id].captionColor ?? '').toLowerCase()) {
        add('warn', 'caption.colors.mismatch', id, `${color} ≠ continuity ${chars[id].captionColor}`);
      }
    }
    for (const [id, def] of Object.entries<any>(chars)) {
      if (def?.captionColor && !styleColors[id]) {
        add('warn', 'caption.colors.missing', id, 'captionStyle.colors belum diisi - warna subtitle tidak akan terpakai');
      }
    }

    for (const [i, w] of (c.wardrobe ?? []).entries()) {
      const where = `${w.character ?? '?'}#${i}`;
      if (!w.trigger && !w.prop) {
        add('error', 'continuity.wardrobe.trigger', where, 'ganti pakaian wajib punya trigger naratif atau prop eksplisit');
      }
      if (w.character && chars[w.character]?.locked && !w.trigger) {
        add('error', 'continuity.wardrobe.locked', where, 'karakter terkunci - wardrobe butuh trigger');
      }
      const palette = chars[w.character]?.palette ?? {};
      const from = w.from ?? palette.shirt;
      if (w.to && from && w.to !== from && !w.trigger && !w.prop) {
        add('error', 'continuity.wardrobe.color', where, `warna berubah ${from} → ${w.to} tanpa trigger/prop`);
      }
      if (w.prop && !(c.props ?? []).some((p: any) => p.id === w.prop)) {
        add('error', 'continuity.wardrobe.prop', where, `prop "${w.prop}" tidak dideklarasikan di continuity.props`);
      }
    }

    for (const p of c.props ?? []) {
      if (typeof p === 'string') {
        add('error', 'continuity.prop.shape', p, 'prop harus objek {id, silhouette, anchor, detail} - bukan primitif');
        continue;
      }
      for (const field of ['id', 'silhouette', 'anchor', 'detail']) {
        if (!p?.[field] || String(p[field]).trim().length < 3) {
          add('error', 'continuity.prop.field', `${p?.id ?? '?'}.${field}`, 'prop butuh id, silhouette, anchor, dan detail yang jelas');
        }
      }
    }
  }

  // ---- style guide ----------------------------------------------------
  const sg = sb.styleGuide;
  if (!sg) {
    add('warn', 'style.missing', '', 'styleGuide belum ada - shading/rim/contact shadow bisa bentrok antar scene');
  } else {
    const palette = sg.palette ?? [];
    if (!Array.isArray(palette) || palette.length < 3) add('warn', 'style.palette', '', 'palette minimal 3 warna');
    for (const color of palette) if (!HEX.test(String(color))) add('warn', 'style.palette.hex', String(color), 'warna palette harus hex');

    const sat = Number(sg.saturationCap);
    if (!Number.isFinite(sat)) add('warn', 'style.saturation', '', 'saturationCap belum diisi');
    else if (sat > 1.15) add('warn', 'style.saturation', String(sat), 'saturationCap > 1.15 - efek (pelangi/kristal/bintang) akan berteriak');

    const vh = sg.valueHierarchy ?? {};
    const values = Object.values(vh).map(Number).filter((x) => Number.isFinite(x));
    if (values.length < 3 || new Set(values).size < 3) {
      add('warn', 'style.valueHierarchy', '', 'valueHierarchy butuh ≥3 level berbeda (background/midground/character)');
    }
    if (!sg.rimLight) add('warn', 'style.rimLight', '', 'rimLight belum ditentukan');
    if (sg.contactShadow !== true) add('warn', 'style.contactShadow', String(sg.contactShadow), 'contactShadow harus true - tanpa itu objek tampak melayang');
    if (!sg.texture) add('warn', 'style.texture', '', 'texture/material treatment belum ditentukan');
    if (!sg.characterLanguage?.stickman || !sg.characterLanguage?.portrait) {
      add('warn', 'style.characterLanguage', '', 'characterLanguage harus menjelaskan stickman & karakter besar beserta transisinya');
    }

    const lock = sg.visualLock;
    if (!lock) {
      add('warn', 'style.visualLock', '', 'styleGuide.visualLock belum menunjuk ke art-direction/visual-lock.json - vocabulary karakter tidak terkunci');
    } else if (typeof lock !== 'string') {
      add('warn', 'style.visualLock', String(lock), 'visualLock harus path string');
    } else if (!fs.existsSync(path.isAbsolute(lock) ? lock : path.join(SKILL_ROOT, lock))) {
      add('warn', 'style.visualLock', lock, 'file visual lock tidak ditemukan');
    }

    const framing = sg.framing;
    if (framing) {
      const safe = framing.safe ?? {};
      for (const edge of ['top', 'bottom', 'x']) {
        const value = safe[edge];
        if (value === undefined) continue;
        if (typeof value !== 'number' || value <= 0 || value >= 0.3) {
          add('warn', 'style.framing.safe', `${edge}:${value}`, 'safe margin harus angka 0-0.3 (fraksi frame)');
        }
      }
      if (typeof safe.top === 'number' && typeof safe.bottom === 'number' && safe.top + safe.bottom >= 0.5) {
        add('warn', 'style.framing.safe', '', 'margin atas + bawah ≥ 50% - subjek tidak akan muat');
      }
      for (const [k, v] of Object.entries(framing.policy ?? {})) {
        if (['minSegment', 'maxDistRatio', 'maxFovDelta', 'maxYawStep', 'maxPitchStep'].includes(k)
          && !(typeof v === 'number' && v > 0)) {
          add('warn', 'style.framing.policy', `${k}:${v}`, 'nilai policy harus angka positif');
        }
      }
    }
  }

  // ---- scene curation ------------------------------------------------
  const seenActions = new Map<string, string>();
  for (const s of sb.scenes) {
    const beats = s.beats;
    if (!beats) {
      add('warn', 'scene.beats', String(s.id), 'belum ada beats - adegan rawan menjadi alur generik');
      continue;
    }
    if (!Array.isArray(beats) || beats.length < 2) {
      add('warn', 'scene.beats', String(s.id), 'minimal 2 beat (aksi + reaksi) per scene');
      continue;
    }
    let generic = 0;
    for (const [i, beat] of beats.entries()) {
      const action = String(beat?.action ?? '').trim();
      if (!action) add('error', 'scene.beat.action', `${s.id}#${i}`, 'beat tanpa action');
      if (beat?.atWord === undefined && beat?.startAt === undefined && beat?.at === undefined) {
        add('warn', 'scene.beat.at', `${s.id}#${i}`, 'beat tanpa atWord/startAt/at - tidak sinkron narasi');
      }
      const key = action.toLowerCase();
      if (key && seenActions.has(key)) {
        add('warn', 'scene.beat.repeat', `${s.id}#${i}`, `aksi "${action}" sudah muncul di ${seenActions.get(key)} - kurasi ulang`);
      } else if (key) seenActions.set(key, s.id);
      if (genericAction(action)) generic++;
    }
    if (generic === beats.length) add('warn', 'scene.beat.generic', String(s.id), 'semua beat generik (jalan/lihat/senyum) - tambah aksi spesifik');
  }

  return issues;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

interface Opts { _: string[]; [k: string]: any }

function parseOpts(argv: string[]): Opts | null {
  const specs: Record<string, 'flag'> = { strict: 'flag', json: 'flag' };
  const out: Opts = { _: [] };
  for (const arg of argv) {
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const name = arg.slice(2);
    if (!specs[name]) { eprint(`unknown option: ${arg}`); return null; }
    out[name] = true;
  }
  return out;
}

export async function main(argv: string[]): Promise<number> {
  const a = parseOpts(argv);
  if (!a) return 1;
  const projectArg = a._[0];
  if (!projectArg) { eprint('usage: storyqc.ts <project> [--strict] [--json]'); return 1; }

  const project = path.resolve(projectArg);
  const sb = loadJson<any>(path.join(project, 'storyboard.json'));
  if (!sb) { eprint('storyqc: storyboard.json tidak ditemukan'); return 1; }

  const issues = auditStoryboard(sb);
  const audit: Audit = { ok: !issues.some((i) => i.severity === 'error'), issues, stats: summarize(issues) };
  saveJson(path.join(project, 'story_audit.json'), audit);

  if (a.json) console.log(JSON.stringify(audit, null, 2));
  else {
    console.log(`storyqc: ${audit.stats.error} error, ${audit.stats.warn} warning, ${audit.stats.info} info → story_audit.json`);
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
