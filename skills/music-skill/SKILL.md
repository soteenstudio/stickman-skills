---
name: music-skill
description: Compose and render original background music for animation videos from code with Tone.js (offline render to WAV/MP3 in headless Chromium). Use whenever a stickman animation video is being made and needs music, or when the user asks for background music, a soundtrack, a jingle, a sting or sound design for a video.
---

# Music Skill (Tone.js)

Make original music for animation videos, fully from code. No samples, no AI music generator:
the score is a small JavaScript file that builds Tone.js instruments and schedules notes,
rendered offline (much faster than real time) to a WAV file.

`SKILL_DIR` = folder containing this SKILL.md file.

```bash
node "$SKILL_DIR/pipeline/render.ts" <score.js> --out music.wav --duration 30
```

**Prerequisites:** **Node.js ≥ 22.18** + pnpm (`pnpm install` in `$SKILL_DIR`), Chromium for
Playwright (`pnpm exec playwright install chromium`). FFmpeg only for `--mp3`.

---

## 1. When to Use (during animation)

Use this skill **whenever you create an animation video** with `stickman-skill`:

- Default: **yes, add music** - unless the user explicitly says "no music", or sends their own
  track (then use theirs, do not generate).
- Match the music to the story: mood, pace and length come from the script / storyboard.
- Music is composed **after the timeline exists** (`timeline.json`) so the duration and scene
  cut points are known, and **before the final `make`** so it can be mixed into the MP4.
- Also use it when the user directly asks for background music, a loop, a jingle, a sting,
  a riser/whoosh or an impact sound.

Do not ask the user which genre they want if the story already implies it - decide, render, and
offer to revise. One short question is only for genuinely unclear cases.

---

## 2. Score Format

A score is **plain JavaScript** (ES module, no TypeScript annotations) executed inside the
browser page. Two shapes are accepted:

```js
// Shape A - object with metadata + build()
export default {
  bpm: 96,        // optional, default 120 (--bpm overrides)
  duration: 45,   // optional; required unless --duration is given
  build({ Tone, transport, duration, bpm, hits }) {
    // create instruments, schedule events
  },
};

// Shape B - plain function
export default ({ Tone, transport }) => { /* ... */ };
```

`build()` receives:

| Value | Meaning |
|---|---|
| `Tone` | the Tone.js namespace (everything: instruments, effects, `Tone.Offline`, …) |
| `transport` | the offline transport - schedule events here, `bpm` already set |
| `duration` | render length in seconds |
| `bpm` | tempo |
| `hits` | scene-cut times in seconds (sorted, includes 0 and the end) - put accents here |

After `build()` resolves the renderer calls `transport.start(0)` automatically - **do not start
the transport yourself**. The render is offline: no audio device is needed, and anything that
needs real time (`Tone.Draw`, `requestAnimationFrame`, `setTimeout`) will not work.

`Math.random` is seeded (`--seed`, default 1), so renders are reproducible.

The score is loaded from a blob URL: keep everything in **one file** - no `import` of other
modules, no `require`, no external samples.

---

## 3. Quick Start

```bash
cd "$SKILL_DIR"

# Render a bundled example (no duration flag needed - it is in the score)
node pipeline/render.ts examples/calm-loop.js --out /tmp/calm.wav

# Render for a stickman project: duration + scene cuts come from the timeline
node pipeline/render.ts my-score.js --out music.wav --hits-from <project>/timeline.json

# Also encode MP3 (needs FFmpeg)
node pipeline/render.ts my-score.js --out music.wav --mp3
```

Output line - read it, do not ignore it:

```
OK music.wav 42.00s 44100Hz stereo bpm 96 peak -2.1 dBFS rms -18.4 dBFS
```

`peak` should be **≤ -1 dBFS** (else add `Tone.Limiter(-1)` / lower gains), and for a bed under
narration `rms` should be roughly **-14 … -24 dBFS**.

Start from an example: `examples/calm-loop.js`, `examples/action-chase.js`, `examples/comic-bounce.js`.

---

## 4. Tone.js Essentials

### Instruments

| Tone class | Character | Good for |
|---|---|---|
| `Tone.Synth` | 1-oscillator mono synth | melody, pluck, bell |
| `Tone.PolySynth(Tone.Synth)` | polyphonic | chords, pads, arpeggios, marimba |
| `Tone.MonoSynth` | osc + filter envelope | bass, lead |
| `Tone.FMSynth` / `Tone.AMSynth` | richer timbre | electric piano, bells, e-piano stabs |
| `Tone.MembraneSynth` | pitched drum | kick, tom, woodblock |
| `Tone.NoiseSynth` | noise burst | snare, hat, shaker, riser, whoosh |
| `Tone.MetalSynth` | metallic | cymbal, hat (may print a harmless schedule warning) |
| `Tone.PluckSynth` | Karplus-Strong | harp/guitar (prints a harmless schedule warning) |

Build a custom sound instead of hunting for a preset:

```js
const bell = new Tone.Synth({
  oscillator: { type: 'sine' },                                   // sine, triangle, sawtooth, square, fatsawtooth…
  envelope: { attack: 0.002, decay: 0.8, sustain: 0, release: 1.5 },
}).connect(master);
```

### Effects and mixing

`Tone.Filter`, `Tone.EQ3`, `Tone.Compressor`, `Tone.Limiter`, `Tone.Gain`, `Tone.Volume`,
`Tone.Reverb` (impulse-based: `await reverb.ready` before scheduling),
`Tone.Freeverb` / `Tone.JCReverb` (algorithmic, instant), `Tone.FeedbackDelay`, `Tone.PingPongDelay`,
`Tone.Chorus`, `Tone.Phaser`, `Tone.Distortion`, `Tone.BitCrusher`, `Tone.Tremolo`, `Tone.AutoFilter`.

Standard master chain:

```js
const limiter = new Tone.Limiter(-1).toDestination();
const reverb = new Tone.Freeverb({ roomSize: 0.7, wet: 0.2 }).connect(limiter);
const master = new Tone.Gain(0.8).connect(reverb);
// instruments → master
```

Set instrument loudness in dB: `synth.volume.value = -12;` (typical bed: -30 … -6 dB).

### Scheduling

```js
transport.bpm.value = 96;                       // already set from the score
transport.schedule((time) => kick.triggerAttackRelease('C2', '8n', time), '0:0:0');
transport.scheduleRepeat((time) => hat.triggerAttackRelease('32n', time), '8n');
new Tone.Loop((time) => pad.triggerAttackRelease(['C3','E3','G3'], '2m', time), '4m').start(0);
transport.loop = true; transport.loopStart = 0; transport.loopEnd = '4m';   // seamless loop
```

Time values: seconds (`2.5`), note values (`'4n'`, `'8n'`, `'8t'`, `'1m'`), or
`'bar:beat:sixteenth'` (`'3:1:2'`). **Always pass the `time` from the callback** into
`triggerAttackRelease(...)` - never omit it inside a scheduled callback.

Important: `triggerAttackRelease` argument order differs per class -
`Synth/PolySynth/MonoSynth: (note(s), duration, time, velocity)` but
`NoiseSynth/MembraneSynth: (duration, time, velocity)` (no note). A wrong order still renders,
but the event lands at the wrong time (and Tone warns).

---

## 5. Composing for Animation

### Mood map

| Mood | Tempo | Key / harmony | Palette |
|---|---|---|---|
| Calm, explainer, emotional | 70-95 | major or minor 7ths, slow changes | soft pad, triangle piano, sine bass, shaker |
| Mystery, tension | 80-110 | minor, pedal bass, sus chords | low drone, sparse ping, reversed-ish swell |
| Action, chase | 120-150 | minor ostinato | driving kick/snare/hats, square bass, saw lead |
| Comic, playful | 100-130 | major, 7ths | marimba/pluck stabs, tom fills, pizzicato bass |
| Sad, reflective | 60-80 | minor, long chords | slow pad, delayed piano, low cello-ish synth |
| Triumphant ending | 100-130 | major, rising | bright chords, riser, bell accents |

### Structure for a 30-90 s video

1. **Intro (0-4 s):** one instrument or pad swell, no drums - leaves space for the hook sentence.
2. **Bed (main body):** the loop under narration - keep the middle frequencies light (see below).
3. **Accents on `hits`:** a bell, sting, tom or short chord on every scene change; bigger accent
   every 2-4 cuts.
4. **Ending:** last 2-4 s - let a chord ring out, or add a small riser into a final hit.

### Rules of thumb for a bed under narration

- Leave **300 Hz - 3 kHz** fairly open: prefer pads, soft plucks, low bass, light percussion;
  avoid dense saw leads and busy melodies there while someone is talking.
- Repetition is good: 2-4 bar loop, small variations (drop the drums for one bar, add a fill).
- **Seamless loop:** make the loop a whole number of bars and end where it started
  (`transport.loopEnd = '4m'`). The stickman `mux` loops the music file under the whole video.
- Voice-leading: chords a 4th/5th apart or same-scale steps; keep one root note common.
- Add life: velocity variation (`triggerAttackRelease(..., time, 0.7)`), slight timing offsets
  (a few ms), a filter that slowly opens (`filter.frequency.rampTo(...)`).
- Silence is an instrument - leave a bar empty before a big moment.

### Sync with scene cuts

`--hits-from <project>/timeline.json` passes every scene start (and the video end) as `hits`:

```js
for (const t of hits) {
  transport.schedule((time) => sting.triggerAttackRelease('G5', '4n', time), t);
}
```

Use hits for accents, **not** for the main groove - the groove follows the tempo, accents follow
the cuts.

---

## 6. Use in the Stickman Video Pipeline

Full flow (from `stickman-skill`):

1. Build the timeline first: `node "$SKILL_DIR/../stickman-skill/pipeline/sa.ts" build <project>`
   → `<project>/timeline.json` (has `duration` and every scene `start`).
2. Write the score at `<project>/music/<name>.js` (copy an example and adapt the mood).
3. Render it with the video's own timing:

   ```bash
   node "$SKILL_DIR/pipeline/render.ts" <project>/music/<name>.js \
     --out <project>/music/<name>.wav --hits-from <project>/timeline.json
   ```

4. Mix it into the video export:

   ```bash
   node "$SKILL_DIR/../stickman-skill/pipeline/sa.ts" make <project> --name <title> \
     --music <project>/music/<name>.wav --music-db -20
   ```

   The music is looped to the video length, ducked by `--music-db` (default `-22` dB) and mixed
   under the narration; the video duration stays the narration duration.

If the user supplied their own track, skip this skill and pass their file with `--music`.

If the storyboard changes (new scenes, new duration), re-render the music - it takes seconds,
not minutes.

---

## 7. Quality Checklist

Before using a music file in a video:

- [ ] Duration ≥ video duration, or the loop is seamless (the file is looped).
- [ ] `peak` ≤ -1 dBFS (no clipping), `rms` in a sane range for a bed (-14 … -24 dBFS).
- [ ] Accents land on the `hits` (scene cuts), not randomly.
- [ ] The melody does not fight the narration (thin out 300 Hz - 3 kHz while the voice speaks).
- [ ] Intro does not bury the first words; ending does not cut abruptly (let the last chord ring,
      or the loop point is clean).
- [ ] It sounds like the story: calm story ≠ action drums.

---

## 8. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `AudioWorkletNode is only available in a secure context` | Renderer serves the page from `http://127.0.0.1` - only appears if the page setup was modified. |
| Warning `Events scheduled inside of scheduled callbacks…` | A `triggerAttackRelease` inside a scheduled callback was called without `time`, or with the wrong argument order. Re-run with `MUSIC_DEBUG_WARN=1` to print the stack and the score line. |
| `Start time must be strictly greater than previous start time` | Two events on the **same monophonic** instrument at the same time (e.g. overlapping `bar:beat` math). Space them or use a `PolySynth`. |
| Peak at 0 dBFS / crackling | Add `Tone.Limiter(-1)` before `toDestination()`, lower `Gain`, lower instrument volumes. |
| Reverb is silent / dry | `Tone.Reverb` needs `await reverb.ready` - or use `Tone.Freeverb`. |
| `SyntaxError: Unexpected identifier 'as'` | Scores are plain JS - remove TypeScript annotations. |
| Nothing audible | Did you connect instruments to the destination chain? Are events scheduled on `transport` **and** times within `duration`? Check `rms` in the output line. |
| Render is slow | It is offline rendering in Chromium; a few seconds per 30 s of music is normal, minutes is not - simplify heavy polyphony/reverb. |

---

## 9. Files

```
pipeline/render.ts     renderer: Playwright + Tone.js → WAV (→ MP3)
examples/calm-loop.js      calm bed, hit accents, seamless 4-bar loop
examples/action-chase.js   driving action bed
examples/comic-bounce.js   playful comic bed
package.json           tone + playwright dependencies
```
