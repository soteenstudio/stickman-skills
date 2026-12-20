# Analisis Referensi: "RicksClips3000-14JT" (referensi, 5 Des 2026) — revisi karakter & lingkungan Blender

Hanya catatan teks. Frame/video referensi TIDAK disimpan di repo (dianalisis lokal dengan ffmpeg lalu dibuang).

Video: taman hiburan & loop roller coaster (siang → malam → hari pembukaan), 1080×1920, 30 fps, ±63 dtk.

## Karakter (yang direvisi)
| Atribut | Temuan |
|---|---|
| Kepala | **tidak bulat sempurna**: sedikit kotak membulat (superelips), pipi/rahang sedikit lebih lebar dari ubun-ubun, tinggi sedikit > lebar; putih gading dengan outline hitam tebal |
| Rambut | **massa padat** yang menempel di kepala (bukan helai): rambut pendek cokelat tua, pompadour tersisir ke atas (karakter licik), poni/cambang jelas; topi menutupi rambut, cambang tetap terlihat. Saat menoleh, rambut menutupi belakang kepala |
| Badan | kapsul berwarna dengan detail baju (overall, jas berkerah); tungkai garis hitam tipis, tangan bola |
| Memegang | tangan SELALU menyentuh benda: kotak/peti dipegang dua tangan di sisi kiri-kanan di depan perut; pena/pancing menempel di telapak; benda di meja disentuh ujung tangan |

## Lingkungan semi-realistis (mode Blender)
| Atribut | Temuan |
|---|---|
| Warna | **sangat jenuh & cerah**: langit biru pekat (zenit biru tua → horizon biru muda), rumput hijau segar, kayu oranye-cokelat hangat, merah/kuning kuat |
| Langit | awan kumulus **bervolume** (putih, bawah tetap terang), bukan stiker datar |
| Cahaya | matahari siang tegas: bayangan TAJAM & jelas di tanah; AO halus di sudut; bloom pada lampu |
| Vegetasi | rumput tinggi bertekstur helai, pohon bertajuk gumpalan (bukan bola tunggal), bukit berlapis di kejauhan dengan kabut tipis |
| Material | papan kayu bernat, rangka logam, cat mengilap, tanah/aspal bertekstur |

## Diterjemahkan ke engine
- `stickman.js`: `headShape: 'bean'` (default), rambut padat default `hair: 'short'` (+ `side`, `pompadour`, `curly`,
  `spiky`, `messy`, `bob`, `long`, `bun`, `buzz`, `bald`; gaya lama 3 helai = `strands`).
- IK tangan: `hold` 'both', `W.attach(...,{hand:'both'})`, `ch.reach(...)` (lihat docs/SCENE_API.md).
- Blender: awan 3D (`props.cloud`), pohon bergumpal (`props.tree`), saturasi/kontras compositor, matahari lebih tegas.
