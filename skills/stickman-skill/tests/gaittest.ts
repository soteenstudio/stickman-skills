#!/usr/bin/env node
/**
 * Stickman walk/run PHYSICS test (engine/character): soles touch the ground
 * and never slide.
 *
 *   node tests/gaittest.ts
 *
 * The character travels 6 m in 4 s (ease in/out) using walk then run poses.
 * For every frame (60 fps) both soles are computed from the pose (hip/knee
 * angles + bodyY) and the character's world position, then measured:
 *   - ground : the lowest foot must stay on the ground (|y| ≤ 0.01 x height).
 *              Running may float (flight phase) but never go underground.
 *   - slip   : a planted sole must not move in the world
 *              (median ≤ 0.002, p90 ≤ 0.004 x height per frame).
 *   - cadence: without translation (walking in place) the phase still
 *              advances with time x speed.
 */

import { isMain, launchBrowser, startServer, SKILL_ROOT } from '../scripts/common.ts';

export async function runGait(): Promise<any> {
  const { server, port } = await startServer(SKILL_ROOT);
  let res: any;
  try {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${port}/skill/engine/player.html`);

      // The probe runs inside the page and imports the engine over HTTP
      // (the dev server strips TypeScript on the fly).
      res = await page.evaluate(async () => {
        const engineUrl = '/skill/engine/character/controller.js';
        const { createCharacter } = await import(engineUrl);

        const D = Math.PI / 180;
        const out: any = {};

        for (const name of ['walk', 'run']) {
          const ch = createCharacter({ height: 1.7, pos: [0, 0, 0] });
          ch.act([{ t: 0, pose: name }]);
          ch.move([{ t: 0, v: [0, 0, 0] }, { t: 4, v: [6, 0, 0], ease: 'inOutSine' }]);

          let below = 0, above = 0, prev: any = null;
          const slips: number[] = [];

          for (let i = 0; i <= 240; i++) {
            const t = i / 60;
            const s = ch.state(t);
            const p = s.pose;
            const h = 1.7;
            const hipY = -0.37 + p.bodyY;

            const foot = (a: number[]) => [
              s.pos[0] / h + Math.sin(a[0] * D) * 0.19 + Math.sin((a[0] + a[1]) * D) * 0.18,
              hipY + Math.cos(a[0] * D) * 0.19 + Math.cos((a[0] + a[1]) * D) * 0.18,
            ];

            const fr = foot(p.legR), fl = foot(p.legL);
            const low = Math.max(fr[1], fl[1]); // y points down; ground = 0
            below = Math.max(below, low);
            if (name === 'walk') above = Math.max(above, -low);

            if (prev) {
              for (const [a, b] of [[fr, prev[0]], [fl, prev[1]]]) {
                if (a[1] > -0.002 && b[1] > -0.002) slips.push(Math.abs(a[0] - b[0]));
              }
            }
            prev = [fr, fl];
          }

          slips.sort((a, b) => a - b);
          out[name] = {
            below: +below.toFixed(4),
            above: +above.toFixed(4),
            slip_median: +slips[slips.length >> 1].toFixed(5),
            slip_p90: +slips[Math.floor(slips.length * 0.9)].toFixed(5),
          };
        }

        // Walking in place must still animate (phase from time x speed).
        const st = createCharacter({ height: 1.7 });
        st.act([{ t: 0, pose: 'walk', speed: 1.5 }]);
        out.in_place_moves = JSON.stringify(st.state(0.1).pose.legR) !== JSON.stringify(st.state(0.4).pose.legR);
        return out;
      });
    } finally {
      await browser.close();
    }
  } finally {
    server.close();
  }

  // Pass criteria
  let ok: boolean = res.in_place_moves;
  for (const name of ['walk', 'run']) {
    const r = res[name];
    ok = ok && r.below <= 0.01 && r.above <= 0.01 && r.slip_median <= 0.002 && r.slip_p90 <= 0.004;
  }
  res.ok = Boolean(ok);
  return res;
}

/** CLI entry used by sa.ts and by direct execution. */
export async function main(_argv: string[] = []): Promise<number> {
  const r = await runGait();
  console.log(JSON.stringify(r, null, 2));
  return r.ok ? 0 : 1;
}

if (isMain(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (e) => { console.error(e?.stack ?? String(e)); process.exit(1); },
  );
}
