"""Renderer Blender Eevee (semi-realistis) untuk adegan 3D Stickman Skill (SoTeen Studio).

Dijalankan OLEH Blender (bukan Python biasa), dipanggil otomatis oleh scripts/blender_bridge.py:

  blender -b --factory-startup -P blender_render.py -- <dump.json>

dump.json dibuat dari adegan yang sama di Chromium (engine/3d/blender_export.js):
  static  : mesh (verts/faces/uv/warna), hint material, tekstur kanvas (PNG), langit, cahaya, partikel, karakter
  frames  : per frame global → matriks objek yang berubah, kamera, gambar papan karakter/sprite, posisi partikel
Hasil: <outDir>/f<frame 6 digit>.jpg (lapisan 3D saja; caption/transisi/grading digambar runtime Chromium).

Gaya: lingkungan semi-realistis (PBR, bayangan lembut, GI cepat, AO, bloom, depth of field, kabut mist) dengan
karakter stickman 2D bergaris tegas sebagai papan menghadap kamera — seperti referensi user.
Mendukung Blender 4.2+ (Eevee Next). Teruji di Blender 5.3.
"""
import json
import math
import os
import sys
import time

import bpy
from mathutils import Matrix, Vector

ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
DUMP = json.load(open(ARGV[0], encoding="utf-8"))
BASE = os.path.dirname(os.path.abspath(ARGV[0]))
IMG_DIR = os.path.join(BASE, DUMP.get("imgDir", "img"))
OUT_DIR = DUMP["outDir"]
ST = DUMP["static"]
OPTS = {**(DUMP.get("globalOpts") or {}), **(ST.get("opts") or {})}  # storyboard.blender ← meta.blender adegan
if os.environ.get("SA_BLENDER_OPTS"):  # debug/eksperimen: JSON yang menimpa opsi
    OPTS.update(json.loads(os.environ["SA_BLENDER_OPTS"]))
ENV = ST["env"]
Q = DUMP.get("quality", "normal")  # draft | normal | high
ROOT = Matrix.Rotation(math.radians(90), 4, "X")  # engine Y-atas → Blender Z-atas
V5 = bpy.app.version >= (5, 0, 0)


def log(*a):
    print("[blender]", *a, flush=True)


def srgb_to_lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_rgb(h, lin=True):
    h = (h or "#cccccc").strip()
    if h.startswith("rgb"):
        nums = [float(x) for x in h[h.index("(") + 1:h.index(")")].split(",")[:3]]
        r, g, b = [n / 255 for n in nums]
    else:
        h = h.lstrip("#")
        if len(h) == 3:
            h = "".join(ch * 2 for ch in h)
        r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    return tuple(srgb_to_lin(x) for x in (r, g, b)) if lin else (r, g, b)


def M(rows):
    return Matrix([rows[0:4], rows[4:8], rows[8:12], rows[12:16]])


# ---------------------------------------------------------------- scene & render settings
def setup_scene():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    sc = bpy.context.scene
    engines = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
    sc.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engines else "BLENDER_EEVEE"
    sc.render.resolution_x, sc.render.resolution_y = DUMP["width"], DUMP["height"]
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = "JPEG"
    sc.render.image_settings.quality = 95
    sc.render.film_transparent = False
    sc.render.use_lock_interface = True
    # Khronos PBR Neutral: warna tetap cerah & saturasi terjaga (diuji: AgX membuat warna kusam untuk gaya ini).
    # Saturasi & kontras ditambah di compositor (opsi `saturation`, `contrast`) agar senada referensi yang "nendang".
    views = [OPTS["view"]] if OPTS.get("view") else []
    for view in views + ["Khronos PBR Neutral", "Standard"]:
        try:
            sc.view_settings.view_transform = view
            break
        except Exception:
            continue
    looks = [OPTS["look"]] if OPTS.get("look") else []
    if sc.view_settings.view_transform == "AgX":
        looks += ["AgX - Punchy", "Punchy", "AgX - Medium High Contrast", "Medium High Contrast"]
    for look in looks + ["None"]:
        try:
            sc.view_settings.look = look
            break
        except Exception:
            continue
    sc.view_settings.exposure = float(OPTS.get("exposure", 0.0))
    ee = sc.eevee
    samples = {"draft": 12, "normal": 32, "high": 64}.get(Q, 32)
    ee.taa_render_samples = int(OPTS.get("samples", samples))
    for k, v in (("use_shadows", True), ("use_raytracing", Q != "draft"), ("use_fast_gi", True),
                 ("shadow_ray_count", 2 if Q != "draft" else 1), ("shadow_step_count", 8 if Q == "high" else 6),
                 ("use_volumetric_shadows", False)):
        if hasattr(ee, k):
            try:
                setattr(ee, k, v)
            except Exception:
                pass
    if hasattr(ee, "fast_gi_method"):
        try:
            ee.fast_gi_method = "GLOBAL_ILLUMINATION"
        except Exception:
            pass
    if hasattr(ee, "fast_gi_distance"):
        ee.fast_gi_distance = 2.5
    try:
        ee.ray_tracing_options.resolution_scale = "1" if Q == "high" else "2"
        ee.ray_tracing_options.trace_max_roughness = 0.6
        ee.ray_tracing_method = "SCREEN"
    except Exception:
        pass
    return sc


# ---------------------------------------------------------------- node helpers
def nodes_of(mat):
    mat.use_nodes = True
    nt = mat.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    return nt, nt.nodes, nt.links


def sock(node, name, idx=0):
    """Socket input/output berdasarkan nama (aman lintas versi)."""
    for s in node.inputs:
        if s.name == name:
            return s
    return node.inputs[idx]


def principled(nodes):
    p = nodes.new("ShaderNodeBsdfPrincipled")
    return p


def set_in(node, name, value):
    for s in node.inputs:
        if s.name == name:
            try:
                s.default_value = value
            except Exception:
                pass
            return s
    return None


def mat_common(mat, two_sided=True, blend=False):
    mat.use_backface_culling = not two_sided
    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "BLENDED" if blend else "DITHERED"
    if hasattr(mat, "use_transparent_shadow"):
        mat.use_transparent_shadow = True


# ---------------------------------------------------------------- preset material PBR (hint `mat`)
# rough/metal = PBR dasar · bump/var = relief & variasi warna · rv = variasi roughness (sidik jari, aus) · pat = pola
# coat = lapisan bening (clearcoat cat mobil) · flake = serpih metalik · aniso = logam brushed · trans = kaca/air
PRESETS = {
    None:       dict(rough=0.45, metal=0.0, bump=0.06, var=0.06, rv=0.25, pat="noise"),
    "paint":    dict(rough=0.42, metal=0.0, bump=0.05, var=0.05, rv=0.25, pat="noise"),
    "plastic":  dict(rough=0.28, metal=0.0, bump=0.02, var=0.02, rv=0.3, pat="noise", coat=0.2),
    "carpaint": dict(rough=0.32, metal=0.45, bump=0.0, var=0.02, rv=0.1, pat="noise", coat=1.0, coatRough=0.03, flake=0.06),
    "tinted":   dict(rough=0.03, metal=0.0, bump=0.0, var=0.0, rv=0.2, pat="noise", coat=1.0, coatRough=0.02),
    "chrome":   dict(rough=0.04, metal=1.0, bump=0.0, var=0.0, rv=0.4, pat="noise"),
    "metal":    dict(rough=0.3, metal=1.0, bump=0.02, var=0.05, rv=0.5, pat="brushed", aniso=0.6),
    "steel":    dict(rough=0.38, metal=0.85, bump=0.04, var=0.08, rv=0.5, pat="noise"),
    "rust":     dict(rough=0.85, metal=0.25, bump=0.35, var=0.35, rv=0.3, pat="stone"),
    "glass":    dict(rough=0.02, metal=0.0, bump=0.0, var=0.0, rv=0.1, pat="noise", trans=1.0, ior=1.45),
    "water":    dict(rough=0.03, metal=0.0, bump=0.45, var=0.08, rv=0.1, pat="water", trans=0.35, ior=1.33),
    "rubber":   dict(rough=0.85, metal=0.0, bump=0.06, var=0.03, rv=0.15, pat="noise"),
    "wood":     dict(rough=0.55, metal=0.0, bump=0.3, var=0.3, rv=0.25, pat="wood"),
    "planks":   dict(rough=0.55, metal=0.0, bump=0.35, var=0.3, rv=0.3, pat="planks"),
    "asphalt":  dict(rough=0.9, metal=0.0, bump=0.3, var=0.18, rv=0.15, pat="speckle"),
    "concrete": dict(rough=0.85, metal=0.0, bump=0.18, var=0.12, rv=0.15, pat="concrete"),
    "stone":    dict(rough=0.85, metal=0.0, bump=0.45, var=0.16, rv=0.2, pat="stone"),
    "brick":    dict(rough=0.85, metal=0.0, bump=0.4, var=0.2, rv=0.2, pat="bricks"),
    "dirt":     dict(rough=0.95, metal=0.0, bump=0.4, var=0.22, rv=0.1, pat="stone"),
    "grass":    dict(rough=0.9, metal=0.0, bump=0.5, var=0.28, rv=0.1, pat="grass"),
    "foliage":  dict(rough=0.8, metal=0.0, bump=0.7, var=0.3, rv=0.1, pat="foliage"),
    "fabric":   dict(rough=0.95, metal=0.0, bump=0.12, var=0.08, rv=0.05, pat="fabric", sheen=0.6),
}
HINTS = PRESETS  # nama lama
_mat_cache = {}


def _vec(nodes, links, tc, plane_xz=False):
    """Koordinat objek; untuk bidang datar engine (XZ) dipetakan ke XY agar pola 2D (papan, bata) rebah di lantai."""
    if not plane_xz:
        return tc.outputs["Object"]
    sep = nodes.new("ShaderNodeSeparateXYZ"); links.new(tc.outputs["Object"], sep.inputs[0])
    cmb = nodes.new("ShaderNodeCombineXYZ")
    links.new(sep.outputs["X"], cmb.inputs["X"]); links.new(sep.outputs["Z"], cmb.inputs["Y"]); links.new(sep.outputs["Y"], cmb.inputs["Z"])
    return cmb.outputs[0]


def pattern(nodes, links, kind, plane_xz=False):
    """Pola prosedural → (fac 0..1 untuk warna/bump, mask celah atau None)."""
    tc = nodes.new("ShaderNodeTexCoord")
    v = _vec(nodes, links, tc, plane_xz)
    gap = None
    if kind == "wood":
        tex = nodes.new("ShaderNodeTexWave"); tex.wave_type = "RINGS"
        set_in(tex, "Scale", 3.5); set_in(tex, "Distortion", 6.0); set_in(tex, "Detail", 4.0)
        links.new(v, tex.inputs["Vector"]); fac = tex.outputs["Fac"]
    elif kind in ("planks", "bricks"):
        br = nodes.new("ShaderNodeTexBrick")
        if kind == "planks":
            set_in(br, "Scale", 1.0); set_in(br, "Brick Width", 1.6); set_in(br, "Row Height", 0.16)
            set_in(br, "Mortar Size", 0.004); br.offset = 0.37
        else:
            set_in(br, "Scale", 1.0); set_in(br, "Brick Width", 0.24); set_in(br, "Row Height", 0.075)
            set_in(br, "Mortar Size", 0.008)
        set_in(br, "Color1", (1, 1, 1, 1)); set_in(br, "Color2", (0.55, 0.55, 0.55, 1)); set_in(br, "Mortar", (0, 0, 0, 1))
        links.new(v, br.inputs["Vector"])
        grain = nodes.new("ShaderNodeTexWave"); grain.wave_type = "BANDS"
        set_in(grain, "Scale", 9.0); set_in(grain, "Distortion", 9.0); set_in(grain, "Detail", 3.0)
        links.new(v, grain.inputs["Vector"])
        mm = nodes.new("ShaderNodeMath"); mm.operation = "MULTIPLY"
        bw = nodes.new("ShaderNodeRGBToBW"); links.new(br.outputs["Color"], bw.inputs[0])
        g2 = nodes.new("ShaderNodeMapRange"); set_in(g2, "To Min", 0.75); set_in(g2, "To Max", 1.0)
        links.new(grain.outputs["Fac"], g2.inputs["Value"])
        links.new(bw.outputs[0], mm.inputs[0]); links.new(g2.outputs["Result"] if kind == "planks" else bw.outputs[0], mm.inputs[1])
        fac = mm.outputs[0]; gap = br.outputs["Fac"]
    elif kind in ("stone", "foliage"):
        tex = nodes.new("ShaderNodeTexVoronoi")
        set_in(tex, "Scale", 9.0 if kind == "stone" else 14.0)
        links.new(v, tex.inputs["Vector"]); fac = tex.outputs["Distance"]
    elif kind == "brushed":  # goresan memanjang (logam brushed)
        mp = nodes.new("ShaderNodeMapping"); mp.inputs["Scale"].default_value = (1, 1, 80)
        links.new(v, mp.inputs[0])
        tex = nodes.new("ShaderNodeTexNoise"); set_in(tex, "Scale", 40.0); set_in(tex, "Detail", 4.0)
        links.new(mp.outputs[0], tex.inputs["Vector"]); fac = tex.outputs["Fac"]
    else:
        tex = nodes.new("ShaderNodeTexNoise")
        sc_, det = {"grass": (60, 8), "water": (2.5, 6), "fabric": (220, 2), "speckle": (140, 3), "concrete": (30, 8)}.get(kind, (14, 6))
        set_in(tex, "Scale", float(sc_)); set_in(tex, "Detail", float(det)); set_in(tex, "Roughness", 0.65)
        links.new(v, tex.inputs["Vector"]); fac = tex.outputs["Fac"]
    return fac, gap


def _mul_color(nodes, links, color, fac, lo, hi):
    rng = nodes.new("ShaderNodeMapRange"); set_in(rng, "To Min", lo); set_in(rng, "To Max", hi)
    links.new(fac, rng.inputs["Value"])
    comb = nodes.new("ShaderNodeCombineColor")
    for k in ("Red", "Green", "Blue"):
        links.new(rng.outputs["Result"], comb.inputs[k])
    mix = nodes.new("ShaderNodeMix"); mix.data_type = "RGBA"; mix.blend_type = "MULTIPLY"; mix.inputs[0].default_value = 1.0
    links.new(color, mix.inputs[6]); links.new(comb.outputs[0], mix.inputs[7])
    return mix.outputs[2]


def detail(nodes, links, color_out, kind, var, bump, plane_xz=False):
    """Variasi warna & relief prosedural. Return (color_socket, normal_socket, fac)."""
    fac, gap = pattern(nodes, links, kind, plane_xz)
    col = color_out
    if var > 0 and color_out is not None:
        col = _mul_color(nodes, links, color_out, fac, 1.0 - var, 1.0 + var * 0.4)
    if gap is not None and col is not None:  # celah papan/nat bata lebih gelap
        col = _mul_color(nodes, links, col, gap, 1.0, 0.35)
    nrm = None
    if bump > 0:
        h = fac
        if gap is not None:
            mx = nodes.new("ShaderNodeMath"); mx.operation = "SUBTRACT"
            links.new(fac, mx.inputs[0]); links.new(gap, mx.inputs[1]); h = mx.outputs[0]
        b = nodes.new("ShaderNodeBump")
        set_in(b, "Strength", bump); set_in(b, "Distance", 0.02)
        links.new(h, b.inputs["Height"])
        nrm = b.outputs["Normal"]
    return col, nrm, fac


def rough_var(nodes, links, p, base, rv):
    """Roughness tidak seragam (noise halus) → pantulan terlihat seperti benda nyata, bukan plastik CG."""
    if rv <= 0:
        set_in(p, "Roughness", base); return
    tc = nodes.new("ShaderNodeTexCoord")
    nz = nodes.new("ShaderNodeTexNoise"); set_in(nz, "Scale", 6.0); set_in(nz, "Detail", 10.0); set_in(nz, "Roughness", 0.7)
    links.new(tc.outputs["Object"], nz.inputs["Vector"])
    rng = nodes.new("ShaderNodeMapRange")
    set_in(rng, "To Min", max(0.0, base * (1 - rv))); set_in(rng, "To Max", min(1.0, base * (1 + rv) + 0.02))
    links.new(nz.outputs["Fac"], rng.inputs["Value"])
    links.new(rng.outputs["Result"], p.inputs["Roughness"])


def with_ao(nodes, links, color_sock, amount=None):
    """Bayangan kontak di sudut & celah (ambient occlusion) → benda terasa menyatu dengan ruang."""
    amount = float(OPTS.get("ao", 0.75)) if amount is None else amount
    if amount <= 0:
        return color_sock
    ao = nodes.new("ShaderNodeAmbientOcclusion")
    ao.inputs["Distance"].default_value = float(OPTS.get("aoDistance", 0.5))
    if hasattr(ao, "samples"):
        ao.samples = 8
    return _mul_color(nodes, links, color_sock, ao.outputs["AO"], 1.0 - amount, 1.0)


def pbr(nodes, links, p, pr, color_sock, plane_xz=False, rough=None, metal=None):
    """Isi Principled BSDF dari preset: warna+detail+AO, roughness bervariasi, metal, coat, flake, kaca, sheen."""
    det = float(OPTS.get("detail", 1.0))
    col, nrm, fac = detail(nodes, links, color_sock, pr["pat"], pr["var"], pr["bump"] * det, plane_xz)
    links.new(with_ao(nodes, links, col), p.inputs["Base Color"])
    rough_var(nodes, links, p, float(rough if rough is not None else pr["rough"]), pr.get("rv", 0))
    set_in(p, "Metallic", float(metal if metal is not None else pr["metal"]))
    if pr.get("flake"):  # serpih metalik kecil di bawah lapisan bening
        tc = nodes.new("ShaderNodeTexCoord")
        vo = nodes.new("ShaderNodeTexVoronoi"); set_in(vo, "Scale", 900.0)
        links.new(tc.outputs["Object"], vo.inputs["Vector"])
        fb = nodes.new("ShaderNodeBump"); set_in(fb, "Strength", pr["flake"]); set_in(fb, "Distance", 0.001)
        links.new(vo.outputs["Distance"], fb.inputs["Height"])
        nrm = fb.outputs["Normal"]
    if nrm is not None:
        links.new(nrm, p.inputs["Normal"])
    if pr.get("coat"):
        set_in(p, "Coat Weight", pr["coat"]); set_in(p, "Coat Roughness", pr.get("coatRough", 0.05))
    if pr.get("aniso"):
        set_in(p, "Anisotropic", pr["aniso"])
    if pr.get("trans"):
        set_in(p, "Transmission Weight", pr["trans"]); set_in(p, "IOR", pr.get("ior", 1.45))
    if pr.get("sheen"):
        set_in(p, "Sheen Weight", pr["sheen"])
    set_in(p, "Specular IOR Level", 0.5)
    return fac


def make_surface_mat(o):
    """Material mesh: vertex color (warna face dari engine) + preset PBR sesuai hint."""
    hint = o.get("mat")
    if hint not in PRESETS:
        hint = None
    pr = PRESETS[hint]
    em = o.get("emissive") or o.get("mat") == "emissive"
    glow = o.get("glow")
    op = float(o.get("opacity", 1))
    flat = o.get("shape") in ("plane", "wall")
    key = ("surf", hint, em, glow, round(op, 3), bool(o.get("doubleSided")), o.get("rough"), o.get("metal"), flat)
    if key in _mat_cache:
        return _mat_cache[key]
    mat = bpy.data.materials.new(f"surf_{hint or 'std'}_{len(_mat_cache)}")
    nt, nodes, links = nodes_of(mat)
    out = nodes.new("ShaderNodeOutputMaterial")
    attr = nodes.new("ShaderNodeAttribute"); attr.attribute_name = "Col"
    if em:
        e = nodes.new("ShaderNodeEmission")
        links.new(attr.outputs["Color"], e.inputs["Color"])
        e.inputs["Strength"].default_value = float(glow or 1.6)
        shader = e.outputs[0]
    else:
        p = principled(nodes)
        pbr(nodes, links, p, pr, attr.outputs["Color"], plane_xz=flat and o.get("shape") == "plane", rough=o.get("rough"), metal=o.get("metal"))
        if pr.get("trans"):
            op = min(op, 0.6)  # cadangan bila raytracing mati (kualitas draft)
            if hasattr(mat, "use_raytrace_refraction"):
                mat.use_raytrace_refraction = True
        if glow:
            links.new(attr.outputs["Color"], sock(p, "Emission Color"))
            set_in(p, "Emission Strength", float(glow))
        shader = p.outputs[0]
    if op < 1:
        tr = nodes.new("ShaderNodeBsdfTransparent")
        mx = nodes.new("ShaderNodeMixShader"); mx.inputs[0].default_value = op
        links.new(tr.outputs[0], mx.inputs[1]); links.new(shader, mx.inputs[2])
        shader = mx.outputs[0]
    links.new(shader, out.inputs["Surface"])
    # benda tembus pandang (kaca/air/opacity<1) TIDAK otomatis dua sisi: sisi belakang benda padat (mis. kotak kaca yang
    # menempel di dinding) berimpit dengan permukaan di belakangnya → z-fighting yang tampak berkedip antar frame.
    mat_common(mat, o.get("doubleSided", False), blend=False)
    _mat_cache[key] = mat
    return mat


IMAGES = {}


def load_img(key):
    im = IMAGES.get(key)
    if im is None:
        im = bpy.data.images.load(os.path.join(IMG_DIR, key + ".png"), check_existing=False)
        im.alpha_mode = "STRAIGHT"
        IMAGES[key] = im
    return im


def make_textured_mat(o, key):
    """Permukaan bertekstur kanvas (dinding, lantai, poster): warna dari gambar + relief dari kecerahan gambar."""
    hint = o.get("mat")
    mat = bpy.data.materials.new(f"tex_{o['id']}")
    nt, nodes, links = nodes_of(mat)
    out = nodes.new("ShaderNodeOutputMaterial")
    it = nodes.new("ShaderNodeTexImage"); it.image = load_img(key); it.interpolation = "Cubic"
    it.extension = "EXTEND"
    uvn = nodes.new("ShaderNodeUVMap"); uvn.uv_map = "UV"
    links.new(uvn.outputs[0], it.inputs[0])
    if o.get("emissive"):
        e = nodes.new("ShaderNodeEmission"); links.new(it.outputs["Color"], e.inputs["Color"])
        shader = e.outputs[0]
    else:
        p = principled(nodes)
        pr = PRESETS.get(hint if hint in PRESETS else None)
        rough, metal = pr["rough"], pr["metal"]
        # variasi halus (plester/cat tidak rata) + AO → tidak terlihat seperti cetakan datar
        col, _, _ = detail(nodes, links, it.outputs["Color"], "noise", 0.07, 0)
        links.new(with_ao(nodes, links, col), p.inputs["Base Color"])
        set_in(p, "Roughness", float(o.get("rough") or (0.7 if hint is None else rough)))
        set_in(p, "Metallic", float(o.get("metal") or metal))
        # relief: kecerahan tekstur → bump (serat kayu, nat ubin, bata tampil timbul)
        bw = nodes.new("ShaderNodeRGBToBW"); links.new(it.outputs["Color"], bw.inputs[0])
        b = nodes.new("ShaderNodeBump")
        set_in(b, "Strength", (0.35 if o.get("layer") == 0 else 0.15) * float(OPTS.get("detail", 1.0)))
        set_in(b, "Distance", 0.01)
        links.new(bw.outputs[0], b.inputs["Height"])
        # sedikit noise halus agar tidak terlihat seperti cetakan datar
        _, nrm, _ = detail(nodes, links, None, "noise", 0, 0.12)
        if nrm is not None:
            links.new(nrm, b.inputs["Normal"])
        links.new(b.outputs["Normal"], p.inputs["Normal"])
        shader = p.outputs[0]
    op = float(o.get("opacity", 1))
    tr = nodes.new("ShaderNodeBsdfTransparent")
    mx = nodes.new("ShaderNodeMixShader")
    if op < 1:
        mm = nodes.new("ShaderNodeMath"); mm.operation = "MULTIPLY"; mm.inputs[1].default_value = op
        links.new(it.outputs["Alpha"], mm.inputs[0]); links.new(mm.outputs[0], mx.inputs[0])
    else:
        links.new(it.outputs["Alpha"], mx.inputs[0])
    links.new(tr.outputs[0], mx.inputs[1]); links.new(shader, mx.inputs[2])
    links.new(mx.outputs[0], out.inputs["Surface"])
    mat_common(mat, o.get("doubleSided", True), blend=False)
    return mat, it


def make_board_mat(name, emission, lit=0.4):
    """Papan 2D (karakter/sprite): gambar kanvas, sedikit terkena cahaya agar menyatu dengan lingkungan."""
    mat = bpy.data.materials.new(name)
    nt, nodes, links = nodes_of(mat)
    out = nodes.new("ShaderNodeOutputMaterial")
    it = nodes.new("ShaderNodeTexImage"); it.interpolation = "Linear"; it.extension = "CLIP"
    p = principled(nodes)
    dim = nodes.new("ShaderNodeMix"); dim.data_type = "RGBA"; dim.blend_type = "MULTIPLY"
    dim.inputs[0].default_value = 1.0
    links.new(it.outputs["Color"], dim.inputs[6]); dim.inputs[7].default_value = (lit, lit, lit, 1)
    links.new(dim.outputs[2], p.inputs["Base Color"])
    set_in(p, "Roughness", 0.9); set_in(p, "Specular IOR Level", 0.1)
    links.new(it.outputs["Color"], sock(p, "Emission Color"))
    set_in(p, "Emission Strength", emission)
    lit_sh = p.outputs[0]
    tr = nodes.new("ShaderNodeBsdfTransparent")
    mx = nodes.new("ShaderNodeMixShader")
    links.new(it.outputs["Alpha"], mx.inputs[0])
    links.new(tr.outputs[0], mx.inputs[1]); links.new(lit_sh, mx.inputs[2])
    links.new(mx.outputs[0], out.inputs["Surface"])
    mat_common(mat, True, blend=False)
    return mat, it


# ---------------------------------------------------------------- awan 3D
CLOUD_MAT = {}


def cloud_mat(color):
    if color in CLOUD_MAT:
        return CLOUD_MAT[color]
    mat = bpy.data.materials.new("cloud")
    nt, nodes, links = nodes_of(mat)
    out = nodes.new("ShaderNodeOutputMaterial")
    p = principled(nodes)
    c = hex_rgb(color or "#ffffff")
    p.inputs["Base Color"].default_value = (*c, 1)
    set_in(p, "Roughness", 1.0); set_in(p, "Specular IOR Level", 0.0)
    set_in(p, "Subsurface Weight", 0.35); set_in(p, "Subsurface Scale", 0.6)
    # sisi bawah awan tetap terang (tidak abu gelap) seperti awan kartun semi-realistis di referensi
    sock(p, "Emission Color").default_value = (*[0.55 + 0.45 * x for x in c], 1)
    set_in(p, "Emission Strength", float(OPTS.get("cloudGlow", 0.35)))
    # gumpalan halus: bump noise besar
    tc = nodes.new("ShaderNodeTexCoord"); nz = nodes.new("ShaderNodeTexNoise")
    set_in(nz, "Scale", 3.0); set_in(nz, "Detail", 4.0)
    links.new(tc.outputs["Object"], nz.inputs["Vector"])
    bp = nodes.new("ShaderNodeBump"); set_in(bp, "Strength", 0.35)
    links.new(nz.outputs["Fac"], bp.inputs["Height"]); links.new(bp.outputs["Normal"], p.inputs["Normal"])
    links.new(p.outputs[0], out.inputs["Surface"])
    mat_common(mat, True, blend=False)
    CLOUD_MAT[color] = mat
    return mat


def build_cloud(o):
    """Awan kumulus 3D: gabungan bola halus dengan ukuran acak deterministik (satuan: lebar 1, tinggi 0.5)."""
    import bmesh, random
    rnd = random.Random(int(o.get("seed") or 0) * 7919 + len(o["id"]))
    me = bpy.data.meshes.new("cloud")
    bm = bmesh.new()
    n = rnd.randint(6, 9)
    for i in range(n):
        u = (i + 0.5) / n
        x = (u - 0.5) * 0.85 + rnd.uniform(-0.04, 0.04)
        r = 0.16 + 0.17 * math.sin(math.pi * u) + rnd.uniform(-0.03, 0.04)
        z = rnd.uniform(-0.12, 0.12)
        y = -0.08 + r * 0.55 + rnd.uniform(-0.03, 0.05)
        geom = bmesh.ops.create_icosphere(bm, subdivisions=3, radius=r)
        for v in geom["verts"]:
            v.co.x = v.co.x + x; v.co.y = v.co.y * 1.0 + y; v.co.z = v.co.z * 0.9 + z
            if v.co.y < -0.1:  # dasar awan agak rata
                v.co.y = -0.1 + (v.co.y + 0.1) * 0.25
    for f in bm.faces:
        f.smooth = True
    bm.to_mesh(me); bm.free()
    # mesh dibuat dalam ruang ENGINE (Y atas); matriks frame = ROOT @ (T·S) → tetap benar
    me.materials.append(cloud_mat(o.get("color") or "#ffffff"))
    ob = new_obj(o["name"] or o["id"], me)
    ob.visible_shadow = bool(OPTS.get("cloudShadow", False))
    return ob


# ---------------------------------------------------------------- objects
def new_obj(name, data):
    ob = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def _hsv(hexc):
    import colorsys
    return colorsys.rgb_to_hsv(*hex_rgb(hexc, lin=False))


def auto_hint(o):
    """Tebak jenis material dari bentuk & warna bila adegan tidak memberi `mat` (bisa dimatikan: blender.autoMaterial=false)."""
    if o.get("mat") or o.get("emissive") or OPTS.get("autoMaterial", True) is False:
        return o.get("mat")
    cols = {f["c"] for f in o["mesh"]["faces"]}
    if len(cols) != 1 or o.get("tex"):
        return None
    h, sat, v = _hsv(next(iter(cols)))
    h *= 360
    green = 70 <= h <= 170 and sat > 0.25
    if o.get("shape") == "plane" and o.get("layer") == 0 and not o.get("decal") and green:
        return "grass"
    if o.get("shape") == "sphere" and green:
        return "foliage"
    flat_floor = o.get("shape") == "plane" and not o.get("decal")
    if 15 <= h <= 45 and sat > 0.3 and v < 0.8:
        if flat_floor:
            return "planks"
        if o.get("shape") in ("box", "cylinder", "extrude", "custom"):
            return "wood"
    if flat_floor and o.get("layer") == 0 and sat < 0.15:
        return "asphalt" if v < 0.38 else "concrete"
    return None


def add_bevel(ob, o):
    """Tepi dibulatkan sedikit → menangkap cahaya seperti benda nyata (kesan semi-realistis paling besar)."""
    if OPTS.get("bevel", True) is False or o.get("shape") not in ("box", "extrude", "custom") or o.get("decal") or o.get("layer") == 0:
        return
    vs = o["mesh"]["verts"]
    if len(vs) > 4000:
        return
    ext = [max(v[i] for v in vs) - min(v[i] for v in vs) for i in range(3)]
    w = min(0.025, max(0.003, min(e for e in ext if e > 1e-4) * 0.06)) * float(OPTS.get("bevel", 1) if OPTS.get("bevel") not in (True, None) else 1)
    md = ob.modifiers.new("bevel", "BEVEL")
    md.width = w; md.segments = 2; md.limit_method = "ANGLE"; md.angle_limit = math.radians(40)
    md.harden_normals = False


GRASS_BLADE = None


def grass_blade(color):
    """Satu helai rumput (model sumbu Y-atas ruang engine)."""
    global GRASS_BLADE
    me = bpy.data.meshes.new("blade")
    v = [(-0.012, 0, 0), (0.012, 0, 0), (-0.008, 0.5, 0.01), (0.008, 0.5, 0.01), (0.0, 1.0, 0.04)]
    me.from_pydata(v, [], [(0, 1, 3, 2), (2, 3, 4)])
    me.update()
    mat = bpy.data.materials.new("grass_blade")
    nt, nodes, links = nodes_of(mat)
    out = nodes.new("ShaderNodeOutputMaterial")
    p = principled(nodes)
    base = hex_rgb(color)
    oi = nodes.new("ShaderNodeObjectInfo")
    tc = nodes.new("ShaderNodeTexCoord")
    sep = nodes.new("ShaderNodeSeparateXYZ"); links.new(tc.outputs["Object"], sep.inputs[0])
    ramp = nodes.new("ShaderNodeMix"); ramp.data_type = "RGBA"
    links.new(sep.outputs["Y"], ramp.inputs[0])
    ramp.inputs[6].default_value = (base[0] * 0.35, base[1] * 0.4, base[2] * 0.3, 1)
    ramp.inputs[7].default_value = (min(1, base[0] * 1.25), min(1, base[1] * 1.2), base[2] * 0.9, 1)
    var = nodes.new("ShaderNodeMix"); var.data_type = "RGBA"; var.blend_type = "MULTIPLY"
    links.new(oi.outputs["Random"], var.inputs[0])
    links.new(ramp.outputs[2], var.inputs[6]); var.inputs[7].default_value = (0.75, 0.85, 0.55, 1)
    links.new(var.outputs[2], p.inputs["Base Color"])
    set_in(p, "Roughness", 0.75)
    set_in(p, "Subsurface Weight", 0.15)
    links.new(p.outputs[0], out.inputs["Surface"])
    mat_common(mat, True)
    me.materials.append(mat)
    ob = new_obj("grass_blade", me)
    ob.hide_render = True
    ob.matrix_world = Matrix.Translation((0, 0, -1000))
    return ob


GRASS_PENDING = []


def add_grass(ob, o):
    """Dicatat dulu; rumput dibuat setelah frame pertama diterapkan (posisi semua benda sudah diketahui)."""
    if OPTS.get("grass", True) is not False:
        GRASS_PENDING.append((ob, o))


def build_grass(ob, o):
    """Rumput 3D: titik acak di sekitar pusat lantai rumput, TIDAK di bawah benda yang menapak tanah (jalan, dek,
    rumah, mobil…), lalu helai di-instance (Geometry Nodes) dengan variasi arah, tinggi & warna."""
    import random
    g = OPTS.get("grass", True)
    g = g if isinstance(g, dict) else {}
    vs = o["mesh"]["verts"]
    ex = max(v[0] for v in vs) - min(v[0] for v in vs)
    ez = max(v[2] for v in vs) - min(v[2] for v in vs)
    R = float(g.get("radius", 12))
    sx, sz = min(ex, 2 * R), min(ez, 2 * R)
    dens = float(g.get("density", {"draft": 120, "normal": 260, "high": 450}.get(Q, 260)))
    dens = min(dens, 250000 / max(1, sx * sz))
    mw = ob.matrix_world.copy()
    gz = (mw @ Vector((0, 0, 0))).z
    rects = []
    for oid, o2 in OBJS.items():
        if o2 is ob or o2.type != "MESH" or o2.hide_render or oid in BOARDS:
            continue
        cs = [o2.matrix_world @ Vector(c) for c in o2.bound_box]
        zmin, zmax = min(c.z for c in cs), max(c.z for c in cs)
        if zmin < gz + 0.35 and zmax > gz - 0.02:
            rects.append((min(c.x for c in cs) - 0.03, max(c.x for c in cs) + 0.03, min(c.y for c in cs) - 0.03, max(c.y for c in cs) + 0.03))
    rnd = random.Random(int(g.get("seed", 7)))
    pts = []
    for _ in range(int(dens * sx * sz)):
        x, z = (rnd.random() - 0.5) * sx, (rnd.random() - 0.5) * sz
        w = mw @ Vector((x, 0, z))
        if any(r[0] <= w.x <= r[1] and r[2] <= w.y <= r[3] for r in rects):
            continue
        pts.append((x, 0.0, z))
    me = bpy.data.meshes.new("grass_pts"); me.from_pydata(pts, [], []); me.update()
    gob = new_obj("grass", me); gob.matrix_world = mw
    blade = grass_blade(o.get("color") or "#5fa040")
    ng = bpy.data.node_groups.new("grass", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    N, L = ng.nodes, ng.links
    gi = N.new("NodeGroupInput"); go = N.new("NodeGroupOutput")
    oi = N.new("GeometryNodeObjectInfo"); oi.inputs["Object"].default_value = blade
    hgt = float(g.get("height", 0.22))
    rr = N.new("FunctionNodeRandomValue"); rr.data_type = "FLOAT_VECTOR"
    rs = N.new("FunctionNodeRandomValue"); rs.data_type = "FLOAT_VECTOR"
    for node, lo, hi in ((rr, (-0.25, 0, -0.25), (0.25, 6.283, 0.25)), (rs, (0.7, hgt * 0.45, 0.7), (1.4, hgt * 1.25, 1.4))):
        for sck in node.inputs:
            if sck.name == "Min" and sck.type == "VECTOR": sck.default_value = lo
            if sck.name == "Max" and sck.type == "VECTOR": sck.default_value = hi
    iop = N.new("GeometryNodeInstanceOnPoints")
    L.new(gi.outputs[0], iop.inputs["Points"])
    L.new(oi.outputs["Geometry"], iop.inputs["Instance"])
    vec_out = lambda n: next(o_ for o_ in n.outputs if o_.type == "VECTOR" and o_.enabled)
    L.new(vec_out(rr), iop.inputs["Rotation"])
    L.new(vec_out(rs), iop.inputs["Scale"])
    L.new(iop.outputs[0], go.inputs[0])
    md = gob.modifiers.new("grass", "NODES"); md.node_group = ng
    log(f"rumput 3D: {sx:.0f}×{sz:.0f} m, {len(pts)} helai ({len(rects)} area benda dikosongkan)")


def build_mesh(o):
    o["mat"] = auto_hint(o)
    m = o["mesh"]
    me = bpy.data.meshes.new(o["id"])
    faces = [f["i"] for f in m["faces"]]
    me.from_pydata([tuple(v) for v in m["verts"]], [], faces)
    me.validate(clean_customdata=False)
    if len(me.polygons) != len(faces):  # validate membuang face rusak → warna per face tidak sejajar lagi
        log(f"peringatan: mesh {o['name']} punya face tidak valid")
    ca = me.color_attributes.new("Col", "BYTE_COLOR", "CORNER")
    cols = [hex_rgb(f["c"], lin=False) for f in m["faces"]]
    for pi, poly in enumerate(me.polygons):
        c = cols[pi] if pi < len(cols) else (0.8, 0.8, 0.8)
        for li in poly.loop_indices:
            ca.data[li].color_srgb = (c[0], c[1], c[2], 1.0)
        poly.use_smooth = bool(o.get("smooth")) and (m["faces"][pi]["s"] if pi < len(m["faces"]) else 0) == 1
    if m.get("uv"):
        uvl = me.uv_layers.new(name="UV")
        for poly in me.polygons:
            for li in poly.loop_indices:
                vi = me.loops[li].vertex_index
                u, v = m["uv"][vi]
                uvl.data[li].uv = (u, 1 - v)
    me.update()
    ob = new_obj(o["name"] or o["id"], me)
    if o.get("tex"):
        mat, node = make_textured_mat(o, o["tex"])
        TEXNODES[o["id"]] = node
    else:
        mat = make_surface_mat(o)
    me.materials.append(mat)
    ob.visible_shadow = bool(o.get("castShadow"))
    add_bevel(ob, o)
    if o.get("mat") == "grass" and o.get("shape") == "plane":
        try:
            add_grass(ob, o)
        except Exception as e:
            log("rumput dilewati:", e)
    return ob


def unit_plane(name):
    me = bpy.data.meshes.new(name)
    me.from_pydata([(-0.5, 0, 0), (0.5, 0, 0), (0.5, 1, 0), (-0.5, 1, 0)], [], [(0, 1, 2, 3)])
    uvl = me.uv_layers.new(name="UV")
    for li, uv in zip(range(4), [(0, 0), (1, 0), (1, 1), (0, 1)]):
        uvl.data[li].uv = uv
    me.update()
    return me


def blob_mat(strength):
    mat = bpy.data.materials.new("blob")
    nt, nodes, links = nodes_of(mat)
    out = nodes.new("ShaderNodeOutputMaterial")
    tc = nodes.new("ShaderNodeTexCoord")
    gr = nodes.new("ShaderNodeTexGradient"); gr.gradient_type = "SPHERICAL"
    links.new(tc.outputs["Object"], gr.inputs[0])
    mm = nodes.new("ShaderNodeMath"); mm.operation = "MULTIPLY"; mm.inputs[1].default_value = strength
    pw = nodes.new("ShaderNodeMath"); pw.operation = "POWER"; pw.inputs[1].default_value = 1.6
    links.new(gr.outputs["Fac"], pw.inputs[0]); links.new(pw.outputs[0], mm.inputs[0])
    tr = nodes.new("ShaderNodeBsdfTransparent")
    dk = nodes.new("ShaderNodeBsdfDiffuse"); dk.inputs["Color"].default_value = (0, 0, 0, 1)
    mx = nodes.new("ShaderNodeMixShader")
    links.new(mm.outputs[0], mx.inputs[0]); links.new(tr.outputs[0], mx.inputs[1]); links.new(dk.outputs[0], mx.inputs[2])
    links.new(mx.outputs[0], out.inputs["Surface"])
    mat_common(mat, True, blend=True)
    return mat


def glow_mat(color, strength):
    mat = bpy.data.materials.new("glow")
    nt, nodes, links = nodes_of(mat)
    out = nodes.new("ShaderNodeOutputMaterial")
    tc = nodes.new("ShaderNodeTexCoord")
    mp = nodes.new("ShaderNodeMapping"); mp.inputs["Location"].default_value = (0, -1, 0)
    mp.inputs["Scale"].default_value = (2, 2, 2)
    links.new(tc.outputs["Object"], mp.inputs[0])
    gr = nodes.new("ShaderNodeTexGradient"); gr.gradient_type = "QUADRATIC_SPHERE"
    links.new(mp.outputs[0], gr.inputs[0])
    e = nodes.new("ShaderNodeEmission"); e.inputs["Color"].default_value = (*hex_rgb(color), 1)
    e.inputs["Strength"].default_value = strength
    tr = nodes.new("ShaderNodeBsdfTransparent")
    mm = nodes.new("ShaderNodeMath"); mm.operation = "POWER"; mm.inputs[1].default_value = 2.2
    links.new(gr.outputs["Fac"], mm.inputs[0])
    sc_ = nodes.new("ShaderNodeMixShader")
    links.new(mm.outputs[0], sc_.inputs[0])
    links.new(tr.outputs[0], sc_.inputs[1]); links.new(e.outputs[0], sc_.inputs[2])
    links.new(sc_.outputs[0], out.inputs["Surface"])
    mat_common(mat, True, blend=True)
    return mat


WORLD = {}      # node lingkungan (diperbarui dari gambar langit bila langit = fungsi)
BOARDS = set()  # id papan karakter/sprite (bukan benda padat)
TEXNODES = {}   # id → node gambar (papan & tekstur beranimasi)
OBJS = {}       # id → object blender
EXTRA = {}      # id → objek pendamping (blob, glow)
PARTS = {}      # id → list objek partikel
CUR_IMG = {}    # id → kunci gambar yang sedang dipakai


def build_world_objects():
    char_em = float(OPTS.get("charEmission", 0.75))
    blob_strength = min(0.85, float(ENV.get("shadow", 0.22)) * 2.6)
    plane = unit_plane("board")
    for o in ST["objects"]:
        t = o["type"]
        if t == "mesh":
            OBJS[o["id"]] = build_mesh(o)
        elif t == "character":
            mat, node = make_board_mat(f"char_{o['id']}", char_em)
            me = plane.copy(); me.materials.append(mat)
            ob = new_obj(o["name"] or o["id"], me)
            # papan yang TERLIHAT kamera ditarik ke arah kamera (lihat charBoard) → bayangannya dari papan "_sh"
            ob.visible_shadow = False
            OBJS[o["id"]] = ob; TEXNODES[o["id"]] = node; BOARDS.add(o["id"])
            # papan bayangan: posisi asli, tak terlihat kamera/pantulan, hanya melempar bayangan (material sama)
            shm = plane.copy(); shm.materials.append(mat)
            sh = new_obj(f"{o['id']}_sh", shm)
            for attr in ("visible_camera", "visible_diffuse", "visible_glossy", "visible_transmission", "visible_volume_scatter"):
                if hasattr(sh, attr):
                    setattr(sh, attr, False)
            sh.visible_shadow = bool(o.get("shadow", True)); sh.hide_render = True
            OBJS[o["id"] + "_sh"] = sh; BOARDS.add(o["id"] + "_sh")
            # papan lengan (IK meraih benda di depan badan) — kedalaman = benda yang diraih
            amat, anode = make_board_mat(f"arms_{o['id']}", char_em)
            am = plane.copy(); am.materials.append(amat)
            ab = new_obj(f"{o['id']}_arms", am); ab.visible_shadow = False; ab.hide_render = True
            OBJS[o["id"] + "_arms"] = ab; TEXNODES[o["id"] + "_arms"] = anode; BOARDS.add(o["id"] + "_arms")
            if o.get("shadow", True):
                bm = bpy.data.meshes.new("blob")
                n = 32
                bm.from_pydata([(0, 0, 0)] + [(math.cos(a) * 1, 0, math.sin(a) * 1) for a in (2 * math.pi * i / n for i in range(n))], [],
                               [(0, (i + 1) % n + 1, i + 1) for i in range(n)])
                bm.materials.append(blob_mat(blob_strength))
                b = new_obj(f"{o['id']}_blob", bm)
                b.visible_shadow = False
                r = o["height"] * 0.2
                b["scale"] = (r, 1, r * 0.7)
                EXTRA[o["id"] + "_blob"] = b
        elif t == "sprite" and o.get("kind") == "cloud" and OPTS.get("clouds3d", True):
            OBJS[o["id"]] = build_cloud(o); BOARDS.add(o["id"])
        elif t == "sprite":
            mat, node = make_board_mat(f"spr_{o['id']}", 0.85)
            me = plane.copy(); me.materials.append(mat)
            ob = new_obj(o["name"] or o["id"], me)
            ob.visible_shadow = bool(o.get("castShadow"))
            OBJS[o["id"]] = ob; TEXNODES[o["id"]] = node; BOARDS.add(o["id"])
        elif t == "light":
            ld = bpy.data.lights.new(o["id"], "POINT")
            ld.color = hex_rgb(o["color"])
            ld.energy = float(o["intensity"]) * float(o["radius"]) ** 2 * 60 * float(OPTS.get("lights", 1.0))
            ld.shadow_soft_size = 0.08
            if hasattr(ld, "use_soft_falloff"):
                ld.use_soft_falloff = True
            ob = new_obj(o["name"] or o["id"], ld)
            OBJS[o["id"]] = ob
            gm = plane.copy(); gm.materials.append(glow_mat(o["color"], float(o["intensity"]) * 1.2))
            g = new_obj(f"{o['id']}_glow", gm); g.visible_shadow = False
            g["r"] = float(o["radius"])
            EXTRA[o["id"] + "_glow"] = g
        elif t == "particles":
            sm = bpy.data.meshes.new("p")
            import bmesh
            bmm = bmesh.new(); bmesh.ops.create_icosphere(bmm, subdivisions=1, radius=float(o["size"])); bmm.to_mesh(sm); bmm.free()
            pm = bpy.data.materials.new("part")
            nt, nodes, links = nodes_of(pm)
            out = nodes.new("ShaderNodeOutputMaterial")
            p = principled(nodes)
            p.inputs["Base Color"].default_value = (*hex_rgb(o["color"]), 1)
            sock(p, "Emission Color").default_value = (*hex_rgb(o["color"]), 1)
            set_in(p, "Emission Strength", 1.2)
            set_in(p, "Alpha", float(o.get("opacity", 1)))
            links.new(p.outputs[0], out.inputs["Surface"])
            mat_common(pm, True, blend=float(o.get("opacity", 1)) < 1)
            sm.materials.append(pm)
            lst = []
            for i in range(int(o["count"])):
                pob = new_obj(f"{o['id']}_{i}", sm); pob.visible_shadow = False; pob.hide_render = True
                lst.append(pob)
            PARTS[o["id"]] = lst


def setup_world_light():
    sc = bpy.context.scene
    w = bpy.data.worlds.new("sky"); sc.world = w
    nt, nodes, links = nodes_of(w)
    out = nodes.new("ShaderNodeOutputWorld")
    lp = nodes.new("ShaderNodeLightPath")
    # Lingkungan PANTUL & cahaya langit (bukan warna rata): zenit → horizon → tanah + pendar di arah matahari.
    # Inilah yang membuat logam, cat mobil, kaca & air memantulkan "dunia" seperti di referensi.
    sky = ENV.get("sky")
    if isinstance(sky, dict):
        top, bot = hex_rgb(sky.get("top")), hex_rgb(sky.get("bottom"))
    else:
        top, bot = (0.05, 0.07, 0.16), (0.16, 0.18, 0.26)  # diperbarui dari gambar langit pada frame pertama
    gnd = OPTS.get("groundColor")
    gnd = hex_rgb(gnd) if gnd else tuple(0.25 * c for c in bot)
    gen = nodes.new("ShaderNodeTexCoord")
    sep = nodes.new("ShaderNodeSeparateXYZ"); links.new(gen.outputs["Generated"], sep.inputs[0])
    up = nodes.new("ShaderNodeMapRange"); set_in(up, "From Min", 0.0); set_in(up, "From Max", 0.6)
    links.new(sep.outputs["Z"], up.inputs["Value"])
    sky_mix = nodes.new("ShaderNodeMix"); sky_mix.data_type = "RGBA"
    links.new(up.outputs["Result"], sky_mix.inputs[0])
    sky_mix.inputs[6].default_value = (*bot, 1); sky_mix.inputs[7].default_value = (*top, 1)
    hz = nodes.new("ShaderNodeMapRange"); set_in(hz, "From Min", -0.04); set_in(hz, "From Max", 0.01)
    links.new(sep.outputs["Z"], hz.inputs["Value"])
    env_mix = nodes.new("ShaderNodeMix"); env_mix.data_type = "RGBA"
    links.new(hz.outputs["Result"], env_mix.inputs[0])
    env_mix.inputs[6].default_value = (*gnd, 1); links.new(sky_mix.outputs[2], env_mix.inputs[7])
    sun_v = (ROOT.to_3x3() @ Vector(ENV.get("sun") or [-0.45, 0.8, 0.4])).normalized()
    dot = nodes.new("ShaderNodeVectorMath"); dot.operation = "DOT_PRODUCT"
    links.new(gen.outputs["Generated"], dot.inputs[0]); dot.inputs[1].default_value = tuple(sun_v)
    sg = nodes.new("ShaderNodeMath"); sg.operation = "POWER"; sg.use_clamp = True
    mx0 = nodes.new("ShaderNodeMath"); mx0.operation = "MAXIMUM"; mx0.inputs[1].default_value = 0.0
    links.new(dot.outputs["Value"], mx0.inputs[0]); links.new(mx0.outputs[0], sg.inputs[0]); sg.inputs[1].default_value = 24.0
    glow_c = nodes.new("ShaderNodeMix"); glow_c.data_type = "RGBA"; glow_c.blend_type = "ADD"
    links.new(sg.outputs[0], glow_c.inputs[0]); links.new(env_mix.outputs[2], glow_c.inputs[6])
    glow_c.inputs[7].default_value = (*hex_rgb(ENV.get("lightColor", "#ffffff")), 1)
    amb_bg = nodes.new("ShaderNodeBackground")
    links.new(glow_c.outputs[2], amb_bg.inputs["Color"])
    amb_bg.inputs["Strength"].default_value = float(ENV.get("ambient", 0.55)) * float(OPTS.get("ambient", 1.6))
    WORLD["sky_mix"], WORLD["ground"] = sky_mix, env_mix
    WORLD["from_image"] = not isinstance(sky, dict) and not OPTS.get("groundColor")
    tc = nodes.new("ShaderNodeTexCoord")
    it = nodes.new("ShaderNodeTexImage"); it.extension = "EXTEND"
    links.new(tc.outputs["Window"], it.inputs[0])
    cam_bg = nodes.new("ShaderNodeBackground")
    links.new(it.outputs["Color"], cam_bg.inputs["Color"])
    cam_bg.inputs["Strength"].default_value = 1.0
    mx = nodes.new("ShaderNodeMixShader")
    links.new(lp.outputs["Is Camera Ray"], mx.inputs[0])
    links.new(amb_bg.outputs[0], mx.inputs[1]); links.new(cam_bg.outputs[0], mx.inputs[2])
    links.new(mx.outputs[0], out.inputs["Surface"])
    TEXNODES["__sky"] = it
    # matahari
    sd = bpy.data.lights.new("sun", "SUN")
    sd.color = hex_rgb(ENV.get("lightColor", "#ffffff"))
    sd.energy = float(OPTS.get("sun", 5.0))
    sd.angle = math.radians(float(OPTS.get("sunSoft", 1.2)))  # bayangan tegas seperti siang cerah di referensi
    sun = new_obj("sun", sd)
    d = (ROOT.to_3x3() @ Vector(ENV.get("sun") or [-0.45, 0.8, 0.4])).normalized()
    sun.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
    # kabut → mist pass (dikomposit)
    fog = ENV.get("fog")
    if fog:
        w.mist_settings.start = float(fog.get("near", 10))
        w.mist_settings.depth = max(0.1, float(fog.get("far", 40)) - float(fog.get("near", 10)))
        w.mist_settings.falloff = "LINEAR"


def setup_camera():
    cd = bpy.data.cameras.new("cam")
    cd.sensor_fit = "VERTICAL"; cd.sensor_height = 24.0; cd.sensor_width = 24.0 * DUMP["width"] / DUMP["height"]
    cd.clip_start = 0.05; cd.clip_end = 500
    dof = OPTS.get("dof", {})
    if dof is not False:
        cd.dof.use_dof = True
        cd.dof.aperture_fstop = float((dof or {}).get("fstop", 4.0))
        cd.dof.aperture_blades = 7
    cam = new_obj("cam", cd)
    bpy.context.scene.camera = cam
    return cam


def setup_compositor():
    sc = bpy.context.scene
    bloom = OPTS.get("bloom", {"strength": 0.35, "threshold": 0.85})
    fog = ENV.get("fog")
    sat = float(OPTS.get("saturation", 1.18)); con = float(OPTS.get("contrast", 8.0))
    try:
        if fog:
            bpy.context.view_layer.use_pass_mist = True
        if V5 or hasattr(sc, "compositing_node_group"):
            ng = bpy.data.node_groups.new("comp", "CompositorNodeTree")
            sc.compositing_node_group = ng
            ng.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
            outn = ng.nodes.new("NodeGroupOutput")
            out_in = outn.inputs[0]
        else:
            sc.use_nodes = True
            ng = sc.node_tree
            for n in list(ng.nodes):
                ng.nodes.remove(n)
            outn = ng.nodes.new("CompositorNodeComposite")
            out_in = outn.inputs[0]
        L = ng.links
        rl = ng.nodes.new("CompositorNodeRLayers")
        img = rl.outputs["Image"]
        if fog:
            mix_t = "ShaderNodeMix" if V5 else "CompositorNodeMixRGB"
            mx = ng.nodes.new(mix_t)
            col = (*hex_rgb(fog.get("color", "#cfd8e8")), 1)
            fmax = float(fog.get("max", 0.85))
            mm = ng.nodes.new("ShaderNodeMath" if V5 else "CompositorNodeMath"); mm.operation = "MULTIPLY"
            mm.inputs[1].default_value = fmax
            L.new(rl.outputs["Mist"], mm.inputs[0])
            if mix_t == "ShaderNodeMix":
                mx.data_type = "RGBA"
                L.new(mm.outputs[0], mx.inputs[0]); L.new(img, mx.inputs[6]); mx.inputs[7].default_value = col
                img = mx.outputs[2]
            else:
                L.new(mm.outputs[0], mx.inputs[0]); L.new(img, mx.inputs[1]); mx.inputs[2].default_value = col
                img = mx.outputs[0]
        if bloom:
            g = ng.nodes.new("CompositorNodeGlare")
            if "Type" in [s.name for s in g.inputs]:
                g.inputs["Type"].default_value = "Bloom"
                set_in(g, "Threshold", float(bloom.get("threshold", 0.85)))
                set_in(g, "Strength", float(bloom.get("strength", 0.35)))
                set_in(g, "Size", float(bloom.get("size", 0.6)))
                set_in(g, "Quality", "High" if Q == "high" else "Medium")
            else:
                g.glare_type = "BLOOM" if "BLOOM" in [e.identifier for e in g.bl_rna.properties["glare_type"].enum_items] else "FOG_GLOW"
                g.threshold = float(bloom.get("threshold", 0.85))
                g.mix = -1 + float(bloom.get("strength", 0.35)) * 0.6
                g.size = 8
            L.new(img, g.inputs[0])
            img = g.outputs[0]
        # grading semi-realistis cerah: saturasi + kontras lembut (gaya referensi: langit biru pekat, rumput hijau segar)
        if abs(sat - 1.0) > 1e-3:
            try:
                hs = ng.nodes.new("CompositorNodeHueSat")
                if set_in(hs, "Saturation", sat) is None:
                    hs.color_saturation = sat
                set_in(hs, "Fac", 1.0)
                L.new(img, hs.inputs[0]); img = hs.outputs[0]
            except Exception as e:
                log("saturasi dilewati:", e)
        if abs(con) > 1e-3:
            try:
                bc = ng.nodes.new("CompositorNodeBrightContrast")
                set_in(bc, "Contrast", con)
                L.new(img, bc.inputs[0]); img = bc.outputs[0]
            except Exception as e:
                log("kontras dilewati:", e)
        L.new(img, out_in)
    except Exception as e:  # komposit opsional: jangan gagalkan render
        log("compositor dilewati:", e)


# ---------------------------------------------------------------- per frame
def set_image(oid, key):
    node = TEXNODES.get(oid)
    if node is None or CUR_IMG.get(oid) == key:
        return
    old = CUR_IMG.get(oid)
    node.image = load_img(key)
    CUR_IMG[oid] = key
    if oid == "__sky" and WORLD.get("from_image") and not WORLD.get("done"):
        try:  # warna zenit & horizon dari gambar langit (langit malam/kustom)
            im = node.image; w_, h_ = im.size; px = list(im.pixels[:])
            def avg(y0, y1):
                acc = [0.0, 0.0, 0.0]; n = 0
                for y in range(int(y0 * h_), max(int(y0 * h_) + 1, int(y1 * h_))):
                    for x in range(0, w_, 8):
                        i = (y * w_ + x) * 4; acc[0] += px[i]; acc[1] += px[i + 1]; acc[2] += px[i + 2]; n += 1
                return [a / max(1, n) for a in acc]
            topc, botc = avg(0.88, 0.98), avg(0.45, 0.55)  # piksel Blender: baris 0 = bawah gambar
            WORLD["sky_mix"].inputs[6].default_value = (*botc, 1); WORLD["sky_mix"].inputs[7].default_value = (*topc, 1)
            WORLD["ground"].inputs[6].default_value = (*[0.25 * c for c in botc], 1)
        except Exception as e:
            log("warna langit dilewati:", e)
        WORLD["done"] = True
    if old and old not in CUR_IMG.values() and old in IMAGES:
        bpy.data.images.remove(IMAGES.pop(old))


def apply_frame(fr, cam):
    sc = bpy.context.scene
    for oid, m in fr["xf"].items():
        if oid.endswith("_blob"):
            b = EXTRA.get(oid)
            if b is not None:
                r = b["scale"]
                b.matrix_world = ROOT @ M(m) @ Matrix.Diagonal((r[0], 1, r[2], 1))
                b.hide_render = OBJS[oid[:-5]].hide_render
            continue
        ob = OBJS.get(oid)
        if ob is None:
            continue
        if m is None:
            ob.hide_render = True
        else:
            ob.hide_render = False
            ob.matrix_world = ROOT @ M(m)
        bl = EXTRA.get(oid + "_blob")
        if bl is not None:
            bl.hide_render = ob.hide_render
    for oid, key in fr["img"].items():
        set_image(oid, key)
    if fr.get("sky"):
        set_image("__sky", fr["sky"])
    for oid, pts in fr["parts"].items():
        for pob, p in zip(PARTS.get(oid, []), pts):
            if p is None:
                pob.hide_render = True
            else:
                pob.hide_render = False
                pob.location = ROOT @ Vector(p)
    c = fr["cam"]
    cam.matrix_world = ROOT @ M(c["m"])
    cam.data.lens = 12.0 / math.tan(math.radians(c["fov"]) / 2)
    if cam.data.dof.use_dof:
        cam.data.dof.focus_distance = max(0.1, c["focus"])
    # glow lampu menghadap kamera
    cr = cam.matrix_world.to_3x3()
    for gid, g in EXTRA.items():
        if gid.endswith("_glow"):
            lo = OBJS[gid[:-5]]
            r = g["r"]
            g.hide_render = lo.hide_render
            g.matrix_world = Matrix.Translation(lo.matrix_world.translation) @ (cr.to_4x4()) @ Matrix.Diagonal((r * 2, r * 2, 1, 1)) @ Matrix.Translation((0, -0.5, 0))


def main():
    t0 = time.time()
    sc = setup_scene()
    build_world_objects()
    setup_world_light()
    cam = setup_camera()
    setup_compositor()
    os.makedirs(OUT_DIR, exist_ok=True)
    frames = DUMP["frames"]
    log(f"adegan siap ({len(ST['objects'])} objek) dalam {time.time() - t0:.1f}s, render {len(frames)} frame [{Q}]")
    if frames and GRASS_PENDING:  # posisi benda diketahui dari frame pertama → rumput menghindari jalan/dek/rumah
        apply_frame(frames[0], cam)
        for ob_, o_ in GRASS_PENDING:
            try:
                build_grass(ob_, o_)
            except Exception as e:
                log("rumput dilewati:", e)
    for k, fr in enumerate(frames):
        tf = time.time()
        apply_frame(fr, cam)
        out = os.path.join(OUT_DIR, f"f{fr['gi']:06d}.jpg")
        tmp = out[:-4] + ".tmp.jpg"
        sc.render.filepath = tmp
        bpy.ops.render.render(write_still=True)
        os.replace(tmp, out)  # file lengkap saja yang dianggap selesai (aman bila dihentikan)
        print(f"BLENDER_FRAME {k + 1}/{len(frames)} gi={fr['gi']} {time.time() - tf:.2f}s", flush=True)
    log(f"selesai {len(frames)} frame dalam {time.time() - t0:.1f}s")


main()
