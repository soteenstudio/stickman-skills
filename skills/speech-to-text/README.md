# Audio Transcription Module (SoTeen Studio)

High-quality local audio transcription. **No LLM is ever used to rewrite the transcript** - the ASR output is emitted as-is in the JSON schema below.

## Pipeline

1. **Pre-processing** (default on): mono 16 kHz conversion + EBU R128 loudness normalization via ffmpeg.
2. **VAD** (default on): Silero VAD (`get_speech_timestamps`) finds speech regions so long silences never reach the decoder - the main cause of hallucinated text. If the VAD model is unavailable the pipeline warns and continues.
3. **ASR** engine selection (`--engine auto`):
   | Priority | Engine | Requirements |
   |---|---|---|
   | 1 | **faster-whisper** (CTranslate2, float16 on GPU / int8 on CPU) | Python < 3.15 (PyAV has no cp315 wheels) |
   | 2 | **transformers** Whisper (torch) | `torch` + `transformers` - the working option on Python 3.15 |
   | 3 | **whisper.cpp** CLI | `whisper-cli` binary + a ggml model (`--whisper-model` / `GGML_MODEL`) |
4. **Device auto-detection**: CUDA (float16) when available, otherwise CPU (int8). A CUDA failure during load or decode is retried on CPU automatically.
5. **Output**: stable JSON schema, `avg_logprob` taken from the real decoder scores, `elapsed_s` measured with `time.perf_counter()`.

Silence guard: digital-silence input returns an empty transcript instead of letting Whisper hallucinate words.

## CLI

```bash
# Basic
python asr.py --input audio.wav --output result.json

# Word-level timing
python asr.py --input audio.wav --output result.json --word-timestamps

# Domain prompt (stickman terminology)
python asr.py --input audio.wav --output result.json --prompt "stickman, Babylon.js, Lite3D"

# Glossary: fills the prompt with canonical names and prints advisory warnings
python asr.py --input audio.wav --output result.json --glossary glossary.json --word-timestamps

# Low-VRAM / CPU only
python asr.py --input audio.mp3 --output result.json --model turbo --device cpu --compute-type int8

# Force the Python 3.15-compatible engine
python asr.py --input audio.wav --output result.json --engine transformers

# Disable VAD or loudness normalization
python asr.py --input audio.wav --output result.json --no-vad --no-normalize
```

Flags: `--input --output --language --model --engine --device --compute-type --beam-size --prompt --glossary --vad/--no-vad --word-timestamps/--align --no-normalize --whisper-model`.

`--glossary` accepts the same JSON as the stickman skill (`terms:[{canonical, aliases, kind}]`, `hazards:[{text}]`). Canonical names become the decoder prompt when `--prompt` is empty; after transcription, aliases/hazards found in the text are printed to stderr. The transcript itself is **never** rewritten.

## Output schema

```json
{
  "text": "...",
  "language": "id",
  "segments": [
    {"text": "...", "start": 0.031, "end": 25.073, "avg_logprob": -0.143}
  ],
  "word_segments": [
    {"word": "...", "start": 0.0, "end": 0.4, "score": 0.93}
  ],
  "elapsed_s": 1.681
}
```

- `word_segments` stays `[]` unless `--word-timestamps` is set and the engine can provide word timing (faster-whisper does; the transformers and whisper.cpp paths leave it empty).
- `avg_logprob` is `null` when an engine cannot report it (whisper.cpp).

## Python 3.15 compatibility

`faster-whisper` cannot be installed on Python 3.15 today: its `av` (PyAV) dependency has no cp315 wheel yet and the Cython sources fail to build. `requirements.txt` therefore marks it with `python_version < "3.15"`, and the module automatically uses the `transformers` engine on 3.15. Everything else (`silero-vad`, `soundfile`, `torch`, `transformers`) installs fine on 3.15.

## Installation

```bash
cd skills/speech-to-text
pip install -r requirements.txt
```

ffmpeg is an external requirement: https://ffmpeg.org/download.html

## Error handling

- `FileNotFoundError` - input audio does not exist (CLI exits with code 1)
- `RuntimeError` - ffmpeg missing for non-WAV input, no ASR engine installed, VAD/whisper.cpp failures
- CUDA OOM / device errors - automatic retry on CPU with int8
- Invalid `--language` / `--model` values are rejected by the engine with a clear message

## Tests

```bash
python -m pytest test_asr.py -q   # or: python test_asr.py
```

17 tests cover schema construction, timestamp parsing, VAD block merging, silence detection, engine selection, whisper.cpp JSON parsing, CLI errors and full orchestration with a mocked engine. No model download, GPU, ffmpeg or network is needed.

## Hardware notes

- **GPU**: NVIDIA with 4 GB+ VRAM for float16 (faster-whisper) - fastest.
- **CPU**: int8 works everywhere, roughly 2-3x slower.
- **Model choice**: `large-v3` for best quality, `turbo` when VRAM is tight, `tiny`/`base` for smoke tests.
- **Audio**: 16 kHz mono WAV preferred; other formats are converted through ffmpeg.
