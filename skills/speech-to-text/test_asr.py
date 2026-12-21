"""Unit tests for the audio transcription module.

Run either with pytest (``pytest test_asr.py -v``) or directly
(``python test_asr.py``). No model download, GPU, ffmpeg or network
access is needed: heavy engines are monkeypatched.
"""

import json
import os
import sys
import tempfile
import wave

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import asr as T


# ---------------------------------------------------------------------------
# Fixtures / helpers
# ---------------------------------------------------------------------------

def write_wav(path: str, seconds: float = 0.5, sr: int = 16000, freq: float | None = None) -> str:
    """Write a short 16-bit mono WAV (silence or a sine tone) using the stdlib only."""
    t = np.arange(int(seconds * sr)) / sr
    samples = np.zeros_like(t) if freq is None else 0.4 * np.sin(2 * np.pi * freq * t)
    frames = (samples * 32767).astype(np.int16).tobytes()
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(frames)
    return path


EXAMPLE_SCHEMA = {
    "text": "...",
    "language": "id",
    "segments": [{"text": "...", "start": 0.031, "end": 25.073, "avg_logprob": -0.143}],
    "word_segments": [],
    "elapsed_s": 1.681,
}


# ---------------------------------------------------------------------------
# Pure helpers
# ---------------------------------------------------------------------------

def test_normalize_text():
    assert T.normalize_text("  halo   dunia ") == "halo dunia"
    assert T.normalize_text(["satu", "dua  tiga"]) == "satu dua tiga"
    assert T.normalize_text(["  "]) == ""


def test_make_result_schema_matches_spec():
    result = T.make_result(
        segments=[{"text": " Halo   dunia ", "start": 0.0314, "end": 25.0726, "avg_logprob": -0.14321},
                  {"text": "   ", "start": 1.0, "end": 2.0, "avg_logprob": None}],
        language="id", word_segments=None, elapsed=1.6809)
    # Top-level keys exactly as specified
    assert set(result) == set(EXAMPLE_SCHEMA)
    assert result["text"] == "Halo dunia"
    assert result["language"] == "id"
    assert result["word_segments"] == []
    assert result["elapsed_s"] == 1.681
    assert len(result["segments"]) == 1  # empty segment dropped
    seg = result["segments"][0]
    assert set(seg) == {"text", "start", "end", "avg_logprob"}
    assert seg["start"] == 0.031 and seg["end"] == 25.073
    assert seg["avg_logprob"] == -0.1432
    json.dumps(result)  # must be JSON serializable


def test_make_result_word_segments():
    words = [{"word": " hai", "start": 0.0, "end": 0.4, "score": 0.9}]
    result = T.make_result([{"text": "hai", "start": 0, "end": 0.5, "avg_logprob": -0.1}],
                           "id", words, 0.2)
    assert result["word_segments"] == words


def test_merge_speech_blocks():
    assert T.merge_speech_blocks([(1.0, 2.0), (2.1, 3.0)], min_len=0.1, gap=0.2) == [(1.0, 3.0)]
    assert T.merge_speech_blocks([(0.0, 0.05), (1.0, 2.0)]) == [(1.0, 2.0)]
    assert T.merge_speech_blocks([(2.0, 3.0), (0.0, 1.0)]) == [(0.0, 1.0), (2.0, 3.0)]
    assert T.merge_speech_blocks([(1.0, 1.0)]) == []


def test_is_silent():
    assert T.is_silent(np.zeros(16000, dtype=np.float32))
    assert T.is_silent(np.array([], dtype=np.float32))
    t = np.arange(16000) / 16000
    assert not T.is_silent(0.4 * np.sin(2 * np.pi * 440 * t).astype(np.float32))


def test_glossary_prompt_uses_canonical_names_only():
    glossary = {"terms": [
        {"canonical": "Stickman", "aliases": ["Stigmen"], "kind": "name"},
        {"canonical": "Babylon.js", "kind": "name"},
        {"canonical": "pelangi", "kind": "noun"},
    ]}
    prompt = T.glossary_prompt(glossary)
    assert "Stickman" in prompt and "Babylon.js" in prompt
    assert "Stigmen" not in prompt and "pelangi" not in prompt


def test_glossary_warnings_do_not_rewrite():
    glossary = {
        "terms": [{"canonical": "Stickman", "aliases": ["Stigmen"]}],
        "hazards": [{"text": "bintang lega", "reason": "frasa tidak baku"}],
    }
    text = "Stigmen melihat bintang lega"
    warnings = T.glossary_warnings(text, glossary)
    assert any("Stickman" in w for w in warnings)
    assert any("bintang lega" in w for w in warnings)
    assert text == "Stigmen melihat bintang lega"  # unchanged


def test_glossary_warnings_whole_words():
    glossary = {"terms": [{"canonical": "Lega", "aliases": ["lega"]}]}
    assert T.glossary_warnings("bintang lega", glossary)
    assert not T.glossary_warnings("melegakan hati", glossary)


def test_decode_window_timestamp_parsing():
    timestamp_begin = 100
    ids = [5, 6, timestamp_begin + 50, 7, timestamp_begin + 100]
    scores = [-0.5, -0.7, -1.0, -0.2, -3.0]
    segs = T._decode_window(ids, scores, timestamp_begin)
    assert len(segs) == 2
    assert segs[0]["start"] == 0.0 and abs(segs[0]["end"] - 1.0) < 1e-9
    assert abs(segs[0]["avg_logprob"] - (-0.6)) < 1e-6
    assert abs(segs[1]["start"] - 1.0) < 1e-9 and abs(segs[1]["end"] - 2.0) < 1e-9
    assert [tok for tok, _ in segs[1]["_tokens"]] == [7]


def test_decode_window_text_tail():
    segs = T._decode_window([5, 6], [-0.4, -0.6], timestamp_begin=100)
    assert len(segs) == 1
    assert segs[0]["start"] == 0.0
    assert abs(segs[0]["end"] - 0.04) < 1e-9  # 2 tokens * 20 ms
    assert abs(segs[0]["avg_logprob"] - (-0.5)) < 1e-6


# ---------------------------------------------------------------------------
# Engine discovery / device
# ---------------------------------------------------------------------------

def test_pick_engine(monkeypatch=None):
    originals = (T.has_faster_whisper, T.has_whisper_cpp, T.has_transformers)
    try:
        T.has_faster_whisper = lambda: False
        T.has_whisper_cpp = lambda: False
        T.has_transformers = lambda: True
        assert T.pick_engine("auto") == "transformers"
        T.has_faster_whisper = lambda: True
        assert T.pick_engine("auto") == "faster-whisper"
        T.has_faster_whisper = lambda: False
        T.has_whisper_cpp = lambda: True
        assert T.pick_engine("auto") == "whisper.cpp"
        T.has_whisper_cpp = lambda: False
        T.has_transformers = lambda: False
        assert T.pick_engine("auto") == "none"
        assert T.pick_engine("transformers") == "transformers"  # explicit wins
    finally:
        T.has_faster_whisper, T.has_whisper_cpp, T.has_transformers = originals


def test_detect_device_cpu():
    assert T.detect_device("cpu") == ("cpu", "int8")


def test_hf_model_id():
    assert T._hf_model_id("large-v3") == "openai/whisper-large-v3"
    assert T._hf_model_id("turbo") == "openai/whisper-large-v3-turbo"
    assert T._hf_model_id("org/custom-model") == "org/custom-model"


def test_module_imports_without_heavy_deps():
    # The module must import even when faster-whisper / silero are absent.
    assert isinstance(T.has_faster_whisper(), bool)
    assert isinstance(T.has_transformers(), bool)


# ---------------------------------------------------------------------------
# whisper.cpp JSON parsing
# ---------------------------------------------------------------------------

def test_parse_whisper_cpp_json():
    doc = {"transcription": [
        {"timestamps": {"from": "00:00:00,000", "to": "00:00:02,500"},
         "offsets": {"from": 0, "to": 2500}, "text": " halo dunia"},
        {"offsets": {"from": 2500, "to": 4000}, "text": " lagi"},
        {"text": " tanpa offset"},
    ]}
    segs = T._parse_whisper_cpp_json(doc)
    assert len(segs) == 2
    assert segs[0]["text"] == " halo dunia"
    assert segs[0]["start"] == 0.0 and segs[0]["end"] == 2.5
    assert segs[0]["avg_logprob"] is None
    assert segs[1]["start"] == 2.5


# ---------------------------------------------------------------------------
# CLI / error handling
# ---------------------------------------------------------------------------

def test_cli_missing_input_returns_1():
    with tempfile.TemporaryDirectory() as td:
        rc = T.main(["--input", os.path.join(td, "nope.wav"),
                     "--output", os.path.join(td, "out.json")])
    assert rc == 1


def test_transcribe_missing_file_raises():
    try:
        T.transcribe_audio("definitely-not-here.wav")
    except FileNotFoundError:
        pass
    else:
        raise AssertionError("expected FileNotFoundError")


def test_no_engine_raises(monkeypatch=None):
    originals = (T.has_faster_whisper, T.has_whisper_cpp, T.has_transformers, T.has_ffmpeg)
    with tempfile.TemporaryDirectory() as td:
        wav = write_wav(os.path.join(td, "a.wav"), freq=440)
        try:
            T.has_faster_whisper = lambda: False
            T.has_whisper_cpp = lambda: False
            T.has_transformers = lambda: False
            try:
                T.transcribe_audio(wav)
            except RuntimeError as exc:
                assert "no ASR engine" in str(exc)
            else:
                raise AssertionError("expected RuntimeError")
        finally:
            T.has_faster_whisper, T.has_whisper_cpp, T.has_transformers, T.has_ffmpeg = originals


# ---------------------------------------------------------------------------
# Orchestration with a mocked engine (full pipeline, no model)
# ---------------------------------------------------------------------------

def test_transcribe_with_mocked_engine():
    originals = (T.pick_engine, T._run_faster_whisper, T.has_ffmpeg, T.vad_speech_regions, T.module_available)
    with tempfile.TemporaryDirectory() as td:
        wav = write_wav(os.path.join(td, "a.wav"), freq=440)
        try:
            T.pick_engine = lambda requested="auto": "faster-whisper"
            T.has_ffmpeg = lambda: False          # skip ffmpeg pre-processing
            T.module_available = lambda name: False  # skip silero VAD
            T._run_faster_whisper = lambda *a, **k: {
                "segments": [{"text": " halo  dunia", "start": 0.0, "end": 1.2, "avg_logprob": -0.2}],
                "word_segments": [],
                "language": "id",
            }
            result = T.transcribe_audio(wav, language="id")
        finally:
            T.pick_engine, T._run_faster_whisper, T.has_ffmpeg, T.vad_speech_regions, T.module_available = originals
    assert set(result) == set(EXAMPLE_SCHEMA)
    assert result["text"] == "halo dunia"
    assert result["language"] == "id"
    assert result["segments"][0]["avg_logprob"] == -0.2
    assert result["elapsed_s"] >= 0.0
    assert result["word_segments"] == []


def test_transcribe_cli_writes_json():
    originals = (T.pick_engine, T._run_faster_whisper, T.has_ffmpeg, T.module_available)
    with tempfile.TemporaryDirectory() as td:
        wav = write_wav(os.path.join(td, "a.wav"), freq=440)
        out = os.path.join(td, "out", "result.json")
        try:
            T.pick_engine = lambda requested="auto": "faster-whisper"
            T.has_ffmpeg = lambda: False
            T.module_available = lambda name: False
            T._run_faster_whisper = lambda *a, **k: {
                "segments": [{"text": "tes", "start": 0.0, "end": 0.5, "avg_logprob": -0.1}],
                "word_segments": [], "language": "id",
            }
            rc = T.main(["--input", wav, "--output", out])
        finally:
            T.pick_engine, T._run_faster_whisper, T.has_ffmpeg, T.module_available = originals
        assert rc == 0
        with open(out, encoding="utf-8") as fh:
            doc = json.load(fh)
        assert doc["text"] == "tes"
        assert doc["segments"][0]["start"] == 0.0


# ---------------------------------------------------------------------------
# Plain-python runner
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    failed = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"PASS {name}")
            except Exception as exc:  # noqa: BLE001
                failed += 1
                print(f"FAIL {name}: {exc!r}")
    print(f"\n{'all tests passed' if not failed else f'{failed} test(s) failed'}")
    sys.exit(1 if failed else 0)
