// Stickman renderer (Canvas 2D). Dipakai oleh engine 2D, engine 3D Lite (billboard), dan backend Three.js (CanvasTexture).
// Unit lokal: tinggi karakter ≈ 1.0, kaki di y=0, sumbu y canvas ke bawah.
// Semua sudut pose dalam DERAJAT. Sudut tungkai diukur dari arah "lurus ke bawah";
// positif = berputar ke kanan layar (untuk karakter yang menghadap kanan / depan).
import { deg, lerp, noise1, shade } from '../core/math.js';

export const DEFAULT_STYLE = {
  headR: 0.19,        // radius kepala (relatif tinggi 1)
  torsoLen: 0.29,
  torsoW: 0.2,
  upperArm: 0.15, foreArm: 0.15,
  thigh: 0.19, shin: 0.18,
  line: '#141414',    // warna garis/outline
  lineW: 0.022,       // tebal garis tungkai (relatif tinggi)
  outlineW: 0.012,    // tebal outline kepala/badan (lebih tipis dari garis tungkai agar tidak terlihat berat)
  skin: '#ffffff',    // warna kepala
  body: 'shirt',      // 'shirt' (badan berwarna) | 'stick' (garis klasik)
  shirt: '#2fa39a',
  shirtShade: true,
  belt: null,         // warna sabuk, mis. '#1a1a1a'
  buckle: null,       // warna gesper, mis. '#f2c230'
  hands: 'ball',      // 'ball' | 'none'
  handColor: '#141414',
  feet: '#141414',
  hat: null,          // null | 'cap' | 'beanie' | 'helmet' | 'tophat' | 'headband' | 'bandana'
  hatColor: '#2848a8',
  hatAccent: '#f2c230',
  // Rambut = MASSA PADAT yang menempel di kepala (bukan helai). Default 'short'. Pilihan:
  // 'short' | 'side' | 'pompadour' | 'curly' | 'spiky' | 'messy' | 'bob' | 'long' | 'bun' | 'buzz' | 'bald' | 'strands' (gaya lama 3 helai)
  hair: 'short',
  hairColor: '#3b2a1e',
  headShape: 'bean', // 'bean' (sedikit kotak, pipi lebih lebar — gaya referensi) | 'round' (bulat lama)
  glasses: false,
  beard: null,        // null | 'full' | 'stubble' | 'mustache'
  beardColor: '#3a2618',
  cheeks: false,      // pipi merona
  badge: null,        // warna lencana di dada
  backpack: null,     // warna tas punggung
  scale: 1,
};

// ---------------- Pose library ----------------
// Kunci pose: armR/armL = [bahu, siku], legR/legL = [pinggul, lutut], lean, headTilt, bodyY, squash
const P = (o) => ({ armR: [14, 8], armL: [-14, -8], legR: [5, 0], legL: [-5, 0], lean: 0, headTilt: 0, bodyY: 0, squash: 1, ...o });

export const POSES = {
  idle: P({}),
  stand: P({ armR: [6, 4], armL: [-6, -4], legR: [3, 0], legL: [-3, 0] }),
  point: P({ armR: [92, 0], armL: [-10, -6], headTilt: 4 }),
  pointUp: P({ armR: [165, 0], armL: [-12, -8] }),
  wave: P({ armR: [140, 35], armL: [-12, -8] }),
  cheer: P({ armR: [155, 15], armL: [-155, -15], legR: [12, 0], legL: [-12, 0] }),
  shrug: P({ armR: [55, -115], armL: [-55, 115], headTilt: 8 }),
  think: P({ armR: [25, 150], armL: [-35, -100], headTilt: -8 }),
  handsHips: P({ armR: [45, -95], armL: [-45, 95], legR: [10, 0], legL: [-10, 0] }),
  scared: P({ armR: [130, 70], armL: [-130, -70], legR: [16, -10], legL: [-16, 10], lean: -6, bodyY: 0.02 }),
  surprised: P({ armR: [120, 20], armL: [-120, -20], legR: [8, 0], legL: [-8, 0], bodyY: -0.01 }),
  laugh: P({ armR: [30, 80], armL: [-30, -80], lean: -10, headTilt: -12 }),
  sad: P({ armR: [6, 0], armL: [-6, 0], lean: 8, headTilt: 14, bodyY: 0.01 }),
  carry: P({ armR: [80, 20], armL: [70, 25] }),
  push: P({ armR: [85, -10], armL: [78, -5], legR: [25, 0], legL: [-30, 20], lean: 18 }),
  reach: P({ armR: [100, 0], armL: [-20, -10], lean: 10 }),
  sit: P({ armR: [25, 40], armL: [20, 45], legR: [92, -95], legL: [88, -92], bodyY: 0.17 }),
  crouch: P({ armR: [40, 50], armL: [-30, -40], legR: [70, -130], legL: [-55, 120], bodyY: 0.13 }),
  sneak: P({ armR: [60, 60], armL: [40, 70], legR: [30, -40], legL: [-25, 30], lean: 22, bodyY: 0.05 }),
  facepalm: P({ armR: [150, 150], armL: [-14, -8], headTilt: 15 }),
  angry: P({ armR: [30, 60], armL: [-30, -60], legR: [12, 0], legL: [-12, 0], lean: 6 }),
  holdUp: P({ armR: [125, 40], armL: [-14, -8] }), // mengangkat benda/tiket
  lieDown: P({ armR: [170, 0], armL: [-170, 0], legR: [2, 0], legL: [-2, 0] }),
};

// ---------------- Gait (jalan/lari) berbasis fisika ----------------
// Telapak kaki yang menapak DIAM di tanah (tidak meluncur), kaki ayun diangkat lalu diletakkan di depan, pinggul
// naik-turun seperti bandul terbalik (tertinggi saat kaki tumpu tegak), sudut lutut dihitung dengan IK 2 ruas.
// Satuan: tinggi karakter = 1. Fase langkah idealnya dihitung dari JARAK TEMPUH (controller.js) → langkah selalu
// sesuai kecepatan pindah karakter.
const LEG_T = 0.19, LEG_S = 0.18, LEG = LEG_T + LEG_S; // = DEFAULT_STYLE.thigh + shin
export const GAIT = {
  walk: { step: 0.30, stance: 0.5, lift: 0.07, reach: 0.985, arm: 22, elbow: 12, lean: 4 },
  run: { step: 0.40, stance: 0.34, lift: 0.17, reach: 0.93, arm: 52, elbow: 85, lean: 13, hop: 0.03 },
};
/** Jarak tempuh satu siklus langkah penuh (kiri+kanan) untuk tinggi karakter `height`. */
export function gaitStride(name, height = 1) {
  const g = GAIT[name]; if (!g) return 0;
  return (name === 'walk' ? 2 * g.step : g.step / g.stance) * height;
}
function legIK(fx, fy) {
  const d = Math.max(1e-4, Math.min(Math.hypot(fx, fy), LEG * 0.9995));
  const phi = Math.atan2(fx, fy);
  const al = Math.acos(Math.max(-1, Math.min(1, (LEG_T * LEG_T + d * d - LEG_S * LEG_S) / (2 * LEG_T * d))));
  const a1 = phi + al; // lutut ke depan
  const kx = Math.sin(a1) * LEG_T, ky = Math.cos(a1) * LEG_T;
  const b = Math.atan2(fx - kx, fy - ky);
  return [(a1 * 180) / Math.PI, ((b - a1) * 180) / Math.PI];
}
const smooth = (u) => u * u * (3 - 2 * u);
function footAt(g, q) { // q = fase kaki 0..1 (0 = mulai menapak)
  if (q < g.stance) return { x: g.step / 2 - g.step * (q / g.stance), lift: 0, stance: true };
  const u = (q - g.stance) / (1 - g.stance);
  return { x: -g.step / 2 + g.step * smooth(u), lift: g.lift * Math.sin(Math.PI * u), stance: false, u };
}
export function gaitPose(name, phase) {
  const g = GAIT[name];
  const p = ((phase % 1) + 1) % 1;
  const R = footAt(g, p), L = footAt(g, (p + 0.5) % 1);
  const Lr = LEG * g.reach;
  let hip;
  const st = [R, L].filter((f) => f.stance);
  if (st.length) hip = Math.min(...st.map((f) => Math.sqrt(Math.max(0, Lr * Lr - f.x * f.x))));
  else { // fase melayang (lari): lintasan parabola di atas tinggi saat lepas landas
    const h0 = Math.sqrt(Lr * Lr - (g.step / 2) ** 2);
    const fq = ((p % 0.5) - g.stance) / (0.5 - g.stance);
    hip = h0 + (g.hop || 0) * Math.sin(Math.PI * Math.max(0, Math.min(1, fq)));
  }
  const half = g.step / 2;
  return P({
    legR: legIK(R.x, hip - R.lift), legL: legIK(L.x, hip - L.lift),
    armR: [-(R.x / half) * g.arm, g.elbow], armL: [-(L.x / half) * g.arm, name === 'run' ? g.elbow : -g.elbow],
    bodyY: LEG - hip, lean: g.lean, headTilt: (hip - Lr) * 30,
  });
}

/** Koreksi kontak tanah: geser bodyY agar telapak TERENDAH tepat di tanah (dipakai saat blend dari/ke jalan/lari). */
export function groundPose(p) {
  const D = Math.PI / 180;
  const fy = (a) => Math.cos(a[0] * D) * LEG_T + Math.cos((a[0] + a[1]) * D) * LEG_S; // jarak pinggul → telapak (ke bawah)
  const low = -LEG + (p.bodyY || 0) + Math.max(fy(p.legR), fy(p.legL));
  return { ...p, bodyY: (p.bodyY || 0) - low };
}

// Pose prosedural (bergantung waktu). phase (opsional, siklus) = fase langkah dari jarak tempuh (controller).
export function proceduralPose(name, t, speed = 1, phase = null) {
  const ph = t * speed * Math.PI * 2;
  if (name === 'walk' || name === 'run') return gaitPose(name, phase ?? t * speed);
  if (name === 'talk') {
    return P({ armR: [28 + Math.sin(ph * 0.7) * 22, 40 + Math.sin(ph * 1.3) * 25], armL: [-16, -10], headTilt: Math.sin(ph * 0.5) * 4 });
  }
  if (name === 'panic') {
    return P({ armR: [140 + Math.sin(ph * 2.2) * 25, 40], armL: [-140 + Math.sin(ph * 2.2 + 1) * 25, -40], legR: [Math.sin(ph * 2) * 20, -20], legL: [-Math.sin(ph * 2) * 20, 20], bodyY: -Math.abs(Math.sin(ph * 2)) * 0.03 });
  }
  if (name === 'laughHard') {
    return P({ armR: [30, 85], armL: [-30, -85], lean: -12 + Math.sin(ph * 3) * 5, headTilt: -14 + Math.sin(ph * 3) * 6, bodyY: Math.abs(Math.sin(ph * 3)) * 0.015 });
  }
  if (name === 'drill' || name === 'work') {
    return P({ armR: [80 + Math.sin(ph * 3) * 8, 10], armL: [70 + Math.sin(ph * 3 + 1) * 8, 20], lean: 8 + Math.sin(ph * 3) * 2 });
  }
  return POSES[name] || POSES.idle;
}

export function blendPose(a, b, k) {
  const o = {};
  for (const key of Object.keys(a)) {
    const va = a[key], vb = b[key] ?? va;
    o[key] = Array.isArray(va) ? va.map((v, i) => lerp(v, vb[i], k)) : lerp(va, vb, k);
  }
  return o;
}

// ---------------- Drawing ----------------
function limb(ctx, x, y, a1, a2, l1, l2) {
  const r1 = deg(a1), r2 = deg(a1 + a2);
  const ex = x + Math.sin(r1) * l1, ey = y + Math.cos(r1) * l1;
  const hx = ex + Math.sin(r2) * l2, hy = ey + Math.cos(r2) * l2;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(ex, ey); ctx.lineTo(hx, hy); ctx.stroke();
  return { elbow: [ex, ey], end: [hx, hy] };
}

/** Seperti limb(), tetapi ruas atas & bawah digambar di konteks berbeda (papan badan vs papan lengan). */
function limbSplit(cU, cL, x, y, a1, a2, l1, l2, col, lw) {
  const r1 = deg(a1), r2 = deg(a1 + a2);
  const ex = x + Math.sin(r1) * l1, ey = y + Math.cos(r1) * l1;
  const hx = ex + Math.sin(r2) * l2, hy = ey + Math.cos(r2) * l2;
  if (cU === cL) { cU.strokeStyle = col; cU.lineWidth = lw; cU.beginPath(); cU.moveTo(x, y); cU.lineTo(ex, ey); cU.lineTo(hx, hy); cU.stroke(); }
  else {
    cU.strokeStyle = col; cU.lineWidth = lw; cU.beginPath(); cU.moveTo(x, y); cU.lineTo(ex, ey); cU.stroke();
    cL.strokeStyle = col; cL.lineWidth = lw; cL.beginPath(); cL.moveTo(ex, ey); cL.lineTo(hx, hy); cL.stroke();
  }
  return { elbow: [ex, ey], end: [hx, hy] };
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

/**
 * Gambar stickman.
 * @param ctx CanvasRenderingContext2D
 * @param x,y posisi KAKI di layar (px)
 * @param size tinggi karakter dalam px
 * @param st state: { pose, style, expr:{eyes,mouth,brows}, turn(-1..1), view:'front'|'back', flip, t, talking, blink }
 * @returns joints dalam px (head, handR, handL, chest, ...)
 */
export function drawStickman(ctx, x, y, size, st = {}) {
  const S = { ...DEFAULT_STYLE, ...(st.style || {}) };
  const pose = st.pose || POSES.idle;
  const t = st.t || 0;
  const turn = st.turn || 0;
  const back = st.view === 'back';
  const u = size * (S.scale || 1);
  // part: 'all' (default) | 'body' (tanpa lengan & benda dipegang) | 'arms' (hanya lengan & benda dipegang)
  const part = st.part || 'all';
  const realCtx = ctx;
  const mask = part === 'all' ? null : maskCtx(realCtx); // meneruskan transformasi, menelan gambar
  if (part === 'arms') ctx = mask;
  ctx.save();
  ctx.translate(x, y);
  if (st.flip) ctx.scale(-1, 1);
  if (st.rotate) ctx.rotate(st.rotate);
  ctx.scale(u, u * (pose.squash || 1));
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';

  const legLen = S.thigh + S.shin;
  const bob = (pose.bodyY || 0);
  const hipY = -legLen + bob;
  ctx.translate(0, hipY);
  // breathing idle
  const breath = Math.sin(t * 2.4) * 0.004;
  const lean = deg(pose.lean || 0);

  // --- legs (tidak ikut lean) ---
  ctx.strokeStyle = S.line; ctx.lineWidth = S.lineW;
  const legGap = 0.045;
  const lR = limb(ctx, legGap, 0, pose.legR[0], pose.legR[1], S.thigh, S.shin);
  const lL = limb(ctx, -legGap, 0, pose.legL[0], pose.legL[1], S.thigh, S.shin);
  // feet
  ctx.fillStyle = S.feet;
  for (const [L, sgn] of [[lR, 1], [lL, -1]]) {
    ctx.beginPath();
    const fx = L.end[0] + (turn !== 0 ? Math.sign(turn) * 0.02 : sgn * 0.012);
    ctx.ellipse(fx, L.end[1] - 0.005, 0.04, 0.022, 0, 0, Math.PI * 2); ctx.fill();
  }

  // --- upper body (ikut lean) ---
  ctx.save();
  ctx.rotate(lean);
  const torsoTop = -S.torsoLen + breath;
  const shoulderY = torsoTop + 0.06;
  const shoulderX = S.body === 'shirt' ? S.torsoW * 0.42 : 0.0;

  // ---- IK: tangan menuju titik target (memegang benda / meraih sesuatu) ----
  // st.ik = { R:{p:[x,y], w}, L:{p:[x,y], w} } — p dalam satuan LAYAR karakter (tinggi=1, (0,0)=kaki, y ke bawah,
  // x ke kanan layar; sama dengan sendi yang dikembalikan drawStickman(size=1)). Hold 'both' otomatis memberi IK.
  const ikIn = { ...(st.ik || {}) };
  const sc = S.scale || 1, sq = pose.squash || 1, fl = st.flip ? -1 : 1;
  for (const hd of (Array.isArray(st.hold) ? st.hold : st.hold ? [st.hold] : [])) {
    if (hd.hand !== 'both' || hd.ik === false) continue;
    if ((hd.from != null && t < hd.from) || (hd.to != null && t > hd.to)) continue;
    const a = holdAnchor(S, turn, st.flip, hd), g = (hd.grip ?? 0.1);
    if (!ikIn.R) ikIn.R = { p: [a[0] + fl * g, a[1]], w: 1 };
    if (!ikIn.L) ikIn.L = { p: [a[0] - fl * g, a[1]], w: 1 };
    hd._anchor = a;
  }
  const toLocal = (p) => { // layar → koordinat lokal badan atas (setelah lean)
    const lx = (fl * p[0]) / sc, ly = p[1] / (sc * sq) - hipY;
    return [lx * Math.cos(lean) + ly * Math.sin(lean), -lx * Math.sin(lean) + ly * Math.cos(lean)];
  };
  const drawArm = (side) => {
    let a = side > 0 ? pose.armR : pose.armL;
    let l1 = S.upperArm, l2 = S.foreArm;
    const ik = ikIn[side > 0 ? 'R' : 'L'];
    if (ik && ik.p && (ik.w ?? 1) > 0) {
      const sol = solveArm(side * shoulderX, shoulderY, toLocal(ik.p), l1, l2, side);
      const w = Math.min(1, ik.w ?? 1);
      a = [lerpAng(a[0], sol.a1, w), lerpAng(a[1], sol.a2, w)];
      l1 = lerp(l1, sol.l1, w); l2 = lerp(l2, sol.l2, w);
    }
    // Saat dipisah (part body/arms): LENGAN ATAS ikut papan badan (di belakang benda yang dipegang/disentuh),
    // hanya LENGAN BAWAH + tangan di papan lengan (di depan benda). Dulu seluruh lengan di depan → lengan atas
    // tampak menembus bungkus/kotak yang dipegang.
    const upCtx = part === 'arms' ? mask : realCtx, loCtx = part === 'body' ? mask : realCtx;
    const L = limbSplit(upCtx, loCtx, side * shoulderX, shoulderY, a[0], a[1], l1, l2, S.line, S.lineW);
    if (S.hands === 'ball') { loCtx.fillStyle = S.handColor; loCtx.beginPath(); loCtx.arc(L.end[0], L.end[1], 0.026, 0, Math.PI * 2); loCtx.fill(); }
    return L;
  };
  // back arm first when turned, else draw both after torso
  const backSide = turn >= 0 ? -1 : 1;
  let aBack = null;
  if (Math.abs(turn) > 0.3) aBack = drawArm(backSide);

  // torso
  if (S.body === 'shirt') {
    const w = S.torsoW * (1 - Math.abs(turn) * 0.25);
    roundRect(ctx, -w / 2, torsoTop, w, S.torsoLen + 0.02, w * 0.45);
    ctx.fillStyle = S.shirt; ctx.fill();
    if (S.shirtShade) { // bayangan sel sisi kanan
      ctx.save(); ctx.clip();
      ctx.fillStyle = shade(S.shirt, 0.78);
      ctx.fillRect(st.flip ? -w * 0.18 - w : w * 0.18, torsoTop - 0.05, w, S.torsoLen + 0.1); // sisi kanan LAYAR
      ctx.restore();
    }
    ctx.lineWidth = S.outlineW; ctx.strokeStyle = S.line; ctx.stroke();
    if (S.backpack && !back) { /* tali tas */ ctx.lineWidth = 0.012; ctx.beginPath(); ctx.moveTo(-w * 0.3, torsoTop + 0.02); ctx.lineTo(-w * 0.3, torsoTop + S.torsoLen * 0.7); ctx.stroke(); }
    if (S.belt) {
      ctx.fillStyle = S.belt; ctx.fillRect(-w / 2 + 0.004, -0.045, w - 0.008, 0.035);
      if (S.buckle) { ctx.fillStyle = S.buckle; ctx.fillRect(-0.018 + turn * 0.04, -0.047, 0.036, 0.039); }
    }
    if (S.badge && !back) {
      ctx.fillStyle = S.badge; ctx.beginPath();
      const bx = (st.flip ? -1 : 1) * w * 0.18 + turn * 0.03, by = torsoTop + 0.1;
      for (let i = 0; i < 10; i++) { const r = i % 2 ? 0.012 : 0.026, an = (i / 10) * Math.PI * 2 - Math.PI / 2; ctx.lineTo(bx + Math.cos(an) * r, by + Math.sin(an) * r); }
      ctx.closePath(); ctx.fill();
    }
  } else {
    ctx.strokeStyle = S.line; ctx.lineWidth = S.lineW;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, torsoTop); ctx.stroke();
  }

  let aR, aL;
  if (Math.abs(turn) > 0.3) { const front = drawArm(-backSide); if (backSide > 0) { aR = aBack; aL = front; } else { aL = aBack; aR = front; } }
  else { aR = drawArm(1); aL = drawArm(-1); }

  // benda di tangan (2D, selalu menempel ke tangan). hold = objek atau ARRAY objek:
  // { hand:'R'|'L'|'both', draw(ctx,{t,u}), from?, to? }  — 'both' = di tengah kedua tangan; from/to = detik lokal
  for (const hd of (Array.isArray(st.hold) ? st.hold : st.hold ? [st.hold] : [])) {
    if ((hd.from != null && t < hd.from) || (hd.to != null && t > hd.to)) continue;
    const at = hd.hand === 'L' ? aL.end : hd.hand === 'both' ? (hd._anchor ? toLocal(hd._anchor) : [(aR.end[0] + aL.end[0]) / 2, (aR.end[1] + aL.end[1]) / 2]) : aR.end;
    const hctx = part === 'body' ? mask : realCtx;
    hctx.save(); hctx.translate(at[0], at[1]);
    hd.draw(hctx, { t, u: 1 });
    hctx.restore();
  }

  // --- head ---
  const hr = S.headR;
  ctx.save();
  ctx.translate(0, torsoTop - hr * 0.82);
  ctx.rotate(deg(pose.headTilt || 0));
  drawHead(ctx, hr, S, { ...st, turn, back, t });
  ctx.restore();
  ctx.restore(); // lean

  ctx.restore();
  // joints (px) untuk menempelkan benda — termasuk rotasi lean badan atas (lengan & kepala ikut condong)
  const cl = Math.cos(lean), sl = Math.sin(lean);
  const toPxRaw = (p) => [x + (st.flip ? -1 : 1) * p[0] * u, y + (p[1] + hipY) * u * (pose.squash || 1)];
  const toPx = (p) => toPxRaw([p[0] * cl - p[1] * sl, p[0] * sl + p[1] * cl]);
  return {
    feet: [x, y],
    hip: toPxRaw([0, 0]),
    chest: toPx([0, -S.torsoLen * 0.6]),
    head: toPx([0, -S.torsoLen - hr * 0.82]),
    handR: aR ? toPx(aR.end) : null,
    handL: aL ? toPx(aL.end) : null,
    headR: hr * u,
  };
}

function drawHead(ctx, r, S, st) {
  const { turn, back, t } = st;
  const lw = S.outlineW * 1.1;
  // fl: kompensasi flip → detail asimetris (bayangan, belahan rambut) tetap di sisi LAYAR yang sama
  const fl = st.flip ? -1 : 1;
  // b: 0..1 seberapa jauh membelakangi kamera (lihat charView) → wajah memudar, rambut menutup bertahap
  const b = back ? 1 : Math.max(0, Math.min(1, st.backK || 0));
  // rambut belakang (bob/bun)
  ctx.strokeStyle = S.line; ctx.lineWidth = lw;
  if (S.hair === 'bun') { ctx.fillStyle = S.hairColor; ctx.beginPath(); ctx.arc(-turn * r * 0.5, -r * 1.06, r * 0.32, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
  // rambut lapis belakang (panjang/bob) — di belakang kepala
  if (!back) drawHairBack(ctx, r, S, turn);
  // kepala (bentuk 'bean': sedikit kotak, pipi/rahang lebih lebar, ubun-ubun sedikit lebih sempit)
  headPath(ctx, r, S.headShape);
  ctx.fillStyle = S.skin; ctx.fill();
  // shading sel halus
  ctx.save(); ctx.clip();
  ctx.fillStyle = 'rgba(120,130,160,0.13)';
  ctx.beginPath(); ctx.ellipse(fl * r * 0.35, r * 0.25, r * 0.9, r * 0.9, 0, 0, Math.PI * 2); ctx.ellipse(fl * r * 0.05, -r * 0.05, r * 1.0, r * 1.0, 0, 0, Math.PI * 2, true); ctx.fill('evenodd');
  ctx.restore();
  headPath(ctx, r, S.headShape); ctx.stroke();

  if (back) { drawHair(ctx, r, S, 0, true, turn, st.seed, 1, fl); drawHat(ctx, r, S, 0, true); return; }

  // pergeseran fitur wajah: saat mulai membelakangi, wajah BERGESER keluar tepi kepala (seperti menoleh) & terpotong
  const fx = turn * r * 0.42 + smoothstep(0, 0.7, b) * r * 0.95;
  drawHair(ctx, r, S, fx, false, turn, st.seed, b, fl); // rambut padat (di bawah alis, di atas dahi)
  const fa = 1 - smoothstep(0.45, 0.7, b);
  if (fa <= 0.01) { drawHat(ctx, r, S, fx, false); return; }
  ctx.save(); if (fa < 1) { const ga = typeof ctx.globalAlpha === 'number' ? ctx.globalAlpha : 1; ctx.globalAlpha = ga * fa; }
  if (b > 0) { headPath(ctx, r, S.headShape, 1.02); ctx.clip(); } // fitur yang lewat tepi kepala terpotong
  const ex = r * 0.36 * (1 - Math.abs(turn) * 0.35);
  const e = st.expr || {};
  // blink otomatis deterministik
  const blinkPhase = (t * 0.31 + (st.seed || 0) * 0.17) % 1;
  const blinking = st.blink !== false && blinkPhase > 0.965;
  const eyes = blinking ? 'closed' : e.eyes || 'normal';
  ctx.fillStyle = S.line; ctx.strokeStyle = S.line;
  const eyeY = -r * 0.05;
  // dua mata → satu mata secara BERTAHAP (dulu berganti mendadak di turn 0.85): mata jauh memudar,
  // mata dekat bergeser ke posisi profil.
  const sg = Math.sign(turn) || 1, k1 = smoothstep(0.7, 0.95, Math.abs(turn));
  const nearX = fx + sg * (ex + (r * 0.12 - ex) * k1), farX = fx - sg * ex * (1 - 0.5 * k1);
  const eyeXs = sg > 0 ? [farX, nearX] : [nearX, farX];
  const eyeA = sg > 0 ? [1 - k1, 1] : [1, 1 - k1];
  const ga0 = typeof ctx.globalAlpha === 'number' ? ctx.globalAlpha : 1;
  const withA = (a, fn) => { if (a <= 0.01) return; ctx.globalAlpha = ga0 * a; fn(); ctx.globalAlpha = ga0; };
  eyeXs.forEach((exx, i) => withA(eyeA[i], () => drawEye(ctx, exx, eyeY, r, eyes, S, e.look || [0, 0])));
  if (S.glasses) {
    ctx.lineWidth = lw * 0.75;
    eyeXs.forEach((exx, i) => withA(eyeA[i], () => { ctx.beginPath(); ctx.arc(exx, eyeY, r * 0.2, 0, Math.PI * 2); ctx.stroke(); }));
    withA(1 - k1, () => { ctx.beginPath(); ctx.moveTo(eyeXs[0] + r * 0.2, eyeY); ctx.lineTo(eyeXs[1] - r * 0.2, eyeY); ctx.stroke(); });
  }
  const bt = e.brows || (eyes === 'angry' ? 'angry' : null);
  eyeXs.forEach((exx, i) => withA(eyeA[i], () => drawBrows(ctx, [exx], eyeY, r, bt, lw, i === 0 ? -1 : 1)));
  if (S.cheeks) { ctx.fillStyle = 'rgba(255,120,130,0.35)'; eyeXs.forEach((exx, i) => withA(eyeA[i], () => { ctx.beginPath(); ctx.ellipse(exx + (i === 0 ? -r * 0.08 : r * 0.08), eyeY + r * 0.3, r * 0.12, r * 0.07, 0, 0, Math.PI * 2); ctx.fill(); })); }
  if (S.beard) drawBeard(ctx, r, S, fx);
  // mulut (bicara = buka/tutup deterministik)
  let mouth = e.mouth || 'flat';
  if (st.talking) { const n = noise1(t * 11, (st.seed || 1) * 3.1); mouth = n > 0.15 ? 'open' : n > -0.35 ? 'talkMid' : 'flat'; }
  drawMouth(ctx, fx, r * 0.42, r, mouth, lw, S);
  ctx.restore();
  drawHat(ctx, r, S, fx, false);
}

function drawEye(ctx, x, y, r, type, S, look) {
  const lx = (look[0] || 0) * r * 0.06, ly = (look[1] || 0) * r * 0.06;
  ctx.lineWidth = S.outlineW;
  switch (type) {
    case 'closed': ctx.beginPath(); ctx.moveTo(x - r * 0.11, y); ctx.lineTo(x + r * 0.11, y); ctx.stroke(); break;
    case 'happy': ctx.beginPath(); ctx.arc(x, y + r * 0.04, r * 0.11, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke(); break;
    case 'wide':
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, r * 0.14, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = S.line; ctx.beginPath(); ctx.arc(x + lx, y + ly, r * 0.05, 0, Math.PI * 2); ctx.fill(); break;
    case 'half': // curiga / sinis
      ctx.beginPath(); ctx.ellipse(x + lx, y + ly + r * 0.02, r * 0.06, r * 0.05, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.moveTo(x - r * 0.12, y - r * 0.02); ctx.lineTo(x + r * 0.12, y - r * 0.02); ctx.stroke(); break;
    case 'dead': ctx.beginPath(); ctx.moveTo(x - r * 0.08, y - r * 0.08); ctx.lineTo(x + r * 0.08, y + r * 0.08); ctx.moveTo(x + r * 0.08, y - r * 0.08); ctx.lineTo(x - r * 0.08, y + r * 0.08); ctx.stroke(); break;
    case 'star': ctx.fillStyle = '#f2c230'; ctx.beginPath(); for (let i = 0; i < 10; i++) { const rr = i % 2 ? r * 0.05 : r * 0.12, a = (i / 10) * Math.PI * 2 - Math.PI / 2; ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); } ctx.closePath(); ctx.fill(); ctx.fillStyle = S.line; break;
    default: ctx.beginPath(); ctx.ellipse(x + lx, y + ly, r * 0.065, r * 0.085, 0, 0, Math.PI * 2); ctx.fill();
  }
}

function drawBrows(ctx, xs, y, r, type, lw, side = null) {
  if (!type) return;
  ctx.lineWidth = lw * 0.9;
  for (const x of xs) {
    const s = side ?? (xs.length === 2 ? (x === xs[0] ? -1 : 1) : 1);
    ctx.beginPath();
    if (type === 'angry') { ctx.moveTo(x - s * r * 0.13, y - r * 0.24); ctx.lineTo(x + s * r * 0.1, y - r * 0.14); }
    else if (type === 'sad' || type === 'worried') { ctx.moveTo(x - s * r * 0.13, y - r * 0.15); ctx.lineTo(x + s * r * 0.1, y - r * 0.25); }
    else if (type === 'raised') { ctx.arc(x, y - r * 0.12, r * 0.13, Math.PI * 1.2, Math.PI * 1.8); }
    else if (type === 'flat') { ctx.moveTo(x - r * 0.13, y - r * 0.2); ctx.lineTo(x + r * 0.13, y - r * 0.2); }
    ctx.stroke();
  }
}

function drawMouth(ctx, x, y, r, type, lw, S) {
  ctx.lineWidth = lw * 0.9; ctx.strokeStyle = S.line; ctx.fillStyle = S.line;
  const w = r * 0.24;
  ctx.beginPath();
  switch (type) {
    case 'smile': ctx.arc(x, y - r * 0.12, w, Math.PI * 0.2, Math.PI * 0.8); ctx.stroke(); break;
    case 'grin': ctx.moveTo(x - w, y - r * 0.04); ctx.quadraticCurveTo(x, y + r * 0.26, x + w, y - r * 0.04); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#e85a5a'; ctx.beginPath(); ctx.ellipse(x, y + r * 0.07, w * 0.45, r * 0.05, 0, 0, Math.PI * 2); ctx.fill(); break;
    case 'open': ctx.ellipse(x, y, w * 0.55, r * 0.13, 0, 0, Math.PI * 2); ctx.fill(); break;
    case 'talkMid': ctx.ellipse(x, y, w * 0.5, r * 0.06, 0, 0, Math.PI * 2); ctx.fill(); break;
    case 'o': ctx.ellipse(x, y, r * 0.07, r * 0.09, 0, 0, Math.PI * 2); ctx.fill(); break;
    case 'frown': ctx.arc(x, y + r * 0.16, w * 0.8, Math.PI * 1.2, Math.PI * 1.8); ctx.stroke(); break;
    case 'smirk': ctx.moveTo(x - w * 0.7, y + r * 0.02); ctx.quadraticCurveTo(x + w * 0.2, y + r * 0.04, x + w, y - r * 0.08); ctx.stroke(); break;
    case 'wavy': ctx.moveTo(x - w, y); for (let i = 1; i <= 4; i++) ctx.lineTo(x - w + (i * w) / 2, y + (i % 2 ? -1 : 1) * r * 0.04); ctx.stroke(); break;
    case 'scream': ctx.ellipse(x, y + r * 0.06, w * 0.75, r * 0.22, 0, 0, Math.PI * 2); ctx.fill(); break;
    case 'none': break;
    default: ctx.moveTo(x - w * 0.6, y); ctx.lineTo(x + w * 0.6, y); ctx.stroke(); // flat
  }
}

function drawBeard(ctx, r, S, fx) {
  ctx.fillStyle = S.beardColor;
  if (S.beard === 'full') {
    ctx.beginPath(); ctx.ellipse(fx * 0.6, r * 0.38, r * 0.82, r * 0.6, 0, 0, Math.PI); ctx.fill();
  } else if (S.beard === 'mustache') {
    ctx.beginPath(); ctx.ellipse(fx - r * 0.1, r * 0.3, r * 0.13, r * 0.05, 0.2, 0, Math.PI * 2); ctx.ellipse(fx + r * 0.1, r * 0.3, r * 0.13, r * 0.05, -0.2, 0, Math.PI * 2); ctx.fill();
  } else if (S.beard === 'stubble') {
    ctx.fillStyle = 'rgba(60,50,40,0.25)'; ctx.beginPath(); ctx.ellipse(fx * 0.6, r * 0.45, r * 0.6, r * 0.38, 0, 0, Math.PI); ctx.fill();
  }
}

function drawStrands(ctx, r, S, fx, back) {
  ctx.strokeStyle = S.hairColor; ctx.fillStyle = S.hairColor; ctx.lineWidth = S.outlineW * 1.2;
  if (S.hair === 'tuft' || S.hair === 'spiky') {
    const n = S.hair === 'spiky' ? 5 : 3;
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (i - (n - 1) / 2) * 0.28 + fx / r * 0.3;
      const bx = Math.cos(a) * r * 0.95, by = Math.sin(a) * r * 0.95;
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.quadraticCurveTo(bx + r * 0.1, by - r * 0.25, bx + r * 0.18 * (i - 1), by - r * 0.3); ctx.stroke();
    }
  } else if (S.hair === 'messy') {
    ctx.beginPath(); ctx.ellipse(fx * 0.3, -r * 0.72, r * 0.8, r * 0.35, 0, Math.PI, Math.PI * 2); ctx.fill();
  }
}

function drawHat(ctx, r, S, fx, back) {
  if (!S.hat) return;
  const c = S.hatColor;
  ctx.lineWidth = S.outlineW; ctx.strokeStyle = S.line;
  if (S.hat === 'cap') { // topi petugas/polisi
    ctx.fillStyle = c;
    ctx.beginPath(); ctx.moveTo(-r * 1.02, -r * 0.55); ctx.lineTo(-r * 0.95, -r * 1.05); ctx.quadraticCurveTo(0, -r * 1.35, r * 0.95, -r * 1.05); ctx.lineTo(r * 1.02, -r * 0.55); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = shade(c, 0.55); ctx.beginPath(); ctx.ellipse(fx * 0.5, -r * 0.55, r * 1.05, r * 0.16, 0, 0, Math.PI); ctx.fill(); ctx.stroke();
    if (!back && S.hatAccent) { ctx.fillStyle = S.hatAccent; ctx.beginPath(); for (let i = 0; i < 10; i++) { const rr = i % 2 ? r * 0.07 : r * 0.15, a = (i / 10) * Math.PI * 2 - Math.PI / 2; ctx.lineTo(fx * 0.6 + Math.cos(a) * rr, -r * 0.85 + Math.sin(a) * rr); } ctx.closePath(); ctx.fill(); }
  } else if (S.hat === 'beanie') {
    ctx.fillStyle = c; ctx.beginPath(); ctx.ellipse(0, -r * 0.45, r * 1.03, r * 0.75, 0, Math.PI, Math.PI * 2); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = shade(c, 0.8); roundRect(ctx, -r * 1.05, -r * 0.6, r * 2.1, r * 0.25, r * 0.1); ctx.fill(); ctx.stroke();
  } else if (S.hat === 'helmet') {
    ctx.fillStyle = c; ctx.beginPath(); ctx.ellipse(0, -r * 0.35, r * 1.08, r * 0.85, 0, Math.PI, Math.PI * 2); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = shade(c, 1.3); ctx.beginPath(); ctx.ellipse(-r * 0.4, -r * 0.8, r * 0.25, r * 0.12, -0.4, 0, Math.PI * 2); ctx.fill();
    if (S.hatAccent) { ctx.fillStyle = S.hatAccent; ctx.beginPath(); ctx.ellipse(0, -r * 1.25, r * 0.18, r * 0.35, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
  } else if (S.hat === 'tophat') {
    ctx.fillStyle = c; ctx.fillRect(-r * 0.55, -r * 1.7, r * 1.1, r * 0.95); ctx.strokeRect(-r * 0.55, -r * 1.7, r * 1.1, r * 0.95);
    ctx.beginPath(); ctx.ellipse(0, -r * 0.75, r * 0.95, r * 0.14, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  } else if (S.hat === 'headband' || S.hat === 'bandana') {
    ctx.fillStyle = c; ctx.beginPath(); ctx.ellipse(0, -r * 0.55, r * 0.98, r * 0.18, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    if (S.hat === 'bandana') { ctx.beginPath(); ctx.ellipse(0, -r * 0.78, r * 0.86, r * 0.3, 0, Math.PI, Math.PI * 2); ctx.fill(); }
  }
}


// ---------------- IK & bentuk kepala & rambut padat ----------------
const DEG = 180 / Math.PI;
function lerpAng(a, b, k) { let d = ((b - a + 540) % 360) - 180; return a + d * k; }

/** Titik pegang default untuk benda dua tangan: di depan dada/perut, sedikit ke arah hadap. (satuan layar) */
export function holdAnchor(S, turn, flip, hd = {}) {
  if (hd.at) return hd.at;
  const legLen = S.thigh + S.shin, sc = S.scale || 1;
  const dir = flip ? -1 : 1;
  return [dir * Math.abs(turn) * 0.13 * sc, -(legLen + S.torsoLen * 0.42) * sc];
}

/** IK 2 ruas: sudut [bahu, siku] (derajat, konvensi limb) agar ujung tangan tiba di target. Lengan boleh
 *  memanjang sedikit (gaya kartun, maks 1.35×) bila target di luar jangkauan. Siku diarahkan ke luar/bawah. */
export function solveArm(sx, sy, tgt, l1, l2, side) {
  const dx = tgt[0] - sx, dy = tgt[1] - sy;
  let D = Math.hypot(dx, dy) || 1e-6;
  let k = 1;
  if (D > (l1 + l2) * 0.999) { k = Math.min(1.35, D / ((l1 + l2) * 0.999)); }
  const L1 = l1 * k, L2 = l2 * k;
  D = Math.min(D, (L1 + L2) * 0.999); D = Math.max(D, Math.abs(L1 - L2) + 1e-4);
  const base = Math.atan2(dx, dy);
  const A = Math.acos(Math.max(-1, Math.min(1, (L1 * L1 + D * D - L2 * L2) / (2 * L1 * D))));
  const B = Math.acos(Math.max(-1, Math.min(1, (L1 * L1 + L2 * L2 - D * D) / (2 * L1 * L2))));
  let best = null;
  for (const sgn of [1, -1]) {
    const a1 = base + sgn * A, a2 = -sgn * (Math.PI - B);
    const ex = sx + Math.sin(a1) * L1, ey = sy + Math.cos(a1) * L1;
    const score = ex * side + ey * 0.35; // siku ke luar badan & sedikit ke bawah
    if (!best || score > best.score) best = { score, a1: a1 * DEG, a2: a2 * DEG };
  }
  return { a1: best.a1, a2: best.a2, l1: L1, l2: L2 };
}

/**
 * Arah hadap karakter relatif kamera → parameter gambar.
 * front = cos sudut antara arah hadap karakter & arah ke kamera, side = komponen ke kanan layar.
 *
 * mode 'front' (DEFAULT, gaya referensi): wajah & badan SELALU digambar menghadap depan (turn 0) — kamera boleh
 *   berpindah angle, wajah dan rambut tidak bergerak/terpotong. Hanya bila karakter benar-benar MEMBELAKANGI kamera
 *   (sudut > ~125°, front < -0.58) gambar langsung berganti (cut) ke tampak belakang tanpa mata & mulut.
 *   flip (kiri/kanan) hanya memengaruhi arah pose (menunjuk, melangkah); detail asimetris dikompensasi di drawStickman.
 * mode 'free': menoleh bertahap mengikuti kamera (profil, 3/4 belakang) — untuk adegan yang memang butuh tampak samping.
 */
export function charView(front, side, mode = 'front') {
  if (mode !== 'free') {
    const back = front < -0.58;
    return { turn: 0, backK: 0, flip: side < 0, view: back ? 'back' : 'front' };
  }
  const phi = Math.atan2(Math.abs(side), front); // 0 depan … π/2 profil … π belakang
  const back = phi <= Math.PI / 2 ? 0 : Math.min(1, (phi - Math.PI / 2) / (Math.PI / 2 * 0.9));
  const t0 = Math.min(1, Math.abs(side) * 1.1);
  const turn = phi <= Math.PI / 2 ? t0 : 1 + (t0 * 0.5 - 1) * smoothstep(0.3, 1, back);
  return { turn, backK: back, flip: side < 0, view: back >= 0.97 ? 'back' : 'front' };
}

/** Titik kontur kepala. th = sudut (0 kanan, π/2 bawah — y kanvas ke bawah). */
export function headPt(r, th, shape = 'bean', k = 1) {
  const c = Math.cos(th), s = Math.sin(th);
  if (shape === 'round') return [c * r * k, s * r * 0.97 * k];
  const n = 2.45; // superelips: sedikit kotak
  const x = Math.sign(c) * Math.pow(Math.abs(c), 2 / n), y = Math.sign(s) * Math.pow(Math.abs(s), 2 / n);
  const w = 1 + 0.07 * Math.max(0, s) * (1 - Math.max(0, s) * 0.6) - 0.07 * Math.max(0, -s); // pipi lebar, ubun sempit
  return [x * r * 0.95 * w * k, y * r * 1.03 * k];
}
export function headPath(ctx, r, shape = 'bean', k = 1) {
  ctx.beginPath();
  const N = 72;
  for (let i = 0; i < N; i++) { const p = headPt(r, (i / N) * Math.PI * 2, shape, k); i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); }
  ctx.closePath();
}

const smoothstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Garis tumbuh rambut (y relatif r) untuk posisi x — makin kecil y makin tinggi (y kanvas ke bawah). */
const BACK_HAIR_Y = 0.5; // garis rambut tampak belakang (tengkuk), relatif r
function hairline(style, xr, turn, back, seed, xh = xr, b = 0, fl = 1) {
  if (back) return BACK_HAIR_Y;
  let y;
  const a = Math.abs(xr);
  const xs = xr * fl; // bingkai LAYAR: belahan & ujung poni tidak membalik saat flip berganti
  if (a < 0.68) y = -0.52 - 0.14 * (a / 0.68) ** 2;
  else y = -0.66 + ((a - 0.68) / 0.3) * 0.62; // cambang turun di sisi kepala
  if (style === 'side') y += 0.16 * Math.max(-1, Math.min(1, xs * 1.6)) - 0.04;            // poni menyapu ke satu sisi
  else if (style === 'buzz') y -= 0.08;
  else if (style === 'bob' || style === 'long') y = a < 0.78 ? -0.42 - 0.04 * Math.cos(xr * 9) : -0.42 + (a - 0.78) * 4; // poni rata
  else if (style !== 'pompadour') y += 0.035 * Math.sin(xs * 10 + seed);                    // ujung poni tidak rata
  if (style === 'pompadour') y -= 0.05;
  // bagian BELAKANG kepala (di balik telinga, berlawanan arah hadap) tertutup rambut saat karakter menoleh.
  // xh = posisi relatif PUSAT KEPALA (bukan wajah) → mata & wajah tidak pernah tertutup.
  if (turn) { const q = -xh * Math.sign(turn); y += Math.abs(turn) * (0.4 - y) * smoothstep(0.2, 0.62, q); }
  // membelakangi kamera: rambut menutup kepala bertahap sampai sama dengan tampak belakang
  if (b > 0) y += (BACK_HAIR_Y - y) * smoothstep(0, 0.85, b);
  return y;
}

function hairStyleOf(S) {
  const h = S.hair;
  if (h === 'tuft') return 'short'; // nama lama → rambut padat
  return h;
}

/** Rambut padat yang membungkus ubun-ubun, dengan garis tumbuh (poni/cambang) & highlight lembut. */
function drawHair(ctx, r, S, fx, back, turn = 0, seed = 1, b = 0, fl = 1) {
  const style = hairStyleOf(S);
  if (!style || style === 'bald' || style === 'none') return;
  if (style === 'strands') { drawStrands(ctx, r, S, fx, back); return; }
  if (style === 'messy' && S._legacyMessy) { drawStrands(ctx, r, S, fx, back); return; }
  const col = S.hairColor, shape = S.headShape;
  const lw = S.outlineW * 1.1;
  const grow = style === 'buzz' ? 1.025 : style === 'curly' ? 1.1 : style === 'messy' ? 1.08 : 1.05;
  const sd = (seed % 7) * 0.9;
  // kontur luar rambut
  const outer = (ctx2) => {
    ctx2.beginPath();
    const N = 96;
    for (let i = 0; i < N; i++) {
      const th = (i / N) * Math.PI * 2, tn = fl < 0 ? Math.PI - th : th; // tn: tekstur kontur di bingkai layar
      let k = grow;
      if (style === 'curly') k += 0.05 * Math.cos(tn * 13 + sd);
      if (style === 'messy') k += 0.04 * Math.sin(tn * 7 + sd) + 0.03 * Math.sin(tn * 17);
      if (style === 'spiky' && Math.sin(th) < -0.1) k += 0.16 * Math.max(0, Math.sin(tn * 11 + sd)) ** 2 * Math.abs(Math.sin(th));
      const p = headPt(r, th, shape, k);
      i ? ctx2.lineTo(p[0], p[1]) : ctx2.moveTo(p[0], p[1]);
    }
    ctx2.closePath();
  };
  // wilayah di atas garis tumbuh
  const above = (ctx2) => {
    ctx2.beginPath();
    const x0 = -r * 1.6, x1 = r * 1.6, n = 48;
    for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n;
      const y = hairline(style, (x - fx) / r, turn, back, sd, x / r, b, fl) * r;
      i ? ctx2.lineTo(x, y) : ctx2.moveTo(x, y);
    }
    ctx2.lineTo(x1, -r * 2.6); ctx2.lineTo(x0, -r * 2.6); ctx2.closePath();
  };
  ctx.save();
  // pompadour: gelombang volume di atas dahi
  if (style === 'pompadour') {
    ctx.fillStyle = col; ctx.strokeStyle = S.line; ctx.lineWidth = lw;
    ctx.beginPath(); ctx.ellipse(fx * 0.6 + turn * r * 0.15, -r * 0.92, r * 0.78, r * 0.36, turn * 0.15, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.save(); above(ctx); ctx.clip();
  outer(ctx); ctx.fillStyle = col; ctx.fill();
  // highlight & bayangan sel
  ctx.save(); outer(ctx); ctx.clip();
  ctx.fillStyle = shade(col, 1.35); ctx.globalAlpha = 0.55;
  ctx.beginPath(); ctx.ellipse(fx * 0.4 - fl * r * 0.25, -r * 0.82, r * 0.42, r * 0.12, -0.35 * fl, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 1; ctx.fillStyle = shade(col, 0.75);
  ctx.beginPath(); ctx.ellipse(fl * r * 0.55, -r * 0.25, r * 0.6, r * 0.8, 0, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  ctx.strokeStyle = S.line; ctx.lineWidth = lw; outer(ctx); ctx.stroke();
  ctx.restore();
  // garis tumbuh (tepi poni) di dalam kontur rambut
  ctx.save(); outer(ctx); ctx.clip();
  ctx.strokeStyle = S.line; ctx.lineWidth = lw;
  ctx.beginPath();
  for (let i = 0; i <= 48; i++) {
    const x = -r * 1.6 + (r * 3.2 * i) / 48, y = hairline(style, (x - fx) / r, turn, back, sd, x / r, b, fl) * r;
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  }
  ctx.stroke();
  ctx.restore();
  if (style === 'bun') { ctx.fillStyle = col; ctx.strokeStyle = S.line; ctx.lineWidth = lw; ctx.beginPath(); ctx.arc(-turn * r * 0.5, -r * 1.12, r * 0.3, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
  ctx.restore();
}

/** Rambut lapis belakang (jatuh ke bahu) untuk 'long' & 'bob' — digambar SEBELUM kepala. */
function drawHairBack(ctx, r, S, turn) {
  const style = hairStyleOf(S);
  if (style !== 'long' && style !== 'bob') return;
  const len = style === 'long' ? 1.45 : 0.55, wd = style === 'long' ? 1.08 : 1.07;
  ctx.save(); ctx.fillStyle = shade(S.hairColor, 0.85); ctx.strokeStyle = S.line; ctx.lineWidth = S.outlineW * 1.1;
  ctx.beginPath();
  ctx.moveTo(-r * wd, -r * 0.2);
  ctx.quadraticCurveTo(-r * (wd + 0.08), r * len * 0.7, -r * (wd - 0.1) - turn * r * 0.2, r * len);
  ctx.lineTo(r * (wd - 0.1) - turn * r * 0.2, r * len);
  ctx.quadraticCurveTo(r * (wd + 0.08), r * len * 0.7, r * wd, -r * 0.2);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.restore();
}

const TF = new Set(['save', 'restore', 'translate', 'rotate', 'scale', 'setTransform', 'getTransform', 'transform', 'resetTransform']);
const DUMMY = { addColorStop() {}, width: 0 };
/** Konteks "topeng": transformasi diteruskan ke kanvas asli (agar sendi tetap benar), perintah gambar ditelan. */
function maskCtx(real) {
  return new Proxy({}, {
    get: (_, k) => (TF.has(k) ? real[k].bind(real) : typeof real[k] === 'function' ? () => DUMMY : real[k]),
    set: () => true,
  });
}
