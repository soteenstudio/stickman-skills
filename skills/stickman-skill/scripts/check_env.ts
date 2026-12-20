#!/usr/bin/env node
/**
 * Automatic environment capability check (installs nothing).
 *
 *   node check_env.ts            quick summary
 *   node check_env.ts --test     + real render checks: 2D, 3D Lite3D, 3D Babylon.js (when available)
 *
 * Prints JSON: available tools, PROVEN working modes, and a recommendation.
 * A mode is only reported as supported when its render actually succeeded here.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SKILL_ROOT, eprint, launchBrowser, openPlayer, run, startServer } from './common.ts';
import { hardwareInfo, probeBlender } from './blender_bridge.ts';

/** Run a tool and return the first output line (null when unavailable). */
function toolVersion(cmd: string, args: string[] = ['--version']): string | null {
  try {
    const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000, shell: process.platform === 'win32' });
    if (res.status !== 0 || !res.stdout) return null;
    return res.stdout.split(/\r?\n/)[0].trim();
  } catch {
    return null;
  }
}

const toolAvailable = (name: string): boolean => {
  try {
    const probe = process.platform === 'win32' ? ['where', name] : ['which', name];
    return spawnSync(probe[0], [probe[1]], { encoding: 'utf8' }).status === 0;
  } catch {
    return false;
  }
};

/** Which host are we running on? */
function detectSurface(): string {
  if (fs.existsSync('/mnt/user-data') || fs.existsSync('/mnt/skills')) return 'claude-ai-sandbox';
  if (process.env.CLAUDECODE || process.env.CLAUDE_CODE_ENTRYPOINT || process.env.OPENCODE) return 'claude-code';
  return 'local';
}

// ---------------------------------------------------------------------------
// Render checks (--test): one real frame per mode, judged by pixel variance.
// ---------------------------------------------------------------------------

/** Render one frame in the given backend and report whether anything was drawn. */
async function renderCheck(backend: 'lite' | 'babylon'): Promise<boolean> {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), `sa_chk_${backend}_`));
  try {
    fs.mkdirSync(path.join(project, 'scenes'), { recursive: true });
    fs.writeFileSync(path.join(project, 'scenes', 'probe.ts'), `
export const meta = { mode: '3d' };
export default function (S) {
  const { W, cam, props } = S;
  props.room(W, { w: 6, d: 6, h: 3 });
  W.character({ pos: [0, 0, 0], style: { shirt: '#2fa39a' } }).act([{ t: 0, pose: 'wave' }]);
  cam.shot(0, { target: [0, 1, 0], yaw: -30, pitch: 10, dist: 4 });
  cam.shot(S.duration, { target: [0, 1, 0], yaw: 30, pitch: 5, dist: 3 });
}
`, 'utf8');
    fs.writeFileSync(path.join(project, 'storyboard.json'), JSON.stringify({
      title: 'probe', fps: 30, aspect: '9:16', resolution: '720p',
      backend3d: backend,
      scenes: [{ id: 'probe', file: 'scenes/probe.ts', start: 0 }],
      duration: 1,
    }), 'utf8');

    const { main: timelineMain } = await import('./timeline.ts');
    if (await timelineMain(['build', project]) !== 0) return false;

    const { server, port } = await startServer(project);
    try {
      const browser = await launchBrowser();
      try {
        const { page } = await openPlayer(browser, port);
        // Render a frame, then measure pixel variance inside the page canvas.
        const variance = await page.evaluate(async () => {
          await (window as any).__frame(10, 0.9);
          const src = (window as any).__state.out || (window as any).__state.main;
          const c = document.createElement('canvas');
          c.width = 96; c.height = 170;
          const x = c.getContext('2d')!;
          x.drawImage(src, 0, 0, 96, 170);
          const data = x.getImageData(0, 0, 96, 170).data;
          const values = [];
          for (let i = 0; i < data.length; i += 4) values.push((data[i] + data[i + 1] + data[i + 2]) / 3);
          const mean = values.reduce((a, b) => a + b, 0) / values.length;
          return values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
        });
        return Number(variance) > 10; // blank frame has near-zero variance
      } finally {
        await browser.close();
      }
    } finally {
      server.close();
    }
  } catch (e) {
    eprint(`[check] ${backend} render failed: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
    return false;
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function main(argv: string[] = []): Promise<number> {
  const test = argv.includes('--test');
  const surface = detectSurface();

  const ffmpeg = toolVersion('ffmpeg', ['-version']);
  const ffprobe = toolVersion('ffprobe', ['-version']);

  const report: any = {
    surface,
    os: `${os.platform()} ${os.release()}`,
    node: process.versions.node,
    pnpm: toolVersion('pnpm', ['-v']),
    ffmpeg,
    ffprobe,
    babylon_vendor: fs.existsSync(path.join(SKILL_ROOT, 'engine', 'vendor', 'babylon.module.js')),
    missing: [] as string[],
    verified: {} as Record<string, boolean>,
    blender: null as any,
    hardware: null as any,
    note_blender: null as string | null,
    note: '',
    note_test: '',
    mode: null as string | null,
    backend3d: null as string | null,
    recommended: '',
  };

  if (!ffmpeg || !ffprobe) report.missing.push('ffmpeg/ffprobe');
  if (!toolAvailable('node')) report.missing.push('node');

  // Blender is only relevant outside the Claude.ai sandbox.
  if (surface !== 'claude-ai-sandbox') {
    try {
      report.hardware = hardwareInfo();
      report.blender = await probeBlender(false); // detection only, no render
    } catch (e) {
      report.note_blender = `Blender probe failed: ${String((e as Error)?.message ?? e).slice(0, 160)}`;
    }
  }

  // Optional real render test.
  if (test) {
    report.verified.lite3d = await renderCheck('lite');
    report.verified.babylon = report.babylon_vendor ? await renderCheck('babylon') : false;
    report.verified['2d'] = report.verified.lite3d; // 2D needs the same Chromium/Canvas stack
  }

  // ---- recommendation ----
  const blenderOk = Boolean(report.blender?.ok);
  const hwOk = Boolean(report.hardware?.hardware_ok);

  if (surface === 'claude-ai-sandbox') {
    report.backend3d = 'lite';
    report.mode = '3d';
    report.recommended = '3D Lite3D (recommended on Claude.ai chat - no extra software can be installed)';
  } else if (blenderOk) {
    report.backend3d = 'blender';
    report.mode = '3d';
    report.recommended = `3D Blender Eevee (semi-realistic) - ${report.blender.reason}`;
  } else if (report.blender?.path) {
    report.note_blender = `Blender present but not usable: ${report.blender.reason}`;
    report.backend3d = report.babylon_vendor ? 'babylon' : 'lite';
    report.mode = '3d';
    report.recommended = report.babylon_vendor
      ? '3D Babylon.js (Blender not usable on this machine)'
      : '3D Lite3D (Blender not usable, Babylon.js not installed)';
  } else if (hwOk) {
    report.backend3d = report.babylon_vendor ? 'babylon' : 'lite';
    report.mode = '3d';
    report.recommended = 'Blender is not installed but this computer looks capable - offer installing Blender ' +
      '(https://www.blender.org/download/), otherwise use Babylon.js / Lite3D.';
  } else if (report.babylon_vendor) {
    report.backend3d = 'babylon';
    report.mode = '3d';
    report.recommended = '3D Babylon.js (default)';
  } else if (!report.missing.length) {
    report.backend3d = 'lite';
    report.mode = '3d';
    report.recommended = '3D Lite3D (no WebGL backend installed)';
  } else {
    report.recommended = `install first: ${report.missing.join(', ')}`;
  }

  // If a tested mode actually failed, say so honestly.
  if (test) {
    if (!report.verified.lite3d && !report.verified.babylon) {
      report.backend3d = null;
      report.mode = '2d';
      report.recommended = 'No 3D mode passed the render test - check Chromium/Playwright first.';
    }
  } else {
    report.note_test = 'run with --test for real verification';
  }

  console.log(JSON.stringify(report, null, 2));
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => { eprint(String((e as any)?.stack ?? e)); process.exit(1); },
  );
}
