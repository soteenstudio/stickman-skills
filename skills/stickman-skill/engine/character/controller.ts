// Character controller: jadwal pose, ekspresi, bicara, posisi & arah hadap berbasis waktu.
// Dipakai sama persis oleh engine 2D dan 3D.
import { POSES, proceduralPose, blendPose, DEFAULT_STYLE, gaitStride, groundPose } from './stickman.js';
import { track } from '../core/keyframes.js';
import { clamp } from '../core/math.js';
import { getEase } from '../core/easing.js';

let _seed = 1;

export function createCharacter(opts = {}) {
  const ch = {
    kind: 'character',
    id: opts.id || `char${_seed}`,
    seed: opts.seed ?? _seed++,
    style: { ...DEFAULT_STYLE, ...(opts.style || {}) },
    height: opts.height ?? 1.7,          // tinggi dunia (meter) untuk 3D, px untuk 2D
    actions: [{ t: -1e9, pose: opts.pose || 'idle', blend: 0, speed: opts.speed || 1 }],
    faces: [{ t: -1e9, eyes: 'normal', mouth: 'flat', ...(opts.expr || {}) }],
    talkRanges: [],
    posTrack: null, yawTrack: null, scaleTrack: null, visTrack: null,
    pos: opts.pos || [0, 0, 0],
    yaw: opts.yaw ?? 0,                  // derajat; 0 = menghadap +Z (ke kamera default)
    hold: opts.hold || null,
    shadow: opts.shadow !== false,
    visible: opts.visible ?? true,
    extra: opts.extra || null,           // callback(ctx, joints, t) gambar tambahan
    reaches: [],                         // target IK tangan (lihat ch.reach)
    // arah wajah: 'front' (default, gaya referensi: wajah SELALU menghadap depan, rambut diam; membelakangi = cut ke
    // tampak belakang) | 'free' (menoleh bertahap mengikuti sudut kamera: profil, 3/4 belakang)
    facing: opts.facing || 'front',
    boardPull: opts.boardPull,           // (3D) jarak papan karakter ditarik ke arah kamera (meter); default 0.16×tinggi
  };
  /**
   * Tangan MERAIH/MENYENTUH titik di dunia 3D (IK): pena di kertas, gagang pintu, tombol, benda di meja.
   * [{ hand:'R'|'L'|'both', target:[x,y,z] | obj | id | {obj, offset} | (t)=>[x,y,z], from, to, blend:0.2, grip:0.12 }]
   * Papan karakter otomatis ditarik ke kedalaman target agar tangan tampil DI DEPAN permukaan yang disentuh.
   */
  ch.reach = (list) => { ch.reaches.push(...list.map((r) => ({ blend: 0.2, ...r }))); return ch; };
  ch.reachAt = (t) => {
    const out = [];
    for (const r of ch.reaches) {
      const a = r.from ?? -1e9, b = r.to ?? 1e9;
      if (t < a || t > b) continue;
      const bl = Math.max(1e-3, r.blend);
      const w = Math.min(1, r.from == null ? 1 : (t - a) / bl, r.to == null ? 1 : (b - t) / bl);
      out.push({ ...r, w: getEase('inOutSine')(Math.max(0, w)) });
    }
    return out;
  };

  /** Jadwal pose: [{t, pose:'walk', blend:0.25, speed:1.6}] */
  ch.act = (list) => { ch.actions.push(...list.map((a) => ({ blend: 0.25, speed: 1, ...a }))); ch.actions.sort((a, b) => a.t - b.t); return ch; };
  /** Jadwal ekspresi: [{t, eyes, mouth, brows, look:[x,y]}] — key yang tidak disebut diwarisi. */
  ch.face = (list) => { ch.faces.push(...list); ch.faces.sort((a, b) => a.t - b.t); return ch; };
  /** Rentang bicara: [[t0,t1], ...] → mulut bergerak otomatis. */
  ch.talk = (ranges) => { ch.talkRanges.push(...ranges); return ch; };
  /** Posisi: keys [{t, v:[x,y,z], ease}] */
  ch.move = (keys) => { ch.posTrack = track([{ t: -1e9, v: ch.pos }, ...keys].sort((a, b) => a.t - b.t)); return ch; };
  /** Arah hadap (derajat): keys [{t, v:90}] */
  ch.turn = (keys) => { ch.yawTrack = track([{ t: -1e9, v: ch.yaw }, ...keys]); return ch; };
  ch.scaleKeys = (keys) => { ch.scaleTrack = track(keys); return ch; };
  /** Tampil/sembunyi: keys [{t, v:true/false}] */
  ch.show = (keys) => { ch.visTrack = (t) => { let v = ch.visible; for (const k of keys) if (t >= k.t) v = k.v; return v; }; return ch; };

  // Fase langkah jalan/lari dari JARAK TEMPUH sebenarnya (posisi dari move()): telapak tumpu tidak meluncur dan
  // irama langkah otomatis mengikuti kecepatan (pelan saat ease-in/out, berhenti saat karakter berhenti).
  // Bila karakter tidak berpindah selama aksi itu (jalan di tempat), fase memakai waktu × speed seperti dulu.
  const horiz = (a, b) => (a.length >= 3 ? Math.hypot(b[0] - a[0], b[2] - a[2]) : Math.abs(b[0] - a[0]));
  const DT = 1 / 120;
  const gaitPhase = (act, t, idx) => {
    if (!ch.posTrack || (act.pose !== 'walk' && act.pose !== 'run') || act.t < -1e8) return null;
    if (!act._g) {
      const tEnd = idx + 1 < ch.actions.length ? ch.actions[idx + 1].t + 1 : act.t + 60;
      act._g = { cum: [0], t0: act.t, prev: ch.posTrack(act.t), moved: null, tEnd };
    }
    const G = act._g;
    if (G.moved === null) { // apakah aksi ini benar-benar berpindah tempat?
      let m = 0, q = ch.posTrack(G.t0);
      for (let x = G.t0 + 0.05; x <= Math.min(G.tEnd, G.t0 + 30); x += 0.05) { const r = ch.posTrack(x); m += horiz(q, r); q = r; }
      G.moved = m > 0.03 * ch.height;
    }
    if (!G.moved) return null;
    const x = Math.max(0, (t - G.t0) / DT), i0 = Math.floor(x);
    while (G.cum.length <= i0 + 1) { const k = G.cum.length; const r = ch.posTrack(G.t0 + k * DT); G.cum.push(G.cum[k - 1] + horiz(G.prev, r)); G.prev = r; }
    const dist = G.cum[i0] + (G.cum[i0 + 1] - G.cum[i0]) * (x - i0);
    const sc = ch.scaleTrack ? ch.scaleTrack(t) : 1;
    return dist / gaitStride(act.pose, ch.height * sc);
  };
  ch.poseAt = (t) => {
    let i = 0;
    while (i < ch.actions.length - 1 && ch.actions[i + 1].t <= t) i++;
    const cur = ch.actions[i];
    const curPose = typeof cur.pose === 'object' ? cur.pose : proceduralPose(cur.pose, t, cur.speed, gaitPhase(cur, t, i));
    if (i === 0 || cur.blend <= 0) return curPose;
    const k = clamp((t - cur.t) / cur.blend);
    if (k >= 1) return curPose;
    const prev = ch.actions[i - 1];
    const prevPose = typeof prev.pose === 'object' ? prev.pose : proceduralPose(prev.pose, t, prev.speed, gaitPhase(prev, t, i - 1));
    const out = blendPose(prevPose, curPose, getEase('inOutCubic')(k));
    // blend dari/ke jalan/lari: jaga telapak tetap menapak (tidak amblas/melayang selama transisi)
    return (cur.pose === 'walk' || prev.pose === 'walk' || cur.pose === 'run' || prev.pose === 'run') ? groundPose(out) : out;
  };
  ch.exprAt = (t) => {
    const e = {};
    for (const f of ch.faces) if (f.t <= t) Object.assign(e, f);
    return e;
  };
  ch.talkingAt = (t) => ch.talkRanges.some(([a, b]) => t >= a && t <= b);

  /** State lengkap pada waktu t. */
  ch.state = (t) => ({
    pose: ch.poseAt(t),
    expr: ch.exprAt(t),
    talking: ch.talkingAt(t),
    pos: ch.posTrack ? ch.posTrack(t) : ch.pos,
    yaw: ch.yawTrack ? ch.yawTrack(t) : ch.yaw,
    scale: ch.scaleTrack ? ch.scaleTrack(t) : 1,
    visible: ch.visTrack ? ch.visTrack(t) : ch.visible,
    style: ch.style, seed: ch.seed, t, hold: ch.hold,
    reach: ch.reaches.length ? ch.reachAt(t) : null,
  });
  return ch;
}

export { POSES };
