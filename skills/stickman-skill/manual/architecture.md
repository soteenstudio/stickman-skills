# Technical Documentation

## Architecture

```
storyboard.json ──(cue.ts build)──► timeline.json ─┐
transcript.json ──(cue.ts words)──► words.json      ├─► viewer.html + playback.ts (Chromium/Playwright)
                   (cue.ts captions)► captions.json  ┘        │ window.__frame(i) → JPEG
script + audio ─(align.ts)──────► words.json               ▼
                     raster.ts → per-scene MP4 clip chunk (90 frames, resume)
                     mux.ts → concat + narration audio → exports/<title>_vN.mp4
                     inspect.ts     → report + contact sheet
```

## Engine (`src/`)

| Module | Function |
|---|---|
| `lib/num.ts` | Vectors, colors, deterministic rng & noise |
| `lib/curves.ts` | Easing (including camera, whip) |
| `lib/tracks.ts` | Track keyframes, tween, pop, envelope, shake |
| `figure/figure.ts` | Stickman Canvas renderer (pose, expressions, attributes) — used by 2D, Lite3D, Babylon.js |
| `figure/motion.ts` | Time-based pose/expression/speech/position/facing schedule |
| `space/scene.ts` | Neutral-backend scene graph + mesh generator + spatial audit (`W.anchor`, `W.aabb`, `W.audit`) + style lock audit (`W.auditStyle`) |
| `space/canvas3d.ts` | 3D software renderer (Canvas 2D): perspective projection, near-clip, multi-layer painter's sort, 3-pillar toon shading, outline, 3D character billboard, glow, particles |
| `space/blender_dump.ts` | Export World → Blender data: mesh/color/uv/hints, canvas texture (PNG), per-frame matrices (only changed parts), camera, character board & sprites (PNG, dedup) |
| `space/webgl3d.ts` | Babylon.js backend (WebGL): toon material + gradient map, edge line outline, shadow map, character = CanvasTexture plane (writing depth), shell/decal draw order |
| `view/camera.ts` | Orbit/explicit camera, bus curve interpolation (yaw/pitch/log-dist), FBM handheld, shake, `cam.fit` (safe framing) and `cam.audit` (pacing + live framing) |
| `flat/stage2d.ts` | 2D stage: parallax layers, camera pan/zoom/rotate |
| `props/shapes3d.ts`, `props/shapes2d.ts` | Prefabs |
| `text/overlay.ts` | 1–2 word captions, pop-in |
| `playback.ts` | Load project, build scenes (lazy), transition compositing, grading, caption; `__init`, `__renderTime`, `__frame` API |

## Frame-by-frame Rendering

- Global frame time `i` = `i / fps`. Pure animation is a time→result function, identical on fast/slow machine.
- Scene clip N covers frame `[startFrame_N, startFrame_N+1)`, including incoming transition (render scenes N-1 and N then composite).
- Frames sent as JPEG (q=0.95) via pipe to ffmpeg → H.264 CRF 17, yuv420p.
- Cache: hash (scene file + previous scene if transition + engine + captions + settings). Completed chunks recorded in `render/<res>/state.json`.
- Total duration = `round(audio_duration × fps)` frames → video & audio same length.

## Babylon.js

- Located at: `src/vendor/babylon.module.js` (bundle result of `pipeline/bundle.ts` from official `@babylonjs/core` package, runs at `pnpm install`).
- Server render maps `/vendor/*` to that file. `backend3d:"babylon"` hard-fails if Babylon.js is absent (so AI knows & attempts installation); `"auto"` silently falls back to Lite3D.
- Status: Babylon.js backend tested by `specs/suite.ts --babylon` (installer & GitHub Actions). Lite3D tested in all environments.

## Layer Order & Occlusion (MUST Be Preserved)

Both backends must produce **identical** cover-under sequence. Rules:

- **Mesh winding**: every face written counter-clockwise (CCW) when viewed from OUTSIDE (normal pointing out). Reversed cylinders/spheres discard the near side (backface culling) → object appears see-through.
- **Babylon.js**: textured meshes use transparent material so they participate in sorting with characters/sprites based on object center distance. Floor/wall centers are often closer to camera than character — therefore render order (`renderOrder`) is set: shell layer 0 = -20, decal = -10, shadow blob = -5, content = 0.
- **Babylon.js character**: plane facing camera via Y-axis only (same as Lite3D), writes depth (`alphaTest`) and vertical compression compensation (max 1/0.74). Plane does not enter floor/wall when camera tilts down/up.
- **Lite3D — BSP tree**: image order arranged via BSP tree from ALL sides (wall, object, decal); intersecting sides are cut, so back-to-front order is geometrically correct across entire screen. Character & sprite = inserted into tree; if cut, each segment drawn with clip. Floor (flat shell under camera) drawn first, then shadow; particles & light last. `layer`/`depthBias` no longer determine order.
- **Curved decal**: `W.sprite({mode:'fixed', bend:{radius, axis}})` bends plane to follow cylinder so attached object (window, crack) does not float on curved surface.

**Test:** `sa.ts layercompare` (full screen Lite3D vs Babylon.js on random scenes; ≤ 0.5% pixel difference) + `sa.ts layertest` (8 fixed cases) + `sa.ts layerfuzz` (random scenes: floor/wall/partition/box/cylinder/sphere/character + obstruction in view path; camera high/low/side; truth computed with analytic raycast). Both run via `selftest`. New layer bug → add fixed case to `specs/layers.ts`, or expand generator in `specs/fuzz.ts`. Repeat failing case with same `--seed`.

## Texture Sharpness (Anti-Blur)

Everything rendered through canvas then mapped to 3D must resolve to **screen-size resolution**, not fixed size.

**Previous blurring cause:** Babylon.js character always 512×640 px → close-up enlarged 4–5×; sprite 256 px; wall, floor, poster 256–512 px (also Lite3D).

- **Babylon.js — character/sprite:** canvas size = display height × 1.15 (rounded to 64 px, max `MAXT` 4096, hysteresis so not reallocated every frame). Extreme close-up (> 4096 px): only visible portion of board drawn (crop via texture offset/repeat).
- **Babylon.js — textured mesh:** flat surface (wall, floor, poster without `bend`) split into tiles (≤ 8×8, ±1 m+); each tile has its own canvas matching display size (max 2048). Curved surface: single dynamic canvas. Total budget 40M texels — if exceeded, all tiles scaled down proportionally. Anisotropic filtering active.
- **Lite3D:** character & sprite billboard drawn directly (always sharp). Textured face uses canvas WIDTH (portion of texture used by that face) matching its display size; large-display faces split 1/2/4/8/16 parts (stable across frames). Unused canvas > 3 frames discarded; 48M pixel budget per frame.
- `texture(ctx, t, o, W, H)` still accepts NOMINAL size (from `texRes`) — engine scales context, so image & line thickness do not change, only sharper.

**Per-frame re-render budget (Babylon.js):** character, sprite billboard & animated textures re-rendered every frame; total limited (`DYN_BUDGET` 14M px, `ANIM_BUDGET` 8M px, sprite max 2048) — if exceeded, all scaled down proportionally. Without this, 50 clouds near camera make render ±8 min/frame. Lite3D: animated texture limited to 8M px/frame.

- **Test:** `sa.ts sharptest` (6 close-up cases × 2 backends; transition edge width ≤ 2.6 px at 1080p) and `sa.ts perftest` (stress 1080p scene; ≤ 2 min/frame), both also in `selftest`.
- **Scene disposal:** `playback.ts` only keeps currently-displayed scene + previous one (for transition). Other scenes `dispose()` (Babylon.js: textures, geometry, WebGL context; Lite3D: region canvas). Browser limits ±16 active WebGL contexts — without release, multi-scene video may produce black frames. Required scenes rebuilt (deterministic, identical result).

## Blender Eevee (`backend3d: "blender"`)

```
raster.ts ─► blender_bridge.ensure_frames(scene, needed frames)
              ├─ Chromium: __blenderOpen(id) → static data · __blenderFrame(i) → frame data (src/space/blender_dump.ts)
              ├─ write PNG + dump.json (render/blender/<WxH>/<scene>/_work/, deleted after success)
              └─ blender -b --factory-startup -P pipeline/eevee_render.py -- dump.json  → f<frame>.jpg
playback.ts (backend 'blender'): prepare(t) loads f<frame>.jpg → overlay, transitions, grading, caption as usual
```

- Engine coordinates (Y-up) preserved; Blender rotates everything by 90° on X axis → Z-up.
- Per-frame object matrix = world matrix (parent already calculated); only changed parts sent.
- Character = plane facing camera on Y-axis, same size & display height as Babylon.js (`resolveAttachments(…,'babylon')`), stickman rendered per frame by Chromium (display height × 1.15, max 3072) and deduped if identical. Board casts real shadow (alpha) + contact blob at feet.
- Camera: vertical sensor_fit (`sensor_fit VERTICAL`), DOF focus = distance to `target`. Sky = canvas image seen through camera rays (coordinate Window); ambient light = average sky color × `ambient`.
- Environment sky: world shader = gradient zenith→horizon→ground + sun direction (for non-camera rays); camera sees sky image. Sky is a function → zenith/horizon color taken from image.
- 3D grass: points generated in Python after first frame applied, discarded if below ground tracking (world bounding box), then helai instance via Geometry Nodes.
- Cache: hash (scene file + `scenes/lib` + engine + `eevee_render.py` + resolution + quality + options) in `blender.json`; already-rendered frames not re-rendered (resume). Results in `render/blender/` only 3D layer (without caption).
- Detection & feasibility: `blender_bridge.probe_blender(test=True)` (version ≥ 4.2, 3-frame Eevee render test, reject software GPU / > 6 min/frame) and `hardware_info()` (GPU, RAM). Test results saved in `.blender_probe.json` (used by `sa.ts new` to select `blender`).
- Tested on Blender 5.3 (API compositor node group); code also handles API 4.2–4.5 (`scene.node_tree`, `BLENDER_EEVEE_NEXT`).

## Walk/Run Physics

`stickman.ts` `gaitPose()` — sole moves linear backward relative to hip (still in world), leg swings (sinus) placed forward (smoothstep), hip height = inverted pendulum `sqrt(L² − x²)`, knee/ankle angle from 2-rod IK; running has floating phase (parabola). `controller.ts` calculates phase from `move()` **distance** (not time), so step rhythm follows speed (ease-in/out, stop). Blend from/to walk/run corrected by `groundPose()` so sole remains lowest point on ground. Test: `sa.ts gaittest` (via `selftest`).

## Data Format

- `words.json`: `[{i, text, start, end, estimated?}]` (seconds, global).
- `captions.json`: `[{text, start, end, words:[i], hl?}]`.
- `timeline.json`: build result - do not edit manually; modify `storyboard.json`.
- `glossary.json` (project, optional): canonical terms, aliases, forbidden forms, TTS `say`, hazards.
- `script_audit.json`, `story_audit.json`, `scene_audit.json`: quality-gate reports (`{ok, issues, stats, ...}`).

## Quality Gates (deterministic)

| Module | Role |
|---|---|
| `pipeline/glossary.ts` | loads `art-direction/glossary.id.json` + project `glossary.json`; token matching |
| `pipeline/scriptqc.ts` | proofreading (glossary, TTS hazards, ASR drift) + caption sync |
| `pipeline/captions.ts` | pure caption timing/text audit + deterministic sync to final audio |
| `pipeline/storyqc.ts` | continuity / styleGuide / transitions / beats schema |
| `pipeline/sceneaudit.ts` | Chromium: `cam.audit` + `W.audit` for every scene |
| `pipeline/audit.ts` | shared issue report shape |
| `specs/qa.ts`, `specs/qa_engine.ts` | self-test (pure pipeline + browser engine math) |

`produce.ts` runs `scriptqc` and `storyqc` before `build`; `scaffold.ts` runs `scriptqc` after captions. `sceneaudit` is explicit because it builds every scene in Chromium. Full schemas and regeneration checklist: `manual/quality-gates.md`.

## Performance (sandbox cloud reference, Lite3D)

- 1080×1920: ±2.5 min/frame per 1 min video. 720p: ±1.2.
- Scenes with hundreds of objects/particles slow down; use small `seg` and static textures.

## Extending Engine

- New prefab → `props/shapes3d.ts` (return group). New pose → `POSES` in `stickman.ts`. New transition → `composite()` in `playback.ts`.
- After changing engine run `node pipeline/sa.ts selftest` (includes `layertest`).

## Character Board, Hand IK, Head & Hair (rev Dec 2026)

- **`charBoard()` (world.ts)** = single source of character board position for Babylon.js, Blender & object attachment. Plane facing camera (Y-axis), then **pulled along camera→foot direction** for distance `boardPull` (default 0.16 × height) and scaled proportionally (`m = (L - pull)/L`) → identical screen projection, but board width (0.8 × height) no longer penetrates near object. Old bug cause "face appear-disappear": board standing at foot so left/right sides cut by chair/table edge when camera moves. Blender: board visible no shadow; board `<id>_sh` at original position (not visible to camera) casting shadow.
- **Arm IK (stickman.ts):** `st.ik = {R:{p,w}, L:{p,w}}` (character screen units) → `solveArm` 2-rod (elbow to tip, may extend ≤ 1.35× cartoon style), combined with pose (`w`). Source target: `hold 'both'` (2D), `W.attach(...,{hand:'both'})` and `ch.reach(...)` — computed in `W.resolveAttachments` after camera known (`boardUnits` projects world point to plane along camera direction).
- **Arm board:** if hand reaches object closer to camera than body (`armPull`), 2D hand + object drawn on secondary board (`part:'arms'`) at target depth; body (`part:'body'`) on main board → hand appears on paper/table, body remains under table. `W.attach 'both'` also uses board table slightly in front of object so hand covers object edge.
- **`bean` head:** super-ellipse (n=2.45), wider cheeks, narrower chin (`headPt/headPath`).
- **Dense hair:** head contour enlarged 1.05× cut by hairline line (`hairline`: fringe, temple, widow's peak); when looking away, back of head (relative to head center, not face) covered by hair. `long/bob` style has rear layer (`drawHairBack`). Test: `sa.ts holdtest`.
- **Blender:** cloud `props.cloud` (sprite `kind:'cloud'`) → 3D mesh cloud; grading compositor saturation/contrast; Windows path > 260 chars → work Blender in short-temp folder then move JPG to project.

## Rev Dec 2026 (2): Continuous Facing, Upper Arm, Board Pull Limit, Blinker

- **`charView(front, side)` (stickman.ts)** = single source of facing direction for 2D, Lite3D, Babylon.js, Blender & `resolveAttachments`. Old: `view = front < -0.3 ? 'back' : 'front'` and `flip = side < 0` → when camera passes in front of character, image suddenly mirror-reversed (side hair `side`, hair/hat/jewelry, badge) and when slightly behind, image cuts to pure back view (hair "covering face"). Now: `backK 0..1` (profile → back) gradually moves face outside head contour (cut at edge), darkens at end, and gradually lowers hair line to `BACK_HAIR_Y`; back view used only when `backK ≥ 0.97` (image nearly identical). Asymmetric detail drawn in screen frame (`fl` flip compensation). Two eyes → one eye gradually (`k1`). Test: `holdtest` → `view_smooth` (camera orbits character every 3°, no pixel jump > 2× neighbor; old logic produces jump 51%).
- **Separated limb segments (`limbSplit`):** when character drawn on two boards (`part:'body'|'arms'`), upper arm follows body board (behind object being held/grabbed), lower arm + hand on arm board. Old: entire arm on front board → upper arm appears passing through package/box.
- **`boardPull` limit (world.ts):** AABB of every solid mesh in world (not layer 0/decal/plane/wall/static object, not object being held) height = body height, cutting horizontal ray from foot→camera; board stops 4 cm before object. Foot inside object track (sitting) ignored. Test: `holdtest` → `board_block`.
- **Blinker:** material semi-transparent (`glass/water/tinted`, `opacity<1`) formerly auto double-sided → back box glass penetrating wall competed for depth (z-fighting) and blinked between frames. Now double-sided only if `doubleSided`. `blender_bridge` also copies `eevee_render.py` to short work folder if skill path > 200 chars (Windows).

## Rev Dec 2026 (3): Face Always Forward (Reference Style)

User observation on reference videos: face almost always forward & hair does not move even when camera angle changes; back view rare and is CUT (when character looks back); half-side view almost nonexistent. Progressive revision (2) actually made eye appear gradually half-disappeared. → `charView(front, side, mode)`: default mode `'front'` = `turn 0`, back view when `front < -0.58` (cut); mode `'free'` = revision (2) behavior. `ch.facing` (controller) selects mode; used by all backends. Test: `holdtest` → `view_front` (camera ±110°: head pixel diff < 0.3%) & `view_smooth` (free mode).