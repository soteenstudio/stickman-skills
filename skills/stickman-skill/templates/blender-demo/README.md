# Demo Blender (3 adegan, ±11 detik) — gaya semi-realistis referensi

Contoh nyata yang lolos render Blender Eevee + QC saat fitur dibuat. Audio tidak disertakan — pakai sebagai pola adegan.

| Adegan | Isi | Yang diuji |
|---|---|---|
| `s01` | jalan siang, 2 mobil (`props.car`), aspal, trotoar beton, tiang lampu, rumah, rumput 3D | cat mobil (clearcoat + serpih), krom, kaca gelap, aspal/beton otomatis, rumput tidak tumbuh di jalan, **gait jalan** |
| `s02` | taman hiburan malam: dek papan, loop roller coaster (`props.tube`), `props.stringLights`, bulan, bintang | papan kayu bernat, logam krom/baja, bloom lampu hias, langit fungsi, **gait lari** |
| `s03` | dek kapal siang: laut (`mat:'water'`), tiang & pagar kayu, layar bergaris, meriam & panci logam | air memantul, kayu, logam kuningan, close-up benda logam |

Pakai: salin `scenes/` + `storyboard.json` ke project (`sa.ts new …`), sesuaikan `startWord`/`startAt` dengan narasi.
`backend3d: "blender"` — di Babylon.js/Lite3D adegan yang sama tetap jalan (hint `mat` diabaikan).
