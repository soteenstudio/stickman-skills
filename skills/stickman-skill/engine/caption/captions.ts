// Caption per 1–2 kata (waktu global), digambar di atas semua adegan.
// Default mengikuti pola referensi: teks putih tebal + outline hitam, di ±70% tinggi layar, muncul dengan pop kecil.
import { clamp } from '../core/math.js';
import { getEase } from '../core/easing.js';

export const DEFAULT_CAPTION_STYLE = {
  enabled: true,
  font: 'Poppins',
  weight: 700,
  sizeRel: 0.062,      // ukuran font relatif lebar video
  y: 0.70,             // posisi vertikal (relatif tinggi) — "sekitar 3/4 area bawah"
  fill: '#ffffff',
  stroke: '#000000',
  strokeRel: 0.2,      // tebal outline relatif ukuran font
  shadow: 'rgba(0,0,0,0.35)',
  pop: 0.12,           // durasi pop-in (detik)
  popFrom: 0.82,
  maxWidthRel: 0.86,
  uppercase: false,
  highlight: null,     // warna kata kunci, mis. '#ffd23f' (dipakai bila chunk.hl = true)
};

export function drawCaptions(ctx, W, H, t, chunks, style = {}) {
  const S = { ...DEFAULT_CAPTION_STYLE, ...style };
  if (!S.enabled || !chunks) return;
  // cari chunk aktif (biner)
  let lo = 0, hi = chunks.length - 1, cur = null;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (chunks[m].end <= t) lo = m + 1; else if (chunks[m].start > t) hi = m - 1; else { cur = chunks[m]; break; }
  }
  if (!cur) return;
  let text = cur.text; if (S.uppercase) text = text.toUpperCase();
  let size = W * S.sizeRel;
  ctx.save();
  ctx.font = `${S.weight} ${size}px ${S.font}, Arial, sans-serif`;
  const w = ctx.measureText(text).width, maxW = W * S.maxWidthRel;
  if (w > maxW) { size *= maxW / w; ctx.font = `${S.weight} ${size}px ${S.font}, Arial, sans-serif`; }
  const k = getEase('outBack')(clamp((t - cur.start) / S.pop));
  const sc = S.popFrom + (1 - S.popFrom) * k;
  ctx.translate(W / 2, H * S.y);
  ctx.scale(sc, sc);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round'; ctx.miterLimit = 2;
  if (S.shadow) { ctx.shadowColor = S.shadow; ctx.shadowBlur = size * 0.25; ctx.shadowOffsetY = size * 0.06; }
  ctx.strokeStyle = S.stroke; ctx.lineWidth = size * S.strokeRel;
  ctx.strokeText(text, 0, 0);
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = cur.hl && S.highlight ? S.highlight : S.fill;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}
