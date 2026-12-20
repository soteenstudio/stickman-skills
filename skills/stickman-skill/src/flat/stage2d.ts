// Canvas 2D stage: parallax layers + a 2D camera (pan/zoom/rotate) + the same
// character system as the 3D engine.
// World units are pixels at a 1080-wide reference, scaled to the render size.

import { lerp, lerpAngle, fbm1, clamp, deg } from '../lib/num.js';
import { getEase } from '../lib/curves.js';
import { drawStickman, charView } from '../figure/figure.js';
import { createCharacter } from '../figure/motion.js';

export function createStage2D(opts: any = {}) {
  const st: any = {
    refW: opts.refW || 1080,
    layers: [],
    bg: opts.bg || ['#bfe3ff', '#fff4dc'],
    updaters: [],
    shadow: opts.shadow ?? 0.18,
  };

  /**
   * Add a parallax layer.
   * parallax 0 = glued to the screen (far background), 1 = world speed,
   * > 1 = foreground. Lower parallax draws further back.
   */
  st.layer = (p: any = {}) => {
    const L: any = {
      parallax: p.parallax ?? 1,
      items: [],
      id: p.id,
      blur: p.blur || 0,
      opacity: p.opacity ?? 1,
    };

    L.add = (item) => {
      L.items.push(item);
      if (item.update) st.updaters.push(item);
      return item;
    };

    /** Free canvas drawing in world coordinates: draw(ctx, t). */
    L.draw = (fn, extra: any = {}) => L.add({ kind: 'draw', fn, z: extra.z || 0, update: extra.update });

    /** Add a stickman character to this layer. */
    L.character = (o: any = {}) => {
      const ch = createCharacter({ height: 420, ...o });
      L.add({ kind: 'char', ch, z: o.z || 0 });
      return ch;
    };

    st.layers.push(L);
    st.layers.sort((a, b) => a.parallax - b.parallax);
    return L;
  };

  // ---------------------------------------------------------------------
  // 2D camera
  // ---------------------------------------------------------------------
  const cam: any = {
    keys: [],
    handheld: { amp: 6, rot: 0.25, freq: 0.3, ...(opts.handheld || {}) },
    shakes: [],
  };

  /** Keyframe: cam.shot(t, {x, y, zoom, rot, ease}) */
  cam.shot = (t, s) => {
    cam.keys.push({ t, ease: 'camera', x: 0, y: 0, zoom: 1, rot: 0, ...s });
    cam.keys.sort((a, b) => a.t - b.t);
    return cam;
  };

  /** Freeze the last key for dur seconds. */
  cam.hold = (t, dur) => {
    const last = [...cam.keys].reverse().find((k) => k.t <= t);
    if (last) {
      cam.keys.push({ ...last, t: t + dur, ease: 'linear' });
      cam.keys.sort((a, b) => a.t - b.t);
    }
    return cam;
  };

  cam.shake = (t0, dur = 0.4, amp = 18, freq = 30) => {
    cam.shakes.push({ t0, dur, amp, freq });
    return cam;
  };

  cam.sample = (t) => {
    const ks = cam.keys;
    let c = { x: 0, y: 0, zoom: 1, rot: 0 };

    if (ks.length) {
      if (t <= ks[0].t) c = { ...ks[0] };
      else if (t >= ks[ks.length - 1].t) c = { ...ks[ks.length - 1] };
      else {
        let i = 0;
        while (ks[i + 1].t < t) i++;
        const a = ks[i], b = ks[i + 1];
        const u = getEase(b.ease)(clamp((t - a.t) / (b.t - a.t)));
        c = {
          x: lerp(a.x, b.x, u),
          y: lerp(a.y, b.y, u),
          zoom: Math.exp(lerp(Math.log(a.zoom), Math.log(b.zoom), u)), // log-space zoom
          rot: lerpAngle(a.rot, b.rot, u),
        };
      }
    }

    // Handheld drift + impact shakes.
    const h = cam.handheld;
    if (h && h.amp) {
      c.x += fbm1(t * h.freq, 11) * h.amp;
      c.y += fbm1(t * h.freq, 12) * h.amp;
      c.rot += fbm1(t * h.freq, 13) * h.rot;
    }
    for (const s of cam.shakes) {
      if (t < s.t0 || t > s.t0 + s.dur) continue;
      const k = (1 - (t - s.t0) / s.dur) ** 2 * s.amp;
      c.x += Math.sin((t - s.t0) * s.freq) * k;
      c.y += Math.cos((t - s.t0) * s.freq * 1.2) * k;
    }
    return c;
  };
  st.camera = cam;

  // ---------------------------------------------------------------------
  // Frame render
  // ---------------------------------------------------------------------
  st.render = (ctx, W, H, t) => {
    for (const u of st.updaters) u.update(t, u);

    const k = W / st.refW;

    // Background: gradient pair or a custom painter.
    if (typeof st.bg === 'function') {
      st.bg(ctx, W, H, t);
    } else {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, st.bg[0]);
      g.addColorStop(1, st.bg[1]);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }

    const c = cam.sample(t);

    for (const L of st.layers) {
      ctx.save();
      ctx.globalAlpha = L.opacity;
      if (L.blur) ctx.filter = `blur(${L.blur * k}px)`;

      // Parallax: zoom/rotation/pan all scale by the layer's factor.
      const z = Math.pow(c.zoom, L.parallax);
      ctx.translate(W / 2, H / 2);
      ctx.rotate(deg(c.rot) * L.parallax);
      ctx.scale(z * k, z * k);
      ctx.translate(-c.x * L.parallax, -c.y * L.parallax);

      const items = [...L.items].sort((a, b) => (a.z || 0) - (b.z || 0));
      for (const it of items) {
        if (it.kind === 'draw') {
          ctx.save();
          it.fn(ctx, t);
          ctx.restore();
        } else if (it.kind === 'char') {
          const s = it.ch.state(t);
          if (!s.visible) continue;
          const yaw = deg(s.yaw || 0);
          const side = Math.sin(yaw), front = Math.cos(yaw);
          const size = it.ch.height * (s.scale || 1);
          if (it.ch.shadow && st.shadow) {
            ctx.fillStyle = `rgba(0,0,0,${st.shadow})`;
            ctx.beginPath();
            ctx.ellipse(s.pos[0], s.pos[1], size * 0.2, size * 0.045, 0, 0, Math.PI * 2);
            ctx.fill();
          }
          const j = drawStickman(ctx, s.pos[0], s.pos[1], size, { ...s, ...charView(front, side, it.ch.facing) });
          if (it.ch.extra) it.ch.extra(ctx, j, t, size);
        }
      }
      ctx.restore();
    }
  };

  return st;
}
