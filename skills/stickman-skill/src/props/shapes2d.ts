// 2D props for Canvas layers - each function is a painter you call from
// layer.draw((ctx, t) => ...). Units are pixels at the 1080-wide reference.
// These are starting points; scenes are free to draw anything with the
// Canvas API.

import { shade } from '../lib/num.js';

const OUTLINE = '#1b1b22';

/** Rounded-rect path (falls back to a plain rect on old engines). */
function path(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

/** Fill the current path and outline it in the cartoon style. */
function paint(ctx, fill, lineWidth = 6) {
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = OUTLINE;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

/** Room backdrop: striped wall, baseboard and floor above a horizon line. */
export function roomBackdrop(ctx, p: any = {}) {
  const w = p.w ?? 4000;
  const floorY = p.floorY ?? 0;
  const top = p.top ?? -2400;
  const bottom = p.bottom ?? 1600;
  const wall = p.wall || '#f3ead6';

  ctx.fillStyle = wall;
  ctx.fillRect(-w / 2, top, w, floorY - top);

  // Vertical wallpaper stripes.
  ctx.fillStyle = shade(wall, 0.94);
  for (let x = -w / 2; x < w / 2; x += 80) ctx.fillRect(x, top, 26, floorY - top);

  // Baseboard.
  ctx.fillStyle = shade(wall, 0.8);
  ctx.fillRect(-w / 2, floorY - 40, w, 40);

  // Floor with plank seams.
  ctx.fillStyle = p.floor || '#e2cfa8';
  ctx.fillRect(-w / 2, floorY, w, bottom - floorY);
  ctx.fillStyle = 'rgba(0,0,0,0.06)';
  for (let y = floorY + 30; y < bottom; y += 70) ctx.fillRect(-w / 2, y, w, 4);
}

/** Window with sky gradient, cross bars and optional curtains. */
export function window2d(ctx, x, y, w = 420, h = 380, p: any = {}) {
  const sky = ctx.createLinearGradient(0, y, 0, y + h);
  sky.addColorStop(0, p.sky?.[0] || '#7ec4ff');
  sky.addColorStop(1, p.sky?.[1] || '#d6efff');
  path(ctx, x, y, w, h, 6);
  paint(ctx, sky);

  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 16;
  ctx.beginPath();
  ctx.moveTo(x + w / 2, y + 8); ctx.lineTo(x + w / 2, y + h - 8);
  ctx.moveTo(x + 8, y + h / 2); ctx.lineTo(x + w - 8, y + h / 2);
  ctx.stroke();

  if (p.curtain) {
    path(ctx, x - 60, y - 30, 80, h + 60, 10);
    paint(ctx, p.curtain, 5);
    path(ctx, x + w - 20, y - 30, 80, h + 60, 10);
    paint(ctx, p.curtain, 5);
  }
}

/** Simple door with two panels and a knob. */
export function door2d(ctx, x, floorY, p: any = {}) {
  const w = p.w ?? 300, h = p.h ?? 640;
  const c = p.color || '#3b6fb6';
  path(ctx, x - w / 2, floorY - h, w, h, 6);
  paint(ctx, c);

  ctx.strokeStyle = shade(c, 0.7);
  ctx.lineWidth = 6;
  ctx.strokeRect(x - w / 2 + 40, floorY - h + 50, w - 80, h * 0.36);
  ctx.strokeRect(x - w / 2 + 40, floorY - h * 0.5, w - 80, h * 0.36);

  ctx.fillStyle = '#e8c547';
  ctx.beginPath();
  ctx.arc(x + w / 2 - 40, floorY - h * 0.48, 14, 0, Math.PI * 2);
  ctx.fill();
}

/** Couch with backrest, cushions, armrests and legs. */
export function couch2d(ctx, x, floorY, p: any = {}) {
  const w = p.w ?? 700;
  const c = p.color || '#c8323a';
  path(ctx, x - w / 2, floorY - 300, w, 180, 30);
  paint(ctx, shade(c, 0.9));
  path(ctx, x - w / 2 + 40, floorY - 170, w - 80, 110, 20);
  paint(ctx, c);
  path(ctx, x - w / 2 - 20, floorY - 220, 90, 190, 30);
  paint(ctx, c);
  path(ctx, x + w / 2 - 70, floorY - 220, 90, 190, 30);
  paint(ctx, c);
  ctx.fillStyle = '#3a2a20';
  ctx.fillRect(x - w / 2 + 10, floorY - 32, 22, 32);
  ctx.fillRect(x + w / 2 - 32, floorY - 32, 22, 32);
}

/** Table: top slab and two legs. */
export function table2d(ctx, x, floorY, p: any = {}) {
  const w = p.w ?? 420, h = p.h ?? 250;
  const c = p.color || '#a8703f';
  path(ctx, x - w / 2, floorY - h, w, 24, 6);
  paint(ctx, c);
  path(ctx, x - w / 2 + 20, floorY - h + 20, 20, h - 20, 4);
  paint(ctx, shade(c, 0.8), 4);
  path(ctx, x + w / 2 - 40, floorY - h + 20, 20, h - 20, 4);
  paint(ctx, shade(c, 0.8), 4);
}

/** Tree: trunk plus three overlapping canopy blobs. */
export function tree2d(ctx, x, groundY, p: any = {}) {
  const s = p.s ?? 1;
  const c = p.color || '#4fae4a';
  path(ctx, x - 22 * s, groundY - 260 * s, 44 * s, 260 * s, 10);
  paint(ctx, '#7a4a2a', 5);
  const blobs = [[0, -360, 150], [-110, -280, 110], [110, -290, 115]];
  for (const [dx, dy, r] of blobs) {
    ctx.beginPath();
    ctx.arc(x + dx * s, groundY + dy * s, r * s, 0, Math.PI * 2);
    paint(ctx, c, 5);
  }
}

/** House with roof, door and windows. */
export function house2d(ctx, x, groundY, p: any = {}) {
  const w = p.w ?? 900, h = p.h ?? 600;
  const c = p.color || '#8ccfd0';
  path(ctx, x - w / 2, groundY - h, w, h, 4);
  paint(ctx, c);

  ctx.beginPath();
  ctx.moveTo(x - w / 2 - 50, groundY - h);
  ctx.lineTo(x, groundY - h - 320);
  ctx.lineTo(x + w / 2 + 50, groundY - h);
  ctx.closePath();
  paint(ctx, p.roof || '#c8504a');

  door2d(ctx, x, groundY, { w: 200, h: 380, color: p.door || '#d8433b' });
  window2d(ctx, x - w * 0.38, groundY - h * 0.75, 200, 180);
  window2d(ctx, x + w * 0.38 - 200, groundY - h * 0.75, 200, 180);
}

/** Flat ground band with grass tufts. */
export function ground2d(ctx, y, p: any = {}) {
  const c = p.color || '#7cc45a';
  ctx.fillStyle = c;
  ctx.fillRect(-6000, y, 12000, 4000);
  ctx.fillStyle = shade(c, 0.9);
  for (let i = -60; i < 60; i++) {
    ctx.fillRect(i * 100 + (i % 3) * 20, y + 20 + (i % 4) * 30, 40, 8);
  }
}

/** Row of rounded hills. */
export function hills2d(ctx, y, p: any = {}) {
  const c = p.color || '#5fae55';
  for (let i = -6; i < 6; i++) {
    ctx.beginPath();
    ctx.ellipse(i * 700 + (i % 2) * 200, y, 600, 300 + (i % 3) * 60, 0, Math.PI, 0);
    ctx.fillStyle = i % 2 ? c : shade(c, 1.1);
    ctx.fill();
  }
}

/** Puffy cartoon cloud. */
export function cloud2d(ctx, x, y, s = 1, color = '#fff') {
  ctx.fillStyle = color;
  for (const [dx, dy, r] of [[-60, 0, 50], [0, -25, 70], [65, 0, 48], [20, 15, 45]]) {
    ctx.beginPath();
    ctx.arc(x + dx * s, y + dy * s, r * s, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Sun disc with rotating rays. */
export function sun2d(ctx, x, y, r = 120, t = 0, color = '#ffd23f') {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(t * 0.2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 14;
  ctx.lineCap = 'round';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r * 1.25, Math.sin(a) * r * 1.25);
    ctx.lineTo(Math.cos(a) * r * 1.55, Math.sin(a) * r * 1.55);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  paint(ctx, color, 6);
  ctx.restore();
}

/** Cartoon sign / label. */
export function sign2d(ctx, x, y, text, p: any = {}) {
  const size = p.size || 60;
  ctx.font = `700 ${size}px Poppins, Arial`;
  const w = ctx.measureText(text).width + 60;
  const h = size * 1.6;
  path(ctx, x - w / 2, y - h / 2, w, h, 14);
  paint(ctx, p.bg || '#fff');
  ctx.fillStyle = p.color || '#d22';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y + 2);
}
