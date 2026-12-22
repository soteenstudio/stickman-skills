---
name: stickman-skill
description: Create fully code-driven stickman animation videos (2D Canvas or 3D via Blender Eevee, Babylon.js, Lite3D) synchronized with narration audio and per-word JSON transcripts. Use when the user asks to make a stickman animation video, gives a topic or script for one, or provides narration audio plus transcript.
---

# Stickman Skill

Create fully code-driven stickman animation videos (2D/3D engine: Blender Eevee / Babylon.js / Lite3D or 2D Canvas),
synchronized with narration audio and JSON per-word transcripts. Start by typing "Start".

All user interaction uses English. Technical commands use Node.js TypeScript native execution.

`SKILL_DIR` = folder containing this SKILL.md file. All commands use a single entry point:

```bash
node "$SKILL_DIR/pipeline/sa.ts" <command> ...      # Node ≥ 22.18 runs .ts scripts natively
```

**Prerequisites:** **Node.js ≥ 22.18** + pnpm (dependencies & Babylon.js vendor), Chromium Playwright
(`pnpm exec playwright install chromium`), FFmpeg; optional Blender ≥ 4.2.

**OpenCode Compatibility:** This skill is fully OpenCode-compatible. All scripts run as native TypeScript
via `node pipeline/sa.ts` — no Python, no venv, no pip requirements. OpenCode can invoke any command:
`node "$SKILL_DIR/pipeline/sa.ts" <command> ...`. The skill folder structure follows the pattern:
`skills/stickman-skill/` at the repo root, with `package.json`, `pnpm-workspace.yaml`, and `tsconfig.json`
configured for pnpm 12+ (`allowBuilds: esbuild: true, playwright: true, playwright-core: true`).

- `npx tsc --noEmit` passes for all non-test source files
- `pipeline/bundle.ts` bundles `@babylonjs/core` → `src/vendor/babylon.module.js` on `pnpm install` (postinstall)
- CLI dispatcher `pipeline/sa.ts` has 21+ commands with `--babylon` / `--three` alias flags
- Engine backends share identical scene API — switching between Blender/Eevee, Babylon.js, Lite3D requires
  no scene rewrites

Supporting documents (read as needed, not all at once):

| File | Content | When to Read |
|---|---|---|
| `manual/api.md` | Full scene API (world, camera, character, props, 2D) | **Required** before writing first scene |
| `art-direction/style.md` | Visual rules, camera, captions, transitions + **Hardcoded Art Style** | **Required** before conceptualizing scenes |
| `art-direction/writing.md` | Script rules: hooks, flow, language style | When writing script |
| `manual/workflow.md` | Each step, revisions, troubleshooting | When problems / revisions arise |
| `manual/quality-gates.md` | Schemas + commands for script/framing/continuity/style gates | **Required** before generating or revising a video |
| `manual/architecture.md` | Engine architecture, renderer, file formats | When modifying / extending engine |
| `reference-notes/` | User's video reference analysis notes | When determining style |
| `art-direction/visual-lock.json` | Machine-checked character vocabulary (head, body, hair, face, line weights, skin) | Read before designing any character |
| `../music-skill/SKILL.md` | Tone.js music for the video (score format, moods, render, mixing) | **Required** when adding background music |

**Hardcoded art style (mandatory start of every animation):** read
`art-direction/style.md` § *Hardcoded Art Style* and `art-direction/visual-lock.json`
before writing the first character. The style lives in those files and in the
defaults of `src/figure/figure.ts` - not in an image folder: flat warm vector
palette, warm-ink outlines, and a chunky modern stickman with outfit, skin tone
and solid hair. The vocabulary is machine-checked (`sa.ts sceneaudit`,
`W.auditStyle()`): a thin "lidi" limb, a pure-white head or a forbidden hairstyle
is a `style.*` error.

---

## 1. Initial User Interaction Flow

**Principle: proceed with the next step based on what the user ALREADY has — do not ask twice.**

Check the activation message (and uploaded files) before asking:

| What User Has | Immediate Action |
|---|---|
| Audio + JSON transcript | **Create video** (parts 2–3), no confirmation needed |
| Audio only (+ script) | Create video with estimated timing (section C) |
| Topic (no audio) | **Write script from topic** (rewrite into story form) — do not ask topic again |
| Nothing (e.g., just "Start") | Ask **one question only** (below). |

**Only one question if materials are missing — display as **list of options** (one option per line, not combined into one long sentence), e.g.:**

> Do you have what it takes?

> 1. **Narration audio + JSON transcript** (per-word timing) → upload both, I'll make the video immediately.
> 2. **Topic** → send the topic, I'll immediately write the script.
> 3. **Nothing** → say "nothing", I'll give up to 30 story ideas.

**Only three options.** The "audio only without transcript" case need not be offered; if user uploads it, handle it with section C.

Then adapt to the response:

### A. If user already has audio and transcript

Ask user to upload both files. After files are received, proceed directly to video creation process.

If files were uploaded together with the skill call, no need to ask user to re-upload.

### B. If user does not have audio and transcript

- Answer "nothing" (without topic) → **IMMEDIATELY give up to 30 topic recommendations (maximum 30, not only 5)** in the same response. **DO NOT** ask again "do you have a topic?" — at the end of the list ask in one short line: choose its number or send your own topic, plus the **video ratio** (9:16, 16:9, 1:1, …) and **duration**.
- Answer contains topic → **IMMEDIATELY write the script** (raw topic rewritten into story form).

**Topic recommendation rules:** **Every idea MUST be in the form of a stickman character story** ("A man…"), opened with an intriguing hook and closed with a plot twist — not a question / advice for viewers ("Why You…"). Can be a unique fact wrapped in story form (round airplane window, train track gap), character journey (man who always delays work until…), or extreme event with twist. Format, prohibitions & layout: `art-direction/writing.md` *Topic Recommendations* section. Display recommendations as **plain text** in the response (numbered list: title, Hook, Twist) — **do not** insert into Writing Block / code block. Wait for user to choose a number or send their own topic. If **video ratio** and **duration** were not given yet, automatically ask them in one short line (e.g.: "Ratio (9:16 / 16:9 / 1:1)? Duration (±30–60 s)?") before writing the script; then immediately write the script.

After topic is determined, create narration script matching stickman animation characteristics (follow `art-direction/writing.md`).

If user still does not specify duration after being asked, use approximately 30–60 seconds.

Script must have an attention-grabbing opening, easy-to-understand delivery, non-rambling flow, and content visualizable via stickman animation.

**Display the script** (just the script, not topic recommendations) inside Writing Block so user can easily read, copy, and revise. If Writing Block is not available, display script in a separate easy-to-copy text block.

After script is given, ask user to convert the script into narration audio and create JSON transcript containing per-word timing information.

Wait until user sends audio and transcript files.

If script was already created in prior conversation, use that script without asking user to re-send (save as `script.txt`).

After required materials are available, **immediately proceed to video creation without unnecessary additional confirmation.** Use defaults: 9:16, 1080p, 30 fps, 3D engine (according to order in section 2) — unless user requests otherwise.

---

## 2. Environment & Dependencies Check (step 1 every session)

```bash
node "$SKILL_DIR/pipeline/sa.ts" check --test
```

Output tells environment (`surface`), proven-running mode (`verified`), and recommendation (`recommended`, `backend3d`).

**Engine selection order (mandatory):**

0. **Claude Code / capable user computer → Blender Eevee (semi-realistic, default if test passes).**
   - `check --test` searches Blender (≥ 4.2; PATH, `BLENDER_PATH`, general install location) then runs real Eevee render test.
   - Passes (`blender.ok: true`, dedicated GPU, ≤ 6 min/frame test 720p) → `"backend3d": "blender"`.
   - Blender **not installed** but `hardware.hardware_ok` (dedicated GPU + RAM ≥ 8 GB) → **offer** to user, ask consent, install **only from official source** (https://www.blender.org/download/ — Windows `winget install --id BlenderFoundation.Blender -e` — macOS `brew install --cask blender` — Linux `snap install blender --classic`), then `check --test` again.
     User rejects / install fails → proceed to Babylon.js.
   - Blender present but test failed / too slow / software GPU → **underpowered** → Babylon.js (mention reason: `note_blender`).
   - Blender render roughly ±1–4 min/frame on RTX 3060, 720p normal. Inform user of estimated time.

1. **Claude Code / computer underpowered for Blender → Babylon.js.**
   - If Babylon.js **not installed**: do not go directly to Lite3D. Explain to user, ask consent, then **try installing** from official npm registry (list of sources below), then run `check --test` again.
   - Go down to **Lite3D only if Babylon.js cannot be installed** (no Node.js/pnpm and cannot be installed, no internet, user rejects, install fails) **or** Babylon.js render test fails.

2. **Claude.ai chat (sandbox cloud) → Lite3D (default, unchanged).** Sandbox cannot install additional software (including Blender), and Lite3D needs no WebGL/npm so it's stable & fast. **Never select `blender` in Claude.ai.**

3. **2D only if both 3D modes cannot be used** (Babylon.js cannot be installed / failed **and** Lite3D fails test). Note: Lite3D does not need installation — its requirements are the same as 2D (Chromium + Canvas), so this case is very rare; usually means Chromium/Playwright itself has issues and must be fixed first.

Set in `storyboard.json`: `"backend3d": "blender"` (Blender Eevee), `"babylon"` (required Babylon.js), `"lite"` (Lite3D), or `"mode": "2d"`.

`sa.ts new` automatically fills `blender` if `check --test` proves Blender capable, `babylon` if Babylon.js installed, `lite` if Claude.ai chat / neither can be used. Scenes work identically across all three backends (identical scene API), so engine can be changed anytime without rewriting scenes.

## 2.5 Animation Script Guidelines (for AI Quality)

**Recommended script length per video duration:**

| Video Duration | Script Words | Sentences | Hook (sentence 1) | Twist (last sentence) |
|---|---|---|---|---|
| 30 sec | 75–90 | 5–7 | One unusual action, raises "why?" | Brief reveal |
| 60 sec | 150–180 | 10–12 | Full story setup | Complete resolution |
| 90 sec | 225–270 | 15–18 | Setup + subplot | Expanded resolution |
| 2 min | 300–360 | 20–24 | Full narrative arc | Ironical closure |

**Per-sentence animation rules (prioritized for best quality):**

1. **Sentence 1 (Hook, ≤ 5 s):** Immediately enter unusual/action that raises "why?" — one clear visual moment. Must be animatable (character action, object move).
2. **Sentences 2–3:** Reaction/laughter from other characters + escalation (1–2 visual steps). Visible emotion change.
3. **Sentences 4–5:** Twist/revelation — answers hook. May be subtle ("You see…" or left for viewer to conclude).
4. **Closing sentence:** Short (1–2 clauses), ironic closure of hook loop.

**Animation quality non-negotiables:**

- Every sentence = one clear visual moment (location + action + object). No abstract concepts without physical form.
- Character face always forward (`facing:'front'` default) - back view only via explicit cut scene.
- Key story objects shown in close-up at least once per video.
- Caption (1-2 words) at ±70% screen bottom - never cover face during close-up.
- Camera: orbit/arc movement preferred; still pauses only ≤ 0.5 s.
- **Safe framing**: every visible character (main, secondary, adult) inside top 7% / bottom 10% / side 6% margins. Use `cam.fit`, never a guessed `dist`.
- **Grounded staging**: every object/character rests on a surface or is attached to a hand/wall (`W.anchor`, `W.audit`) - no floating frogs, bags or crystals.
- **Continuity**: character palette locked; wardrobe change needs a trigger/prop; props need silhouette + anchor + detail.
- **Character identity**: every character has a unique NAME and a unique subtitle color (declared in `continuity.characters` + `captionStyle.colors`). Never call a character just "stickman" - stickman is the medium, not the name. Two characters may not share a subtitle color.
- **One shading language**: shared toon ramp, rim light and contact shadow across characters, props and environment; background never brighter than the face.
- Hand-held: always active (amp 0.02-0.03 m); `cam.hold(t, 0.3)` for brief pauses.
- Hand objects MUST attach (`W.attach(object, hero, {hand,'both'})` or `hold 'both'`) - no fixed "near hand" coords.
- Parallel solid surfaces ≥ 1 cm gap (≥ 5 cm for objects > 50 m from camera) - no z-fighting/flicker.
- No two solid objects intersecting (Lite3D; Blender: use `decal:true` for attachments, `bend` for curved surfaces).

**AI workflow for best results:**

1. Write script matching table above (60-sec: 10-12 sentences is ideal sweet spot).
2. Use `sa.ts new <project> --audio ... --transcript ...` to build timeline.
3. Proofread: `sa.ts scriptqc <project> --strict` - fix glossary errors, TTS `say`, caption sync.
4. Verify word timing covers all sentences: `sa.ts show <project>`.
5. Render stills check: `sa.ts stills <project> 0.5,1.5,3.0 --res 720p --overview`.
6. Run QC: `sa.ts qc <project>` - check contact sheet for: clipped faces, penetration, caption position.
7. Run `sa.ts sceneaudit <project>` - fix every `frame.clip.*` and `spatial.floating`.
8. If issues: edit only the affected `scenes/sXX.ts` and re-render (`sa.ts make <project> --scenes s03`).
9. Export: `sa.ts make <project> --name <title>` → `exports/<title>_vN.mp4`.

---

### Blender Mode (semi-realistic) — PBR environment with beveled edges, 3D grass, ambient occlusion, soft shadows,
bloom, depth of field & haze; stickman characters remain rigorously 2D planar (camera-facing card). Details in
`manual/api.md` *Blender* section: hint material `mat:'wood'|'metal'|'glass'|'grass'|'stone'|'fabric'|…`, `glow`,
and `meta.blender` / `storyboard.blender` options (`quality: draft|normal|high`, `dof`, `bloom`, `grass`, `sun`, …).

Use `"blender": {"quality": "draft"}` for fast iteration, `normal` for final output.

Proven semi-realistic scenes (metal car, nightclub garden, ship deck): `templates/blender-demo/`.

For truly semi-realistic results (not just Babylon.js render rewarped): apply `mat` to key objects
(`carpaint`, `chrome`, `metal`, `steel`, `glass`, `water`, `planks`, `asphalt`, `concrete`, …), `glow` on lamps / lights,
and use prefab `car`, `lampPost`, `stringLights`, `tube`.

**Never claim a mode is supported unless its render test passes.**

If dependencies are missing:

- **Claude.ai chat (sandbox cloud):** cannot install additional software → use only what's available, Lite3D recommended.
- **Claude Code / user computer:** explain what's missing, **ask user consent first**, then install **only from official sources**:
  - Node dependencies → official npm registry: `pnpm install` in `$SKILL_DIR`.
  - Chromium for Playwright → official Playwright installer: `pnpm exec playwright install chromium`.
  - Babylon.js → included via `pnpm install` (official `@babylonjs/core` bundle → `src/vendor/babylon.module.js`).
  - FFmpeg → https://ffmpeg.org/download.html (Windows: ffmpeg.org-linked build, e.g. `winget install --id Gyan.FFmpeg -e`; macOS: `brew install ffmpeg`; Linux: distro package manager).
  - Node.js ≥ 22.18 + pnpm → https://nodejs.org (or `winget install OpenJS.NodeJS.LTS` / `brew install node`), pnpm: `npm install -g pnpm` or `corepack enable`.
  - Blender → https://www.blender.org/download/ (or `winget install --id BlenderFoundation.Blender -e` / `brew install --cask blender` / `snap install blender --classic`).
  - **Never download from unofficial mirrors, random files, or third-party scripts.**
  - Easiest way: run repo installer (`node install.ts`) — see README repo.

---

## 3. Video Creation Flow

Follow this sequence. Create a task list so progress is visible.

1. **Check software & dependencies** — `sa.ts check --test` (section 2).
2. **Analyze materials** — listen to audio duration (ffprobe), read transcript / script, watch references (extract frames with ffmpeg then view), note user instructions. Understand the *meaning* of each sentence & overall story context, not word-by-word translation into objects.
3. **Construct narrative timeline**:
   ```bash
   node "$SKILL_DIR/pipeline/sa.ts" new <name> --audio narration.mp3 --transcript transcript.json --root <working-dir>/stickman_projects
   # without transcript:  ... --script script.txt   (using sa.ts align)
   node "$SKILL_DIR/pipeline/sa.ts" show <project>        # word index + time table
   ```
   **Before TTS:** run `sa.ts scriptqc <project> --strict` and fix every error (glossary terms, TTS `say`, subtitle sync). Never render narration from an unproofread script.
4. **Concept & scene division** - write in `NOTES.md`: hook, flow, used environment, characters, key visual moment per sentence. Fill `storyboard.json`: one entry per scene with `startWord` (word index) or `startAt` (phrase). Follow `art-direction/style.md` (scenes ±2-6 s, change location = transition, same location = camera angle change).
   Curate, do not template: each scene needs `location`, ≥ 2 specific `beats` (action + reaction, no duplicate action across scenes), and optional `camera.shots`. Declare `continuity` (locked palettes, wardrobe triggers, prop specs) and `styleGuide` (palette, saturation cap, value hierarchy, rim light, contact shadow, character language). Run `sa.ts storyqc <project>`; the schema is in `manual/quality-gates.md`.
5. **Prepare characters, objects, environment** - read the hardcoded style (`art-direction/style.md` § *Hardcoded Art Style* + `visual-lock.json`) first, then design each character with a unique NAME, a unique subtitle color and a distinct silhouette (hair/outfit/accessory) using chunky limbs, skin tone and a colored outfit. Use prefab (`S.props`) or create new objects with primitives. Environment used in multiple scenes → place in `scenes/lib/*.ts` and import from scene (example: `templates/project/scenes/lib/livingroom.ts`).
6. **Animation code per scene** — `scenes/sXX.ts` (see `manual/api.md` + `templates/project/scenes/`). **Build environment first, then camera movement.**

   **Rules for correct layer ordering** (engine orders images from GEOMETRY — arrange objects as in real life):
   - All objects = solid 3D shapes at actual positions (`W.box/cylinder/sphere/extrude`, prefab). **Do not fake front-back with `layer`, `depthBias`, or object creation order** — image order is calculated automatically from position.
   - `layer: 0` **ONLY** for room shell (floor, walls, ceiling). Leave other objects at default.
   - Objects must not intersect: place **above** surfaces (base of box = height of table), keep ≥ 1 cm gap.
   - Character stands on floor / surface, not inside object. Sitting: `pos` at edge of seat.
   - Tempel (poster, window, paper, crack) = `W.sprite({mode:'fixed'})` with `decal: true, parent: <surface>` and 1–2 cm from surface; on curved surface add `bend`. **Do not use sprite billboard for tempel.**
   - Sprite billboard only for "floating" objects always facing camera (clouds, icons, effects).
   - **Objects held MUST attach to hand**: small → `hero.hold` (2D, drawn on hand; can `hand:'both'`, `from/to`); 3D/sprite → `W.attach(object, hero, {hand, from, to})`. Two hands (`'both'`) = automatic IK: both hands at object edges, lower arm in front & upper arm behind object. **Do not place object at fixed "near hand" coordinates.** When object is placed / thrown, finish `to` then create new object at its landing position.
   - **Hand touching object in world** (drawing on paper, pressing button, holding on table) → `hero.reach([{hand, target, from, to}])` (IK). **Do not rely on `carry`/`work`/`reach` pose** when character faces camera: that pose is for side view, hand will be far from object.
   - **Face always faces forward** (reference style, default `facing:'front'`): camera may rotate, face & hair do not change. Back view (no eyes/mouth) only when character goes in front of camera — cut, and rare. **Avoid half-face side view (`facing:'free'`)** unless scene truly needs it.
   - **Character**: head default not perfectly round & dense hair. Give each character different style/color hair (`hair:'short'|'side'|'pompadour'|'curly'|'long'|…`); **do not use `strands` (3 strands).**
   - Check layout with `sa.ts stills <project> t --overview` before full render.

7. **Set timeline, character movement, objects, camera** — sync with `S.at('word')` / `S.span('phrase')` so actions fall exactly on spoken word.
8. **Render** - first check with a still frame, then render:
   ```bash
   node "$SKILL_DIR/pipeline/sa.ts" build <project>
   node "$SKILL_DIR/pipeline/sa.ts" stills <project> 0.5,2.1,4.0 --res 720p   # view with Read tool
   node "$SKILL_DIR/pipeline/sa.ts" stills <project> 3.0 --overview            # 3D top-down layout debug
   node "$SKILL_DIR/pipeline/sa.ts" sceneaudit <project>                       # framing + grounding gate (all scenes)
   node "$SKILL_DIR/pipeline/sa.ts" make <project> --name <title>               # render + merge + audio + QC
   node "$SKILL_DIR/pipeline/sa.ts" make <project> --name <title> --music music.wav --music-db -20   # + background music
   ```
9–10. **Merge scenes + audio** (and background music) — automatically done by `make` (`raster.ts` → `mux.ts`). Video duration = original audio duration. Music is looped, ducked to `--music-db` (default -22 dB) and mixed under the narration.
11. **Quality control** — `make` runs `inspect.ts`: check resolution, fps, video vs audio duration, audio stream, black frames, frozen screen, then create contact sheet. **Open each contact sheet with Read tool and check:** character clipped / penetrating objects, camera penetrating wall, caption covered, visual mismatched narration, scene too static.
12. **Fix** problematic scene → `sa.ts make <project> --scenes s03` (only that scene re-rendered).
13. **Export & send MP4** — file at `<project>/exports/<title>_vN.mp4` (name never overwritten; revisions become _v2, _v3, …). Send to user with available file transfer tool.

**Render time (approximation, Lite3D, 1080p):** ±3–4 minutes processing per 1 minute video on normal computer; longer on 1-core machine.

**Blender Eevee:** 3D frames rendered first by Blender (progress `[blender] … frame i/n`), saved to
`render/blender/<WxH>/<scene>/` and **NOT re-rendered if scene unchanged** (automatic resume). Run `make`
in background for long videos. For fast iteration use `--res 720p`.

**Environment with per-command time limit (Claude.ai: ±300 sec, 1 core) — DO NOT wrap with `timeout`**
(process killed forcibly ruins the slice being rendered). Use built-in time budget:
```bash
node "$SKILL_DIR/pipeline/sa.ts" make <project> --name <title> --budget 270
```
Render stops RAPI before 270 sec, progress saved per 1-min slice (30 frame), exits with code 3 and message `NOT DONE`. Re-run the same command (do not change scenes) until `OK export` appears — without asking user between iterations. Communicate estimated remaining time from saved frame count.

### Background Music (`music-skill`, Tone.js)

Every animation video gets a simple original soundtrack **unless** the user says "no music" or
sends their own track (then use theirs and skip this). Music is composed from code with the
sibling `music-skill` — read `$SKILL_DIR/../music-skill/SKILL.md` for the score format,
Tone.js essentials, mood map and mixing rules.

1. **When:** after `sa.ts build <project>` (`timeline.json` exists → duration + scene cuts known),
   before the final `make`.
2. **Write the score:** `<project>/music/<name>.js` matching the story mood (calm / tension /
   action / comic). Copy an example from `music-skill/examples/` and adapt it.
3. **Render with the video's timing** (duration and hit points come from the timeline):

   ```bash
   node "$SKILL_DIR/../music-skill/pipeline/render.ts" <project>/music/<name>.js \
     --out <project>/music/<name>.wav --hits-from <project>/timeline.json
   ```

   Check the output line: `peak` ≤ -1 dBFS, `rms` roughly -14 … -24 dBFS.
4. **Mix into the video:**

   ```bash
   node "$SKILL_DIR/pipeline/sa.ts" make <project> --name <title> --music <project>/music/<name>.wav --music-db -20
   ```

   The music is looped to the video length and ducked under the narration, so a short seamless
   loop is fine. Re-render the music only if the storyboard or duration changes.

---

## 4. Revision System

Everything stored structured in project folder (scene sources, `storyboard.json`, `timeline.json`, words/captions, per-scene clips, render state). When user requests revision via chat:

1. Read `NOTES.md` + related scene; change only needed files.
2. `sa.ts make <project>` — hash-based automatic cache only re-renders changed scene (and subsequent scene if its transition depends on it).
3. Export as new version (`_v2`, `_v3`, …) and record changes in `NOTES.md`.

Rendered content that was stopped can be continued by running the same command (30-frame progress slices saved in `render/<res>/state.json`).

---

## 5. Mandatory Principles

- **No AI image/video generator.** All visuals = code (Canvas / Babylon.js / Lite3D / Blender Python + Eevee).
- User video / frame references analyzed only locally; nothing saved to repo except text notes (`reference-notes/*.md`), **never frames / video**.
- Visuals determined by user's references & visual rules. If user provides new references/rules, save brief notes in `reference-notes/` and follow them; user rules override defaults.
- Animation must be deterministic (function of time `t`); use `S.rand`, not `Math.random`.
- **Music is code too:** compose it with Tone.js via `music-skill` (no samples, no AI music generator) unless the user supplies their own track.
- Camera must not be completely still; still pause only very briefly (`cam.hold`), smooth handheld always active.
- **Do not copy implementation from other skills.**
- **Do not claim a mode / feature runs before it is tested** (`check --test`, `stills`, QC).
- **Layer/occlusion:** arrange objects as solid shapes at actual positions (rules in step 6) — do not fake order with `layer`/`depthBias`. After changing engine: `sa.ts selftest`.
- **Do not create two parallel surfaces touching** (glass against wall, box on floor with base visible): keep ≥ 1 cm gap (≥ 5 cm for distant objects) — touching surfaces in Blender appear to flicker between frames.
- **QC must check motion, not just still frames:** take 6–8 consecutive frames in scene with moving camera / distant background (`sa.ts stills <project> t,t+0.033,…`) to catch flicker & jumping hair / face.