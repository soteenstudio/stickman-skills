# Visual Rules (Authoritative Source)

> Core rules. If user provides new references/rules, **user rules take precedence** and this file is updated accordingly.

## Observed Patterns from References (Mandatory)

1. **Script has a hook** - opening raises a question that makes the viewer wait for the answer until the end. Answer may be subtle, not explicitly shown. (Detail: `writing.md`.)

2. **Looks 2D, feels 3D** - characters & objects in cartoon 2D style (flat/toon, dark outline), but environment & camera movement feel 3D (perspective, parallax, orbiting camera).

3. **Camera always cuts angle in the same environment** - occasionally briefly still (0.2-0.5 s) to show something, then moves again. Sometimes cuts to another scene.

4. **Build 3D environment first, then design camera movement** within it (one set used for multiple shots).

5. **Attractive movement**: show object A -> slide to B (sometimes zoom-in for a few seconds) -> slide to C, etc. Changing scene = transition with camera motion that continues (same direction).

6. **Captions** around 3/4 of screen bottom (±70% height), appear **one or two words at a time**.

## Additional Observations from 5 Reference Videos (Rick's Clips)

- Format: vertical 9:16, 720×1280, 30 fps, duration 57-67 s.
- **Characters**: round skin-toned head ~⅓ body height with thick ink outline, minimal face (eye dot/oval, thick expressive brows, mouth line), **chunky ink limbs (not thin sticks)**, round skin-colored hands, "capsule"-shaped colored "shirt". Identity via attributes: hat (police, beanie, helmet), glasses, hair, beard, shirt color.
- **Strong expression** per story moment (slight smile/semiserious, wide-eyed surprise, ^^ laugh, panic).
- **Environment** richly detailed & bright (living room, box kitchen, exterior house, fort, grass field), warm lighting; night scenes have blue nuance with warm light source (lamp, candle).
- **Shots**: many low-angle & close-up face, close-up key objects (sofa feet, ticket, dragon ball), wide establishing for new location, top-down for room/bed.
- **Rhythm**: change angle every ±1-3 s; change location following story sentence.
- **Transitions**: whip/fast slide with motion blur, zoom-through, iris/pinch for viewpoint change, short dissolve. Duration 0.25-0.5 s.
- **Caption**: white, bold sans-serif, black outline + subtle drop shadow, centered, ±70% screen height, 1-2 words, appears with tiny pop.
- **Effects**: particles (dust, spray, rain), light glow, camera shake on impact / surprise.

## Character & Environment Revisions (Reference "RicksClips3000-14JT", Dec 2026)

- **Head not perfectly round**: slightly boxy-rounded, wider cheeks (default `headShape:'bean'`).
- **Dense hair** on each character (not 3 strands): `short`, `side`, `pompadour` (slick/boss character), `curly`, `long`, etc. Hair color distinguishes characters. Hat may cover hair.
- **Hand always touches object being held/grabbed**: `hold 'both'` / `W.attach(...,{hand:'both'})` / `ch.reach`.
- **Blender environment more semi-realistic & rich**: deep blue sky, 3D clouds, grouped grass & trees, sharp sun shadow, wood/log textures. Avoid muted/gray palette except sad/storm scene.
- **Face must not be cut** by side/background object (engine pulls character board to camera); if it still happens, keep object ≥ 0.4 m from character or increase `boardPull`.

## Framing & Safe Margins (MANDATORY - audit bintang-lega 00:26-00:32, 01:06-01:12)

Every visible character - main, secondary, or adult - must stay inside the safe frame. A shot that only fits the target is not framed.

| Edge | Minimum margin | Rule |
|---|---|---|
| Top | 7% of frame height | head/hair fully visible, never cut |
| Bottom | 10% | feet inside, unless the shot is an intentional close-up (body span > 2.4 frames) |
| Left/right | 6% | torso and both arms inside |

- Use `cam.fit(t, { target, yaw, pitch, fov })` for character shots. It derives the distance from the subject height, FOV, aspect and margins - never guess `dist`.
- `cam.fit` recentres a character target on the body middle. `center:false` keeps the chest aim (only for deliberate low/high angles).
- Check **all** characters at the still, not just the target: `sa.ts sceneaudit <project>` runs `cam.audit()` and reports every clipped subject with its time and edge.
- A close-up may cut the body at the bottom but **never the head or the eyes**.
- Captions live at y ≈ 0.70: do not park a face behind them.

## Camera Motion & Transitions (MANDATORY - audit ~00:34)

- Every camera segment lasts **≥ 0.24 s**. Shorter = a jump cut, not a move.
- A single segment may change distance by **≤ 2.2×**, FOV by **≤ 14°**, yaw by **≤ 150°**, pitch by **≤ 45°**. Bigger moves are split into 2-3 keys.
- Use `cameraSmooth` (C2 smootherstep) or `inOutSine` for push-ins/zooms; `camera` only for operator-style arcs; **never `linear`** for camera.
- A `whip` is a transition (0.25-0.5 s), never a camera ease inside a shot. Motion blur comes from the transition, not from a sudden key.
- Consecutive keys must keep the same motion direction unless the story cuts. A target jump > 2 m needs an intermediate key or a cut.
- Between locations: whip/zoom with matching direction. Inside one location: shot change (orbit/arc), not a whip.
- `cam.audit()` also samples midpoints - run `sceneaudit` after every camera rewrite.

## Spatial Staging & Grounding (MANDATORY - audit 00:36-00:42)

- Every character, prop and particle emitter has a **physical footing**: floor, ledge, rock, hand, wall. Nothing hovers "near" its place.
- Build surfaces first, then `W.anchor(obj, { on: surface })` (or `W.anchor(obj)` to snap to the surface below). `W.audit()` flags floating and buried objects.
- Frogs/creatures sit ON the bank edge with a contact shadow; if they leap, their arc starts and ends on a surface.
- Objects held by a character use `hold` / `W.attach` / `reach` - never fixed coordinates beside the hand.
- Wall objects: `decal:true` + `parent` (and `bend` on curved surfaces).
- Intentional floaters (light beam, mist, hanging lamp) set `float:true`; billboard sprites are ignored by default.

## Continuity, Color Script & Props (MANDATORY - audit ~01:14-01:28)

- **Lock the character palette** across scenes (`continuity.characters.<id>.palette`). Same character = same shirt/hair/skin hex from scene 1 to the end.
- **Wardrobe change needs a trigger or a prop**: waking up -> pajamas, ceremony -> cloak, disguise -> mask. A color change without a story reason is a bug.
- **Props are designed objects, not primitives**: a bag needs a silhouette (satchel with flap), an anchor (straps on both hands or shoulder) and detail (stitch, clasp, buckle). A plain yellow oval is not a bag.
- The prop must be attached to the rig/hand for the whole time it is on screen (`hold 'both'` / `W.attach`), and the hands must actually touch it.
- Prop state changes (given, opened, dropped) are beats in the storyboard, not random per-scene variation.

## Anti-"AI Slop" Scene Curation

Generic output = default shape + default color + default camera with no reason. Curate every scene:

- **Each scene has 2+ specific beats** (`storyboard.scenes[].beats`): action + reaction, not "walks / looks / smiles".
- **No repeated action across scenes**: if two scenes do the same thing, cut one or change it.
- **Palette before geometry**: pick 3-5 colors per scene from `styleGuide.palette`, assign them to rock / crystal / light / character, then build.
- **Light motivates color**: a glowing crystal must cast its color on a nearby surface; otherwise it is a sticker.
- **Empty frame is a bug**: every frame needs a foreground, midground and background element (even a dark silhouette). Audit 00:56 was a nearly empty dark frame.
- **Saturation budget**: effect colors (rainbow, crystal, star) are accents, not fields. Cap at `styleGuide.saturationCap` (≤ 1.15). Use tinted whites and value contrast instead of max-chroma fills.

### Crystal cave recipe (replaces solid cones + flat rainbow, audit 00:48-01:04)

1. Floor: dark violet rock with a subtle facet texture.
2. Walls/ceiling: irregular extruded silhouettes at several depths, not one flat backdrop.
3. Crystals: `props.crystalCluster` - tapered hex prisms, a bright inner core, a darker base rock and a contact shadow. 3 sizes: foreground hero, midground clusters, background sparks.
4. Light: ONE warm shaft from the entrance + 2 cool rim lights behind the hero cluster. Every emissive crystal has a matching `W.light` with low intensity.
5. Caustic: a low-alpha spectral fan on the wall (screen blend), not a solid rainbow arc.
6. Atmosphere: sparse dust particles and layered fog; keep values separated (background 0.25 / mid 0.5 / character 0.85).

## Art Style Unification (MANDATORY - audit: 2D cutout vs flat 3D)

- **One shading language per video**: characters, props and environment share the toon ramp, outline policy and light direction. Do not mix thick-ink 2D characters with unshaded low-poly backgrounds.
- **Rim light**: every key subject gets a thin rim from the scene's key light (`styleGuide.rimLight`). It separates the character from the background.
- **Contact shadow**: every standing object/character has a soft blob or cast shadow at its base. No shadow = floating.
- **Material/texture treatment**: environment uses one texture family (paper grain, stucco, rock facets); characters stay clean. Do not texture a character like a wall.
- **Value hierarchy**: background darkest/lowest contrast, midground mid, character highest. Never let a background crystal be brighter than a face.
- **Saturation caps**: one accent color per scene; effects at ≤ 60% of the character's saturation.
- **Character design language** (`styleGuide.characterLanguage`): define the stickman spec (limb width, head shape, hair mass, face marks) and the portrait spec (head ratio, brows, eyes) and the transition between them. A character may not switch proportion mid-scene without a story beat.
- **Follow-through & overlapping action**: every limb move overshoots 8-12% and settles (`outCubic`/`outBack`); hair, head tilt and the held prop lag 1-3 frames behind the body. Action without follow-through reads as a puppet.

## Hardcoded Art Style (Authoritative - no PNG folder needed)

The style is defined HERE and in `art-direction/visual-lock.json`; it is never decided by an image folder. Reference: flat 2D vector cartoon, warm sunset palette, thick warm-ink outline.

### Ink & shading

- One ink color `#2a1c12` (warm dark brown, never pure black), round caps and joins.
- Line hierarchy: limbs `lineW` 0.05-0.065 of character height; head/torso `outlineW` 0.02; props 1-2 px thinner than the character outline.
- Flat fills only: one base color + at most one darker flat shade per object. No gradients on objects (sky may gradient), no photoreal texture, no soft realistic shadows.
- Shadows are flat darker shapes (25-35% opacity) with a contact shadow under every standing object.
- Finish: subtle paper grain (3-6%), a few dust motes, vignette 0.2-0.3. Glow only from motivated light sources.

### Palette (warm flat vector)

`#e8a25c` sunset sky · `#f2d9a8` cream wall · `#b94a32` terracotta roof/door · `#8a9a3b` olive grass · `#d9b98c` sand path · `#c9a06a` wood · `#ffd98a` warm window light · `#2a1c12` ink.

One accent per scene. A character may wear one saturated outfit color outside the environment palette so it reads against the background.

### Character (modern chunky stickman - MANDATORY)

- **Proportions:** bean head radius 0.19 of height, torso capsule, limbs THICK (`lineW` >= 0.045 - a lidi is a bug), round hands larger than the limb, rounded shoes.
- **Skin:** warm skin tone on head, hands and visible skin (`skin`, `handColor`); a pure white head is forbidden. Minimal face marks (brows, eyes, mouth), no nose.
- **Outfit:** colored `shirt` torso + `pants` thigh overlay, optional `belt`, `badge`, `backpack`, hat. Wardrobe color is identity, not decoration.
- **Hair:** solid mass hugging the skull with fringe and sideburns (`short|side|pompadour|curly|spiky|messy|bob|long|bun|buzz|bald`); `strands` is forbidden. A hat may cover the hair.
- **Silhouette** must differ even in pure black: hair mass, outfit, accessory, height or posture.
- **Expression vocabulary** (16-face grid equivalent): `eyes` normal/closed/happy/wide/half/dead/angry, `mouth` flat/smile/grin/open/o/frown/smirk/wavy/scream/none, `brows` angry/sad/worried/raised/flat.

The vocabulary is machine-checked: `art-direction/visual-lock.json` lists the allowed head shapes, body construction, hair, eye/mouth/brow values, skin tones and line weights. `sceneaudit` runs `W.auditStyle()` and reports `style.*` errors, so a thin or off-style character cannot silently pass.

## Character Identity (MANDATORY)

- Every character has a **NAME** (proper noun, e.g. "Bima"), used in the script and at first appearance. **"Stickman" is the medium, never the character's name.**
- Every character has its own **SUBTITLE COLOR**, declared once in `continuity.characters.<id>.captionColor` and wired in `captionStyle.colors`. Colors must be distinct, readable at 70% height, and never reused between characters.
- Silhouette must differ even without color: hair mass, outfit, accessory, height, posture.
- The same character keeps palette + name + subtitle color across every scene.

## Engine Translation (Default Skill)

| Aspect | Default | API |
|---|---|---|
| Ratio/res/fps | 9:16, 1080p, 30 fps | `storyboard.json` |
| Mode | 3D: Blender Eevee semi-realistis (Claude Code, capable computer) -> Babylon.js -> Lite3D (Claude.ai chat / cannot install) -> 2D if all impossible | `backend3d` |
| Scene duration | 2-6 s (following sentence) | `startWord`/`startAt` |
| Shots per scene | 3-5 key cameras, minimum 1 arc + 1 zoom-in | `cam.shot` / `cam.fit` / `cam.hold` |
| Hold | 0.2-0.5 s | `cam.hold(t, 0.3)` |
| Handheld | always active (amp 0.02-0.03 m) | default camera |
| Transition between locations | `whip` 0.3-0.4 s (consistent direction), `zoom` when entering detail/inner room | `transition` |
| Caption | white + black outline, y=0.70, 1-2 words | `captionStyle` |
| Grading | vignette 0.2-0.3; night: blue tint 0.18-0.25 | `meta.grade` |

## Per-Scene Visual Checklist

- [ ] Main action falls exactly on keyword (`S.at`).
- [ ] Camera moves from subject A to B (not still > 0.5 s).
- [ ] All visible characters inside the safe margins (head 7%, sides 6%).
- [ ] Character expression matches sentence emotion.
- [ ] Key story object shown in close-up at least once.
- [ ] Caption does not cover important elements (face not at 64-76% screen height during close-up, or adjust camera target).
- [ ] No camera penetrating wall / character accidentally clipped (check `stills --overview` + `sceneaudit`).
- [ ] Every prop grounded/attached; no floating frog, bag or crystal.
- [ ] Palette/wardrobe consistent with the previous scene (or a trigger explains the change).
- [ ] Every character has a name and a unique subtitle color (no two characters share one).
- [ ] One accent color; background not brighter than the character.
