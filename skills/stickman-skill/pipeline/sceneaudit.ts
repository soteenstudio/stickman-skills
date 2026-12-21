#!/usr/bin/env node
/**
 * Live scene audit - the gate that catches clipped framing and floating props.
 *
 *   node pipeline/sa.ts sceneaudit <project> [--scenes s03,s04] [--intersections] [--strict] [--json]
 *
 * Builds every scene in Chromium (no frames are rendered) and runs:
 *   - cam.audit(): segment pacing, zoom/FOV jumps, target jumps AND the
 *     projected head/feet/side margins of every visible character;
 *   - W.audit(): objects must rest on a surface (no floating frogs / bags).
 *
 * The result is saved to <project>/scene_audit.json. Exit code 1 on errors.
 */

import path from 'node:path';
import { eprint, isMain, launchBrowser, loadJson, openPlayer, saveJson, startServer, SKILL_ROOT } from './shared.ts';
import { printIssues, summarize, type Audit, type Issue } from './audit.ts';

interface Opts { _: string[]; [k: string]: any }

function parseOpts(argv: string[]): Opts | null {
  const specs: Record<string, 'string' | 'flag'> = {
    scenes: 'string', strict: 'flag', json: 'flag', intersections: 'flag',
  };
  const out: Opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const name = arg.slice(2);
    const type = specs[name];
    if (!type) { eprint(`unknown option: ${arg}`); return null; }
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
  if (!projectArg) { eprint('usage: sceneaudit.ts <project> [--scenes s03,s04] [--intersections] [--strict]'); return 1; }

  const project = path.resolve(projectArg);
  const only = a.scenes ? String(a.scenes).split(',').map((s) => s.trim()).filter(Boolean) : null;
  const visualLock = loadJson<any>(path.join(SKILL_ROOT, 'art-direction', 'visual-lock.json'), {}) ?? {};

  // timeline.json is what the player loads.
  const { main: cueMain } = await import('./cue.ts');
  const rc = await cueMain(['build', project]);
  if (rc) return rc;

  const issues: Issue[] = [];
  let scenes: any[] = [];
  const { server, port } = await startServer(project);
  try {
    const browser = await launchBrowser();
    try {
      const { page, logs } = await openPlayer(browser, port);
      try {
        scenes = await page.evaluate(async ({ only, intersections, visualLock }) => {
          const state = (window as any).__state;
          const out = [];
          for (let i = 0; i < state.scenes.length; i++) {
            const id = state.scenes[i].sc.id;
            if (only && !only.includes(id)) continue;
            const r = await (window as any).__auditScene(i, { intersections, visualLock });
            out.push({ id: r.id, camera: r.camera, spatial: r.spatial, style: r.style });
          }
          return out;
        }, { only, intersections: !!a.intersections, visualLock });
      } catch (e) {
        eprint(`sceneaudit: ${e}`);
        if (logs.length) eprint(logs.slice(-8).join('\n'));
        return 1;
      }
    } finally {
      await browser.close();
    }
  } finally {
    server.close();
  }

  for (const scene of scenes) {
    for (const q of scene.camera?.issues ?? []) {
      issues.push({ severity: q.severity, code: q.code, text: `${scene.id}:${q.text}`, at: q.at, message: q.message });
    }
    for (const q of scene.spatial?.issues ?? []) {
      issues.push({ severity: q.severity, code: q.code, text: `${scene.id}:${q.text}`, message: q.message });
    }
    for (const q of scene.style?.issues ?? []) {
      issues.push({ severity: q.severity, code: q.code, text: `${scene.id}:${q.text}`, message: q.message });
    }
  }

  const audit: Audit = { ok: !issues.some((i) => i.severity === 'error'), issues, stats: summarize(issues) };
  saveJson(path.join(project, 'scene_audit.json'), { ...audit, scenes });

  if (a.json) console.log(JSON.stringify(audit, null, 2));
  else {
    console.log(`sceneaudit: ${scenes.length} scene, ${audit.stats.error} error, ${audit.stats.warn} warning, ${audit.stats.info} info -> scene_audit.json`);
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
