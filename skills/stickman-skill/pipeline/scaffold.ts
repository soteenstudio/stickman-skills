#!/usr/bin/env node
/**
 * Create a new project folder and prepare audio, transcript and captions.
 *
 *   node pipeline/scaffold.ts <name> --audio narration.mp3
 *        [--transcript t.json | --script script.txt]
 *        [--aspect 9:16] [--res 1080p] [--fps 30] [--root ./stickman_projects] [--no-check]
 *
 * Layout:
 *   <root>/<name>/
 *     audio/          narration audio (original, untouched)
 *     references/     user visual references
 *     scenes/         per-scene animation code (sXX.ts)
 *     storyboard.json scene plan (written by the AI) → timeline.json (cue.ts build)
 *     words.json, sentences.json, captions.json
 *     render/         per-scene clips, chunks, resume state, stills, qc
 *     exports/        final versioned MP4s (_v1, _v2, ...)
 *     NOTES.md        concept notes & revision history
 */

import fs from 'node:fs';
import path from 'node:path';
import { SKILL_ROOT, findBabylon, loadJson, saveJson, eprint, isMain } from './shared.ts';
import { findBlender } from './blender.ts';

/** Best backend for this machine, in the documented priority order. */
function defaultBackend(): string {
  // Claude.ai chat → lite. Elsewhere: blender if `check --test` proved Eevee
  // viable, then babylon if installed, otherwise lite (the AI must offer to
  // install first - see SKILL.md).
  if (fs.existsSync('/mnt/user-data') || fs.existsSync('/mnt/skills')) return 'lite';
  try {
    const probe = loadJson<any>(path.join(SKILL_ROOT, '.blender_probe.json'));
    if (probe && probe.verified && findBlender()) return 'blender';
  } catch { /* keep going */ }
  return findBabylon() ? 'babylon' : 'lite';
}

interface Opts { _: string[]; [k: string]: any }

function parseOpts(argv: string[]): Opts | null {
  const specs: Record<string, 'string' | 'int' | 'flag'> = {
    audio: 'string', transcript: 'string', script: 'string', aspect: 'string',
    res: 'string', fps: 'int', root: 'string', backend: 'string', 'no-check': 'flag',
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
    out[name] = type === 'int' ? parseInt(value, 10) : value;
  }
  return out;
}

export async function main(argv: string[]): Promise<number> {
  const a = parseOpts(argv);
  if (!a) return 1;

  const name = a._[0];
  if (!name) { eprint('usage: scaffold.ts <name> --audio narration.mp3'); return 1; }

  const aspect: string = a.aspect ?? '9:16';
  const res: string = a.res ?? '1080p';
  const fps: number = a.fps ?? 30;
  const root: string = a.root ?? 'stickman_projects';
  const backendArg: string | undefined = a.backend;

  if (backendArg && !['blender', 'babylon', 'three', 'lite'].includes(backendArg)) {
    eprint('--backend must be one of: blender|babylon|lite (legacy alias accepted: three)');
    return 1;
  }
  if (!['9:16', '16:9', '1:1'].includes(aspect)) { eprint('--aspect must be one of: 9:16|16:9|1:1'); return 1; }
  if (!['720p', '1080p'].includes(res)) { eprint('--res must be one of: 720p|1080p'); return 1; }

  const project = path.resolve(root, name);
  for (const dir of ['audio', 'references', 'scenes', 'render', 'exports']) {
    fs.mkdirSync(path.join(project, dir), { recursive: true });
  }

  // Copy the narration in (audio is never modified in place).
  let audioRel: string | null = null;
  if (a.audio) {
    const src = path.resolve(a.audio);
    const dst = path.join(project, 'audio', 'narration' + path.extname(src).toLowerCase());
    fs.copyFileSync(src, dst);
    audioRel = `audio/${path.basename(dst)}`;
  }
  if (a.script) fs.copyFileSync(path.resolve(a.script), path.join(project, 'script.txt'));

  // Timing: transcript > script alignment > none.
  const { main: timelineMain } = await import('./cue.ts');
  let timing: string;

  if (a.transcript) {
    fs.copyFileSync(path.resolve(a.transcript), path.join(project, 'transcript.json'));
    const rc = await timelineMain(['words', project, '--transcript', path.join(project, 'transcript.json')]);
    if (rc) return rc;
    timing = 'transcript';
  } else if (a.script && audioRel) {
    const { main: alignMain } = await import('./align.ts');
    const rc = await alignMain([project, '--audio', audioRel, '--script', path.join(project, 'script.txt')]);
    if (rc) return rc;
    timing = 'estimated';
  } else {
    timing = 'none';
  }

  if (timing !== 'none') {
    const rc = await timelineMain(['captions', project]);
    if (rc) return rc;

    // Proofreading gate before any TTS/subtitle render.
    if (!a['no-check']) {
      const { main: scriptMain } = await import('./scriptqc.ts');
      const qc = await scriptMain([project]);
      if (qc) {
        eprint('scaffold: proofreading gagal - perbaiki script/glossary (lihat script_audit.json) atau pakai --no-check.');
        return qc;
      }
    }
  }

  // Initial storyboard (only when absent).
  const storyboard = path.join(project, 'storyboard.json');
  if (!fs.existsSync(storyboard)) {
    saveJson(storyboard, {
      title: name, fps, aspect, resolution: res, audio: audioRel,
      timingSource: timing,
      backend3d: backendArg ? (backendArg === 'three' ? 'babylon' : backendArg) : defaultBackend(),
      mode: '3d',
      defaultTransition: { type: 'whip', dur: 0.35, dir: 'left' },
      captionStyle: {},
      grade: { vignette: 0.22 },
      scenes: [{ id: 's01', startWord: 0, notes: 'HOOK' }],
    });
  }

  // Seed the scenes folder with working examples.
  const templateDir = path.join(SKILL_ROOT, 'templates', 'project', 'scenes');
  const sceneDir = path.join(project, 'scenes');
  const example3d = path.join(templateDir, 'example_3d.ts');
  if (fs.existsSync(example3d) && fs.readdirSync(sceneDir).length === 0) {
    fs.copyFileSync(example3d, path.join(sceneDir, '_example_3d.ts'));
    fs.copyFileSync(path.join(templateDir, 'example_2d.ts'), path.join(sceneDir, '_example_2d.ts'));
    const cave = path.join(templateDir, 'example_crystal_cave.ts');
    if (fs.existsSync(cave)) fs.copyFileSync(cave, path.join(sceneDir, '_example_crystal_cave.ts'));
    const lib = path.join(templateDir, 'lib');
    if (fs.existsSync(lib)) fs.cpSync(lib, path.join(sceneDir, 'lib'), { recursive: true });
  }

  // Notes file for the concept and revision log.
  const notes = path.join(project, 'NOTES.md');
  if (!fs.existsSync(notes)) {
    fs.writeFileSync(notes, `# ${name}\n\n## Concept\n\n## Scene breakdown\n\n## Revision history\n- v1: created\n`, 'utf8');
  }

  console.log(`OK project: ${project}\n  timing: ${timing}\n  next: fill storyboard.json + scenes/*.ts then \`node pipeline/produce.ts ${project}\``);
  return 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { eprint(String((err as any)?.stack ?? err)); process.exit(1); },
  );
}
