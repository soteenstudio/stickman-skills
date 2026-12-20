#!/usr/bin/env python3
"""Uji KETAJAMAN (anti-buram) untuk Lite3D & Three.js pada render 1080p.

Setiap kasus menampilkan satu benda sangat dekat ke kamera (close-up) yang berisi tepi hitam-putih tegas:
  char_closeup        wajah/kepala karakter memenuhi layar
  char_extreme        close-up ekstrem (kepala lebih besar dari layar)
  sprite_fixed        poster/decal (W.sprite mode 'fixed') bergaris
  sprite_billboard    sprite billboard bergaris
  wall_texture        dinding bertekstur bergaris
  char_far            karakter kecil di kejauhan (tetap harus tajam, bukan pecah)

Ukuran: lebar transisi tepi (piksel di antara gelap <60 dan terang >195) diukur di banyak garis horizontal,
diambil median. Gambar vektor yang tajam ≈ 1–2 px; tekstur yang diperbesar 4× ≈ 4–6 px.
Lulus bila median ≤ MAX_EDGE_PX di semua kasus.

  python specs/sharptest.py [--three] [--keep DIR] [--res 1080p]
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from common import find_three, launch_browser, open_player, save_json, start_server  # noqa: E402

MAX_EDGE_PX = 2.6

META = """export const meta = { mode: '3d', camera: { handheld: { amp: 0, rot: 0 } }, grade: { vignette: 0 },
  world: { sky: { top: '#ffffff', bottom: '#ffffff' }, ambient: 1, shadow: 0 } };
const STRIPES = (w, h) => (ctx) => { ctx.fillStyle = '#ffffff'; ctx.fillRect(-w / 2, -h, w, h); ctx.fillStyle = '#000000';
  for (let i = 0; i < 12; i++) { ctx.save(); ctx.translate(-w / 2 + (i + 0.5) * w / 12, -h / 2); ctx.rotate(0.35); ctx.fillRect(-w / 60, -h, w / 30, h * 2); ctx.restore(); } };
"""

CASES = {
    "char_closeup": """
  W.character({ pos: [0, 0, 0], yaw: 0, shadow: false, style: { shirt: '#000000', shirtShade: false } });
  cam.at(0, { pos: [0, 1.45, 1.1], target: [0, 1.4, 0], fov: 40 }); cam.at(S.duration + 1, { pos: [0, 1.45, 1.1], target: [0, 1.4, 0], fov: 40 });""",
    "char_extreme": """
  W.character({ pos: [0, 0, 0], yaw: 0, shadow: false, style: { shirt: '#000000', shirtShade: false } });
  cam.at(0, { pos: [0.05, 1.42, 0.55], target: [0.05, 1.42, 0], fov: 40 }); cam.at(S.duration + 1, { pos: [0.05, 1.42, 0.55], target: [0.05, 1.42, 0], fov: 40 });""",
    "sprite_fixed": """
  W.sprite({ mode: 'fixed', pos: [0, 1, 0], size: [2, 2], anchor: 'center', draw: STRIPES(2, 2) });
  cam.at(0, { pos: [0, 1, 1.4], target: [0, 1, 0], fov: 40 }); cam.at(S.duration + 1, { pos: [0, 1, 1.4], target: [0, 1, 0], fov: 40 });""",
    "sprite_billboard": """
  W.sprite({ pos: [0, 1, 0], size: [2, 2], anchor: 'center', draw: STRIPES(2, 2) });
  cam.at(0, { pos: [0, 1, 1.4], target: [0, 1, 0], fov: 40 }); cam.at(S.duration + 1, { pos: [0, 1, 1.4], target: [0, 1, 0], fov: 40 });""",
    "wall_texture": """
  W.wall({ from: [-3, 0], to: [3, 0], h: 3, emissive: true, outline: false, color: '#ffffff', texture: (ctx, t, o, w, h) => {
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h); ctx.fillStyle = '#000000';
    for (let i = 0; i < 40; i++) { ctx.save(); ctx.translate((i + 0.5) * w / 40, h / 2); ctx.rotate(0.35); ctx.fillRect(-w / 400, -h, w / 200, h * 2); ctx.restore(); } } });
  cam.at(0, { pos: [0, 1.5, 1.1], target: [0, 1.5, 0], fov: 40 }); cam.at(S.duration + 1, { pos: [0, 1.5, 1.1], target: [0, 1.5, 0], fov: 40 });""",
    "char_far": """
  for (let i = -3; i <= 3; i++) W.character({ pos: [i * 0.9, 0, -2], yaw: 0, shadow: false, style: { shirt: '#000000', shirtShade: false } });
  cam.at(0, { pos: [0, 1.0, 7], target: [0, 0.9, -2], fov: 40 }); cam.at(S.duration + 1, { pos: [0, 1.0, 7], target: [0, 0.9, -2], fov: 40 });""",
}


def make_project(d: Path, backend: str, res: str) -> Path:
    p = d / f"sharp_{backend}"
    (p / "scenes").mkdir(parents=True, exist_ok=True)
    (p / "audio").mkdir(exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", str(len(CASES)), "-c:a", "libmp3lame", str(p / "audio/narration.mp3")], check=True)
    save_json(p / "words.json", [])
    scenes = []
    for i, (name, body) in enumerate(CASES.items()):
        (p / "scenes" / f"{name}.js").write_text(META + "export default function (S) {\n  const { W, cam } = S;" + body + "\n}\n", encoding="utf-8")
        scenes.append({"id": name, "file": f"scenes/{name}.js", "start": float(i), "transition": {"type": "cut"}})
    save_json(p / "storyboard.json", {"title": "sharptest", "fps": 30, "aspect": "9:16", "resolution": res, "audio": "audio/narration.mp3",
                                       "backend3d": backend, "captionStyle": {"enabled": False}, "grade": {"vignette": 0}, "scenes": scenes})
    subprocess.run([sys.executable, str(ROOT / "pipeline/timeline.py"), "build", str(p)], check=True, capture_output=True)
    return p


def edge_width(gray) -> float | None:
    """Median lebar transisi tepi gelap↔terang (px) pada garis-garis horizontal."""
    import numpy as np
    h, w = gray.shape
    widths = []
    for y in range(int(h * 0.1), int(h * 0.9), max(1, h // 120)):
        row = gray[y]
        state, start = None, 0
        for x in range(w):
            v = row[x]
            cls = 0 if v < 60 else (2 if v > 195 else 1)
            if cls == 1:
                continue
            if state is not None and cls != state:
                n = x - start - 1  # piksel transisi di antara dua kelas berbeda
                if n <= 12:
                    widths.append(n)
            state, start = cls, x
    if len(widths) < 10:
        return None
    return float(np.median(widths))


def run_sharp(work: Path, require_three=False, keep=False, res="1080p") -> dict:
    from PIL import Image
    import numpy as np
    from playwright.sync_api import sync_playwright
    out = {"max_edge_px": MAX_EDGE_PX, "backends": {}, "ok": True, "errors": []}
    backends = ["lite"] + (["three"] if (find_three() or require_three) else [])
    for be in backends:
        p = make_project(work, be, res)
        srv, port = start_server(p)
        r = {}
        try:
            with sync_playwright() as pw:
                br = launch_browser(pw)
                page, info, logs = open_player(br, port)
                for i, name in enumerate(CASES):
                    url = page.evaluate(f"() => window.__frame({i * 30 + 15}, 1.0)")
                    img = Image.open(io.BytesIO(base64.b64decode(url.split(",", 1)[1]))).convert("L")
                    if keep:
                        img.save(work / f"{be}_{name}.png")
                    ew = edge_width(np.asarray(img).astype(float))
                    ok = ew is not None and ew <= MAX_EDGE_PX
                    r[name] = {"ok": ok, "edge_px": ew}
                    if not ok:
                        out["ok"] = False
                br.close()
        finally:
            srv.shutdown()
        out["backends"][be] = r
    if require_three and "three" not in out["backends"]:
        out["ok"] = False; out["errors"].append("three.js tidak tersedia")
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--three", action="store_true")
    ap.add_argument("--keep", default=None)
    ap.add_argument("--res", default="1080p")
    a = ap.parse_args()
    if a.keep:
        work = Path(a.keep).resolve(); work.mkdir(parents=True, exist_ok=True)
        res = run_sharp(work, a.three, True, a.res)
    else:
        with tempfile.TemporaryDirectory() as td:
            res = run_sharp(Path(td), a.three, False, a.res)
    print(json.dumps(res, indent=2))
    sys.exit(0 if res["ok"] else 1)


if __name__ == "__main__":
    main()
