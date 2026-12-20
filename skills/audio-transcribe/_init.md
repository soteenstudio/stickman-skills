# Audio Transcription Module (SoTeen Studio)

High-quality local audio transcription without LLM hallucination.

## Overview

This module provides local, high-quality speech-to-text transcription using **faster-whisper** (CTranslate2 backend) as the primary ASR engine, with **Silero VAD** for voice activity detection. The output conforms to the specified JSON schema with per-segment timing, log probabilities, and word-level segments (optional).

**Does NOT use LLM for "mengarang ulang" hasil transkripsi.** Hasil ASR langsung dikeluarkan sesuai schema.

## Fitur

- **Primary ASR**: faster-whisper (CTranslate2) dengan float16 (GPU) / int8 (CPU)
- **VAD**: Silero VAD untuk memotong segment lama dan mengurangi hallucination
- **Pre-processing**: Normalisasi loudness, konversi ke mono 16kHz
- **Fallback**: Deteksi perangkat otomatis (CUDA → CPU) atau whisper.cpp
- **Word timestamps**: Opsi `--word-timestamps` untuk `word_segments` yang akurat
- **Domain prompt**: Prompt awal opsional untuk istilah domain seperti "stickman", "Babylon.js"
- **Output schema**: JSON kompatibel dengan format yang ditentukan
- **Device otomatis**: Deteksi CUDA lalu CPU jika GPU tidak tersedia

## Instalasi

```bash
cd skills\audio-transcribe
pip install -r requirements.txt
```

## CLI Usage

```bash
# Transkripsi dasar
python transcribe.py --input audio.wav --output result.json

# Dengan word timestamps
python transcribe.py --input audio.wav --output result.json --word-timestamps

# Dengan domain prompt (istilah stickman/Babylon.js)
python transcribe.py --input audio.wav --output result.json --prompt "stickman Babylon.js animasi"

# Mode CPU int8 (bandaing GPU)
python transcribe.py --input audio.wav --output result.json --model medium --device cpu --compute-type int8

# Tanpa VAD
python transcribe.py --input audio.wav --output result.json --no-vad
```

## Output JSON Schema

```json
{
  "text": "...",
  "language": "id",
  "segments": [
    {
      "text": "...",
      "start": 0.031,
      "end": 25.073,
      "avg_logprob": -0.143
    }
  ],
  "word_segments": [],
  "elapsed_s": 1.681
}
```

## Persyaranaan

- `faster-whisper` (backend CTranslate2)
- `torch` (PyTorch)
- `numpy`
- `scipy`
- `ffmpeg` (untuk pre-processing audio)
- `silero-vad` (Voice Activity Detection)

## Penanganan Error

- `FileNotFoundError`: File audio input tidak ditemukan
- `RuntimeError`: ffmpeg tidak ditemukan saat konversi audio
- `RuntimeError`: Out of Memory (OOM) - fallback ke CPU int8 jika GPU gagal
- `ValueError`: Kode bahasa atau ukuran model tidak valid

## Uji Unit

Jalankan dengan pytest:

```bash
pytest test_transcribe.py -v
```

## Saran Hardware

- **GPU (direkomendasikan)**: NVIDIA GPU dengan 4GB+ VRAM untuk inferensi float16
- **CPU fallback**: Berfungsi dengan kuantisasi int8, ~2-3x lebih lambat dari GPU
- **RAM Minimum**: 4GB
- **Format Audio**: WAV 16kHz mono disarankan; format lain dikonversi otomatis via ffmpeg

## File dalam Folder

| File | Deskripsi |
|---|---|
| `transcribe.py` | Entrypoint utama modul transkripsi |
| `requirements.txt` | Dependensi Python |
| `test_transcribe.py` | Uji unit dengan mock/fixture |
| `_init.md` | Dokumentasi lengkap (file ini) |