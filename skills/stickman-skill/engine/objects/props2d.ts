// Prop 2D (Canvas) — fungsi gambar yang dipanggil dari layer.draw((ctx,t)=>...). Satuan = px referensi 1080.
// Contoh/titik awal; AI bebas menggambar objek baru dengan Canvas API.
import { shade } from '../core/math.js';

const OL = '#1b1b22';
function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }
function fillStroke(ctx, fill, lw = 6) { ctx.fillStyle = fill; ctx.fill(); ctx.lineWidth = lw; ctx.strokeStyle = OL; ctx.lineJoin = 'round'; ctx.stroke(); }

/** Latar ruangan: dinding + lantai dengan garis horizon. */
export function roomBackdrop(ctx, p = {}) {
  const w = p.w ?? 4000, floorY = p.floorY ?? 0, top = p.top ?? -2400, bottom = p.bottom ?? 1600;
  ctx.fillStyle = p.wall || '#f3ead6'; ctx.fillRect(-w / 2, top, w, floorY - top);
  ctx.fillStyle = shade(p.wall || '#f3ead6', 0.94);
  for (let x = -w / 2; x < w / 2; x += 80) ctx.fillRect(x, top, 26, floorY - top);
  ctx.fillStyle = shade(p.wall || '#f3ead6', 0.8); ctx.fillRect(-w / 2, floorY - 40, w, 40);
  ctx.fillStyle = p.floor || '#e2cfa8'; ctx.fillRect(-w / 2, floorY, w, bottom - floorY);
  ctx.fillStyle = 'rgba(0,0,0,0.06)'; for (let y = floorY + 30; y < bottom; y += 70) ctx.fillRect(-w / 2, y, w, 4);
}

export function window2d(ctx, x, y, w = 420, h = 380, p = {}) {
  const g = ctx.createLinearGradient(0, y, 0, y + h); g.addColorStop(0, p.sky?.[0] || '#7ec4ff'); g.addColorStop(1, p.sky?.[1] || '#d6efff');
  rr(ctx, x, y, w, h, 6); fillStroke(ctx, g);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 16; ctx.beginPath(); ctx.moveTo(x + w / 2, y + 8); ctx.lineTo(x + w / 2, y + h - 8); ctx.moveTo(x + 8, y + h / 2); ctx.lineTo(x + w - 8, y + h / 2); ctx.stroke();
  if (p.curtain) { ctx.fillStyle = p.curtain; rr(ctx, x - 60, y - 30, 80, h + 60, 10); fillStroke(ctx, p.curtain, 5); rr(ctx, x + w - 20, y - 30, 80, h + 60, 10); fillStroke(ctx, p.curtain, 5); }
}

export function door2d(ctx, x, floorY, p = {}) {
  const w = p.w ?? 300, h = p.h ?? 640, c = p.color || '#3b6fb6';
  rr(ctx, x - w / 2, floorY - h, w, h, 6); fillStroke(ctx, c);
  ctx.strokeStyle = shade(c, 0.7); ctx.lineWidth = 6; ctx.strokeRect(x - w / 2 + 40, floorY - h + 50, w - 80, h * 0.36); ctx.strokeRect(x - w / 2 + 40, floorY - h * 0.5, w - 80, h * 0.36);
  ctx.fillStyle = '#e8c547'; ctx.beginPath(); ctx.arc(x + w / 2 - 40, floorY - h * 0.48, 14, 0, 7); ctx.fill();
}

export function couch2d(ctx, x, floorY, p = {}) {
  const w = p.w ?? 700, c = p.color || '#c8323a';
  rr(ctx, x - w / 2, floorY - 300, w, 180, 30); fillStroke(ctx, shade(c, 0.9));
  rr(ctx, x - w / 2 + 40, floorY - 170, w - 80, 110, 20); fillStroke(ctx, c);
  rr(ctx, x - w / 2 - 20, floorY - 220, 90, 190, 30); fillStroke(ctx, c);
  rr(ctx, x + w / 2 - 70, floorY - 220, 90, 190, 30); fillStroke(ctx, c);
  ctx.fillStyle = '#3a2a20'; ctx.fillRect(x - w / 2 + 10, floorY - 32, 22, 32); ctx.fillRect(x + w / 2 - 32, floorY - 32, 22, 32);
}

export function table2d(ctx, x, floorY, p = {}) {
  const w = p.w ?? 420, h = p.h ?? 250, c = p.color || '#a8703f';
  rr(ctx, x - w / 2, floorY - h, w, 24, 6); fillStroke(ctx, c);
  rr(ctx, x - w / 2 + 20, floorY - h + 20, 20, h - 20, 4); fillStroke(ctx, shade(c, 0.8), 4);
  rr(ctx, x + w / 2 - 40, floorY - h + 20, 20, h - 20, 4); fillStroke(ctx, shade(c, 0.8), 4);
}

export function tree2d(ctx, x, groundY, p = {}) {
  const s = p.s ?? 1, c = p.color || '#4fae4a';
  rr(ctx, x - 22 * s, groundY - 260 * s, 44 * s, 260 * s, 10); fillStroke(ctx, '#7a4a2a', 5);
  for (const [dx, dy, r] of [[0, -360, 150], [-110, -280, 110], [110, -290, 115]]) { ctx.beginPath(); ctx.arc(x + dx * s, groundY + dy * s, r * s, 0, 7); fillStroke(ctx, c, 5); }
}

export function house2d(ctx, x, groundY, p = {}) {
  const w = p.w ?? 900, h = p.h ?? 600, c = p.color || '#8ccfd0';
  rr(ctx, x - w / 2, groundY - h, w, h, 4); fillStroke(ctx, c);
  ctx.beginPath(); ctx.moveTo(x - w / 2 - 50, groundY - h); ctx.lineTo(x, groundY - h - 320); ctx.lineTo(x + w / 2 + 50, groundY - h); ctx.closePath(); fillStroke(ctx, p.roof || '#c8504a');
  door2d(ctx, x, groundY, { w: 200, h: 380, color: p.door || '#d8433b' });
  window2d(ctx, x - w * 0.38, groundY - h * 0.75, 200, 180); window2d(ctx, x + w * 0.38 - 200, groundY - h * 0.75, 200, 180);
}

export function ground2d(ctx, y, p = {}) {
  ctx.fillStyle = p.color || '#7cc45a'; ctx.fillRect(-6000, y, 12000, 4000);
  ctx.fillStyle = shade(p.color || '#7cc45a', 0.9); for (let i = -60; i < 60; i++) ctx.fillRect(i * 100 + (i % 3) * 20, y + 20 + (i % 4) * 30, 40, 8);
}

export function hills2d(ctx, y, p = {}) {
  const c = p.color || '#5fae55';
  for (let i = -6; i < 6; i++) { ctx.beginPath(); ctx.ellipse(i * 700 + (i % 2) * 200, y, 600, 300 + (i % 3) * 60, 0, Math.PI, 0); ctx.fillStyle = i % 2 ? c : shade(c, 1.1); ctx.fill(); }
}

export function cloud2d(ctx, x, y, s = 1, color = '#fff') {
  ctx.fillStyle = color;
  for (const [dx, dy, r] of [[-60, 0, 50], [0, -25, 70], [65, 0, 48], [20, 15, 45]]) { ctx.beginPath(); ctx.arc(x + dx * s, y + dy * s, r * s, 0, 7); ctx.fill(); }
}

export function sun2d(ctx, x, y, r = 120, t = 0, color = '#ffd23f') {
  ctx.save(); ctx.translate(x, y); ctx.rotate(t * 0.2);
  ctx.strokeStyle = color; ctx.lineWidth = 14; ctx.lineCap = 'round';
  for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; ctx.beginPath(); ctx.moveTo(Math.cos(a) * r * 1.25, Math.sin(a) * r * 1.25); ctx.lineTo(Math.cos(a) * r * 1.55, Math.sin(a) * r * 1.55); ctx.stroke(); }
  ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); fillStroke(ctx, color, 6); ctx.restore();
}

/** Tanda/teks bergaya kartun. */
export function sign2d(ctx, x, y, text, p = {}) {
  ctx.font = `700 ${p.size || 60}px Poppins, Arial`; const w = ctx.measureText(text).width + 60, h = (p.size || 60) * 1.6;
  rr(ctx, x - w / 2, y - h / 2, w, h, 14); fillStroke(ctx, p.bg || '#fff');
  ctx.fillStyle = p.color || '#d22'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y + 2);
}
