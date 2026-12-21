# Workflow, Revisions & Troubleshooting

## Project Folder

```
stickman_projects/<name>/
  audio/narration.*     original audio (unchanged)
  references/           user's visual references
  scenes/sXX.ts         scene code (+ scenes/lib/*.ts for shared environment)
  storyboard.json       scene plan (edited by AI)
  timeline.json         build result (do not edit manually)
  words.json / sentences.json / captions.json / align_meta.json
  render/<res>/clips|chunks|state.json, render/stills, render/qc
  exports/<title>_vN.mp4  + LATEST.txt
  NOTES.md              concepts, scene division, revision history
```

Project location `stickman_projects`: in working directory (Claude Code: user project folder; Claude.ai: sandbox working directory). **Do not save project inside the skill folder** (may be read-only).

## Quick Workflow

1. `sa.ts check --test`
2. `sa.ts new <name> --audio ... --transcript ...` (or `--script` without transcript)
3. `sa.ts scriptqc <project> --strict` → fix the script/glossary before TTS/subtitles
4. `sa.ts show <project>` → determine scene cuts → write `storyboard.json` + `NOTES.md` (setiap karakter: nama unik + captionColor unik)
5. `sa.ts storyqc <project>` → fix continuity / style guide / transitions
6. Read the hardcoded style (`art-direction/style.md` § *Hardcoded Art Style* + `visual-lock.json`) then write `scenes/*.ts` (start from `templates/project/scenes/`), `sa.ts build`
7. `sa.ts stills <project> t1,t2,... --res 720p` → view → fix (repeat until good)
8. `sa.ts sceneaudit <project>` → fix every `frame.clip.*` and `spatial.floating`
9. `sa.ts make <project> --name <title>` → read `render/qc/sheet_*.jpg` → fix problematic scene → `make` again
10. Send `exports/<title>_vN.mp4`

## Revisions from Chat

- "Scene 3 camera too fast" → modify `scenes/s03.ts` → `sa.ts make <project>` (only s03 & dependent clips re-rendered) → `_v2`.
- Change cut point → modify `storyboard.json` (`startWord`) → `make` (affected scene automatically re-rendered due to timeline hash change).
- Change caption → `captionStyle` in storyboard or edit `captions.json`.
- Record every revision in `NOTES.md`.

## Troubleshooting

- **Character face/body clipped or appear-disappear near chair/table/wall** → engine already pulls board to camera (`boardPull`, default 0.16 × height). If still happens, increase `W.character({ boardPull: 0.4 })` or add distance.
- **Character body/hand appears passing through front table** → this version limits board pull by solid object in front of character (`W.obstacleDist`). Ensure table made from `W.box`/prefab (not `plane`/decal) so it's detected.
- **Eye/face half-disappearing or hair moving when camera angle changes** → ensure character uses `facing:'front'` (default): face always forward, back view only cut when looking back. Test: `sa.ts holdtest` (`view_front`; `'free'` tested `view_smooth`).
- **Blender: flicker in background** → almost always two parallel surfaces touching (z-fighting): e.g. glass/air box side touching wall, or thin 0-thick box on floor. Semi-transparent surfaces no longer double-sided; keep ≥ 1 cm gap (≥ 5 cm for objects > 50 m from camera) between parallel surfaces.
- **Hand not touching object** → do not use `carry`/`work`/`reach` pose for touching; use `ch.reach` (world point), `W.attach(..,{hand:'both'}`) or `hold 'both'` (IK). Check with `sa.ts stills`.
- **Blender: `FileNotFoundError ... dump.json` on Windows** → project path too long; this version auto uses short temp folder. If still, move project to shorter folder.
- **| Symptom | Solution |**
  - `Cannot launch Chromium` | Claude Code: `pnpm exec playwright install chromium` (after user consent). Set `CHROME_PATH` to installed Chrome/Edge.
  - Log `[babylon] not available` | Normal if Babylon.js not installed → Lite3D used.
  - `backend3d 'blender' selected but Blender not found` | Install Blender ≥ 4.2 from blender.org or set `BLENDER_PATH`, then `check --test`; or switch `backend3d` to `babylon`.
  - `Frame Blender not yet available` | Render via `sa.ts stills/render/make` (not `preview`) — that script runs Blender first.
  - Blender too slow | `"blender": {"quality": "draft"}` in storyboard for draft, `--res 720p`, or reduce `grass.density`.
  - Blender result needs detail check | `SA_BLENDER_KEEP=1` keeps `render/blender/<WxH>/<scene>/_work/dump.json`; re-run Blender with `SA_BLENDER_OPTS='{"sun":5}'` to try options.
  - Object penetrating / wrong image order | Ensure latest skill version (`sa.ts layertest`). Do not create two solid objects intersecting (Lite3D); use `layer:0` for room shell, `decal:true` for attached object, `bend` for attached on curved surface, or `depthBias` (+ = drawn earlier/behind). Check with `stills --overview`.
  - Blurry/broken at close-up | Ensure latest skill version (`sa.ts sharptest` must pass). Textures now follow display size; do not excessively increase `texRes`.
  - Attached object (window/crack/logo) floating on body → Use `W.sprite({mode:'fixed', bend:{radius: R, axis:'x'}})` to bend following cylinder.
  - Camera penetrating wall | Reduce `dist`, or change `yaw` so camera stays inside room (see overview).
  - `[at] word not found` | Word not in that scene range; check `sa.ts show` (punctuation ignored, lowercase).
  - QC: frozen screen → Add camera/character motion (minimum handheld, hold ≤ 0.5 s).
  - QC: duration mismatch | Re-run `sa.ts build` after changing audio.
  - `scriptqc`: glossary error | Fix the script or add the term to `<project>/glossary.json` (canonical + `say`); never bypass with `--no-check` for a final render.
  - `scriptqc`: caption.textDrift / caption.outOfAudio | Re-run `sa.ts captions <project>` after the final audio; do not hand-edit stale captions.
  - `sceneaudit`: frame.clip.* | Replace the shot distance with `cam.fit` and check all visible characters, not only the target.
  - `sceneaudit`: spatial.floating | Anchor the object (`W.anchor(obj, {on: surface})`) or attach it to the hand; intentional floaters set `float:true`.
  - `storyqc`: continuity errors | Add a `trigger`/`prop` for wardrobe changes and a full prop spec (silhouette, anchor, detail) - see `manual/quality-gates.md`.
  - Render slow | Use `--res 720p` for draft; reduce particles/dynamic textures.