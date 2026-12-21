#!/usr/bin/env python3
"""
Local audio transcription CLI (SoTeen Studio).

Pipeline
--------
1. Optional pre-processing: mono 16 kHz + EBU R128 loudness normalization (ffmpeg).
2. Optional Silero VAD to locate speech regions, so long silences never reach
   the decoder (the main cause of hallucinated text).
3. ASR with faster-whisper when it is installed; otherwise the torch/transformers
   Whisper fallback, which is the only option on Python 3.15 (PyAV has no
   cp315 wheels yet). whisper.cpp is supported when its CLI binary is present.
4. Emit the stable JSON schema below. No LLM is ever used to rewrite the result.

Output schema
-------------
{
  "text": "...", "language": "id",
  "segments": [{"text": "...", "start": 0.031, "end": 25.073, "avg_logprob": -0.143}],
  "word_segments": [{"word": "...", "start": 0.0, "end": 0.4, "score": 0.9}],
  "elapsed_s": 1.681
}
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

SAMPLE_RATE = 16000
TIMESTAMP_STEP = 0.02  # Whisper timestamp tokens advance 20 ms each

WHISPER_HF_IDS = {
    "tiny": "openai/whisper-tiny",
    "base": "openai/whisper-base",
    "small": "openai/whisper-small",
    "medium": "openai/whisper-medium",
    "large": "openai/whisper-large-v3",
    "large-v2": "openai/whisper-large-v2",
    "large-v3": "openai/whisper-large-v3",
    "turbo": "openai/whisper-large-v3-turbo",
}


def eprint(*args) -> None:
    """Print diagnostics on stderr, keeping stdout clean for the JSON result."""
    print(*args, file=sys.stderr)


# ---------------------------------------------------------------------------
# Audio input
# ---------------------------------------------------------------------------

def has_ffmpeg() -> bool:
    return shutil.which("ffmpeg") is not None


def preprocess_audio(src: str, dst: str, normalize: bool = True) -> str:
    """Convert to mono 16 kHz WAV (optionally loudness-normalized) with ffmpeg."""
    if not has_ffmpeg():
        raise RuntimeError("ffmpeg not found in PATH - install it from https://ffmpeg.org/download.html")
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src,
           "-ac", "1", "-ar", str(SAMPLE_RATE)]
    if normalize:
        cmd += ["-af", "loudnorm=I=-16:TP=-1.5:LRA=11"]
    cmd += [dst]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg failed: {proc.stderr.strip()[:500]}")
    return dst


def read_wav(path: str) -> tuple[np.ndarray, int]:
    """Read a WAV file as float32 mono in [-1, 1] using soundfile or the stdlib."""
    try:
        import soundfile as sf
        data, sr = sf.read(path, dtype="float32", always_2d=True)
        return data.mean(axis=1).astype(np.float32), int(sr)
    except ImportError:
        import wave
        with wave.open(path, "rb") as w:
            if w.getsampwidth() != 2:
                raise RuntimeError("stdlib WAV reader supports 16-bit PCM only - install soundfile for other formats")
            frames = w.readframes(w.getnframes())
            sr = w.getframerate()
            ch = w.getnchannels()
            audio = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
            if ch > 1:
                audio = audio.reshape(-1, ch).mean(axis=1)
            return audio, sr


# ---------------------------------------------------------------------------
# Voice activity detection (Silero VAD, official API)
# ---------------------------------------------------------------------------

_silero_model = None


def _load_silero():
    """Load Silero VAD once. Tries the ONNX build first, then the torch build."""
    global _silero_model
    if _silero_model is None:
        from silero_vad import load_silero_vad
        try:
            _silero_model = load_silero_vad(onnx=True)
        except Exception:
            _silero_model = load_silero_vad()
    return _silero_model


def merge_speech_blocks(speech: list[tuple[float, float]], min_len: float = 0.1,
                        gap: float = 0.0) -> list[tuple[float, float]]:
    """Merge overlapping/nearby speech blocks and drop blocks shorter than min_len."""
    out: list[tuple[float, float]] = []
    for start, end in sorted(speech):
        if end <= start:
            continue
        if out and start <= out[-1][1] + gap:
            out[-1] = (out[-1][0], max(out[-1][1], end))
        else:
            out.append((start, end))
    return [(s, e) for s, e in out if e - s >= min_len]


def vad_speech_regions(audio: np.ndarray, sr: int = SAMPLE_RATE, threshold: float = 0.5,
                       min_speech_ms: int = 250, min_silence_ms: int = 500,
                       pad_ms: int = 100) -> list[tuple[float, float]]:
    """Speech regions in seconds using Silero VAD's get_speech_timestamps."""
    import torch
    from silero_vad import get_speech_timestamps

    model = _load_silero()
    tensor = torch.from_numpy(np.ascontiguousarray(audio, dtype=np.float32))
    stamps = get_speech_timestamps(
        tensor, model, sampling_rate=sr, threshold=threshold,
        min_speech_duration_ms=min_speech_ms, min_silence_duration_ms=min_silence_ms,
        speech_pad_ms=pad_ms, return_seconds=True,
    )
    regions = [(float(t["start"]), float(t["end"])) for t in stamps]
    return merge_speech_blocks(regions, min_len=0.1, gap=0.05)


# ---------------------------------------------------------------------------
# Engine discovery
# ---------------------------------------------------------------------------

def module_available(name: str) -> bool:
    """True when the module can actually be imported (wheel installed)."""
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


def has_faster_whisper() -> bool:
    return module_available("faster_whisper")


def has_transformers() -> bool:
    return module_available("transformers") and module_available("torch")


def whisper_cpp_binary() -> str | None:
    """Locate the whisper.cpp CLI without executing anything.

    Modern builds ship `whisper-cli`. Legacy builds ship a binary literally
    named `main`, which is far too generic to trust unless a ggml model is
    configured through the environment.
    """
    if shutil.which("whisper-cli"):
        return "whisper-cli"
    if shutil.which("main") and (os.environ.get("GGML_MODEL") or os.environ.get("WHISPER_CPP_MODEL")):
        return "main"
    return None


def has_whisper_cpp() -> bool:
    return whisper_cpp_binary() is not None


def pick_engine(requested: str = "auto") -> str:
    """Resolve the engine: faster-whisper wins, then whisper.cpp, then transformers."""
    if requested != "auto":
        return requested
    if has_faster_whisper():
        return "faster-whisper"
    if has_whisper_cpp():
        return "whisper.cpp"
    if has_transformers():
        return "transformers"
    return "none"


def detect_device(prefer: str = "auto") -> tuple[str, str]:
    """Return (device, compute_type) with CUDA -> CPU fallback."""
    if prefer == "cpu":
        return "cpu", "int8"
    try:
        import torch
        if torch.cuda.is_available():
            return "cuda", "float16"
    except Exception:
        pass
    if prefer == "cuda":
        eprint("[warn] CUDA requested but not available - falling back to CPU (int8)")
    return "cpu", "int8"


# ---------------------------------------------------------------------------
# Text helpers
# ---------------------------------------------------------------------------

def normalize_text(parts) -> str:
    """Collapse all whitespace in a string or list of strings to single spaces."""
    if isinstance(parts, str):
        parts = [parts]
    return " ".join(" ".join(str(p) for p in parts).split())


def is_silent(audio: np.ndarray, threshold: float = 1e-4) -> bool:
    """True when the signal is (near) digital silence.

    Whisper is known to hallucinate words on silence, so the pipeline refuses
    to decode silent input instead of inventing text. This is a plain energy
    check - no language model involved.
    """
    if audio is None or len(audio) == 0:
        return True
    return float(np.sqrt(np.mean(np.square(audio, dtype=np.float64)))) < threshold


# ---------------------------------------------------------------------------
# Glossary (same JSON format as the stickman skill's scriptqc)
# ---------------------------------------------------------------------------

def load_glossary(path: str) -> dict:
    """Read a glossary JSON: {terms:[{canonical, aliases, kind}], hazards:[{text}]}."""
    with open(path, encoding="utf-8") as fh:
        doc = json.load(fh)
    if not isinstance(doc, dict):
        raise ValueError("glossary must be a JSON object")
    return doc


def glossary_prompt(glossary: dict, max_chars: int = 220) -> str:
    """Initial decoder prompt made of canonical names only (never aliases)."""
    names = [t.get("canonical") for t in glossary.get("terms", [])
             if t.get("kind") == "name" and t.get("canonical")]
    out = ""
    for name in names:
        if len(out) + len(name) + 2 > max_chars:
            break
        out += (", " if out else "") + name
    return out


def _contains_phrase(text: str, phrase: str) -> bool:
    """Whole-word (unicode aware) phrase match, case-insensitive."""
    if not phrase:
        return False
    return re.search(r"(?<!\w)" + re.escape(phrase) + r"(?!\w)", text, re.IGNORECASE) is not None


def glossary_warnings(text: str, glossary: dict) -> list[str]:
    """Advisory only - the transcript is NEVER rewritten by the glossary."""
    out: list[str] = []
    for term in glossary.get("terms", []):
        for alias in term.get("aliases", []) or []:
            if _contains_phrase(text, alias):
                out.append(f"alias '{alias}' -> canonical '{term.get('canonical')}'")
        for bad in term.get("forbidden", []) or []:
            if _contains_phrase(text, bad):
                out.append(f"forbidden '{bad}' -> '{term.get('canonical')}'")
    for hazard in glossary.get("hazards", []) or []:
        phrase = hazard.get("text") if isinstance(hazard, dict) else str(hazard)
        if _contains_phrase(text, phrase):
            reason = hazard.get("reason", "") if isinstance(hazard, dict) else ""
            out.append(f"hazard '{phrase}'{(' - ' + reason) if reason else ''}")
    return out


def make_result(segments: list[dict], language: str, word_segments: list[dict] | None,
                elapsed: float) -> dict:
    """Assemble the output document from raw segments."""
    clean = []
    for seg in segments:
        text = normalize_text(seg.get("text") or "")
        if not text:
            continue
        clean.append({
            "text": text,
            "start": round(float(seg["start"]), 3),
            "end": round(float(seg["end"]), 3),
            "avg_logprob": None if seg.get("avg_logprob") is None else round(float(seg["avg_logprob"]), 4),
        })
    return {
        "text": normalize_text([s["text"] for s in clean]),
        "language": language,
        "segments": clean,
        "word_segments": word_segments or [],
        "elapsed_s": round(float(elapsed), 3),
    }


# ---------------------------------------------------------------------------
# Engine: faster-whisper (primary)
# ---------------------------------------------------------------------------

def _run_faster_whisper(audio_path: str, *, model_size: str, language: str,
                       beam_size: int, initial_prompt: str | None, vad: bool,
                       word_timestamps: bool, device: str, compute_type: str) -> dict:
    from faster_whisper import WhisperModel

    def load(dev: str, ctype: str):
        return WhisperModel(model_size, device=dev, compute_type=ctype)

    try:
        model = load(device, compute_type)
    except RuntimeError as exc:
        if device != "cpu":
            eprint(f"[warn] GPU load failed ({exc}) - retrying on CPU int8")
            model = load("cpu", "int8")
        else:
            raise

    segments_iter, info = model.transcribe(
        audio_path, language=None if language == "auto" else language,
        beam_size=beam_size, vad_filter=vad, initial_prompt=initial_prompt,
        word_timestamps=word_timestamps,
    )
    segments, words = [], []
    try:
        for seg in segments_iter:
            segments.append({"text": seg.text, "start": seg.start, "end": seg.end,
                             "avg_logprob": getattr(seg, "avg_logprob", None)})
            if word_timestamps:
                for w in (getattr(seg, "words", None) or []):
                    words.append({"word": w.word, "start": round(w.start, 3),
                                  "end": round(w.end, 3), "score": round(float(w.probability), 4)})
    except RuntimeError as exc:
        if device != "cpu":
            eprint(f"[warn] CUDA failure during decode ({exc}) - retrying on CPU int8")
            return _run_faster_whisper(audio_path, model_size=model_size, language=language,
                                      beam_size=beam_size, initial_prompt=initial_prompt,
                                      vad=vad, word_timestamps=word_timestamps,
                                      device="cpu", compute_type="int8")
        raise
    return {"segments": segments, "word_segments": words,
            "language": getattr(info, "language", language) or language}


# ---------------------------------------------------------------------------
# Engine: whisper.cpp (portable, no Python ML deps)
# ---------------------------------------------------------------------------

def _parse_whisper_cpp_json(doc: dict) -> list[dict]:
    """Convert whisper.cpp -oj output into schema segments."""
    segments = []
    for item in doc.get("transcription", []):
        offsets = item.get("offsets") or {}
        start, end = offsets.get("from"), offsets.get("to")
        if start is None or end is None:
            continue
        segments.append({"text": item.get("text", ""), "start": start / 1000.0,
                         "end": end / 1000.0, "avg_logprob": None})
    return segments


def _run_whisper_cpp(audio_path: str, *, model_path: str | None, language: str,
                    beam_size: int, initial_prompt: str | None, out_dir: str) -> dict:
    binary = whisper_cpp_binary()
    if not binary:
        raise RuntimeError("whisper.cpp binary not found (expected `whisper-cli` in PATH)")
    if not model_path:
        raise RuntimeError("whisper.cpp needs a ggml model: pass --whisper-model or set GGML_MODEL")
    prefix = os.path.join(out_dir, "whisper_cpp")
    cmd = [binary, "-m", model_path, "-f", audio_path, "-oj", "-of", prefix,
           "-bs", str(beam_size)]
    if language != "auto":
        cmd += ["-l", language]
    if initial_prompt:
        cmd += ["--prompt", initial_prompt]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"whisper.cpp failed: {proc.stderr.strip()[:500]}")
    with open(prefix + ".json", encoding="utf-8") as fh:
        doc = json.load(fh)
    return {"segments": _parse_whisper_cpp_json(doc), "word_segments": [],
            "language": language}


# ---------------------------------------------------------------------------
# Engine: transformers Whisper (fallback for Python 3.15)
# ---------------------------------------------------------------------------

def _hf_model_id(model: str) -> str:
    return model if "/" in model else WHISPER_HF_IDS.get(model, WHISPER_HF_IDS["large-v3"])


def _decode_window(seq_ids: list[int], token_scores: list[float],
                   timestamp_begin: int) -> list[dict]:
    """Turn one decoded Whisper window into segments.

    Whisper emits timestamp tokens interleaved with text tokens; each pair of
    consecutive timestamps bounds one segment. avg_logprob is the mean token
    log-probability inside that span (the same definition faster-whisper uses).
    """
    segments: list[dict] = []
    current: list[tuple[int, float]] = []
    cursor = 0.0
    for tok_id, score in zip(seq_ids, token_scores):
        if tok_id >= timestamp_begin:
            stamp = (tok_id - timestamp_begin) * TIMESTAMP_STEP
            if current:
                segments.append({"start": cursor, "end": stamp,
                                 "avg_logprob": float(np.mean([s for _, s in current]))})
                segments[-1]["_tokens"] = current
                current = []
            cursor = stamp
        else:
            current.append((tok_id, score))
    if current:
        segments.append({"start": cursor, "end": cursor + TIMESTAMP_STEP * len(current),
                         "avg_logprob": float(np.mean([s for _, s in current])),
                         "_tokens": current})
    return segments


def _run_transformers(audio: np.ndarray, *, model_size: str, language: str,
                      beam_size: int, initial_prompt: str | None,
                      regions: list[tuple[float, float]] | None,
                      word_timestamps: bool, device: str) -> dict:
    import torch
    from transformers import WhisperForConditionalGeneration, WhisperProcessor

    model_id = _hf_model_id(model_size)
    processor = WhisperProcessor.from_pretrained(model_id)
    model = WhisperForConditionalGeneration.from_pretrained(model_id)
    model.eval()
    if device == "cuda":
        try:
            model.to("cuda")
        except Exception as exc:
            eprint(f"[warn] GPU placement failed ({exc}) - using CPU")
            device = "cpu"

    timestamp_begin = processor.tokenizer.convert_tokens_to_ids("<|0.00|>")
    tokenizer = processor.tokenizer
    if tokenizer is None:
        raise RuntimeError("Whisper tokenizer unavailable for this model")

    # Speech windows: VAD regions when given, otherwise 30 s windows with 5 s stride.
    duration = len(audio) / SAMPLE_RATE
    if not regions:
        regions = [(max(0.0, s - 5.0), min(duration, s + 30.0))
                   for s in np.arange(0.0, max(duration, 0.1), 25.0)]
    windows = []
    for start, end in regions:
        while end - start > 30.0:
            windows.append((start, start + 30.0))
            start += 25.0
        windows.append((start, end))

    segments, words = [], []
    seen_end = 0.0
    for w_start, w_end in windows:
        chunk = audio[int(w_start * SAMPLE_RATE):int(w_end * SAMPLE_RATE)]
        if len(chunk) < SAMPLE_RATE // 10:
            continue
        features = processor(chunk, sampling_rate=SAMPLE_RATE,
                             return_tensors="pt").input_features
        features = features.to(model.device)
        gen_kwargs = {"return_timestamps": True, "num_beams": beam_size}
        if language != "auto":
            gen_kwargs["language"] = language
            gen_kwargs["task"] = "transcribe"
        if initial_prompt:
            gen_kwargs["prompt_ids"] = tokenizer.encode(
                " " + initial_prompt, add_special_tokens=False)
        with torch.no_grad():
            out = model.generate(features, **gen_kwargs)
            seq = out[0].tolist()
            # Beam search hides per-token scores, so score the winning sequence
            # with one teacher-forced decoder pass (cheap next to generation).
            encoder_out = model.get_encoder()(features)
            logits = model(decoder_input_ids=out[:, :-1],
                           encoder_outputs=encoder_out).logits
            logprobs = logits.log_softmax(-1)[0]
            chosen = logprobs.gather(-1, out[0, 1:, None]).squeeze(-1).tolist()
        eos = tokenizer.eos_token_id
        if eos in seq:
            cut = seq.index(eos)
            seq, chosen = seq[:cut], chosen[:cut]
        raw = _decode_window(seq[1:], chosen, timestamp_begin)
        for seg in raw:
            tokens = seg.pop("_tokens", [])
            text = tokenizer.decode([tid for tid, _ in tokens], skip_special_tokens=True)
            if not text.strip():
                continue
            seg["start"] += w_start
            seg["end"] += w_start
            if seg["end"] <= seen_end + 0.01:
                continue  # overlapping stride window
            seg["start"] = max(seg["start"], seen_end)
            seen_end = seg["end"]
            seg["text"] = text
            segments.append(seg)
    detected = language
    return {"segments": segments, "word_segments": words, "language": detected}


# ---------------------------------------------------------------------------
# Orchestration
# ---------------------------------------------------------------------------

def transcribe_audio(audio_path: str, *, language: str = "id", model_size: str = "large-v3",
                     device: str = "auto", compute_type: str | None = None,
                     beam_size: int = 5, initial_prompt: str | None = None,
                     vad: bool = True, word_timestamps: bool = False,
                     engine: str = "auto", whisper_model: str | None = None,
                     normalize: bool = True, workdir: str | None = None) -> dict:
    """Transcribe one audio file and return the schema document."""
    t0 = time.perf_counter()
    if not audio_path or not os.path.exists(audio_path):
        raise FileNotFoundError(f"input audio not found: {audio_path!r}")

    resolved_engine = pick_engine(engine)
    if resolved_engine == "none":
        raise RuntimeError(
            "no ASR engine available - install one of: faster-whisper (Python < 3.15), "
            "transformers + torch, or the whisper.cpp CLI")

    dev, ctype = detect_device(device)
    compute_type = compute_type or ctype

    work = Path(workdir or os.path.dirname(os.path.abspath(audio_path)))
    wav_path = audio_path
    tmp_files: list[str] = []
    if has_ffmpeg() and (normalize or not audio_path.lower().endswith(".wav")):
        wav_path = str(work / (Path(audio_path).stem + ".asr16k.wav"))
        preprocess_audio(audio_path, wav_path, normalize=normalize)
        tmp_files.append(wav_path)
    elif not audio_path.lower().endswith(".wav"):
        raise RuntimeError("ffmpeg is required to read non-WAV audio")

    try:
        regions = None
        if vad and module_available("silero_vad"):
            try:
                audio, sr = read_wav(wav_path)
                regions = vad_speech_regions(audio, sr)
                eprint(f"[vad] {len(regions)} speech region(s)")
            except Exception as exc:
                eprint(f"[warn] VAD unavailable ({exc}) - continuing without it")
        if regions is not None and not regions:
            eprint("[vad] no speech detected - returning an empty transcript")
            return make_result([], language, [], time.perf_counter() - t0)

        # Energy gate: never let the decoder hallucinate words on silence.
        if wav_path.lower().endswith(".wav"):
            try:
                probe, _ = read_wav(wav_path)
                if is_silent(probe):
                    eprint("[skip] input is silent - returning an empty transcript")
                    return make_result([], language, [], time.perf_counter() - t0)
            except Exception:
                pass

        eprint(f"[asr] engine={resolved_engine} model={model_size} device={dev} ({compute_type})")
        if resolved_engine == "faster-whisper":
            raw = _run_faster_whisper(wav_path, model_size=model_size, language=language,
                                     beam_size=beam_size, initial_prompt=initial_prompt,
                                     vad=vad, word_timestamps=word_timestamps,
                                     device=dev, compute_type=compute_type)
        elif resolved_engine == "whisper.cpp":
            raw = _run_whisper_cpp(wav_path, model_path=whisper_model, language=language,
                                   beam_size=beam_size, initial_prompt=initial_prompt,
                                   out_dir=str(work))
        else:
            audio, _sr = read_wav(wav_path)
            raw = _run_transformers(audio, model_size=model_size, language=language,
                                    beam_size=beam_size, initial_prompt=initial_prompt,
                                    regions=regions, word_timestamps=word_timestamps,
                                    device=dev)

        elapsed = time.perf_counter() - t0
        result = make_result(raw["segments"], raw.get("language") or language,
                             raw.get("word_segments") if word_timestamps else [], elapsed)
        return result
    finally:
        for tmp in tmp_files:
            try:
                os.unlink(tmp)
            except OSError:
                pass


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="High-quality local audio transcription (no LLM rewriting)")
    p.add_argument("--input", required=True, help="input audio file")
    p.add_argument("--output", required=True, help="output JSON file")
    p.add_argument("--language", default="id", help="language code or 'auto' (default: id)")
    p.add_argument("--model", default="large-v3",
                   help="Whisper model size or HF id (default: large-v3; use turbo on low VRAM)")
    p.add_argument("--engine", default="auto", choices=["auto", "faster-whisper", "transformers", "whisper.cpp"],
                   help="ASR engine (default: auto)")
    p.add_argument("--device", default="auto", choices=["auto", "cuda", "cpu"],
                   help="inference device (default: auto: CUDA then CPU)")
    p.add_argument("--compute-type", default=None, choices=["float16", "int8"],
                   help="override compute type (default: float16 on GPU, int8 on CPU)")
    p.add_argument("--beam-size", type=int, default=5, help="decoding beam size (default: 5)")
    p.add_argument("--prompt", default=None,
                   help="initial prompt with domain terms, e.g. 'stickman, Babylon.js'")
    p.add_argument("--glossary", default=None,
                   help="glossary JSON (canonical terms/aliases/hazards); fills --prompt when empty and prints warnings")
    p.add_argument("--vad", dest="vad", action="store_true", default=True,
                   help="use Silero VAD (default: on)")
    p.add_argument("--no-vad", dest="vad", action="store_false", help="disable VAD")
    p.add_argument("--word-timestamps", "--align", dest="word_timestamps",
                   action="store_true", help="fill word_segments with word-level timing")
    p.add_argument("--no-normalize", dest="normalize", action="store_false",
                   help="skip loudness normalization")
    p.add_argument("--whisper-model", default=os.environ.get("GGML_MODEL"),
                   help="ggml model file for whisper.cpp")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if not os.path.exists(args.input):
        eprint(f"error: input file not found: {args.input}")
        return 1

    glossary: dict = {}
    if args.glossary:
        try:
            glossary = load_glossary(args.glossary)
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            eprint(f"error: glossary not readable: {exc}")
            return 1
        if not args.prompt:
            args.prompt = glossary_prompt(glossary) or None

    try:
        result = transcribe_audio(
            args.input, language=args.language, model_size=args.model,
            device=args.device, compute_type=args.compute_type,
            beam_size=args.beam_size, initial_prompt=args.prompt,
            vad=args.vad, word_timestamps=args.word_timestamps,
            engine=args.engine, whisper_model=args.whisper_model,
            normalize=args.normalize,
        )
    except (FileNotFoundError, RuntimeError, ValueError) as exc:
        eprint(f"error: {exc}")
        return 1
    out_dir = os.path.dirname(os.path.abspath(args.output))
    os.makedirs(out_dir, exist_ok=True)
    with open(args.output, "w", encoding="utf-8") as fh:
        json.dump(result, fh, ensure_ascii=False, indent=2)
    eprint(f"done in {result['elapsed_s']}s -> {args.output}")
    eprint(f"text: {result['text'][:120]}...")
    for warning in glossary_warnings(result["text"], glossary):
        eprint(f"[glossary] {warning}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
