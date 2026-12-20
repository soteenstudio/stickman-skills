# Folder Referensi Visual

Tempat menyimpan **catatan analisis** referensi visual dari user (bukan video berhak cipta pihak lain).

Isi yang disarankan:
- `analysis-<nama>.md` — ringkasan gaya: karakter, palet warna, jenis shot, ritme kamera, transisi, caption, contoh timestamp.
- `frames/` — (opsional, hanya di project lokal user) frame contoh hasil ekstraksi untuk perbandingan.

Cara menganalisis video referensi baru:
```bash
ffprobe -v error -show_entries stream=width,height,r_frame_rate -show_entries format=duration ref.mp4
ffmpeg -v error -i ref.mp4 -vf "fps=1/2.5,scale=240:-1,tile=6x5" -frames:v 1 sheet.jpg   # lalu lihat dengan Read tool
ffmpeg -v error -ss 20 -i ref.mp4 -t 3 -vf "fps=6,scale=180:-1,tile=6x3" -frames:v 1 motion.jpg   # pola gerak kamera
```
Setelah dianalisis, perbarui `visual-rules/style-rules.md` bila ada aturan baru dari user.

Analisis awal: `analysis-ricks-clips.md`. Gaya semi-realistis (mode Blender): `analysis-ricks-clips-3000.md`.
Revisi karakter (kepala tidak bulat sempurna, rambut padat, tangan memegang) & lingkungan lebih jenuh: `analysis-ricks-clips-14jt.md`.

**Jangan commit frame/video referensi** — `.gitignore` sudah menolak `frames/`, `*.mp4`, `*.jpg`, `*.png` di folder ini.
