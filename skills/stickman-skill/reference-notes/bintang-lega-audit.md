# Audit notes - bintang-lega_1080p_v1.mp4 (Dec 2026)

Source: `stickman_projects/bintang-lega/exports/bintang-lega_1080p_v1.mp4`
Format: 1080x1920, 30 fps, H.264 + AAC, 89.8 s. Frames sampled locally at the
timestamps below and inspected; nothing but these text notes is stored here.

## Findings by time range

| Time | What is on screen | Problem |
|---|---|---|
| 00:22 | companion behind a rock, night hill | companion partially outside the left edge |
| 00:26-00:28 | two characters on the hill | secondary character's head near the top edge |
| 00:29 | companion close-up | top of head cut by the frame |
| 00:32 | companion | almost entirely out of frame on the left |
| 00:34 | hero + companion | companion cut on the left; composition jumps from the previous shot |
| 00:36-00:40 | two characters walking above the valley | feet/caption collide; frogs cut at the left edge |
| 00:42 | frog close-up over a large dark mass | frogs appear to float on an unreadable dark shape; half the frame is empty |
| 00:48 | child + companion | companion cut on the right |
| 00:52 | crystal cave | solid colored cones, flat near-black background, no falloff or contact shadow |
| 00:56 | cave | nearly empty dark frame, only the caption "warna-warni." |
| 01:00 | crystal wall | same solid cones, no light gradient, huge empty area |
| 01:04 | cave | washed-out low contrast, crystals at the bottom edge, no character |
| 01:06 | rainbow behind the child | flat arc with full-saturation bands; reads as a sticker |
| 01:08 | elder | head cut at the top of the frame |
| 01:10 | elder | extreme body-only close-up, the whole head is outside the frame |
| 01:14 | child with the "bag" | the bag is a plain yellow oval behind the torso; hands are on the hips |
| 01:18 | child + elder | same oval, still not held, still no strap/silhouette |
| 01:22 | child | same bag; caption continues |
| 01:24 | bedroom | empty frame: blanket + wall only, no character |
| 01:26 | window | flat nighttime window, star reads as a sticker |
| 01:28 | child in bed | blue shirt (was orange), no trigger/prop explains the change |

## Root causes

1. **Framing by target only** - the camera was placed for the subject of the
   sentence, not for every character in frame (secondary/adult characters got
   cut).
2. **Hand-written distances** - `dist` was guessed per shot, so close-ups
   became extreme close-ups.
3. **No grounding check** - props/creatures were positioned "near" a surface,
   and the bag was drawn at a fixed anchor while the pose had the hands on the
   hips.
4. **Primitive-driven art** - cones + solid fills + a flat rainbow arc instead
   of crystals with facets, cores, rim light and contact shadows.
5. **No continuity schema** - the wardrobe change and the bag design had no
   declared trigger/property.
6. **Corrupted narration text** - `bintang lega`, `dietro`, `lubang rawan`,
   `ujian ketarasan`, `tas kilawan`, `Stigmen` all reached the TTS/subtitles
   unchanged.
7. **Characters have no identity** - they are called by role ("Anak",
   "Teman", "Stigman dewasa") and share one caption color, so the viewer
   cannot tell who is who.

## Fixes encoded in the skill

- `cam.fit` + `cam.audit` + `sceneaudit` (`frame.clip.*`, `camera.*`).
- `W.anchor` + `W.audit` (`spatial.floating`, `spatial.sunk`).
- `scriptqc` + `glossary.id.json` + caption sync (`glossary.hazard`,
  `glossary.alias`, `caption.*`).
- `storyqc` + `continuity` / `styleGuide` / `beats` schema.
- `props.crystalCluster` + `templates/project/scenes/lib/crystal-cave.ts`.
- `art-direction/style.md` sections: framing, camera, staging, continuity,
  anti-slop, style unification.
- Character identity: unique `name` + unique `captionColor` per character,
  wired to `captionStyle.colors` and validated by `storyqc`.
