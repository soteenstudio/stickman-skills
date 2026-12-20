#!/usr/bin/env python3
"""Uji layer SELURUH LAYAR: Lite3D dibandingkan dengan Three.js (depth buffer GPU = jawaban benar per piksel).

Adegan acak yang sama (lantai, dinding, sekat, kotak, silinder, bola, karakter, penghalang di jalur pandang;
lihat tests/layerfuzz.py) dirender di kedua backend dengan warna datar unik per objek. Setiap piksel dikelaskan ke
objek terdekat warnanya; piksel di dekat tepi warna (≤ 3 px, antialias/outline) diabaikan. Persentase piksel yang
objeknya BERBEDA = kesalahan urutan gambar (objek menutupi objek yang seharusnya di depannya).

  python tests/layercompare.py [--n 40 --seed 5] [--keep DIR] [--max-err 0.5]

Lulus bila setiap kasus salah ≤ --max-err persen piksel. Membutuhkan three.js (dipakai sebagai acuan).
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import math
import random
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "scripts")); sys.path.insert(0, str(HERE))
from common import find_three, launch_browser, open_player, start_server  # noqa: E402
import layerfuzz as LF  # noqa: E402


def gen_cases(n, seed):
    """Kasus acak dari generator layerfuzz, kamera dibatasi |pitch| ≤ 38° (tampilan karakter sama di kedua backend)."""
    rng = random.Random(seed)
    out = []
    while len(out) < n:
        c = LF.gen_case(rng, len(out))
        o, P = c["cam"], c["P"]
        if o[1] < 0.15 or o[2] < -4.8 or abs(o[0]) > 6.8 or abs(o[2]) > 6.8:
            continue
        ok = True
        for ob in c["objs"]:
            if ob["kind"] == "char":
                ang = math.degrees(math.atan2(abs(o[1] - 0.9), math.hypot(o[0] - ob["pos"][0], o[2] - ob["pos"][2])))
                if ang > 38:
                    ok = False
            if ob["kind"] == "box" and all(ob["min"][i] - 0.15 < o[i] < ob["max"][i] + 0.15 for i in range(3)):
                ok = False
            if ob["kind"] == "sphere" and math.dist(o, ob["c"]) < ob["r"] + 0.15:
                ok = False
            if ob["kind"] == "cyl":
                ai = 1 if ob["axis"] == "y" else 0; pi = [i for i in range(3) if i != ai]
                if abs(o[ai] - ob["c"][ai]) < ob["h"] / 2 + 0.15 and math.hypot(o[pi[0]] - ob["c"][pi[0]], o[pi[1]] - ob["c"][pi[1]]) < ob["r"] + 0.15:
                    ok = False
        if not ok:
            continue
        c["idx"] = len(out)
        out.append(c)
    return out


def classify(img, cols):
    import numpy as np
    a = np.asarray(img).astype(np.int32)
    pal = np.array([LF.hexrgb(c) for c in cols] + [(0, 0, 0), (255, 255, 255), (238, 238, 238)], dtype=np.int32)
    d = ((a[:, :, None, :] - pal[None, None, :, :]) ** 2).sum(-1)
    cls = d.argmin(-1)
    far = d.min(-1) > 60 ** 2
    cls[far] = -1
    return cls, len(cols)


def compare(img_l, img_t, cols):
    import numpy as np
    cl, nc = classify(img_l, cols)
    ct, _ = classify(img_t, cols)
    # abaikan piksel karakter-detail (hitam/putih/abu wajah) dan piksel dekat tepi kelas (antialias/outline)
    def edge(c):
        e = np.zeros_like(c, dtype=bool)
        e[1:, :] |= c[1:, :] != c[:-1, :]; e[:-1, :] |= c[1:, :] != c[:-1, :]
        e[:, 1:] |= c[:, 1:] != c[:, :-1]; e[:, :-1] |= c[:, 1:] != c[:, :-1]
        for _ in range(3):
            e2 = e.copy(); e2[1:, :] |= e[:-1, :]; e2[:-1, :] |= e[1:, :]; e2[:, 1:] |= e[:, :-1]; e2[:, :-1] |= e[:, 1:]; e = e2
        return e
    mask = ~(edge(cl) | edge(ct)) & (cl >= 0) & (ct >= 0) & (cl < nc) & (ct < nc)
    wrong = mask & (cl != ct)
    return float(wrong.sum()) / max(1, mask.sum()) * 100.0, wrong


def render_all(work: Path, be: str, cases):
    from PIL import Image
    p = LF.make_project(work, be, cases)
    srv, port = start_server(p)
    imgs = []
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            br = launch_browser(pw)
            page, info, logs = open_player(br, port)
            for c in cases:
                url = page.evaluate(f"() => window.__frame({c['idx'] * 30 + 15}, 1.0)")
                imgs.append(Image.open(io.BytesIO(base64.b64decode(url.split(",", 1)[1]))).convert("RGB").resize((360, 640)))
            br.close()
    finally:
        srv.shutdown()
    return imgs


def run_compare(work: Path, n=40, seed=5, keep=False, max_err=0.5) -> dict:
    if not find_three():
        return {"ok": False, "errors": ["three.js tidak tersedia (dibutuhkan sebagai acuan)"]}
    from PIL import Image
    import numpy as np
    cases = gen_cases(n, seed)
    lite = render_all(work, "lite", cases)
    three = render_all(work, "three", cases)
    res = {"seed": seed, "n": len(cases), "max_err_pct": max_err, "cases": [], "ok": True}
    for c, il, it in zip(cases, lite, three):
        cols = [ob["color"] for ob in c["objs"]] + [LF.SKY]
        err, wrong = compare(il, it, cols)
        res["cases"].append({"case": c["idx"], "err_pct": round(err, 2)})
        if err > max_err:
            res["ok"] = False
            if keep:
                diff = np.asarray(il).copy(); diff[wrong] = [255, 0, 255]
                canvas = Image.new("RGB", (360 * 3, 640)); canvas.paste(il, (0, 0)); canvas.paste(it, (360, 0)); canvas.paste(Image.fromarray(diff), (720, 0))
                canvas.save(work / f"cmp_c{c['idx']:03d}.png")
    errs = [x["err_pct"] for x in res["cases"]]
    res["summary"] = {"rata2_err_pct": round(sum(errs) / len(errs), 3), "maks_err_pct": max(errs), "kasus_gagal": int(sum(e > max_err for e in errs))}
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=40)
    ap.add_argument("--seed", type=int, default=5)
    ap.add_argument("--keep", default=None)
    ap.add_argument("--max-err", type=float, default=0.5)
    a = ap.parse_args()
    if a.keep:
        work = Path(a.keep).resolve(); work.mkdir(parents=True, exist_ok=True)
        res = run_compare(work, a.n, a.seed, True, a.max_err)
    else:
        with tempfile.TemporaryDirectory() as td:
            res = run_compare(Path(td), a.n, a.seed, False, a.max_err)
    out = dict(res); out.pop("cases", None)
    print(json.dumps(out, indent=2))
    sys.exit(0 if res["ok"] else 1)


if __name__ == "__main__":
    main()
