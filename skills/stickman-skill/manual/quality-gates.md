# Quality Gates & Schemas

Four deterministic gates stand between a script and a rendered video. All of
them write a JSON report into the project and exit non-zero on errors, so an
agent cannot skip a failing gate by accident.

```
script.txt ──scriptqc──► script_audit.json ──► TTS ──► narration audio
transcript ──scriptqc──► (glossary + ASR drift)         │
                                                       ▼
storyboard.json ──storyqc──► story_audit.json ──► build ──► timeline.json
                                                       │
scenes/*.ts ──sceneaudit──► scene_audit.json ───────────┘ ──► render ──► export
```

| Command | Gate | Blocks |
|---|---|---|
| `sa.ts scriptqc <project> [--strict] [--fix]` | script, glossary, TTS text, caption sync | TTS render & subtitle render |
| `sa.ts storyqc <project> [--strict]` | continuity, style guide, transitions, beats | scene planning / re-render |
| `sa.ts sceneaudit <project> [--scenes s03] [--intersections]` | live camera framing + spatial grounding | final render |
| `sa.ts qatest [--no-engine]` | pure self-test of all validators | CI |

`make` runs `scriptqc` + `storyqc` automatically (skip with `--no-check`).
`sceneaudit` is a separate step because it builds every scene in Chromium.

---

## 1. Glossary (`glossary.json`)

Built-in fallback: `art-direction/glossary.id.json`. Project override:
`<project>/glossary.json` (merged on top; project wins).

```json
{
  "language": "id",
  "maxCaptionWords": 2,
  "maxCaptionChars": 16,
  "terms": [
    {
      "canonical": "Stickman",
      "say": "stik-man",
      "aliases": ["Stigman", "Stigmen", "Stikman"],
      "forbidden": [],
      "kind": "name",
      "note": "selalu satu ejaan"
    }
  ],
  "hazards": [
    { "text": "bintang lega", "reason": "frasa tidak baku - tetapkan istilah benar" }
  ],
  "ignore": ["kata-yang-memang-aneh"]
}
```

Rules:

- `canonical` = the only spelling allowed in script, captions and TTS text.
- `aliases` = seen variants -> warning with a suggestion.
- `forbidden` = must never ship -> error with the canonical replacement.
- `hazards` = known-wrong phrase whose correction needs a human -> error, no guess.
- `say` = TTS pronunciation hint (used by `align`/ASR prompts and by human TTS).
- Matching is token-based, case-insensitive, longest phrase first, deterministic.

`scriptqc` also checks, without a dictionary:

- transcript drift: ASR words that disagree with the final `script.txt`;
- unknown capitalised names (must be in the glossary);
- digits/acronyms/foreign characters/unpronounceable tokens (TTS hazards);
- triple repeated words, missing final punctuation;
- caption timing: monotonic, no overlap, inside the audio duration, text equals
  its word range, length limits, glossary hits.

`--fix` only applies one-to-one alias normalizations and re-syncs caption
timing. A forbidden word or hazard is never auto-corrected.

**Caption speaker:** a word or caption chunk may carry
`"speaker": "<character id>"` (transcript word `speaker`, or hand-tagged in
`captions.json`). The renderer resolves `captionStyle.colors[speaker]`, and
`syncCaptions` fills the speaker from the word range when it is missing. If
the transcript has no speaker labels, tag the chunks after `captions` - never
reuse another character's color for emphasis.

---

## 2. Storyboard quality blocks (`storyboard.json`)

All blocks are optional for old projects (warnings), required for a strict gate.
Full example: `templates/project/storyboard.example.json`.

```json
{
  "captionStyle": { "y": 0.70, "colors": { "anak": "#ffb347", "teman": "#6bd0ff" } },
  "continuity": {
    "characters": {
      "anak": { "name": "Bima", "captionColor": "#ffb347", "palette": { "shirt": "#ef8f3c", "hair": "#2b1a10" }, "locked": true },
      "teman": { "name": "Sari", "captionColor": "#6bd0ff", "palette": { "shirt": "#2fa39a", "hair": "#1c2430" }, "locked": true }
    },
    "wardrobe": [
      { "character": "anak", "at": 82.5, "from": "#ef8f3c", "to": "#2f6fd0",
        "trigger": "bangun dari mimpi (piyama)", "prop": "selimut" }
    ],
    "props": [
      { "id": "tas", "silhouette": "satchel dengan flap", "anchor": "dua tangan",
        "detail": "tali kulit, gesper bintang, jahitan" }
    ]
  },
  "styleGuide": {
    "visualLock": "art-direction/visual-lock.json",
    "palette": ["#0e1638", "#22305c", "#ffd23f"],
    "saturationCap": 1.08,
    "valueHierarchy": { "background": 0.25, "midground": 0.5, "character": 0.85, "fx": 0.65 },
    "rimLight": "#9fc4ff",
    "contactShadow": true,
    "texture": "paper grain + toon shading",
    "characterLanguage": {
      "stickman": "anggota tipis, kepala bean, rambut massa padat",
      "portrait": "kepala besar 1/3 tinggi, alis tebal",
      "transition": "kepala tumbuh dulu, badan menyusul"
    },
    "framing": {
      "safe": { "top": 0.07, "bottom": 0.10, "x": 0.06 },
      "policy": { "minSegment": 0.24, "maxDistRatio": 2.2, "maxFovDelta": 14 }
    },
    "followThrough": true
  },
  "scenes": [
    {
      "id": "s03", "startWord": 41, "location": "bukit malam",
      "beats": [
        { "atWord": 41, "action": "teman melambai dari balik batu" },
        { "atWord": 46, "action": "anak membalas lambaian, mata berbinar" }
      ],
      "camera": { "shots": [
        { "atWord": 41, "type": "orbit", "dur": 1.2, "ease": "cameraSmooth" },
        { "atWord": 45, "type": "zoom", "dur": 0.8, "ease": "inOutCubic" }
      ] }
    }
  ]
}
```

Validation:

| Field | Rule |
|---|---|
| `continuity.characters[].palette` | ≥ 2 properties; `locked` must not be false |
| `continuity.characters[].name` | unique, non-empty, never just "stickman" |
| `continuity.characters[].captionColor` | hex color, unique per character |
| `captionStyle.colors` | must match every `captionColor`; unknown ids warn |
| `continuity.wardrobe[]` | needs `trigger` or `prop`; a locked character needs `trigger` |
| `continuity.props[]` | object with non-empty `id`, `silhouette`, `anchor`, `detail` |
| `styleGuide.saturationCap` | ≤ 1.15 (warning above) |
| `styleGuide.valueHierarchy` | ≥ 3 distinct levels |
| `styleGuide.contactShadow` | must be `true` |
| `styleGuide.characterLanguage` | must define `stickman` + `portrait` |
| `styleGuide.visualLock` | path to `art-direction/visual-lock.json` (checked to exist) |
| `styleGuide.framing.safe` | each edge in (0, 0.3); top + bottom < 0.5 (fed to `cam.audit`) |
| `styleGuide.framing.policy` | positive numbers (`minSegment`, `maxDistRatio`, `maxFovDelta`, ...) |
| `scenes[].beats` | ≥ 2 beats, each with `action` and `atWord`/`startAt`/`at`; no duplicate action across scenes; not all generic |
| `scenes[].camera.shots[]` | `type` never `whip`; `dur` ≥ 0.2 s; zoom uses a smooth ease; hold ≤ 0.5 s |
| transitions | known type; `dur` 0.2-0.6 s; `whip` needs `dir`; `zoom` uses a smooth ease |

---

## 3. Camera policy (enforced by `cam.audit()`)

| Rule | Default | Code |
|---|---|---|
| Safe margin top / bottom / sides | 7% / 10% / 6% | `frame.clip.*` |
| Minimum segment | 0.24 s | `camera.segment.short` |
| Max distance ratio per segment | 2.2× | `camera.zoom.fast` |
| Max FOV change per segment | 14° | `camera.fov.fast` |
| Max yaw / pitch per segment | 150° / 45° | `camera.yaw.fast` / `camera.pitch.fast` |
| Target jump | 2.0 m | `camera.target.jump` |
| Camera ease | `cameraSmooth` / `inOutSine` preferred, never `linear` | `camera.ease.linear` |

`cam.fit(t, { target, fov })` derives the distance from the subject height,
FOV, aspect and margins. It is always safer than a hand-written `dist`.
`frame.clip.bottom` is ignored for intentional close-ups (projected body span
> 2.4 frames); the head margin is never ignored.

---

## 3b. Visual lock (`art-direction/visual-lock.json`)

The hardcoded style in `art-direction/style.md` (§ *Hardcoded Art Style*) is the
vocabulary, and the lock makes it machine-checkable. `sceneaudit` builds every
scene and runs `W.auditStyle(lock)` on every character:

| Code | Meaning |
|---|---|
| `style.headShape` / `style.body` / `style.hair` | construction outside the vocabulary |
| `style.skin` | forbidden skin fill (pure white) |
| `style.eyes` / `style.mouth` / `style.brows` | scheduled expression outside the 16-face vocabulary |
| `style.lineW` / `style.outlineW` | line weight outside the ink range (too thin = lidi) |

`eyes:'star'`, for example, is rejected because it is not in the expression
grid. A project that genuinely needs a new mark must extend the lock file
deliberately (and then it applies to every scene).

---

## 4. Regeneration checklist for bintang-lega

| Audit range | Symptom | Gate / rule |
|---|---|---|
| 00:26-00:32 | secondary character's head/body cut | `cam.fit` + `sceneaudit` (`frame.clip.top/side`) |
| 00:34 | sudden camera/zoom/motion blur | camera policy (`camera.segment.short`, `camera.zoom.fast`, `camera.fov.fast`) |
| 00:36-00:42 | frogs look floating / drifting | `W.anchor` + `W.audit` (`spatial.floating`) |
| 00:48-01:04 | solid cones, flat dark bg, flat rainbow, empty frame | crystal cave recipe + `styleGuide`, `props.crystalCluster` |
| 01:06-01:12 | adult head cut, extreme body-only close-up | `cam.fit`, `frame.clip.top` |
| 01:14-01:20 | plain yellow oval "bag", hands not holding it | `continuity.props` schema + `hold 'both'` |
| 01:22-01:28 | orange -> blue with no trigger | `continuity.wardrobe[].trigger/prop` |
| all | characters only called "stickman"/"the other one", one shared caption color | `continuity.character.name`, `captionColor` |
| all | "bintang lega", "dietro", "lubang rawan", "ketarasan", "kilawan", "Stigmen" | `scriptqc` glossary errors |

---

## 5. Test notes

```bash
# hardcoded character style + vocabulary (no image folder needed)
# art-direction/style.md  § Hardcoded Art Style
# art-direction/visual-lock.json

# pure validators + engine math (Chromium for camera/spatial)
node pipeline/sa.ts qatest

# TypeScript
npx tsc --noEmit

# the audit project (expected to FAIL until the script/scenes are fixed)
node pipeline/sa.ts scriptqc "<project>" --strict
node pipeline/sa.ts sceneaudit "<project>" --scenes s03,s04,s06,s07
```

Critical-scene verification:

- **00:26-00:42** (s03-s05): every visible character's head is inside 7% top /
  6% sides at every camera key and midpoint; frogs have a support surface
  (`spatial.floating` empty); no camera segment < 0.24 s.
- **00:48-01:28** (s06-s08): no empty frame (every frame has fg/mid/bg), the
  crystal wall has light falloff (not flat fills), the rainbow is low-alpha
  caustics, the bag is a declared prop attached to both hands, the elder is
  fully framed, and the wardrobe change has a trigger.
