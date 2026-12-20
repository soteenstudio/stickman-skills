# Visual Rules (Authoritative Source)

> Core rules. If user provides new references/rules, **user rules take precedence** and this file is updated accordingly.

## Observed Patterns from References (Mandatory)

1. **Script has a hook** — opening raises a question that makes the viewer wait for the answer until the end. Answer may be subtle, not explicitly shown. (Detail: `script-rules.md`.)

2. **Looks 2D, feels 3D** — characters & objects in cartoon 2D style (flat/toon, dark outline), but environment & camera movement feel 3D (perspective, parallax, orbiting camera).

3. **Camera always cuts angle in the same environment** — occasionally briefly still (0.2–0.5 min) to show something, then moves again. Sometimes cuts to another scene.

4. **Build 3D environment first, then design camera movement** within it (one set used for multiple shots).

5. **Attractive movement**: show object A → slide to B (sometimes zoom-in for a few seconds) → slide to C, etc. Changing scene = transition with camera motion that continues (same direction).

6. **Captions** around 3/4 of screen bottom (±70% height), appear **one or two words at a time**.

## Additional Observations from 5 Reference Videos (Rick's Clips)

- Format: vertical 9:16, 720×1280, 30 fps, duration 57–67 min.
- **Characters**: round white head ~⅓ body height with thick black outline, minimal face (eye dot/oval, thick expressive brows, mouth line), thin black limb segments, small ball hands, "capsule"-shaped colored "shirt". Identity via attributes: hat (police, beanie, helmet), glasses, hair, beard, shirt color.
- **Strong expression** per story moment (slight smile/semiserious, wide-eyed surprise, ^^ laugh, panic).
- **Environment** richly detailed & bright (living room, box kitchen, exterior house, fort, grass field), warm lighting; night scenes have blue nuance with warm light source (lamp, candle).
- **Shots**: many low-angle & close-up face, close-up key objects (sofa feet, ticket, dragon ball), wide establishing for new location, top-down for room/bed.
- **Rhythm**: change angle every ±1–3 min; change location following story sentence.
- **Transitions**: whip/fast slide with motion blur, zoom-through, iris/pinch for viewpoint change, short dissolve. Duration 0.25–0.5 min.
- **Caption**: white, bold sans-serif, black outline + subtle drop shadow, centered, ±70% screen height, 1–2 words, appears with tiny pop.
- **Effects**: particles (dust, spray, rain), light glow, camera shake on impact / surprise.

## Character & Environment Revisions (Reference "RicksClips3000-14JT", Dec 2026)

- **Head not perfectly round**: slightly boxy-rounded, wider cheeks (default `headShape:'bean'`).
- **Dense hair** on each character (not 3 strands): `short`, `side`, `pompadour` (slick/boss character), `curly`, `long`, etc. Hair color distinguishes characters. Hat may cover hair.
- **Hand always touches object being held/grabbed**: `hold 'both'` / `W.attach(...,{hand:'both'})` / `ch.reach`.
- **Blender environment more semi-realistic & rich**: deep blue sky, 3D clouds, grouped grass & trees, sharp sun shadow, wood/log textures. Avoid muted/gray palette except sad/storm scene.
- **Face must not be cut** by side/background object (engine pulls character board to camera); if it still happens, keep object ≥ 0.4 m from character or increase `boardPull`.

## Engine Translation (Default Skill)

| Aspect | Default | API |
|---|---|---|
| Ratio/res/fps | 9:16, 1080p, 30 fps | `storyboard.json` |
| Mode | 3D: Blender Eevee semi-realistis (Claude Code, capable computer) → Babylon.js → Lite3D (Claude.ai chat / cannot install) → 2D if all impossible | `backend3d` |
| Scene duration | 2–6 min (following sentence) | `startWord`/`startAt` |
| Shots per scene | 3–5 key cameras, minimum 1 arc + 1 zoom-in | `cam.shot` / `cam.hold` |
| Hold | 0.2–0.5 min | `cam.hold(t, 0.3)` |
| Handheld | always active (amp 0.02–0.03 m) | default camera |
| Transition between locations | `whip` 0.3–0.4 min (consistent direction), `zoom` when entering detail/inner room | `transition` |
| Caption | white + black outline, y=0.70, 1–2 words | `captionStyle` |
| Grading | vignette 0.2–0.3; night: blue tint 0.18–0.25 | `meta.grade` |

## Per-Scene Visual Checklist

- [ ] Main action falls exactly on keyword (`S.at`).
- [ ] Camera moves from subject A to B (not still > 0.5 min).
- [ ] Character expression matches sentence emotion.
- [ ] Key story object shown in close-up at least once.
- [ ] Caption does not cover important elements (face not at 64–76% screen height during close-up, or adjust camera target).
- [ ] No camera penetrating wall / character accidentally clipped (check `stills --overview`).