# Scene API — cara menulis adegan

Setiap adegan = satu file ES module di `<project>/scenes/<id>.ts`:

```js
export const meta = { mode: '3d', world: {...}, camera: {...}, grade: {...} };   // atau mode: '2d', stage: {...}
export default function (S) {
  // bangun lingkungan, karakter, objek, kamera …
  return { update(t) {}, overlay(ctx, t, W, H) {} };   // opsional
}
```
Adegan boleh `import` modul lokal project (mis. `import { livingRoom } from './lib/livingroom.ts'`) untuk lingkungan yang dipakai ulang. Jangan impor engine langsung — semua tersedia di `S`.

**Waktu `t` selalu lokal adegan (0 = awal adegan).** Adegan boleh terus dirender sedikit melewati `duration` (dipakai transisi keluar) — rancang gerakan agar tetap wajar sampai `duration + 0.5`.

## Objek konteks `S`

| Nama | Keterangan |
|---|---|
| `S.duration`, `S.width`, `S.height`, `S.aspect`, `S.fps` | info adegan/render |
| `S.continuity` / `S.styleGuide` | blok continuity & style dari `storyboard.json` (nama, warna subtitle, palette, framing) |
| `S.words` | kata dalam adegan `[{text,start,end}]` (waktu lokal) |
| `S.at('kata', n=1, 'start'\|'end')` | waktu lokal kemunculan ke-n kata itu (sinkron aksi ↔ narasi) |
| `S.span('frasa beberapa kata')` | `[mulai, selesai]` lokal frasa |
| `S.tween(t,t0,t1,a,b,ease)` | nilai a→b (angka/array/objek) |
| `S.prog(t,t0,t1,ease)` | progres 0..1 |
| `S.pop(t,t0,dur)` | 0→1 dengan overshoot (kemunculan) |
| `S.envelope(t,t0,t1,in,out)` | naik-tahan-turun 0..1 |
| `S.shake(t,t0,dur,amp,freq)` | getaran teredam |
| `S.track(keys)` | track keyframe `[{t, v, ease, hold}]` → fungsi `f(t)` |
| `S.follow(source, {delay, damp})` | overlapping action: salinan track yang tertinggal & teredam (rambut, properti, kepala) |
| `S.Ease` / `S.getEase` | easing: linear, in/out/inOut Quad/Cubic/Quart/Quint/Expo/Sine/Back, outElastic, outBounce, camera, whip |
| `S.M` | math: clamp, lerp, v3, deg, noise1, fbm1, shade, mixColor, rng |
| `S.rand()` | acak deterministik per adegan (`S.rand.range(a,b)`, `.int`, `.pick`) — **jangan pakai Math.random** |
| `S.props` (3D) / `S.props2d` (2D) | prefab |
| `S.drawStickman(ctx,x,y,size,state)` | gambar stickman manual di Canvas |

---

## Mode 3D

`S.W` = world, `S.cam` = kamera. Satuan meter; X kanan, Y atas, Z ke arah kamera default; rotasi derajat `[rx, ry, rz]`.

### `meta.world`
```js
{ sky: {top:'#e8a25c', bottom:'#f6d7a0'} | (ctx,W,H,t)=>{},  ambient: 0.55, sunDir: [-0.45,0.8,0.4],
  lightColor: '#ffffff', fog: {color, near, far, max}, outline: '#2a1c12', outlineW: 2.2, shadow: 0.22, toon: true }
```

### Primitif (semua menerima `id, pos, rot, scale, color, parent, layer, outline, castShadow, doubleSided, emissive, opacity, update(t,o,W), texture, depthBias, decal`)
| Fungsi | Parameter khusus |
|---|---|
| `W.box({size:[w,h,d], anchor:'bottom'\|'center', colors:{top,sides,front,back,left,right,bottom}})` | pos = titik tengah **dasar** |
| `W.plane({size:[w,d], seg, checker:[c1,c2], checkerN})` | bidang horizontal (lantai), layer 0 |
| `W.wall({from:[x,z], to:[x,z], h, y0, seg})` | dinding vertikal, layer 0 |
| `W.cylinder({r, rTop, h, sides})`, `W.cone({r,h})`, `W.sphere({r, wSeg, hSeg})` | |
| `W.extrude({points:[[x,z]...], h})` | prisma bebas (atap, panggung, logo) |
| `W.mesh({mesh:{verts:[[x,y,z]], faces:[{idx:[...], color}]}})` | bentuk bebas |
| `W.group({pos, rot, scale})` | wadah; anak pakai `parent: group` |
| `W.sprite({pos, size:[w,h], anchor:'bottom'\|'center', draw(ctx,t,o)})` | gambar 2D yang selalu menghadap kamera; di `draw`, 1 unit = 1 meter, y ke bawah (gambar ke atas pakai y negatif) |
| `W.sprite({mode:'fixed', rot, size, draw})` | bidang bergambar tetap di dunia (poster, papan, tiket) |
| `W.sprite({mode:'fixed', ..., bend:{radius, axis:'x'\|'y'}})` | decal yang **melengkung mengikuti silinder** (jendela/retakan/logo di badan pesawat, tiang, tong). `axis` = sumbu lokal yang sejajar sumbu silinder; `pos` = titik singgung di permukaan (+1–5 mm). **Wajib** untuk benda tempel di permukaan bulat — bidang datar akan melayang di tepinya. |
| `W.light({pos, color, radius, intensity})` | glow cahaya (lampu, senter, api) |
| `W.particles({origin, spread, count, velocity, gravity, life, size, color, kind:'dot'\|'streak', start, loop})` | debu, percikan, hujan, confetti |

`texture(ctx, t, o, Wpx, Hpx)` menggambar tekstur Canvas di permukaan `plane/wall/sprite fixed` (wallpaper, jendela, papan). `texStatic:false` bila tekstur beranimasi.

**Layer**: 0 = cangkang (lantai/dinding/langit-langit) digambar dulu → bayangan → 1 = isi (default) → 2/3 = efek. Objek yang sejajar & menempel di permukaan lain (karpet, poster, jendela) → `decal: true, parent: permukaannya`.

**Animasi objek**: `obj.update = (t, o) => { o.pos = [...]; o.rot = [...]; o.visible = t > 2; }` lalu `W.updaters.push(obj)` (bila `update` ditambahkan setelah dibuat). Atau isi `update` saat membuat objek.

`W.worldPos(objOrId, offset)` → posisi dunia.

### Penempatan & audit spasial
```js
W.supportY(x, z, { maxY });          // tinggi permukaan padat di bawah titik (lantai = 0)
W.anchor(obj, { on: meja, gap: 0.01 }); // snap alas objek ke permukaan / objek lain
W.aabb(obj);                        // { lo, hi } bounding box world-space
W.audit({ intersections: false });   // { ok, issues }: melayang, tertanam, tumpang tindih
W.auditStyle(lock);                 // { ok, issues }: vocabulary karakter vs art-direction/visual-lock.json
```
- Semua objek/karakter punya pijakan fisik. Jangan menaruh benda "dekat" permukaan - pakai `W.anchor`.
- `W.audit()` mengabaikan objek ber-parent, decal, layer 0/2, sprite efek, dan objek `float:true`.
- Intersection check opsional (default mati) karena kristal/rock memang saling menembus.

### Prefab `S.props` (semua mengembalikan group; opsi umum `pos, rotY, scale, parent, id`)
`room(W,{w,d,h,wall,floor,floorStyle:'wood',checker,rug,stripes,ceiling})` → `{group, floor, back, left, right}` ·
`windowOn(W, wall, {x,y,size,sky,curtain,moon,scene})` · `doorOn(W, wall, {x,color})` · `frameOn(W, wall, {x,y,size,bg,accent,art})` · `wallDecal(W, wall, {x,y,size,draw})` ·
`couch` · `table` · `chair` · `lamp({on})` · `fridge` · `bed` · `crate` · `tree` · `bush` · `house` → `{group, body, roof}` · `ground({color,hills})` · `cloud` · `sign({text})` ·
`car({color, lights})` → `{group, body}` (sedan, depan = +X; cat mobil, krom, kaca, karet) · `lampPost({h, on})` ·
`stringLights({from, to, n, sag, colors})` (lampu hias tali) · `tube(W, a, b, {r, color, mat})` (pipa/rel/kabel dari titik a ke b) · `crystalCluster({h, n, colors, seed, lightIntensity})` (kristal berfaset: prisma hex, core menyala, rim, contact shadow) · `satchel({w, h, color, trim})` (tas dengan flap, tali bahu, gesper; kembalikan `{group, body, straps, buckle}` untuk di-attach ke tangan).
Ini titik awal — **buat objek baru sendiri** bila cerita butuh (kapal, benteng, gerobak, guci perunggu, dll.) dari primitif/extrude/mesh/sprite.

### Karakter
```js
const hero = W.character({ id:'hero', pos:[0,0,0], yaw:0, height:1.7, style:{...}, expr:{eyes,mouth}, shadow:true });
hero.act([{ t:0, pose:'walk' }, { t:1.5, pose:'point', blend:0.25 }]);   // pose dengan blending
// walk/run = gait FISIKA: telapak menapak & tidak meluncur, irama langkah dihitung OTOMATIS dari jarak tempuh move()
// (speed diabaikan saat karakter berpindah; dipakai hanya untuk jalan di tempat). Jalan ≈ 0.6×tinggi per siklus,
// lari ≈ 1.2×tinggi. Ganti pose (idle/point/…) saat karakter berhenti.
hero.move([{ t:0, v:[-2,0,0] }, { t:1.5, v:[0,0,0], ease:'inOutSine' }]);           // posisi
hero.turn([{ t:1.6, v:-30 }]);                 // arah hadap (derajat). 0 = menghadap +Z, 90 = ke +X
hero.face([{ t:1.5, eyes:'wide', mouth:'o', brows:'raised', look:[1,0] }]);
hero.talk([[2.0, 3.4]]);                        // mulut bergerak otomatis (pakai S.span('frasa dialog'))
hero.show([{ t:0, v:false }, { t:2, v:true }]); hero.scaleKeys([{t:0,v:1},{t:1,v:1.2}]);
// BENDA YANG DIPEGANG — wajib lewat salah satu cara ini (jangan menaruh benda di koordinat tetap "dekat tangan"):
// (a) benda kecil 2D digambar DI tangan (satuan: tinggi karakter = 1, titik (0,0) = telapak tangan):
hero.hold = [
  { hand:'R', draw:(ctx)=>{ /* pensil, cangkir, tiket */ } },
  // 'both' = IK OTOMATIS: kedua tangan diarahkan ke tepi kiri-kanan benda di depan perut (grip = setengah lebar,
  // satuan tinggi karakter; at:[x,y] titik pegang opsional). Benda digambar di titik pegang.
  { hand:'both', grip: 0.12, from: 2.0, to: 4.5, draw:(ctx)=>{ /* bungkus dipegang dua tangan */ } },
];
// (b) benda 3D / sprite yang menempel ke tangan — posisinya dihitung ulang tiap frame dari pose & kamera:
const box = W.sprite({ size:[0.5,0.4], anchor:'center', draw:(ctx)=>{ /* kardus, bungkus, buku */ } }); // TANPA parent
W.attach(box, hero, { hand:'both', from: 1.0, to: 3.0 });   // 'R' | 'L' | 'both'
// 'both': benda di depan perut, kedua tangan di-IK ke TEPI benda (grip default = 42% lebar sprite, atau grip:meter)
// lengan BAWAH + tangan digambar di depan benda, lengan ATAS di belakang benda (ikut papan badan) → selalu terlihat
// memegang dari samping, di sudut kamera mana pun, tanpa lengan atas menembus benda.
// (c) MERAIH/MENYENTUH titik di dunia (IK): pena di kertas, tombol, gagang pintu, benda di meja.
hero.reach([{ hand:'R', target:[0.1, 0.8, -0.95], from: 0, to: 3 }]);                 // titik tetap
hero.reach([{ hand:'R', target:(t)=>[0.1 + 0.06*Math.sin(t*5), 0.81, -0.95] }]);       // menggores (menggambar)
hero.reach([{ hand:'both', target:{ obj:'peti', offset:[0,0.3,0] }, grip:0.2 }]);      // dua tangan ke benda
// Lengan yang meraih digambar di papan terpisah pada kedalaman target → tangan tampil DI ATAS kertas/meja,
// sementara badan tetap tertutup meja dengan benar. blend (default 0.2 dtk) = transisi masuk/keluar IK.
// Jangan andalkan pose 'carry'/'work'/'reach' untuk menyentuh benda: pose itu dirancang untuk tampak SAMPING;
// saat karakter menghadap kamera, "ke depan" menjadi "ke samping". Pakai reach/attach/hold 'both'.
hero.extra = (ctx, joints, t, sizePx) => { /* gambar tambahan (keringat, tanda tanya) */ };
```
Karakter digambar sebagai billboard 2D yang otomatis menghadap kiri/kanan/depan/belakang relatif kamera (gaya "2D di ruang 3D").

**Identitas karakter:** setiap karakter wajib punya `name` unik dan `captionColor` unik di `storyboard.continuity.characters` (bukan sekadar disebut "stickman"). Warna subtitle dipakai otomatis bila chunk caption punya `speaker` (id karakter) dan `captionStyle.colors` diisi. Referensi desain: `art-direction/style.md` § *Hardcoded Art Style* + `art-direction/visual-lock.json` (bukan folder gambar).

**Posisi karakter & layer** (agar tidak tertutup objek secara salah):
- Karakter = papan TEGAK tipis tepat di `pos` (kaki). Objek padat di antara kamera dan `pos` akan menutupinya, seperti di dunia nyata.
- Jangan menaruh `pos` di DALAM objek padat (kursi, meja, sofa): papan akan terpotong oleh setengah objek di depannya.
  Untuk duduk, taruh `pos` di tepi depan dudukan (sisi yang menghadap kamera) dan kosongkan kursi di antara kamera & karakter.
- Papan karakter (Babylon.js/Blender) otomatis **ditarik ke arah kamera** sejauh `boardPull` (default 0.16 × tinggi) dengan
  ukuran layar identik → papan tidak menembus sandaran kursi/meja/dinding di dekatnya (wajah tidak "muncul-hilang").
  Bayangan tetap dari posisi asli. Atur per karakter: `W.character({ boardPull: 0.4 })` bila karakter sangat dekat benda.
  Tarikan **otomatis dibatasi** oleh benda padat tepat di depan karakter (meja, konter, kursi): papan berhenti 4 cm sebelum
  benda itu, jadi badan tetap tertutup meja dengan benar (tidak tampak menembus meja).
- Target kamera `{ obj: 'id_karakter', offset }` dihitung dari KAKI; pakai `target: karakter` (otomatis setinggi dada) atau tambahkan tinggi dada ke offset (`0.72 × height`).
- Periksa dengan `sa.ts stills <project> t --overview` bila ragu karakter berada di dalam objek lain.
- Jangan membuat dua benda padat saling menembus (kotak menembus silinder, dsb.). Babylon.js tetap benar, tetapi Lite3D
  (painter) tidak bisa menjamin urutan gambarnya. Karakter di kursi/meja aman (papan karakter memotong benda yang ditembusnya).
- Benda tempel di permukaan lengkung (jendela pesawat, retakan, logo di tong) → `mode:'fixed'` + `bend` (lihat tabel primitif).

**Pose**: `idle stand point pointUp wave cheer shrug think handsHips scared surprised laugh sad carry push reach sit crouch sneak facepalm angry holdUp lieDown` + prosedural `walk run talk panic laughHard drill/work` (pakai `speed`). Pose kustom: objek `{armR:[bahu,siku], armL, legR:[pinggul,lutut], legL, lean, headTilt, bodyY, squash}` (derajat).

**Arah wajah** (`W.character({ facing })`, dihitung `charView()` di stickman.ts):
- `'front'` (DEFAULT, gaya referensi): wajah & badan SELALU menghadap depan walau kamera pindah angle — mata tidak
  pernah setengah hilang, rambut diam. Bila karakter benar-benar MEMBELAKANGI kamera (> ±125°) gambar langsung
  berganti (cut) ke tampak belakang tanpa mata & mulut — pakai untuk momen "menengok ke belakang" (`hero.turn` ke
  arah menjauhi kamera). `yaw` tetap menentukan arah pose (menunjuk, melangkah ke kiri/kanan layar).
- `'free'`: menoleh bertahap mengikuti sudut kamera (profil setengah wajah, 3/4 belakang). Jarang dipakai di gaya ini;
  hanya bila adegan memang butuh tampak samping.
Arah pandang tanpa menoleh: `hero.face([{ t, look:[x,y] }])`.

**Ekspresi**: `eyes`: normal, closed, happy, wide, half, dead, star, angry · `mouth`: flat, smile, grin, open, o, frown, smirk, wavy, scream, none · `brows`: angry, sad, worried, raised, flat · `look:[x,y]`.

**Style**: `skin, shirt, pants, body:'shirt'|'stick', belt, buckle, badge, hat:'cap'|'beanie'|'helmet'|'tophat'|'headband'|'bandana', hatColor, hatAccent, hair, hairColor, headShape:'bean'|'round', glasses, beard:'full'|'stubble'|'mustache', beardColor, cheeks, line, lineW, headR, rim (warna rim light, mis. '#9fc4ff'), scale`.

**Kepala & rambut** (gaya referensi): kepala default `headShape:'bean'` — sedikit kotak membulat, pipi lebih lebar
dari ubun-ubun (bukan bulat sempurna). Rambut = **massa padat** menempel di kepala dengan poni & cambang, default
`hair:'short'`, `hairColor:'#3b2a1e'`. Pilihan: `short` · `side` (belah samping) · `pompadour` (jambul ke atas — tokoh
licik/bos) · `curly` · `spiky` · `messy` · `bob` · `long` (jatuh ke bahu) · `bun` · `buzz` (cepak) · `bald` ·
`strands` (gaya lama 3 helai, hindari). `tuft` lama otomatis menjadi `short`. Topi menutup rambut, cambang tetap tampak;
saat menoleh, rambut menutupi belakang kepala (mata tidak pernah tertutup). Bedakan tokoh lewat gaya & warna rambut.

### Kamera 3D
```js
cam.shot(t, { target, yaw, pitch, dist, fov, roll, ease, cut }); // orbit di sekitar target (gerak melengkung otomatis)
cam.at(t,   { pos:[x,y,z], target, fov, ease, cut });           // posisi eksplisit
cam.fit(t,  { target, yaw, pitch, fov, cut });                  // jarak DIHITUNG dari tinggi subjek + safe margin
cam.hold(t, 0.3);                                              // tahan sebentar (handheld tetap hidup)
cam.shake(t, 0.4, 0.05);                                       // guncangan
cam.audit({ duration });                                       // {ok, issues}: pacing + zoom + framing semua karakter
meta.camera = { handheld: { amp:0.025, rot:0.35, freq:0.32 }, defaults:{ fov:45 }, aspect: 9/16 }
```
`target` bisa: `[x,y,z]`, karakter (otomatis setinggi dada), id/objek, atau `{obj, offset:[x,y,z]}`.
`yaw` 0 = kamera di depan (+Z) target, 90 = di kanan (+X). `pitch` + = dari atas. `ease` = easing segmen yang **berakhir** di key itu (default `'camera'`; pakai `cameraSmooth` untuk zoom/push-in).

`cut: true` = potongan keras: frame menahan pose key sebelumnya sampai waktu key ini, lalu langsung pindah. Wajib saat target berganti (mis. dari karakter A ke B) agar kamera tidak menyapu melewati mereka.

`cam.fit` memusatkan karakter target di tengah frame secara default; `center:false` mempertahankan aim dada. Jarak selalu memenuhi margin aman (atas 7%, bawah 10%, samping 6%) untuk FOV dan aspect yang dipakai.

Aturan gerak: segmen ≥ 0.24 s, rasio jarak ≤ 2.2×, ΔFOV ≤ 14°, Δyaw ≤ 150°, Δpitch ≤ 45° per segmen. `whip` hanya untuk transisi, bukan `ease` shot. `cam.audit()` memeriksa semua karakter yang terlihat pada setiap key dan midpoint - lihat juga `pipeline/sceneaudit.ts`.

Pola referensi: `A (shot) -> B (shot, arc) -> hold 0.3 -> zoom-in (dist kecil, fov sempit, ease inOutCubic) -> C`.

---

## Mode 2D

`meta = { mode:'2d', stage:{ bg:['#top','#bottom'] | (ctx,W,H,t)=>{}, shadow:0.18, handheld:{amp:6} } }`. Satuan px pada lebar referensi 1080 (otomatis diskalakan).
```js
const far = S.layer({ parallax: 0.35 });   // 0 = menempel layar, 1 = dunia, >1 = foreground
far.draw((ctx, t) => { S.props2d.hills2d(ctx, 120); });
const mid = S.layer({ parallax: 1 });
const guy = mid.character({ pos:[x, yKaki], height:430, yaw:0, style:{...} });  // controller sama dengan 3D
S.cam.shot(t, { x, y, zoom, rot, ease }); S.cam.hold(t, d); S.cam.shake(t, d, amp);
```
`yaw` karakter 2D: 0 depan, 90 menghadap kanan, -90 kiri, 180 belakang.
Prefab 2D (`S.props2d`): `roomBackdrop, window2d, door2d, couch2d, table2d, tree2d, house2d, ground2d, hills2d, cloud2d, sun2d, sign2d`.

---

## storyboard.json
```json
{ "title":"judul", "fps":30, "aspect":"9:16", "resolution":"1080p", "audio":"audio/narration.mp3",
  "backend3d":"babylon", "mode":"3d",
  "defaultTransition": { "type":"whip", "dur":0.35, "dir":"left" },
  "captionStyle": { "y":0.70, "sizeRel":0.062, "uppercase":false, "highlight":"#ffd23f",
                    "colors": { "anak":"#ffb347", "teman":"#6bd0ff" } },
  "grade": { "vignette":0.22 },
  "scenes": [
    { "id":"s01", "startWord":0, "notes":"HOOK" },
    { "id":"s02", "startAt":"every night", "transition":{"type":"zoom","dur":0.4} },
    { "id":"s03", "start":12.4, "mode":"2d", "backend":"lite" }
  ] }
```
Transisi: `cut, crossfade, whip (dir: left|right|up|down), zoom, slide, flash, iris, dip`. `lead` (default 0.12 dtk) memajukan potongan sedikit sebelum kata diucapkan. Opsional: `ease` (default halus per tipe), `blur` (khusus whip, default 0.18).
`backend3d`: `blender` (Blender Eevee semi-realistis; Claude Code + komputer mumpuni, lihat bagian *Blender*) · `babylon` (gagal bila Babylon.js tidak ada) · `lite` (rekomendasi Claude.ai chat / bila Babylon.js tidak bisa diinstal) · `auto` (Babylon.js bila ada, jika tidak Lite3D). Urutan pemilihan: SKILL.md bagian 2.

Blok kualitas opsional (divalidasi `sa.ts storyqc`): `continuity` (palette karakter terkunci; wardrobe wajib `trigger`/`prop`; props wajib `silhouette`+`anchor`+`detail`), `styleGuide` (`palette`, `saturationCap`, `valueHierarchy`, `rimLight`, `contactShadow`, `texture`, `characterLanguage`, `framing`), `scenes[].beats` (aksi/reaksi spesifik), `scenes[].camera.shots`, `scenes[].location`. Contoh lengkap: `templates/project/storyboard.example.json`; aturan: `manual/quality-gates.md`.

---

## Blender (backend3d `"blender"`) — semi-realistis

Adegan TIDAK perlu ditulis ulang: semua API di atas berlaku. Engine mengekspor dunia adegan ke Blender (Python bpy) lalu
merender lapisan 3D dengan **Eevee**; caption, overlay, transisi & grading tetap dari runtime.
Otomatis: tepi benda dibulatkan (bevel), ambient occlusion, bayangan lembut matahari, GI cepat, bloom, depth of field
(fokus ke `target` kamera), kabut (`world.fog` → mist), relief dari tekstur kanvas (serat kayu, nat ubin tampil timbul),
lantai hijau datar (`layer:0`) → **rumput 3D** (otomatis tidak tumbuh di bawah jalan/dek/rumah/benda yang menapak tanah),
bola hijau → dedaunan, lantai cokelat → papan kayu bernat, benda cokelat → kayu, lantai abu gelap → aspal, abu terang → beton.
Logam, cat mobil, kaca & air memantulkan lingkungan (langit–horizon–tanah + arah matahari) dengan raytracing Eevee.

Hint per objek (diabaikan Babylon.js/Lite3D, aman dipakai di semua backend):
```js
W.box({ size:[2,0.1,1], color:'#8a5a2b', mat:'wood' });
// mat: carpaint chrome metal(brushed) steel rust glass tinted water rubber plastic paint wood planks asphalt concrete
//      stone brick dirt grass foliage fabric emissive
W.sphere({ r:0.05, color:'#ffd27a', glow: 4 });                 // memancarkan cahaya (bola lampu, lampu hias) → bloom
W.box({ ..., roughness: 0.2, metalness: 0.8 });                 // override PBR
```
Opsi adegan (`meta.blender`) atau seluruh video (`storyboard.json` → `"blender": {...}`); adegan menimpa storyboard:
| Opsi | Default | Arti |
|---|---|---|
| `quality` (storyboard saja) | `normal` | `draft` (12 sampel, tanpa raytracing) · `normal` (32) · `high` (64) |
| `dof` | `{fstop:4}` | `false` mematikan; fstop kecil = latar lebih blur |
| `bloom` | `{strength:0.35, threshold:0.85}` | `false` mematikan |
| `grass` | `{radius:12, density:260, height:0.22}` | `false` mematikan rumput 3D |
| `sun`, `sunSoft`, `ambient`, `lights` | `5.0`, `1.2`°, `1.6`, `1.0` | kekuatan matahari, kelembutan bayangan (kecil = tegas seperti siang cerah), pengali ambient & `W.light` |
| `charEmission` | `0.75` | seberapa "menyala" karakter/sprite (tetap terbaca di adegan gelap) |
| `saturation`, `contrast` | `1.18`, `8` | grading compositor: warna jenuh & kontras lembut seperti referensi (1 / 0 = mati) |
| `clouds3d`, `cloudGlow`, `cloudShadow` | `true`, `0.35`, `false` | `props.cloud` → awan kumulus 3D bervolume; pendar bawah awan; awan melempar bayangan |
| `ao`, `aoDistance`, `detail`, `bevel` | `0.75`, `0.5`, `1.0`, `true` | kekuatan AO, jarak AO, kekuatan relief prosedural, bevel (angka = pengali lebar) |
| `autoMaterial` | `true` | tebak material dari warna/bentuk |
| `view`, `look`, `exposure` | `Khronos PBR Neutral`, –, `0` | color management Blender |

Tips gaya referensi (semi-realistis): siang cerah = `sky:{top:'#1f5fd6', bottom:'#9cc8f5'}` (biru pekat), tanah
`#58a83a`, `props.cloud` (awan 3D), `props.tree` (tajuk bergumpal), `props.ground({hills:true})` + `fog` tipis untuk bukit
berlapis; hindari warna pucat/abu. Pakai tekstur kanvas untuk lantai/dinding (papan kayu, ubin, bata) — Blender
menambahkan relief otomatis; malam = `sky` gelap + `W.light` hangat + `glow` pada bohlam; tambahkan `fog` tipis untuk
kedalaman lanskap; biarkan `dof` aktif untuk close-up.
