#!/usr/bin/env python3
"""Uji KECEPATAN render (mencegah perlambatan drastis) untuk Lite3D & Three.js pada 1080p.

Adegan stres: 60 sprite billboard (awan) sangat dekat kamera, 3 karakter close-up, dinding & lantai bertekstur,
poster bertekstur BERANIMASI (texStatic:false), kamera bergerak. Diukur rata-rata waktu per frame (tanpa waktu buka
browser & bangun adegan). Lulus bila rata-rata ≤ MAX_SEC_PER_FRAME — batas longgar yang hanya menangkap
perlambatan besar (mis. tekstur raksasa digambar ulang tiap frame), bukan perbedaan kecepatan antar komputer.

  python tests/perftest.py [--three] [--frames 12]
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from common import find_three, launch_browser, open_player, save_json, start_server  # noqa: E402

MAX_SEC_PER_FRAME = 2.0

SCENE = """export const meta = { mode: '3d', world: { sky: { top: '#7ec4ff', bottom: '#e9f6ff' }, ambient: 0.6, shadow: 0.2 } };
export default function (S) {
  const { W, cam, props } = S;
  const r = props.room(W, { w: 10, d: 10, h: 3.2, floorStyle: 'wood' });
  props.wallDecal(W, r.back, { x: 0, y: 0.8, size: [2.4, 1.6], static: false, draw: (ctx, t) => {
    ctx.fillStyle = '#20324f'; ctx.fillRect(-1.2, -1.6, 2.4, 1.6);
    for (let i = 0; i < 30; i++) { ctx.fillStyle = i % 2 ? '#ffd23f' : '#e0503a'; ctx.beginPath(); ctx.arc(-1.1 + ((i * 0.37 + t * 0.5) % 2.2), -0.2 - (i % 6) * 0.22, 0.08, 0, 7); ctx.fill(); }
  } });
  for (let i = 0; i < 60; i++) {
    const a = i * 2.399, rr = 0.6 + (i % 10) * 0.35;
    W.sprite({ pos: [Math.cos(a) * rr, 1.2 + (i % 5) * 0.2, 1.5 + Math.sin(a) * rr * 0.4], size: [1.6, 0.8], anchor: 'center', draw: (ctx) => {
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      for (const [x, y, q] of [[-0.45, 0, 0.3], [0, -0.12, 0.4], [0.45, 0, 0.3]]) { ctx.beginPath(); ctx.arc(x, y, q, 0, 7); ctx.fill(); }
    } });
  }
  for (const x of [-0.6, 0, 0.6]) W.character({ pos: [x, 0, 0], yaw: 0, style: { shirt: '#2f7fd1' } }).act([{ t: 0, pose: 'talk', speed: 1.5 }]);
  cam.shot(0, { target: [0, 1.4, 0], yaw: -20, pitch: 5, dist: 1.4, fov: 42 });
  cam.shot(S.duration, { target: [0.3, 1.3, 0], yaw: 25, pitch: 15, dist: 2.6, fov: 42 });
}
"""


def run_perf(work: Path, require_three=False, frames=12) -> dict:
    from playwright.sync_api import sync_playwright
    out = {"max_sec_per_frame": MAX_SEC_PER_FRAME, "backends": {}, "ok": True, "errors": []}
    backends = ["lite"] + (["three"] if (find_three() or require_three) else [])
    for be in backends:
        p = work / f"perf_{be}"
        (p / "scenes").mkdir(parents=True, exist_ok=True); (p / "audio").mkdir(exist_ok=True)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "3", "-c:a", "libmp3lame", str(p / "audio/narration.mp3")], check=True)
        save_json(p / "words.json", [])
        (p / "scenes" / "stress.js").write_text(SCENE, encoding="utf-8")
        save_json(p / "storyboard.json", {"title": "perf", "fps": 30, "aspect": "9:16", "resolution": "1080p", "audio": "audio/narration.mp3",
                                           "backend3d": be, "captionStyle": {"enabled": False}, "scenes": [{"id": "stress", "file": "scenes/stress.js", "start": 0}]})
        subprocess.run([sys.executable, str(ROOT / "scripts/timeline.py"), "build", str(p)], check=True, capture_output=True)
        srv, port = start_server(p)
        try:
            with sync_playwright() as pw:
                br = launch_browser(pw)
                page, info, logs = open_player(br, port)
                page.evaluate("() => window.__frame(0, 0.9)")  # pemanasan (bangun adegan)
                t0 = time.time()
                for i in range(1, frames + 1):
                    page.evaluate(f"() => window.__frame({i * 6}, 0.9)")
                per = (time.time() - t0) / frames
                br.close()
        finally:
            srv.shutdown()
        ok = per <= MAX_SEC_PER_FRAME
        out["backends"][be] = {"sec_per_frame": round(per, 3), "ok": ok}
        if not ok:
            out["ok"] = False
    if require_three and "three" not in out["backends"]:
        out["ok"] = False; out["errors"].append("three.js tidak tersedia")
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--three", action="store_true")
    ap.add_argument("--frames", type=int, default=12)
    a = ap.parse_args()
    with tempfile.TemporaryDirectory() as td:
        res = run_perf(Path(td), a.three, a.frames)
    print(json.dumps(res, indent=2))
    sys.exit(0 if res["ok"] else 1)


if __name__ == "__main__":
    main()
