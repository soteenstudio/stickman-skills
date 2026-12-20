// Lingkungan bersama: ruang tamu keluarga (dipakai beberapa adegan agar konsisten).
export function livingRoom(S, { night = false } = {}) {
  const { W, props } = S;
  const r = props.room(W, { w: 9, d: 8, h: 3.2, wall: night ? '#c9cce6' : '#f4ecd8', floor: night ? '#b8b4c8' : '#ead9b8', rug: '#b8865a' });
  props.windowOn(W, r.back, { x: 2.2, y: 1.0, size: [1.7, 1.45], curtain: '#e9a23b', sky: night ? ['#0d1b4a', '#2b4a9a'] : ['#7ec4ff', '#d6efff'], moon: night });
  props.frameOn(W, r.back, { x: -1.6, y: 1.6, size: [0.55, 0.65] });
  props.frameOn(W, r.back, { x: -0.8, y: 1.75, size: [0.42, 0.45], bg: '#ffd9e0', accent: '#5aa0e8' });
  props.frameOn(W, r.right, { x: -1.5, y: 1.5, size: [0.6, 0.5], bg: '#d8f5d0', accent: '#e05a5a' });
  props.doorOn(W, r.left, { x: 1.6, color: '#3b6fb6' });
  const couchG = W.group({ id: 'couchG', pos: [0.4, 0, -2.9] });
  props.couch(W, { parent: couchG, color: '#c8323a' });
  props.lamp(W, { pos: [-1.5, 0, -3.3], on: true });
  props.table(W, { pos: [3.0, 0, -3.0], size: [0.6, 0.6, 0.6] });
  W.cylinder({ pos: [3.0, 0.6, -3.0], r: 0.18, rTop: 0.13, h: 0.28, color: '#c76a3a' });
  W.sphere({ pos: [3.0, 1.1, -3.0], r: 0.32, color: '#4f9e46', wSeg: 9, hSeg: 6 });
  // jejak kaki sofa lama (tanda "pindah 1 inci")
  const ghost = W.plane({ size: [2.3, 0.95], pos: [0.4, 0.004, -2.9], color: night ? '#a7a3b8' : '#d6be92', parent: r.floor, decal: true });
  return { r, couchG, ghost };
}
