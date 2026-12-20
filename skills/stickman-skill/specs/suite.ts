#!/usr/bin/env python3
"""Self-test fondasi teknis: engine 2D, engine 3D Lite, engine 3D Three.js (bila tersedia),
pergerakan kamera, sinkronisasi audio (timeline + caption), 3 rasio, ekspor MP4 + QC.

  python specs/selftest.py            uji lengkap (720p, beberapa detik)
  python specs/selftest.py --three    wajibkan backend Three.js (gagal bila tidak tersedia) — dipakai CI
  python specs/selftest.py --keep DIR simpan project uji di DIR

Termasuk uji layer/occlusion (specs/layertest.py) kecuali mode cepat.
Mode hanya dinyatakan lulus bila frame benar-benar ter-render dan berbeda dari frame kosong.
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
sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import find_three, launch_browser, open_player, save_json, start_server  # noqa: E402

SCENE_2D = """export const meta = { mode: '2d' };
export default function (S) {
  const L = S.layer({ parallax: 1 });
  L.draw((ctx) => { S.props2d.ground2d(ctx, 300); S.props2d.house2d(ctx, 0, 300); });
  const c = L.character({ pos: [-250, 330], style: { shirt: '#e0503a' } });
  c.act([{ t: 0, pose: 'walk', speed: 1.5 }]); c.move([{ t: 0, v: [-250, 330] }, { t: S.duration, v: [150, 330] }]); c.turn([{ t: 0, v: 90 }]);
  S.cam.shot(0, { x: 0, y: 0, zoom: 1 }); S.cam.shot(S.duration, { x: 0, y: 100, zoom: 1.5 });
}"""

SCENE_3D = """export const meta = { mode: '3d', world: { sky: { top: '#9fd0ff', bottom: '#eaf6ff' } } };
export default function (S) {
  const { W, cam, props } = S;
  const r = props.room(W, { w: 6, d: 6, h: 3 });
  props.windowOn(W, r.back, { x: 1, y: 1, size: [1.2, 1.1] });
  props.couch(W, { pos: [0, 0, -2.2] });
  const h = W.character({ pos: [0, 0, 0], yaw: 30, style: { shirt: '#2fa39a', hat: 'cap' } });
  h.act([{ t: 0, pose: 'wave' }]); h.talk([[0, S.duration]]);
  W.particles({ origin: [0, 1.5, 0], spread: [2, 1, 2], count: 30, velocity: [0, 0.3, 0], gravity: 0 });
  cam.shot(0, { target: h, yaw: -40, pitch: 10, dist: 3.5 });
  cam.shot(S.duration, { target: h, yaw: 40, pitch: 5, dist: 2.2 });
}"""


def make_project(d: Path, backend: str) -> Path:
    p = d / f"proj_{backend}"
    (p / "scenes").mkdir(parents=True, exist_ok=True)
    (p / "audio").mkdir(exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=3", "-c:a", "libmp3lame", str(p / "audio/narration.mp3")], check=True)
    words = [{"i": i, "text": w, "start": 0.2 + i * 0.4, "end": 0.5 + i * 0.4} for i, w in enumerate("Ini uji sinkron narasi dan kamera bergerak.".split())]
    save_json(p / "words.json", words)
    (p / "scenes/a.js").write_text(SCENE_3D)
    (p / "scenes/b.js").write_text(SCENE_2D)
    save_json(p / "storyboard.json", {"title": "selftest", "fps": 30, "aspect": "9:16", "resolution": "720p", "audio": "audio/narration.mp3", "backend3d": backend,
                                       "scenes": [{"id": "a", "file": "scenes/a.js", "startWord": 0}, {"id": "b", "file": "scenes/b.js", "start": 1.6, "mode": "2d", "transition": {"type": "whip", "dur": 0.3}}]})
    py = sys.executable
    subprocess.run([py, str(ROOT / "pipeline/timeline.py"), "captions", str(p)], check=True, capture_output=True)
    subprocess.run([py, str(ROOT / "pipeline/timeline.py"), "build", str(p)], check=True, capture_output=True)
    return p


def frame_stats(data_url: str):
    from PIL import Image
    import numpy as np
    im = np.asarray(Image.open(io.BytesIO(base64.b64decode(data_url.split(",", 1)[1]))).convert("RGB")).astype(float)
    return float(im.std()), im


def run_selftest(work: Path, quick: bool = False, require_three: bool = False) -> dict:
    from playwright.sync_api import sync_playwright
    res = {"2d": False, "lite3d": False, "three": False, "camera_motion": False, "aspects": {}, "export_mp4": False, "audio_sync": False, "errors": []}
    backends = ["lite"] + (["three"] if (find_three() or require_three) else [])
    for be in backends:
        p = make_project(work, be)
        srv, port = start_server(p)
        try:
            with sync_playwright() as pw:
                br = launch_browser(pw)
                page, info, logs = open_player(br, port)
                try:
                    a0 = page.evaluate("() => window.__frame(6, 0.9)")
                    used = page.evaluate("() => window.__state.scenes[0].inst.backend")
                    a1 = page.evaluate("() => window.__frame(40, 0.9)")
                    b0 = page.evaluate("() => window.__frame(70, 0.9)")
                    s0, i0 = frame_stats(a0); s1, i1 = frame_stats(a1); sb, _ = frame_stats(b0)
                    moved = float(abs(i0 - i1).mean())
                    ok3d = s0 > 10 and used == be
                    if be == "lite": res["lite3d"] = ok3d
                    else: res["three"] = ok3d
                    res["2d"] = res["2d"] or sb > 10
                    res["camera_motion"] = res["camera_motion"] or moved > 3
                    if be == "three" and used != "three":
                        res["errors"].append(f"three diminta tetapi dipakai {used}: {[l for l in logs if 'three' in l.lower()][:2]}")
                except Exception as e:
                    res["errors"].append(f"{be}: {e} | {logs[-5:]}")
                if be == "lite" and not quick:
                    for asp in ("16:9", "1:1"):
                        try:
                            w, h = {"16:9": (1280, 720), "1:1": (720, 720)}[asp]
                            pg2, _, _ = open_player(br, port, w, h)
                            st, im = frame_stats(pg2.evaluate("() => window.__frame(20, 0.9)"))
                            res["aspects"][asp] = st > 10 and im.shape[1] == w and im.shape[0] == h
                        except Exception as e:
                            res["aspects"][asp] = False; res["errors"].append(f"aspect {asp}: {e}")
                    res["aspects"]["9:16"] = res["lite3d"]
                br.close()
        finally:
            srv.shutdown()
        if be == "lite":
            py = sys.executable
            r1 = subprocess.run([py, str(ROOT / "pipeline/render.py"), str(p)], capture_output=True, text=True)
            r2 = subprocess.run([py, str(ROOT / "pipeline/encode.py"), str(p)], capture_output=True, text=True)
            r3 = subprocess.run([py, str(ROOT / "pipeline/qc.py"), str(p)], capture_output=True, text=True)
            try:
                rep = json.loads(r3.stdout)
                res["export_mp4"] = r1.returncode == 0 and r2.returncode == 0 and rep["info"]["codec"] == "h264"
                res["audio_sync"] = rep["ok"] and rep["info"]["audio_streams"] == 1
                res["qc"] = {"ok": rep["ok"], "issues": rep["issues"]}
            except Exception as e:
                res["errors"].append(f"render/encode/qc: {e} {r1.stderr[-300:]} {r2.stderr[-300:]} {r3.stdout[-300:]}")
    if not quick:
        try:
            from layertest import run_layertest
            lt = run_layertest(work / "layers", require_three=require_three)
            res["layers"] = lt["ok"]
            res["layer_cases"] = {be: {k: v.get("ok") for k, v in o.items()} for be, o in lt["backends"].items()}
            if not lt["ok"]:
                res["errors"].append(f"layertest gagal: {res['layer_cases']} {lt['errors'][:2]}")
            from sharptest import run_sharp
            sh = run_sharp(work / "sharp", require_three=require_three)
            res["sharp"] = sh["ok"]
            res["sharp_cases"] = {be: {k: v["edge_px"] for k, v in o.items()} for be, o in sh["backends"].items()}
            if not sh["ok"]:
                res["errors"].append(f"sharptest (buram) gagal: {res['sharp_cases']}")
            from gaittest import run_gait
            gt = run_gait()
            res["gait"] = gt["ok"]
            if not gt["ok"]:
                res["errors"].append(f"gaittest (jalan melayang/meluncur) gagal: {gt}")
            from holdtest import run_hold
            ht = run_hold()
            res["hold"] = ht["ok"]
            if not ht["ok"]:
                res["errors"].append(f"holdtest (tangan memegang/meraih, papan, kepala/rambut) gagal: {ht}")
            from perftest import run_perf
            pf = run_perf(work / "perf", require_three=require_three)
            res["perf"] = pf["ok"]
            res["perf_sec_per_frame"] = {be: v["sec_per_frame"] for be, v in pf["backends"].items()}
            if not pf["ok"]:
                res["errors"].append(f"perftest (render terlalu lambat) gagal: {res['perf_sec_per_frame']}")
            if find_three():
                from layercompare import run_compare
                lc = run_compare(work / "compare", n=20, seed=5)
                res["layer_compare"] = lc.get("summary")
                if not lc["ok"]:
                    res["layers"] = False
                    res["errors"].append(f"layercompare (layer terbalik) gagal: {lc.get('summary')}")
            from layerfuzz import run_fuzz
            fz = run_fuzz(work / "fuzz", n=40, seed=7, require_three=require_three)
            res["layer_fuzz"] = {be: f"{v['passed']}/{v['total']}" for be, v in fz["backends"].items()}
            if not fz["ok"]:
                res["layers"] = False
                res["errors"].append(f"layerfuzz gagal: {[(be, v['fails'][:3]) for be, v in fz['backends'].items() if v['fails']]}")
        except Exception as e:
            res["layers"] = False; res["errors"].append(f"layertest: {e}")
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--three", action="store_true")
    ap.add_argument("--keep", default=None)
    a = ap.parse_args()
    if a.keep:
        work = Path(a.keep).resolve(); work.mkdir(parents=True, exist_ok=True)
        res = run_selftest(work, require_three=a.three)
    else:
        with tempfile.TemporaryDirectory() as td:
            res = run_selftest(Path(td), require_three=a.three)
    print(json.dumps(res, indent=2))
    ok = res["2d"] and res["lite3d"] and res["export_mp4"] and res["audio_sync"] and res.get("layers", True) and res.get("sharp", True) and res.get("perf", True) and res.get("gait", True) and res.get("hold", True) and (res["three"] or not a.three)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
