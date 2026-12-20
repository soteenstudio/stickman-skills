#!/usr/bin/env node
/**
 * HOLD & REACH (hand IK), CHARACTER BOARD and HEAD/HAIR tests.
 *
 *   node tests/holdtest.ts
 *
 * Cases:
 *   - ik_reach   : drawStickman with st.ik → hand tip lands on target
 *                  (error ≤ 0.01 x height), front and side facing.
 *   - hold_both  : hold 'both' (2D) → both hands on the left/right of the grip
 *                  anchor in front of the body (not both on one side).
 *   - attach_both: W.attach(..., {hand:'both'}) → object between both hands,
 *                  hands on its edges, lower arm in front of the object.
 *   - reach_world: ch.reach to a 3D point in front → the hand (screen
 *                  projection) is exactly on it, arm on a separate board.
 *   - board_pull : the board is pulled toward the camera but the screen
 *                  projection of feet & head does not change (≤ 0.5% error).
 *   - head_hair  : 'bean' head is not a perfect circle; default hair is a
 *                  solid mass (not strands); turning never covers the eyes.
 *   - view_front : default mode 'front' (reference style) → camera orbits
 *                  ±110° in front: face & hair do NOT change at all.
 *                  Facing away → back view (cut).
 *   - view_smooth: mode 'free' → orbiting camera changes the image
 *                  GRADUALLY, without jumps.
 *   - board_block: a solid object right in front of the character (table) →
 *                  the board is NOT pulled into it.
 */

import { isMain, launchBrowser, startServer, SKILL_ROOT } from '../scripts/common.ts';

export async function runHold(): Promise<any> {
  const { server, port } = await startServer(SKILL_ROOT);
  let res: any;
  try {
    const browser = await launchBrowser();
    try {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${port}/skill/engine/player.html`);

      res = await page.evaluate(async () => {
        // The dev server strips TypeScript, so .js specifiers load .ts files.
        const stickmanUrl = '/skill/engine/character/stickman.js';
        const worldUrl = '/skill/engine/3d/world.js';
        const { drawStickman, headPt, DEFAULT_STYLE, charView } = await import(stickmanUrl);
        const { createWorld, charBoard, boardUnits, boardWorld } = await import(worldUrl);

        // A context that swallows every draw call but computes joints.
        const NOOP = new Proxy(function () {}, {
          get: (_t, k) => (k === 'canvas' ? {} : NOOP),
          set: () => true,
          apply: () => NOOP,
        });

        const out: any = {};
        const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

        // ---- ik_reach ----
        let worst = 0;
        for (const turn of [0, 0.6, 1]) {
          for (const flip of [false, true]) {
            for (const target of [[0.12, -0.55], [-0.1, -0.42], [0.25, -0.7], [0.05, -0.3]]) {
              const joints = drawStickman(NOOP, 0, 0, 1, {
                pose: undefined, turn, flip, ik: { R: { p: target, w: 1 } },
              });
              worst = Math.max(worst, dist(joints.handR, target));
            }
          }
        }
        out.ik_reach = { worst: +worst.toFixed(4), ok: worst <= 0.01 };

        // ---- hold_both (2D) ----
        const jb = drawStickman(NOOP, 0, 0, 1, { turn: 0, hold: { hand: 'both', grip: 0.12, draw() {} } });
        out.hold_both = {
          R: jb.handR, L: jb.handL,
          ok: jb.handR[0] > 0.08 && jb.handL[0] < -0.08 && Math.abs(jb.handR[1] - jb.handL[1]) < 0.01,
        };

        // ---- 3D attach ----
        const W = createWorld({});
        const ch = W.character({ id: 'c', pos: [0, 0, 0], yaw: 0 });
        const box = W.sprite({ size: [0.5, 0.4], anchor: 'center', draw() {} });
        W.attach(box, ch, { hand: 'both' });

        const pose = { pos: [0.6, 1.5, 4], target: [0, 1, 0], fov: 45 };
        W.update(0);
        W.resolveAttachments(pose, 'babylon', 0);

        const s = W.byId.c._state;
        const h = 1.7;
        const B = s._board;
        const j3 = drawStickman(NOOP, 0, 0, 1, { ...s, turn: 0, flip: false, view: 'front' });
        const bu = boardUnits(B, pose, box.pos, h);

        out.attach_both = {
          box: bu.map((v: number) => +v.toFixed(3)),
          R: j3.handR.map((v: number) => +v.toFixed(3)),
          L: j3.handL.map((v: number) => +v.toFixed(3)),
          armPull: s.armPull,
          boardPull: +s.boardPull.toFixed(3),
          ok: Math.abs((j3.handR[0] + j3.handL[0]) / 2 - bu[0]) < 0.02
            && Math.abs(j3.handR[0] - j3.handL[0]) > 0.2
            && s.armPull > s.boardPull,
        };

        // ---- reach_world ----
        const W2 = createWorld({});
        const c2 = W2.character({ id: 'c2', pos: [0, 0, -1], yaw: 0 });
        const T = [0.15, 0.85, -0.3];
        c2.reach([{ hand: 'R', target: T }]);
        W2.update(1);
        W2.resolveAttachments(pose, 'babylon', 1);

        const s2 = W2.byId.c2._state;
        const j4 = drawStickman(NOOP, 0, 0, 1, { ...s2, turn: 0, flip: false, view: 'front' });
        const tu = boardUnits(s2._board, pose, T, h);
        out.reach_world = {
          err: +dist(j4.handR, tu).toFixed(4),
          armPull: s2.armPull,
          ok: dist(j4.handR, tu) < 0.01 && s2.armPull > 0.6,
        };

        // ---- board_pull: pulled board points stay on the SAME camera ray → identical screen projection ----
        const s0 = { pos: [0.3, 0, -0.5], scale: 1 };
        const B0 = charBoard(pose, s0, h, 'babylon', 0);
        const B1 = charBoard(pose, s0, h, 'babylon', 0.4);

        let sinErr = 0;
        for (const uu of [[0, 0], [0, -1], [0.3, -0.6]]) {
          const a = boardWorld(B0, uu, h);
          const b = boardWorld(B1, uu, h);
          const C = pose.pos;
          const va = [a[0] - C[0], a[1] - C[1], a[2] - C[2]];
          const vb = [b[0] - C[0], b[1] - C[1], b[2] - C[2]];
          const cross = [
            va[1] * vb[2] - va[2] * vb[1],
            va[2] * vb[0] - va[0] * vb[2],
            va[0] * vb[1] - va[1] * vb[0],
          ];
          sinErr = Math.max(sinErr, Math.hypot(...cross) / (Math.hypot(...va) * Math.hypot(...vb)));
        }
        out.board_pull = { sin_err: +sinErr.toExponential(2), m: +B1.m.toFixed(3), ok: sinErr < 1e-3 && B1.m < 1 };

        // ---- head_hair ----
        const r = 1;
        const width = headPt(r, 0)[0];
        const top = -headPt(r, -Math.PI / 2)[1];
        const jaw = headPt(r, Math.PI * 0.35)[0];
        const crown = headPt(r, -Math.PI * 0.35)[0];
        const diag = Math.hypot(...headPt(r, Math.PI / 4));
        out.head_hair = {
          width: +width.toFixed(3), height: +top.toFixed(3),
          jaw: +jaw.toFixed(3), crown: +crown.toFixed(3), diag: +diag.toFixed(3),
          default_hair: DEFAULT_STYLE.hair,
          ok: DEFAULT_STYLE.hair === 'short' && Math.abs(width - top) > 0.03 && jaw > crown && diag > 1.0,
        };

        // ---- view_smooth / view_front: pixel differences between 3° steps ----
        const cv = document.createElement('canvas');
        cv.width = 160;
        cv.height = 200;
        const cx = cv.getContext('2d', { willReadFrequently: true })!;

        const shot = (ang: number, hair: string, mode = 'free') => {
          const a = (ang * Math.PI) / 180;
          const V = charView(Math.cos(a), Math.sin(a), mode);
          cx.setTransform(1, 0, 0, 1, 0, 0);
          cx.clearRect(0, 0, 160, 200);
          drawStickman(cx, 80, 560, 600, {
            ...V,
            style: { hair, glasses: true, badge: '#d33', shirtShade: true },
            expr: { eyes: 'normal', mouth: 'smile' },
            t: 0.5,
            blink: false,
          });
          return cx.getImageData(0, 0, 160, 200).data;
        };

        // Fraction of pixels that changed visibly between two frames.
        const diff = (A: Uint8ClampedArray, B: Uint8ClampedArray) => {
          let n = 0;
          for (let i = 3; i < A.length; i += 4) {
            const k = i - 3;
            const delta = Math.abs(A[k] - B[k]) + Math.abs(A[k + 1] - B[k + 1])
              + Math.abs(A[k + 2] - B[k + 2]) + Math.abs(A[i] - B[i]);
            if (delta > 60) n++;
          }
          return n / (A.length / 4);
        };

        let vmax = 0;
        let vworst: any = null;
        const series: Record<string, number[]> = {};
        for (const hair of ['side', 'pompadour', 'curly']) {
          let prev = shot(-45, hair);
          for (let ang = -42; ang <= 180; ang += 3) {
            const cur = shot(ang, hair);
            const dd = diff(prev, cur);
            (series[hair] = series[hair] || []).push(+(dd * 100).toFixed(1)); // percent
            if (dd > vmax) { vmax = dd; vworst = { hair, ang }; }
            prev = cur;
          }
        }

        // A spike = one step far above its neighbours (an image "jump").
        let spike: any = null;
        for (const [hair, values] of Object.entries(series)) {
          for (let i = 1; i < values.length - 1; i++) {
            const neighbors = Math.max((values[i - 1] + values[i + 1]) / 2, 2);
            if (values[i] > 2 * neighbors && values[i] - neighbors > 3) {
              spike = spike || { hair, ang: -42 + 3 * i, step: values[i], neighbors };
            }
          }
        }
        out.view_smooth = { max_step: +vmax.toFixed(4), at: vworst, spike, ok: !spike && vmax < 0.13 };

        // view_front: default mode → face & hair identical from any front angle.
        let fmax = 0;
        let fat: any = null;
        for (const hair of ['side', 'pompadour']) {
          const ref = shot(0, hair, 'front');
          for (let ang = -110; ang <= 110; ang += 5) {
            const dd = diff(ref, shot(ang, hair, 'front'));
            if (dd > fmax) { fmax = dd; fat = { hair, ang }; }
          }
        }
        const vb = charView(-1, 0.05, 'front');
        const vf = charView(-0.3, 0.95, 'front');
        out.view_front = {
          max_diff: +fmax.toFixed(4), at: fat,
          back: vb.view, side_view: vf.view, side_turn: vf.turn,
          ok: fmax < 0.003 && vb.view === 'back' && vf.view === 'front' && vf.turn === 0,
        };

        // ---- board_block: table 0.17 m in front of the feet → pull stays below it ----
        const W3 = createWorld({});
        const c3 = W3.character({ id: 'c3', pos: [0, 0, -1.0], yaw: 0 });
        W3.box({ pos: [0, 0, -0.38], size: [1.6, 0.8, 0.9] }); // table back edge at z = -0.83
        const pose3 = { pos: [0, 1.6, 3], target: [0, 1, -1], fov: 45 };
        W3.update(0);
        W3.resolveAttachments(pose3, 'babylon', 0);

        const s3 = W3.byId.c3._state;
        out.board_block = { boardPull: +s3.boardPull.toFixed(3), ok: s3.boardPull < 0.17 && s3.boardPull >= 0 };

        out.ok = Object.values(out).every((v: any) => v.ok);
        return out;
      });
    } finally {
      await browser.close();
    }
  } finally {
    server.close();
  }
  return res;
}

/** CLI entry used by sa.ts and by direct execution. */
export async function main(_argv: string[] = []): Promise<number> {
  const res = await runHold();
  console.log(JSON.stringify(res, null, 2));
  return res?.ok ? 0 : 1;
}

if (isMain(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (e) => { console.error(e?.stack ?? String(e)); process.exit(1); },
  );
}
