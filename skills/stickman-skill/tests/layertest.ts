#!/usr/bin/env python3
"""Uji akurasi LAYER / urutan gambar (occlusion) untuk backend Lite3D dan Three.js.

Setiap kasus = satu adegan kecil dengan kamera diam; warna piksel di tengah layar dibandingkan
dengan warna yang SEHARUSNYA terlihat. Kasus yang diuji:

  char_on_floor      karakter berdiri di lantai, kamera menunduk → baju karakter terlihat (lantai tidak menimpa)
  cylinder_solid     silinder tertutup + kotak di dalamnya → kulit silinder yang terlihat (tidak tembus pandang)
  sphere_solid       bola tertutup + kotak di dalamnya → kulit bola yang terlihat
  occluder_front     kotak padat di depan kaki karakter → kotak yang terlihat
  char_behind_wall   karakter di balik dinding → dinding yang terlihat (karakter tidak "menembus" dinding)
  char_over_decal    karakter di depan dinding ber-decal (poster) → karakter yang terlihat
  decal_bend_cylinder decal `bend` menempel di silinder (bidang datar akan melayang & menutupi badan silinder)
  char_far_on_floor  karakter jauh dari pusat lantai (pusat lantai lebih dekat ke kamera) → baju tetap terlihat

  python tests/layertest.py            uji semua backend yang tersedia
  python tests/layertest.py --three    wajibkan Three.js (gagal bila tidak tersedia)
  python tests/layertest.py --keep DIR simpan project + PNG tiap kasus di DIR (untuk diperiksa visual)
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from common import find_three, launch_browser, open_player, save_json, start_server  # noqa: E402

META = """export const meta = { mode: '3d', camera: { handheld: { amp: 0, rot: 0 } }, grade: { vignette: 0 },
  world: { sky: { top: '#808080', bottom: '#808080' }, ambient: 0.9, shadow: %(shadow)s } };
const RED = { shirt: '#ff0000', shirtShade: false };
"""

# body(S) → kode adegan; expect → nama aturan warna di tengah layar
CASES = {
    "char_on_floor": ("""
  const { W, cam, props } = S;
  props.room(W, { w: 8, d: 8, h: 3, floor: '#c9b28c', floorStyle: 'wood' });
  W.character({ pos: [0, 0, 0], yaw: 0, style: RED });
  cam.shot(0, { target: [0, 0.8, 0], yaw: 20, pitch: 40, dist: 3.2 });
  cam.shot(S.duration + 1, { target: [0, 0.8, 0], yaw: 20, pitch: 40, dist: 3.2 });""", "red", 0.22),
    "cylinder_solid": ("""
  const { W, cam } = S;
  W.cylinder({ r: 1, h: 3, anchor: 'center', rot: [0, 0, 90], pos: [0, 1.2, 0], color: '#ffffff', emissive: true, sides: 20 });
  W.box({ size: [0.6, 0.6, 0.6], anchor: 'center', pos: [0, 1.2, 0], color: '#00ff00', emissive: true });
  cam.shot(0, { target: [0, 1.2, 0], yaw: 10, pitch: 8, dist: 6 });
  cam.shot(S.duration + 1, { target: [0, 1.2, 0], yaw: 10, pitch: 8, dist: 6 });""", "white", 0),
    "sphere_solid": ("""
  const { W, cam } = S;
  W.sphere({ r: 1, pos: [0, 1.2, 0], color: '#ffffff', emissive: true, wSeg: 18, hSeg: 12 });
  W.box({ size: [0.6, 0.6, 0.6], anchor: 'center', pos: [0, 1.2, 0], color: '#00ff00', emissive: true });
  cam.shot(0, { target: [0, 1.2, 0], yaw: -15, pitch: 12, dist: 6 });
  cam.shot(S.duration + 1, { target: [0, 1.2, 0], yaw: -15, pitch: 12, dist: 6 });""", "white", 0),
    "occluder_front": ("""
  const { W, cam, props } = S;
  props.room(W, { w: 8, d: 8, h: 3 });
  W.character({ pos: [0, 0, 0], yaw: 0, style: RED });
  W.box({ size: [1.4, 0.9, 0.3], pos: [0, 0, 0.6], color: '#0000ff', emissive: true });
  cam.shot(0, { target: [0, 0.45, 0.75], yaw: 0, pitch: 4, dist: 3 });
  cam.shot(S.duration + 1, { target: [0, 0.45, 0.75], yaw: 0, pitch: 4, dist: 3 });""", "blue", 0.22),
    "char_behind_wall": ("""
  const { W, cam, props } = S;
  props.room(W, { w: 8, d: 8, h: 3 });
  W.character({ pos: [0, 0, -1.2], yaw: 0, style: RED });
  W.wall({ from: [-2.5, 0], to: [2.5, 0], h: 3, color: '#0050ff', texture: (ctx, t, o, w, h) => { ctx.fillStyle = '#0050ff'; ctx.fillRect(0, 0, w, h); } });
  cam.shot(0, { target: [0, 0.85, -1.2], yaw: 0, pitch: 5, dist: 4.5 });
  cam.shot(S.duration + 1, { target: [0, 0.85, -1.2], yaw: 0, pitch: 5, dist: 4.5 });""", "blue", 0.22),
    "char_over_decal": ("""
  const { W, cam, props } = S;
  const r = props.room(W, { w: 6, d: 6, h: 3 });
  props.wallDecal(W, r.back, { x: 0, y: 0.2, size: [2.4, 2.4], draw: (ctx) => { ctx.fillStyle = '#ffff00'; ctx.fillRect(-1.2, -2.4, 2.4, 2.4); } });
  W.character({ pos: [0, 0, -2.2], yaw: 0, style: RED });
  cam.shot(0, { target: [0, 0.82, -2.2], yaw: 0, pitch: 6, dist: 3.2 });
  cam.shot(S.duration + 1, { target: [0, 0.82, -2.2], yaw: 0, pitch: 6, dist: 3.2 });""", "red", 0.22),
    "char_far_on_floor": ("""
  const { W, cam, props } = S;
  props.room(W, { w: 8, d: 8, h: 3, floor: '#c9b28c', floorStyle: 'wood' });
  W.character({ pos: [0, 0, -3], yaw: 0, style: RED });
  cam.shot(0, { target: [0, 0.8, -3], yaw: 0, pitch: 40, dist: 4 });
  cam.shot(S.duration + 1, { target: [0, 0.8, -3], yaw: 0, pitch: 40, dist: 4 });""", "red", 0.22),
    "decal_bend_cylinder": ("""
  const { W, cam } = S;
  W.cylinder({ r: 0.6, h: 3, anchor: 'center', rot: [0, 0, 90], pos: [0, 1.2, 0], color: '#ffffff', emissive: true, sides: 48 });
  W.sprite({ mode: 'fixed', pos: [0, 1.2, 0.606], size: [1.0, 0.9], anchor: 'center', bend: { radius: 0.606, axis: 'x' },
    draw: (ctx) => { ctx.fillStyle = '#ff0000'; ctx.fillRect(-0.5, -0.9, 1.0, 0.9); } });
  cam.at(0, { pos: [0, 0.66, 3.228], target: [0, 1.651, 0.396], fov: 40 });
  cam.at(S.duration + 1, { pos: [0, 0.66, 3.228], target: [0, 1.651, 0.396], fov: 40 });""", "white", 0),
}

RULES = {
    "red": lambda c: c[0] > 140 and c[0] > c[1] + 70 and c[0] > c[2] + 70,
    "blue": lambda c: c[2] > 140 and c[2] > c[0] + 70,
    "white": lambda c: min(c) > 200,
}


def make_project(d: Path, backend: str) -> Path:
    p = d / f"layer_{backend}"
    (p / "scenes").mkdir(parents=True, exist_ok=True)
    (p / "audio").mkdir(exist_ok=True)
    import subprocess
    n = len(CASES)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"anullsrc=r=44100:cl=mono", "-t", str(n), "-c:a", "libmp3lame", str(p / "audio/narration.mp3")], check=True)
    save_json(p / "words.json", [])
    scenes = []
    for i, (name, (body, _, shadow)) in enumerate(CASES.items()):
        (p / "scenes" / f"{name}.js").write_text(META % {"shadow": shadow} + "export default function (S) {" + body + "\n}\n", encoding="utf-8")
        scenes.append({"id": name, "file": f"scenes/{name}.js", "start": float(i), "transition": {"type": "cut"}})
    save_json(p / "storyboard.json", {"title": "layertest", "fps": 30, "aspect": "9:16", "resolution": "720p", "audio": "audio/narration.mp3",
                                       "backend3d": backend, "captionStyle": {"enabled": False}, "grade": {"vignette": 0}, "scenes": scenes})
    subprocess.run([sys.executable, str(ROOT / "scripts/timeline.py"), "build", str(p)], check=True, capture_output=True)
    return p


def center_color(data_url: str, keep: Path | None, tag: str):
    from PIL import Image
    import numpy as np
    img = Image.open(io.BytesIO(base64.b64decode(data_url.split(",", 1)[1]))).convert("RGB")
    if keep:
        img.save(keep / f"{tag}.png")
    a = np.asarray(img).astype(float)
    h, w = a.shape[:2]
    patch = a[h // 2 - 4:h // 2 + 5, w // 2 - 4:w // 2 + 5].reshape(-1, 3)
    return [int(v) for v in np.median(patch, axis=0)]


def run_layertest(work: Path, require_three: bool = False, keep: bool = False) -> dict:
    from playwright.sync_api import sync_playwright
    res = {"backends": {}, "ok": True, "errors": []}
    backends = ["lite"] + (["three"] if (find_three() or require_three) else [])
    for be in backends:
        p = make_project(work, be)
        srv, port = start_server(p)
        out = {}
        try:
            with sync_playwright() as pw:
                br = launch_browser(pw)
                page, info, logs = open_player(br, port)
                for i, (name, (_, rule, _s)) in enumerate(CASES.items()):
                    try:
                        frame = i * 30 + 15  # tengah adegan
                        c = center_color(page.evaluate(f"() => window.__frame({frame}, 0.95)"), work if keep else None, f"{be}_{name}")
                        used = page.evaluate(f"() => (window.__state.scenes.find(s => s.sc.id === '{name}')?.inst?.backend) || '?'")
                        ok = RULES[rule](c) and (used == be or be == "lite")
                        out[name] = {"ok": ok, "expect": rule, "center_rgb": c, "backend": used}
                        if not ok:
                            res["ok"] = False
                    except Exception as e:
                        out[name] = {"ok": False, "error": str(e)[:200]}
                        res["ok"] = False
                        res["errors"].append(f"{be}/{name}: {e} | {logs[-3:]}")
                br.close()
        finally:
            srv.shutdown()
        res["backends"][be] = out
    if require_three and "three" not in res["backends"]:
        res["ok"] = False
        res["errors"].append("three.js tidak tersedia")
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--three", action="store_true")
    ap.add_argument("--keep", default=None)
    a = ap.parse_args()
    if a.keep:
        work = Path(a.keep).resolve(); work.mkdir(parents=True, exist_ok=True)
        res = run_layertest(work, require_three=a.three, keep=True)
    else:
        with tempfile.TemporaryDirectory() as td:
            res = run_layertest(Path(td), require_three=a.three)
    print(json.dumps(res, indent=2))
    sys.exit(0 if res["ok"] else 1)


if __name__ == "__main__":
    main()
