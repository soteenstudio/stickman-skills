#!/usr/bin/env python3
"""Uji PEGANG & RAIH (IK tangan), PAPAN KARAKTER, serta KEPALA/RAMBUT stickman.

  python tests/holdtest.py

Kasus:
  - ik_reach   : drawStickman dengan st.ik → ujung tangan tiba di target (galat ≤ 0.01 × tinggi), menghadap depan & samping.
  - hold_both  : hold 'both' (2D) → kedua tangan di sisi kiri-kanan titik pegang di depan badan (bukan di satu sisi).
  - attach_both: W.attach(..., {hand:'both'}) → benda di antara kedua tangan, tangan pada tepi benda, lengan bawah di depan benda.
  - reach_world: ch.reach ke titik 3D di depan badan → tangan (proyeksi layar) tepat di titik itu, lengan di papan terpisah.
  - board_pull : papan karakter ditarik ke kamera tetapi PROYEKSI layar kaki & kepala tidak berubah (galat ≤ 0.5%).
  - head_hair  : kepala 'bean' tidak bulat sempurna; rambut default = massa padat (bukan helai); menoleh tidak menutup mata.
  - view_front : mode default 'front' (gaya referensi) → kamera berputar ±110° di depan karakter: wajah & rambut TIDAK
                 berubah sama sekali (tidak setengah hilang, tidak bergerak); membelakangi → tampak belakang (cut).
  - view_smooth: mode 'free' → kamera berputar mengitari karakter → gambar berubah BERTAHAP, tanpa lompatan.
  - board_block: benda padat tepat di depan karakter (meja) → papan TIDAK ditarik masuk ke dalam benda itu.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from common import launch_browser, start_server  # noqa: E402

JS = r"""
async () => {
  const { drawStickman, headPt, DEFAULT_STYLE, charView } = await import('/skill/engine/character/stickman.js');
  const { createWorld, charBoard, boardUnits, boardWorld } = await import('/skill/engine/3d/world.js');
  const NOOP = new Proxy(function () {}, { get: (t, k) => (k === 'canvas' ? {} : NOOP), set: () => true, apply: () => NOOP });
  const out = {};
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  // ik_reach
  let worst = 0;
  for (const turn of [0, 0.6, 1]) for (const flip of [false, true]) for (const tg of [[0.12, -0.55], [-0.1, -0.42], [0.25, -0.7], [0.05, -0.3]]) {
    const j = drawStickman(NOOP, 0, 0, 1, { pose: undefined, turn, flip, ik: { R: { p: tg, w: 1 } } });
    worst = Math.max(worst, d(j.handR, tg));
  }
  out.ik_reach = { worst: +worst.toFixed(4), ok: worst <= 0.01 };
  // hold_both (2D)
  const jb = drawStickman(NOOP, 0, 0, 1, { turn: 0, hold: { hand: 'both', grip: 0.12, draw() {} } });
  out.hold_both = { R: jb.handR, L: jb.handL, ok: jb.handR[0] > 0.08 && jb.handL[0] < -0.08 && Math.abs(jb.handR[1] - jb.handL[1]) < 0.01 };
  // 3D
  const W = createWorld({});
  const ch = W.character({ id: 'c', pos: [0, 0, 0], yaw: 0 });
  const box = W.sprite({ size: [0.5, 0.4], anchor: 'center', draw() {} });
  W.attach(box, ch, { hand: 'both' });
  const pose = { pos: [0.6, 1.5, 4], target: [0, 1, 0], fov: 45 };
  W.update(0); W.resolveAttachments(pose, 'three', 0);
  const s = W.byId.c._state, h = 1.7, B = s._board;
  const j3 = drawStickman(NOOP, 0, 0, 1, { ...s, turn: 0, flip: false, view: 'front' });
  const bu = boardUnits(B, pose, box.pos, h);
  out.attach_both = { box: bu.map((v) => +v.toFixed(3)), R: j3.handR.map((v) => +v.toFixed(3)), L: j3.handL.map((v) => +v.toFixed(3)), armPull: s.armPull, boardPull: +s.boardPull.toFixed(3),
    ok: Math.abs((j3.handR[0] + j3.handL[0]) / 2 - bu[0]) < 0.02 && Math.abs(j3.handR[0] - j3.handL[0]) > 0.2 && s.armPull > s.boardPull };
  // reach_world
  const W2 = createWorld({});
  const c2 = W2.character({ id: 'c2', pos: [0, 0, -1], yaw: 0 });
  const T = [0.15, 0.85, -0.3];
  c2.reach([{ hand: 'R', target: T }]);
  W2.update(1); W2.resolveAttachments(pose, 'three', 1);
  const s2 = W2.byId.c2._state;
  const j4 = drawStickman(NOOP, 0, 0, 1, { ...s2, turn: 0, flip: false, view: 'front' });
  const tu = boardUnits(s2._board, pose, T, h);
  out.reach_world = { err: +d(j4.handR, tu).toFixed(4), armPull: s2.armPull, ok: d(j4.handR, tu) < 0.01 && s2.armPull > 0.6 };
  // board_pull: titik papan yang ditarik berada pada SINAR kamera yang sama → proyeksi layar identik
  const s0 = { pos: [0.3, 0, -0.5], scale: 1 };
  const B0 = charBoard(pose, s0, h, 'three', 0), B1 = charBoard(pose, s0, h, 'three', 0.4);
  let e = 0;
  for (const uu of [[0, 0], [0, -1], [0.3, -0.6]]) {
    const a = boardWorld(B0, uu, h), b = boardWorld(B1, uu, h), C = pose.pos;
    const va = [a[0] - C[0], a[1] - C[1], a[2] - C[2]], vb = [b[0] - C[0], b[1] - C[1], b[2] - C[2]];
    const cr = [va[1] * vb[2] - va[2] * vb[1], va[2] * vb[0] - va[0] * vb[2], va[0] * vb[1] - va[1] * vb[0]];
    e = Math.max(e, Math.hypot(...cr) / (Math.hypot(...va) * Math.hypot(...vb)));
  }
  out.board_pull = { sin_err: +e.toExponential(2), m: +B1.m.toFixed(3), ok: e < 1e-3 && B1.m < 1 };
  // head_hair
  const r = 1, w = headPt(r, 0)[0], top = -headPt(r, -Math.PI / 2)[1], jaw = headPt(r, Math.PI * 0.35)[0], crown = headPt(r, -Math.PI * 0.35)[0];
  const diag = Math.hypot(...headPt(r, Math.PI / 4));
  out.head_hair = { width: +w.toFixed(3), height: +top.toFixed(3), jaw: +jaw.toFixed(3), crown: +crown.toFixed(3), diag: +diag.toFixed(3),
    default_hair: DEFAULT_STYLE.hair, ok: DEFAULT_STYLE.hair === 'short' && Math.abs(w - top) > 0.03 && jaw > crown && diag > 1.0 };
  // view_smooth: selisih piksel antar langkah sudut 3° harus kecil & merata (tidak ada satu langkah yang melompat)
  const cv = document.createElement('canvas'); cv.width = 160; cv.height = 200;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const shot = (ang, hair, mode = 'free') => {
    const a = ang * Math.PI / 180, V = charView(Math.cos(a), Math.sin(a), mode);
    cx.setTransform(1, 0, 0, 1, 0, 0); cx.clearRect(0, 0, 160, 200);
    drawStickman(cx, 80, 560, 600, { ...V, style: { hair, glasses: true, badge: '#d33', shirtShade: true }, expr: { eyes: 'normal', mouth: 'smile' }, t: 0.5, blink: false });
    return cx.getImageData(0, 0, 160, 200).data;
  };
  const diff = (A, B) => { let n = 0; for (let i = 3; i < A.length; i += 4) { const k = i - 3; if (Math.abs(A[k] - B[k]) + Math.abs(A[k + 1] - B[k + 1]) + Math.abs(A[k + 2] - B[k + 2]) + Math.abs(A[i] - B[i]) > 60) n++; } return n / (A.length / 4); };
  let vmax = 0, vworst = null; const SER = {};
  for (const hair of ['side', 'pompadour', 'curly']) {
    let prev = shot(-45, hair);
    for (let ang = -42; ang <= 180; ang += 3) {
      const cur = shot(ang, hair), dd = diff(prev, cur);
      (SER[hair] = SER[hair] || []).push(+(dd * 100).toFixed(1));
      if (dd > vmax) { vmax = dd; vworst = { hair, ang }; }
      prev = cur;
    }
  }
  // lonjakan = satu langkah jauh lebih besar dari tetangganya (gambar 'meloncat'), atau perubahan absolut terlalu besar
  let spike = null;
  for (const [hair, v] of Object.entries(SER)) for (let i = 1; i < v.length - 1; i++) {
    const nb = Math.max((v[i - 1] + v[i + 1]) / 2, 2);
    if (v[i] > 2 * nb && v[i] - nb > 3) spike = spike || { hair, ang: -42 + 3 * i, step: v[i], neighbors: nb };
  }
  out.view_smooth = { max_step: +vmax.toFixed(4), at: vworst, spike, ok: !spike && vmax < 0.13 };
  // view_front: mode default → wajah & rambut identik di semua sudut depan; belakang = cut
  let fmax = 0, fat = null;
  for (const hair of ['side', 'pompadour']) {
    const ref = shot(0, hair, 'front');
    for (let ang = -110; ang <= 110; ang += 5) { const dd = diff(ref, shot(ang, hair, 'front')); if (dd > fmax) { fmax = dd; fat = { hair, ang }; } }
  }
  const vb = charView(-1, 0.05, 'front'), vf = charView(-0.3, 0.95, 'front');
  out.view_front = { max_diff: +fmax.toFixed(4), at: fat, back: vb.view, side_view: vf.view, side_turn: vf.turn,
    ok: fmax < 0.003 && vb.view === 'back' && vf.view === 'front' && vf.turn === 0 };
  // board_block: meja 0.17 m di depan kaki (ke arah kamera) → tarikan papan < 0.17
  const W3 = createWorld({});
  const c3 = W3.character({ id: 'c3', pos: [0, 0, -1.0], yaw: 0 });
  W3.box({ pos: [0, 0, -0.38], size: [1.6, 0.8, 0.9] }); // tepi belakang meja di z = -0.83
  const pose3 = { pos: [0, 1.6, 3], target: [0, 1, -1], fov: 45 };
  W3.update(0); W3.resolveAttachments(pose3, 'three', 0);
  const s3 = W3.byId.c3._state;
  out.board_block = { boardPull: +s3.boardPull.toFixed(3), ok: s3.boardPull < 0.17 && s3.boardPull >= 0 };
  out.ok = Object.values(out).every((v) => v.ok);
  return out;
}
"""


def run_hold() -> dict:
    from playwright.sync_api import sync_playwright
    srv, port = start_server(ROOT)
    try:
        with sync_playwright() as pw:
            br = launch_browser(pw)
            pg = br.new_page()
            pg.goto(f"http://127.0.0.1:{port}/skill/engine/player.html")
            res = pg.evaluate(JS)
            br.close()
    finally:
        srv.shutdown()
    return res


def main():
    res = run_hold()
    print(json.dumps(res, indent=2))
    sys.exit(0 if res.get("ok") else 1)


if __name__ == "__main__":
    main()
