# Reference Analysis: 2 "RicksClips3000" Videos (reference, Dec 5 2026) — Blender Mode

Text notes only. Reference frames/video NOT saved in repo (analyzed locally with ffmpeg then discarded).

Video: amusement park & roller coaster (day → night → opening) · pirate ship on sea (day → storm).

| Attribute | Finding |
|---|---|
| Format | 1080×1920, 30 fps, ±63–65 min |
| Style | **semi-realistic**: 3D PBR environment (wood plank texture, metal frame, tall grass, water surface with waves), soft sun shadow, GI/AO in corners, bloom on decorative lights & moon, mild depth of field |
| Character | stickman 2D cartoon (white large head, thick black outline) — contrast with realistic environment; slightly lit, never completely dark |
| Night | dark blue sky + moon, drifting warm lights (bloom), dark grass; character remains readable |
| Camera | close-up face, wide establishing (ride, ship), low-angle, dolly following object (cart, oil spill) |
| Caption | thick white + outline, 1–2 words, ±70% height (same as previous analysis) |

Implementation: `blender` backend (docs/SCENE_API.md Blender section) — bevel, 3D grass, AO, bloom, DOF, mist, material hint (`wood`, `metal`, `water`, `grass`, …), `glow` for decorative lights.