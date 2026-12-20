#!/usr/bin/env python3
"""Uji ACAK akurasi layer/occlusion (fuzz) untuk Lite3D & Three.js.

Setiap kasus = adegan acak berisi lantai & dinding bertekstur (layer 0), kotak, silinder (tegak/rebah), bola,
dan karakter, dengan sudut kamera acak (tinggi/rendah/samping). Kamera selalu membidik satu titik pada satu objek.
Objek yang SEHARUSNYA terlihat di tengah layar dihitung secara matematis (raycast analitik di Python), lalu
dibandingkan dengan warna piksel hasil render. Kasus yang ambigu (sinar lewat dekat tepi objek) otomatis dibuang.

  python specs/layerfuzz.py [--n 60] [--seed 1] [--three] [--keep DIR]

Lulus bila semua kasus cocok. Kasus gagal dicetak lengkap (seed + indeks) agar bisa diulang.
Pengecualian terdokumentasi: Lite3D (painter's algorithm) tidak menjamin urutan benar bila DUA BENDA PADAT SALING
MENEMBUS di jalur pandang; kegagalan seperti itu dicatat di "known_limit_fails" (Three.js tetap wajib benar).
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import math
import random
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from common import find_three, launch_browser, open_player, save_json, start_server  # noqa: E402

PALETTE = ["#e6194b", "#3cb44b", "#ffe119", "#4363d8", "#f58231", "#911eb4", "#42d4f4", "#f032e6",
           "#bfef45", "#469990", "#9a6324", "#800000", "#000075", "#aaffc3", "#808000", "#ffd8b1"]
SKY = "#7f7f7f"
EPS_EDGE = 0.06   # sinar harus lewat ≥ 6 cm dari tepi objek yang terkena
EPS_DEPTH = 0.06  # dua permukaan yang hampir berimpit (< 6 cm) dianggap ambigu


def hexrgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


# ---------------- geometri & raycast ----------------
def sub(a, b): return (a[0] - b[0], a[1] - b[1], a[2] - b[2])
def add(a, b): return (a[0] + b[0], a[1] + b[1], a[2] + b[2])
def mul(a, k): return (a[0] * k, a[1] * k, a[2] * k)
def dot(a, b): return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
def norm(a):
    l = math.sqrt(dot(a, a)); return (a[0] / l, a[1] / l, a[2] / l)


def hit_box(o, d, b):
    """AABB; b = {min, max}. Kembalikan (t, jarak_ke_tepi) atau None."""
    tmin, tmax = -1e9, 1e9
    for i in range(3):
        if abs(d[i]) < 1e-12:
            if o[i] < b["min"][i] or o[i] > b["max"][i]:
                return None
            continue
        t1, t2 = (b["min"][i] - o[i]) / d[i], (b["max"][i] - o[i]) / d[i]
        tmin, tmax = max(tmin, min(t1, t2)), min(tmax, max(t1, t2))
    if tmax < max(tmin, 1e-6):
        return None
    t = tmin if tmin > 1e-6 else tmax
    p = add(o, mul(d, t))
    # jarak ke tepi = jarak terkecil ke batas pada dua sumbu selain sumbu face
    ds = [min(p[i] - b["min"][i], b["max"][i] - p[i]) for i in range(3)]
    ds.sort()
    return t, ds[1]


def hit_plane_rect(o, d, origin, n, u, v, hu, hv):
    """Persegi panjang: pusat origin, normal n, sumbu u/v, setengah ukuran hu/hv."""
    den = dot(d, n)
    if abs(den) < 1e-9:
        return None
    t = dot(sub(origin, o), n) / den
    if t <= 1e-6:
        return None
    p = sub(add(o, mul(d, t)), origin)
    a, b = dot(p, u), dot(p, v)
    if abs(a) > hu or abs(b) > hv:
        return None
    return t, min(hu - abs(a), hv - abs(b))


def hit_sphere(o, d, c, r):
    oc = sub(o, c); b = dot(oc, d); cc = dot(oc, oc) - r * r; disc = b * b - cc
    if disc < 0:
        return None
    s = math.sqrt(disc); t = -b - s
    if t <= 1e-6:
        t = -b + s
        if t <= 1e-6:
            return None
    # tepi = jarak tegak lurus sinar dari pusat dibanding r (siluet)
    edge = r - math.sqrt(max(0.0, dot(oc, oc) - b * b))
    return t, edge


def hit_cyl(o, d, c, r, h, axis):
    """Silinder tertutup, pusat c, sumbu 'y' atau 'x', panjang h."""
    ai = 1 if axis == "y" else 0
    pi = [i for i in range(3) if i != ai]
    best = None
    # sisi
    ox, oz = o[pi[0]] - c[pi[0]], o[pi[1]] - c[pi[1]]
    dx, dz = d[pi[0]], d[pi[1]]
    A = dx * dx + dz * dz
    if A > 1e-12:
        B = 2 * (ox * dx + oz * dz); C = ox * ox + oz * oz - r * r; disc = B * B - 4 * A * C
        if disc >= 0:
            for t in sorted([(-B - math.sqrt(disc)) / (2 * A), (-B + math.sqrt(disc)) / (2 * A)]):
                if t > 1e-6:
                    ya = o[ai] + d[ai] * t - c[ai]
                    if abs(ya) <= h / 2:
                        # siluet: jarak garis sinar (proyeksi 2D) ke pusat
                        cross = abs(ox * dz - oz * dx) / math.sqrt(A)
                        best = (t, min(h / 2 - abs(ya), r - cross)); break
    # tutup
    for sgn in (1, -1):
        if abs(d[ai]) < 1e-12:
            continue
        t = (c[ai] + sgn * h / 2 - o[ai]) / d[ai]
        if t <= 1e-6:
            continue
        p = add(o, mul(d, t))
        rr = math.hypot(p[pi[0]] - c[pi[0]], p[pi[1]] - c[pi[1]])
        if rr <= r and (best is None or t < best[0]):
            best = (t, r - rr)
    return best


def raycast(objs, o, d):
    hits = []
    for ob in objs:
        k = ob["kind"]
        if k == "box":
            hh = hit_box(o, d, ob)
        elif k == "sphere":
            hh = hit_sphere(o, d, ob["c"], ob["r"])
        elif k == "cyl":
            hh = hit_cyl(o, d, ob["c"], ob["r"], ob["h"], ob["axis"])
        elif k == "rect":
            hh = hit_plane_rect(o, d, ob["origin"], ob["n"], ob["u"], ob["v"], ob["hu"], ob["hv"])
        elif k == "char":
            # papan tegak menghadap kamera (sumbu Y) — hanya area baju (badan) yang diuji
            to = sub(o, ob["pos"]); n = norm((to[0], 0.0, to[2])); u = (n[2], 0.0, -n[0])
            hh = hit_plane_rect(o, d, (ob["pos"][0], ob["yc"], ob["pos"][2]), n, u, (0, 1, 0), ob["hw"], ob["hh"])
        else:
            hh = None
        if hh:
            hits.append((hh[0], hh[1], ob))
    hits.sort(key=lambda x: x[0])
    return hits


# ---------------- generator adegan acak ----------------
def gen_case(rng: random.Random, idx: int):
    cols = PALETTE[:]; rng.shuffle(cols)
    take = iter(cols)
    objs, js = [], []
    # lantai (layer 0, bertekstur)
    fc = next(take)
    objs.append({"kind": "rect", "name": "floor", "color": fc, "origin": (0, 0, 0), "n": (0, 1, 0), "u": (1, 0, 0), "v": (0, 0, 1), "hu": 7, "hv": 7})
    js.append(f"W.plane({{ size: [14, 14], seg: 4, color: '{fc}', emissive: true, texture: (c, t, o, w, h) => {{ c.fillStyle = '{fc}'; c.fillRect(0, 0, w, h); }} }});")
    # dinding belakang (layer 0)
    wc = next(take)
    objs.append({"kind": "rect", "name": "backwall", "color": wc, "origin": (0, 1.75, -5), "n": (0, 0, 1), "u": (1, 0, 0), "v": (0, 1, 0), "hu": 7, "hv": 1.75})
    js.append(f"W.wall({{ from: [-7, -5], to: [7, -5], h: 3.5, emissive: true, outline: false, color: '{wc}', texture: (c, t, o, w, h) => {{ c.fillStyle = '{wc}'; c.fillRect(0, 0, w, h); }} }});")
    # dinding sekat di tengah (kadang) — layer 0, bisa berada di DEPAN karakter
    if rng.random() < 0.5:
        pc = next(take); z = rng.uniform(-3.5, 1.5); x0 = rng.uniform(-3, 0); x1 = x0 + rng.uniform(1.0, 3.0); hh = rng.uniform(0.8, 2.6)
        objs.append({"kind": "rect", "name": "partition", "color": pc, "origin": ((x0 + x1) / 2, hh / 2, z), "n": (0, 0, 1), "u": (1, 0, 0), "v": (0, 1, 0), "hu": (x1 - x0) / 2, "hv": hh / 2})
        js.append(f"W.wall({{ from: [{x0:.3f}, {z:.3f}], to: [{x1:.3f}, {z:.3f}], h: {hh:.3f}, emissive: true, outline: false, color: '{pc}', texture: (c, t, o, w, h) => {{ c.fillStyle = '{pc}'; c.fillRect(0, 0, w, h); }} }});")
    # kotak
    for _ in range(rng.randint(1, 3)):
        bc = next(take); w, h, d = rng.uniform(0.3, 1.6), rng.uniform(0.3, 1.6), rng.uniform(0.3, 1.6)
        x, z = rng.uniform(-3, 3), rng.uniform(-4, 2); y0 = rng.choice([0.0, 0.0, rng.uniform(0.2, 1.0)])
        objs.append({"kind": "box", "name": "box", "color": bc, "min": (x - w / 2, y0, z - d / 2), "max": (x + w / 2, y0 + h, z + d / 2)})
        js.append(f"W.box({{ pos: [{x:.3f}, {y0:.3f}, {z:.3f}], size: [{w:.3f}, {h:.3f}, {d:.3f}], color: '{bc}', emissive: true, outline: false }});")
    # silinder (tegak / rebah sumbu X)
    if rng.random() < 0.8:
        cc = next(take); r = rng.uniform(0.25, 0.8); L = rng.uniform(0.6, 2.5); axis = rng.choice(["y", "x"])
        x, z = rng.uniform(-3, 3), rng.uniform(-4, 2); y = (L / 2 if axis == "y" else r) + rng.choice([0.0, rng.uniform(0, 0.8)])
        objs.append({"kind": "cyl", "name": "cyl", "color": cc, "c": (x, y, z), "r": r, "h": L, "axis": axis})
        rot = "[0, 0, 0]" if axis == "y" else "[0, 0, 90]"
        js.append(f"W.cylinder({{ pos: [{x:.3f}, {y:.3f}, {z:.3f}], r: {r:.3f}, h: {L:.3f}, anchor: 'center', rot: {rot}, sides: 32, color: '{cc}', emissive: true, outline: false }});")
    # bola
    if rng.random() < 0.6:
        sc = next(take); r = rng.uniform(0.25, 0.8); x, z = rng.uniform(-3, 3), rng.uniform(-4, 2); y = r + rng.choice([0.0, rng.uniform(0, 1.0)])
        objs.append({"kind": "sphere", "name": "sphere", "color": sc, "c": (x, y, z), "r": r})
        js.append(f"W.sphere({{ pos: [{x:.3f}, {y:.3f}, {z:.3f}], r: {r:.3f}, wSeg: 32, hSeg: 20, color: '{sc}', emissive: true, outline: false }});")
    # karakter
    chars = []
    for _ in range(rng.randint(1, 2)):
        hc = next(take); x, z = rng.uniform(-3, 3), rng.uniform(-4, 2)
        ob = {"kind": "char", "name": "char", "color": hc, "pos": (x, 0.0, z), "yc": 0.875, "hw": 0.1, "hh": 0.15}
        objs.append(ob); chars.append(ob)
        js.append(f"W.character({{ pos: [{x:.3f}, 0, {z:.3f}], yaw: {rng.choice([0, 30, -30, 90, -90, 180])}, shadow: false, style: {{ shirt: '{hc}', shirtShade: false }} }});")
    # target: titik pada salah satu objek non-cangkang (karakter lebih sering)
    pool = [ob for ob in objs if ob["name"] not in ("floor", "backwall", "partition")]
    tgt = rng.choice(chars + pool)
    if tgt["kind"] == "char":
        pitch = rng.uniform(-12, 45)
        k = 1 / max(0.74, math.cos(math.radians(abs(pitch))))  # kompensasi tinggi papan karakter (lihat three3d.js)
        tgt["yc"], tgt["hh"] = 0.875 * k, 0.15 * k
        P = (tgt["pos"][0], tgt["yc"], tgt["pos"][2])
    elif tgt["kind"] == "box":
        P = tuple((tgt["min"][i] + tgt["max"][i]) / 2 for i in range(3)); pitch = rng.uniform(-15, 65)
    else:
        P = tgt["c"]; pitch = rng.uniform(-15, 65)
    yaw = rng.uniform(-75, 75); dist = rng.uniform(2.2, 9.0)
    yr, pr = math.radians(yaw), math.radians(pitch)
    cam = (P[0] + math.sin(yr) * math.cos(pr) * dist, P[1] + math.sin(pr) * dist, P[2] + math.cos(yr) * math.cos(pr) * dist)
    # separuh kasus: sisipkan PENGHALANG tepat di jalur pandang (uji occlusion yang sebenarnya)
    if rng.random() < 0.55:
        f = rng.uniform(0.3, 0.7)
        Q = tuple(cam[i] + (P[i] - cam[i]) * f for i in range(3))
        kind = rng.choice(["box", "cyl", "sphere", "partition", "char"])
        oc = next(take)
        if kind == "box":
            s_ = rng.uniform(0.5, 1.1); y0 = max(0.0, Q[1] - s_ / 2)
            objs.append({"kind": "box", "name": "occ_box", "color": oc, "min": (Q[0] - s_ / 2, y0, Q[2] - s_ / 2), "max": (Q[0] + s_ / 2, y0 + s_, Q[2] + s_ / 2)})
            js.append(f"W.box({{ pos: [{Q[0]:.3f}, {y0:.3f}, {Q[2]:.3f}], size: [{s_:.3f}, {s_:.3f}, {s_:.3f}], color: '{oc}', emissive: true, outline: false }});")
        elif kind == "cyl":
            r = rng.uniform(0.3, 0.6); L = max(0.8, Q[1] * 2 + 0.6)
            objs.append({"kind": "cyl", "name": "occ_cyl", "color": oc, "c": (Q[0], L / 2, Q[2]), "r": r, "h": L, "axis": "y"})
            js.append(f"W.cylinder({{ pos: [{Q[0]:.3f}, {L / 2:.3f}, {Q[2]:.3f}], r: {r:.3f}, h: {L:.3f}, anchor: 'center', sides: 32, color: '{oc}', emissive: true, outline: false }});")
        elif kind == "sphere":
            r = rng.uniform(0.35, 0.7); cy = max(r, Q[1])
            objs.append({"kind": "sphere", "name": "occ_sphere", "color": oc, "c": (Q[0], cy, Q[2]), "r": r})
            js.append(f"W.sphere({{ pos: [{Q[0]:.3f}, {cy:.3f}, {Q[2]:.3f}], r: {r:.3f}, wSeg: 32, hSeg: 20, color: '{oc}', emissive: true, outline: false }});")
        elif kind == "partition":
            hd = norm((P[0] - cam[0], 0.0, P[2] - cam[2])); u = (hd[2], 0.0, -hd[0]); hw = rng.uniform(0.6, 1.5); hh = max(1.0, Q[1] + 0.6)
            a = (Q[0] - u[0] * hw, Q[2] - u[2] * hw); b = (Q[0] + u[0] * hw, Q[2] + u[2] * hw)
            objs.append({"kind": "rect", "name": "occ_partition", "color": oc, "origin": (Q[0], hh / 2, Q[2]), "n": hd, "u": u, "v": (0, 1, 0), "hu": hw, "hv": hh / 2})
            js.append(f"W.wall({{ from: [{a[0]:.3f}, {a[1]:.3f}], to: [{b[0]:.3f}, {b[1]:.3f}], h: {hh:.3f}, emissive: true, outline: false, color: '{oc}', texture: (c, t, o, w, h) => {{ c.fillStyle = '{oc}'; c.fillRect(0, 0, w, h); }} }});")
        else:
            k = 1 / max(0.74, math.cos(math.atan2(abs(cam[1] - 0.85), math.hypot(cam[0] - Q[0], cam[2] - Q[2]))))
            ob = {"kind": "char", "name": "occ_char", "color": oc, "pos": (Q[0], 0.0, Q[2]), "yc": 0.875 * k, "hw": 0.1, "hh": 0.15 * k}
            objs.append(ob)
            js.append(f"W.character({{ pos: [{Q[0]:.3f}, 0, {Q[2]:.3f}], yaw: 0, shadow: false, style: {{ shirt: '{oc}', shirtShade: false }} }});")
    return {"idx": idx, "objs": objs, "js": js, "P": P, "cam": cam, "yaw": yaw, "pitch": pitch, "dist": dist, "target": tgt["name"]}


def expected(case):
    """Warna yang harus terlihat, atau None bila kasus ambigu/tidak valid."""
    o, P = case["cam"], case["P"]
    if o[1] < 0.15 or o[2] < -4.8 or abs(o[0]) > 6.8 or abs(o[2]) > 6.8:
        return None
    for ob in case["objs"]:  # kamera di dalam objek padat
        if ob["kind"] == "box" and all(ob["min"][i] - 0.1 < o[i] < ob["max"][i] + 0.1 for i in range(3)):
            return None
        if ob["kind"] == "sphere" and math.dist(o, ob["c"]) < ob["r"] + 0.1:
            return None
        if ob["kind"] == "cyl":
            ai = 1 if ob["axis"] == "y" else 0; pi = [i for i in range(3) if i != ai]
            if abs(o[ai] - ob["c"][ai]) < ob["h"] / 2 + 0.1 and math.hypot(o[pi[0]] - ob["c"][pi[0]], o[pi[1]] - ob["c"][pi[1]]) < ob["r"] + 0.1:
                return None
    d = norm(sub(P, o))
    hits = raycast(case["objs"], o, d)
    if not hits:
        return SKY
    t0, edge, ob = hits[0]
    if edge < EPS_EDGE:
        return None
    if len(hits) > 1 and hits[1][0] - t0 < EPS_DEPTH and hits[1][2] is not ob:
        return None
    # karakter: hanya area baju yang dimodelkan. Bila sinar menembus siluet karakter (kepala/tangan/kaki)
    # sebelum t0 tetapi di luar area baju → ambigu (bisa kena tangan/kepala).
    for ch in case["objs"]:
        if ch["kind"] != "char" or ch is ob:
            continue
        to = sub(o, ch["pos"]); n = norm((to[0], 0.0, to[2])); u = (n[2], 0.0, -n[0])
        # tinggi tampil karakter membesar saat kamera menunduk/mendongak (Three.js: kompensasi; Lite3D: selalu tegak di layar)
        ang = math.atan2(abs(o[1] - 0.85), math.hypot(o[0] - ch["pos"][0], o[2] - ch["pos"][2]))
        kk = 1 / max(0.3, math.cos(ang))
        big = hit_plane_rect(o, d, (ch["pos"][0], 0.9 * kk, ch["pos"][2]), n, u, (0, 1, 0), 0.5, 0.9 * kk + 0.2)
        if big and big[0] < t0 + EPS_DEPTH:
            return None
    return ob["color"]


def aabb(ob):
    if ob["kind"] == "box":
        return ob["min"], ob["max"]
    if ob["kind"] == "sphere":
        c, r = ob["c"], ob["r"]; return tuple(v - r for v in c), tuple(v + r for v in c)
    if ob["kind"] == "cyl":
        c, r, h = ob["c"], ob["r"], ob["h"]; ai = 1 if ob["axis"] == "y" else 0
        ext = [r, r, r]; ext[ai] = h / 2
        return tuple(c[i] - ext[i] for i in range(3)), tuple(c[i] + ext[i] for i in range(3))
    return None


def interpenetrating_on_ray(case):
    """Dua benda padat yang saling menembus & sama-sama dilewati sinar → batas metode painter (Lite3D)."""
    o, P = case["cam"], case["P"]
    d = norm(sub(P, o))
    hit = [h[2] for h in raycast(case["objs"], o, d) if h[2]["kind"] in ("box", "sphere", "cyl")]
    for i in range(len(hit)):
        for j in range(i + 1, len(hit)):
            a, b = aabb(hit[i]), aabb(hit[j])
            if all(a[0][k] < b[1][k] and b[0][k] < a[1][k] for k in range(3)):
                return True
    return False


def build_cases(n, seed):
    rng = random.Random(seed)
    out = []
    tries = 0
    while len(out) < n and tries < n * 40:
        tries += 1
        c = gen_case(rng, len(out))
        e = expected(c)
        if e is None:
            continue
        c["expect"] = e
        c["interpenetrate"] = interpenetrating_on_ray(c)
        out.append(c)
    return out


SCENE = """export const meta = {{ mode: '3d', camera: {{ handheld: {{ amp: 0, rot: 0 }} }}, grade: {{ vignette: 0 }},
  world: {{ sky: {{ top: '{sky}', bottom: '{sky}' }}, ambient: 1, shadow: 0, outlineW: 0 }} }};
export default function (S) {{
  const {{ W, cam }} = S;
  {body}
  cam.at(0, {{ pos: [{cx:.4f}, {cy:.4f}, {cz:.4f}], target: [{px:.4f}, {py:.4f}, {pz:.4f}], fov: 45 }});
  cam.at(S.duration + 1, {{ pos: [{cx:.4f}, {cy:.4f}, {cz:.4f}], target: [{px:.4f}, {py:.4f}, {pz:.4f}], fov: 45 }});
}}
"""


def make_project(d: Path, backend: str, cases) -> Path:
    p = d / f"fuzz_{backend}"
    (p / "scenes").mkdir(parents=True, exist_ok=True)
    (p / "audio").mkdir(exist_ok=True)
    n = len(cases)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", str(n), "-c:a", "libmp3lame", str(p / "audio/narration.mp3")], check=True)
    save_json(p / "words.json", [])
    scenes = []
    for c in cases:
        name = f"c{c['idx']:03d}"
        (p / "scenes" / f"{name}.js").write_text(SCENE.format(sky=SKY, body="\n  ".join(c["js"]), cx=c["cam"][0], cy=c["cam"][1], cz=c["cam"][2], px=c["P"][0], py=c["P"][1], pz=c["P"][2]), encoding="utf-8")
        scenes.append({"id": name, "file": f"scenes/{name}.js", "start": float(c["idx"]), "transition": {"type": "cut"}})
    save_json(p / "storyboard.json", {"title": "layerfuzz", "fps": 30, "aspect": "9:16", "resolution": "720p", "audio": "audio/narration.mp3",
                                       "backend3d": backend, "captionStyle": {"enabled": False}, "grade": {"vignette": 0}, "scenes": scenes})
    subprocess.run([sys.executable, str(ROOT / "pipeline/timeline.py"), "build", str(p)], check=True, capture_output=True)
    return p


def classify(rgb, cols):
    best, bd = None, 1e9
    for c in cols:
        r = hexrgb(c); dd = math.dist(rgb, r)
        if dd < bd:
            best, bd = c, dd
    return best, bd


def run_fuzz(work: Path, n=60, seed=1, require_three=False, keep=False) -> dict:
    from PIL import Image
    import numpy as np
    from playwright.sync_api import sync_playwright
    cases = build_cases(n, seed)
    res = {"seed": seed, "n": len(cases), "backends": {}, "ok": True, "errors": []}
    backends = ["lite"] + (["three"] if (find_three() or require_three) else [])
    for be in backends:
        p = make_project(work, be, cases)
        srv, port = start_server(p)
        fails, limits = [], []
        try:
            with sync_playwright() as pw:
                br = launch_browser(pw)
                page, info, logs = open_player(br, port)
                for c in cases:
                    url = page.evaluate(f"() => window.__frame({c['idx'] * 30 + 15}, 0.95)")
                    img = Image.open(io.BytesIO(base64.b64decode(url.split(",", 1)[1]))).convert("RGB")
                    a = np.asarray(img).astype(float); h, w = a.shape[:2]
                    rgb = tuple(np.median(a[h // 2 - 2:h // 2 + 3, w // 2 - 2:w // 2 + 3].reshape(-1, 3), axis=0))
                    cols = [ob["color"] for ob in c["objs"]] + [SKY]
                    got, dist = classify(rgb, cols)
                    if got != c["expect"]:
                        names = {ob["color"]: ob["name"] for ob in c["objs"]}; names[SKY] = "sky"
                        bucket = limits if (be == "lite" and c["interpenetrate"]) else fails
                        bucket.append({"case": c["idx"], "expect": names.get(c["expect"]), "got": names.get(got), "rgb": [int(v) for v in rgb],
                                      "target": c["target"], "pitch": round(c["pitch"], 1), "yaw": round(c["yaw"], 1), "dist": round(c["dist"], 2)})
                        if keep:
                            img.save(work / f"{be}_fail_c{c['idx']:03d}.png")
                br.close()
        finally:
            srv.shutdown()
        res["backends"][be] = {"passed": len(cases) - len(fails) - len(limits), "total": len(cases), "fails": fails,
                               "interpenetration_cases": sum(1 for c in cases if c["interpenetrate"]),
                               "known_limit_fails": limits}
        if fails:
            res["ok"] = False
    if require_three and "three" not in res["backends"]:
        res["ok"] = False; res["errors"].append("three.js tidak tersedia")
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=60)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--three", action="store_true")
    ap.add_argument("--keep", default=None)
    a = ap.parse_args()
    if a.keep:
        work = Path(a.keep).resolve(); work.mkdir(parents=True, exist_ok=True)
        res = run_fuzz(work, a.n, a.seed, a.three, keep=True)
    else:
        with tempfile.TemporaryDirectory() as td:
            res = run_fuzz(Path(td), a.n, a.seed, a.three)
    print(json.dumps(res, indent=2))
    sys.exit(0 if res["ok"] else 1)


if __name__ == "__main__":
    main()
