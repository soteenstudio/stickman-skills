---
name: speech-to-text
description: Transcribe audio to text with per-word timestamps using the local ASR tool asr.py (Whisper, no LLM rewriting). Use when you need a transcript or word timing from an audio file, e.g. to feed the stickman-skill video pipeline.
---

# Speech to Text (asr.py)

Local Whisper transcription. `asr.py` lives in this folder (`SKILL_DIR`). Details and the
full pipeline are documented in `README.md`.

## When to use

- The user sends narration audio and needs a transcript.
- The user sends audio without a transcript and the video pipeline needs per-word timing.
- You need word-level timestamps from an existing audio file.

Never rewrite or "clean up" the transcript with an LLM - the ASR output is used as-is.

## Prerequisites

```bash
pip install -r requirements.txt   # in this folder
ffmpeg                           # must be in PATH (non-WAV input and normalization)
```

One ASR engine must be installed: `faster-whisper` (best, Python < 3.15), `transformers` +
`torch` (works on Python 3.15), or the `whisper-cli` binary from whisper.cpp.

## Usage

```bash
# Basic (default language: id, model: large-v3)
python "$SKILL_DIR/asr.py" --input narration.mp3 --output transcript.json

# Word-level timing - required to feed the stickman pipeline
python "$SKILL_DIR/asr.py" --input narration.mp3 --output transcript.json --word-timestamps

# Domain terms help the decoder get names right
python "$SKILL_DIR/asr.py" --input narration.mp3 --output transcript.json --prompt "stickman, Babylon.js, Lite3D"

# Glossary (same JSON as the stickman skill): canonical prompt + advisory warnings
python "$SKILL_DIR/asr.py" --input narration.mp3 --output transcript.json --glossary glossary.json --word-timestamps

# Other language / auto-detect
python "$SKILL_DIR/asr.py" --input narration.mp3 --output transcript.json --language auto

# Low VRAM or CPU only
python "$SKILL_DIR/asr.py" --input narration.mp3 --output transcript.json --model turbo --device cpu --compute-type int8

# Force the Python 3.15-compatible engine
python "$SKILL_DIR/asr.py" --input narration.mp3 --output transcript.json --engine transformers
```

All flags: `python asr.py --help` (or see `README.md`). Diagnostics go to stderr; stdout stays clean.

## Output

`--output` is a JSON file:

```json
{
  "text": "...",
  "language": "id",
  "segments": [{"text": "...", "start": 0.031, "end": 25.073, "avg_logprob": -0.143}],
  "word_segments": [{"word": "...", "start": 0.0, "end": 0.4, "score": 0.93}],
  "elapsed_s": 1.681
}
```

- `word_segments` is filled only with `--word-timestamps` **and** an engine that supports it
  (faster-whisper). On Python 3.15 (transformers engine) it stays `[]` - in that case use the
  stickman skill's `sa.ts align` to estimate word timing from the script instead.
- Silent input returns an empty transcript on purpose (Whisper hallucinates words on silence).

## Feeding the stickman video pipeline

```bash
node "$SKILL_DIR/../stickman-skill/pipeline/sa.ts" new <project> \
  --audio narration.mp3 --transcript transcript.json --root <working-dir>/stickman_projects
```

## Verify

```bash
python -m pytest test_asr.py -q    # or: python test_asr.py
```
