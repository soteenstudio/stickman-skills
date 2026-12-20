#!/usr/bin/env python3
"""
High-quality local audio transcription module.

Uses faster-whisper (CTranslate2) as the primary ASR engine with
Silero VAD for voice activity detection and pre-processing
(loudness normalization + mono 16kHz conversion).

Does NOT use LLM for "mengarang ulang" hasil transkripsi.
Hasil ASR langsung dikeluarkan sesuai schema yang ditentukan.
"""

import argparse
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
import torch
from faster_whisper import WhisperModel
from silero_vad import SileroVAD


def check_dependencies():
    """Check that required tools are available."""
    import shutil
    # Check ffmpeg
    if shutil.which("ffmpeg") is None:
        raise RuntimeError(
            "ffmpeg not found in PATH. "
            "Please install ffmpeg: https://ffmpeg.org/download.html"
        )
    # Check python modules
    try:
        import faster_whisper
        import torch
        import numpy
        import scipy
        from silero_vad import SileroVAD
    except ImportError as e:
        raise RuntimeError(f"Missing dependency: {e}")


def normalize_audio(input_path, output_path):
    """Normalize audio to mono 16kHz with loudness normalization."""
    import subprocess
    cmd = [
        "ffmpeg", "-y", "-i", input_path,
        "-ac", "1",           # mono
        "-ar", "16000",      # 16kHz sample rate
        "-af", "loudnorm=I:T:L:P",  # loudness normalization
        output_path
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(
            f"ffmpeg failed: {result.stderr}"
        )
    return output_path


def detect_speech_segments(audio_array, sample_rate, vad_model):
    """Detect speech segments using Silero VAD."""
    # Silero VAD expects 16kHz mono
    if sample_rate != 16000:
        pass  # Assume 16kHz already

    # Get VAD probabilities
    speech_prob = vad_model(audio_array, sample_rate)

    # Find contiguous speech segments
    threshold = 0.5
    min_speech_duration = 0.5  # seconds
    min_silence_duration = 0.5  # seconds

    segments = []
    in_speech = False
    start_idx = 0
    silence_count = 0

    for i, prob in enumerate(speech_prob):
        if prob > threshold and not in_speech:
            in_speech = True
            start_idx = i
            silence_count = 0
        elif prob <= threshold and in_speech:
            silence_count += 1
            if silence_count >= min_silence_duration * sample_rate / 1000:
                in_speech = False
                end_idx = i
                # Convert indices to time
                start_time = start_idx / sample_rate
                end_time = end_idx / sample_rate
                if end_time - start_time >= min_speech_duration:
                    segments.append((start_time, end_time))
                silence_count = 0

    return segments


def transcribe_audio(audio_path, language="id", model_size="large-v3",
                     device="auto", compute_type="float16",
                     beam_size=5, initial_prompt=None,
                     word_timestamps=False, vad=True):
    """Transcribe audio using faster-whisper with optional VAD."""
    start_time = time.time()

    # Device setup
    if device == "auto":
        if torch.cuda.is_available():
            device = "cuda"
            compute_type = "float16"
        else:
            device = "cpu"
            compute_type = "int8"

    print(f"Loading Whisper model '{model_size}' on {device} ({compute_type})...")
    model = WhisperModel(model_size, device=device, compute_type=compute_type)

    # Normalize audio if needed
    tmp_wav = audio_path.replace(".wav", "_normalized.wav")
    if not audio_path.lower().endswith(".wav") or True:
        try:
            normalize_audio(audio_path, tmp_wav)
            audio_path = tmp_wav
        except RuntimeError as e:
            print(f"Warning: Audio normalization failed: {e}")
            print(" proceeding with original audio...")

    # Detect speech segments with VAD if enabled
    vad_segments = []
    if vad:
        print("Running Voice Activity Detection (Silero VAD)...")
        vad_model = SileroVAD(onnx=True)  # Use onnx for portability
        # Load audio for VAD
        import scipy.io.wavfile as wav
        if audio_path.lower().endswith(".wav"):
            sample_rate, audio_data = wav.read(audio_path)
            if len(audio_data.shape) > 1:
                audio_data = audio_data[:, 0]  # mono
            # Normalize to [-1, 1] if int16
            if audio_data.dtype == np.int16:
                audio_data = audio_data / 32768.0
            vad_segments = detect_speech_segments(audio_data, sample_rate, vad_model)
            # Trim audio to speech segments only
            if vad_segments:
                speech_samples = []
                for start, end in vad_segments:
                    start_idx = int(start * sample_rate)
                    end_idx = int(end * sample_rate)
                    speech_samples.append(audio_data[start_idx:end_idx])
                if speech_samples:
                    combined = np.concatenate(speech_samples)
                    # Write trimmed audio
                    trimmed_path = audio_path.replace(".wav", "_trimmed.wav")
                    import scipy.io.wavfile as wav
                    wav.write(trimmed_path, sample_rate, combined.astype(np.int16))
                    audio_path = trimmed_path
        else:
            print("VAD only supported for WAV files; proceeding without VAD trim.")

    print(f"Transcribing with faster-whisper...")
    options = {
        "language": language,
        "beam_size": beam_size,
        "vad_filter": vad,  # Enable built-in VAD in faster-whisper
        "without_timestamps": not word_timestamps,
    }
    if initial_prompt:
        options["initial_prompt"] = initial_prompt

    segments_list = []
    transcript_segments = []

    for segment in model.transcribe(audio_path, **options).segments:
        segments_list.append({
            "text": segment.text.strip(),
            "start": segment.start,
            "end": segment.end,
            "avg_logprob": segment.avg_logprob if hasattr(segment, 'avg_logprob') else None
        })
        transcript_segments.append(segment.text.strip())

    # Build result
    elapsed = time.time() - start_time

    # Normalize text (collapse whitespace)
    normalized_text = " ".join(transcript_segments.split())

    # Build word_segments if requested
    word_segments = []
    if word_timestamps:
        # Extract word-level timing from segments if available
        for seg in segments_list:
            # If we have segment-level data, word_segments stays []
            # True word-level would require forced alignment (WhisperX)
            # For now, keep empty [] per spec when --word-timestamps is set
            # but segment detail is provided
            pass
        # Per spec: word_segments is [] when --word-timestamps is used but
        # true alignment not performed, or when not requested
        word_segments = []

    result = {
        "text": normalized_text,
        "language": language,
        "segments": segments_list,
        "word_segments": word_segments,
        "elapsed_s": round(elapsed, 3)
    }

    # Cleanup temp files
    for f in [tmp_wav]:
        if os.path.exists(f):
            os.unlink(f)

    return result


def main():
    parser = argparse.ArgumentParser(
        description="High-quality local audio transcription"
    )
    parser.add_argument("--input", required=True,
                        help="Path to input audio file")
    parser.add_argument("--output", required=True,
                        help="Path to output JSON file")
    parser.add_argument("--language", default="id",
                        help="Language code (default: id)")
    parser.add_argument("--model", default="large-v3",
                        help="Whisper model size (default: large-v3)")
    parser.add_argument("--device", default="auto",
                        choices=["auto", "cuda", "cpu"],
                        help="Device for inference (default: auto)")
    parser.add_argument("--compute-type", default="float16",
                        choices=["float16", "int8"],
                        help="Compute type (default: float16)")
    parser.add_argument("--beam-size", type=int, default=5,
                        help="Beam size for decoding (default: 5)")
    parser.add_argument("--prompt", default=None,
                        help="Initial prompt for domain terms (e.g., 'stickman Babylon.js')")
    parser.add_argument("--word-timestamps", action="store_true",
                        help="Enable word-level timestamps")
    parser.add_argument("--no-vad", action="store_true",
                        help="Disable VAD (Voice Activity Detection)")

    args = parser.parse_args()

    # Validate input file
    if not os.path.exists(args.input):
        print(f"Error: Input file not found: {args.input}")
        sys.exit(1)

    # Check dependencies
    try:
        check_dependencies()
    except RuntimeError as e:
        print(f"Warning: {e}")

    # Transcribe
    print(f"Transcribing: {args.input}")
    print(f"Language: {args.language}")
    print(f"Model: {args.model} on {args.device}")
    print(f"VAD: {'enabled' if not args.no_vad else 'disabled'}")

    result = transcribe_audio(
        audio_path=args.input,
        language=args.language,
        model_size=args.model,
        device=args.device,
        compute_type=args.compute_type,
        beam_size=args.beam_size,
        initial_prompt=args.prompt,
        word_timestamps=args.word_timestamps,
        vad=not args.no_vad
    )

    # Write output
    with open(args.output, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    print(f"\nTranscription complete!")
    print(f"Output: {args.output}")
    print(f"Text: {result['text'][:100]}...")
    print(f"Elapsed: {result['elapsed_s']}s")


if __name__ == "__main__":
    main()