#!/usr/bin/env python3
"""Uji FISIKA gerak jalan/lari stickman (engine/character): telapak menapak tanah & tidak meluncur.

  python tests/gaittest.py

Karakter digerakkan 6 m dalam 4 dtk (ease in/out) dengan pose walk lalu run. Untuk setiap frame (60 fps) posisi kedua
telapak dihitung dari pose (sudut pinggul/lutut + bodyY) dan posisi dunia karakter, lalu diukur:
  - ground : kaki terendah harus di tanah (|y| ≤ 0.01 × tinggi). Lari boleh melayang (fase terbang) tetapi tidak di bawah tanah.
  - slip   : telapak yang menapak tidak boleh bergeser di dunia (median ≤ 0.002, p90 ≤ 0.004 × tinggi per frame).
  - cadence: tanpa perpindahan (jalan di tempat) fase tetap berjalan dengan waktu × speed.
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
  const { createCharacter } = await import('/skill/engine/character/controller.js');
  const D = Math.PI / 180, out = {};
  for (const name of ['walk', 'run']) {
    const ch = createCharacter({ height: 1.7, pos: [0, 0, 0] });
    ch.act([{ t: 0, pose: name }]);
    ch.move([{ t: 0, v: [0, 0, 0] }, { t: 4, v: [6, 0, 0], ease: 'inOutSine' }]);
    let below = 0, above = 0, prev = null; const slips = [];
    for (let i = 0; i <= 240; i++) {
      const t = i / 60, s = ch.state(t), p = s.pose, h = 1.7, hipY = -0.37 + p.bodyY;
      const foot = (a) => [s.pos[0] / h + Math.sin(a[0] * D) * 0.19 + Math.sin((a[0] + a[1]) * D) * 0.18,
                           hipY + Math.cos(a[0] * D) * 0.19 + Math.cos((a[0] + a[1]) * D) * 0.18];
      const fr = foot(p.legR), fl = foot(p.legL), low = Math.max(fr[1], fl[1]); // y ke bawah, tanah = 0
      below = Math.max(below, low);
      if (name === 'walk') above = Math.max(above, -low);
      if (prev) for (const [a, b] of [[fr, prev[0]], [fl, prev[1]]]) if (a[1] > -0.002 && b[1] > -0.002) slips.push(Math.abs(a[0] - b[0]));
      prev = [fr, fl];
    }
    slips.sort((a, b) => a - b);
    out[name] = { below: +below.toFixed(4), above: +above.toFixed(4), slip_median: +slips[slips.length >> 1].toFixed(5), slip_p90: +slips[Math.floor(slips.length * 0.9)].toFixed(5) };
  }
  const st = createCharacter({ height: 1.7 }); st.act([{ t: 0, pose: 'walk', speed: 1.5 }]);
  out.in_place_moves = JSON.stringify(st.state(0.1).pose.legR) !== JSON.stringify(st.state(0.4).pose.legR);
  return out;
}
"""


def run_gait() -> dict:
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
    ok = res["in_place_moves"]
    for k in ("walk", "run"):
        r = res[k]
        ok = ok and r["below"] <= 0.01 and r["above"] <= 0.01 and r["slip_median"] <= 0.002 and r["slip_p90"] <= 0.004
    res["ok"] = bool(ok)
    return res


if __name__ == "__main__":
    r = run_gait()
    print(json.dumps(r, indent=2))
    sys.exit(0 if r["ok"] else 1)
