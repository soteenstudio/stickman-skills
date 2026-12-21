// Captions of 1-2 words (global time), drawn on top of every scene.
// Default matches the reference look: bold white text with a black outline
// at ~70% of screen height, popping in with a small overshoot.

import { clamp } from '../lib/num.js';
import { getEase } from '../lib/curves.js';

export const DEFAULT_CAPTION_STYLE = {
  enabled: true,
  font: 'Poppins',
  weight: 700,
  sizeRel: 0.062, // font size relative to video width
  y: 0.70, // vertical position (relative) - "around 3/4 down the frame"
  fill: '#ffffff',
  stroke: '#000000',
  strokeRel: 0.2, // outline width relative to font size
  shadow: 'rgba(0,0,0,0.35)',
  pop: 0.12, // pop-in duration (seconds)
  popFrom: 0.82, // starting scale of the pop
  maxWidthRel: 0.86,
  uppercase: false,
  highlight: null, // keyword color (used when chunk.hl is true), e.g. '#ffd23f'
  colors: {}, // speaker id → subtitle color (kept in sync with continuity.characters)
};

/** Binary search for the chunk active at time t. */
function activeChunk(chunks, t) {
  let lo = 0, hi = chunks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = chunks[mid];
    if (c.end <= t) lo = mid + 1;
    else if (c.start > t) hi = mid - 1;
    else return c;
  }
  return null;
}

export function drawCaptions(ctx, W, H, t, chunks, style: any = {}) {
  const S = { ...DEFAULT_CAPTION_STYLE, ...style };
  if (!S.enabled || !chunks || !chunks.length) return;

  const chunk = activeChunk(chunks, t);
  if (!chunk) return;

  const text = S.uppercase ? chunk.text.toUpperCase() : chunk.text;

  // Scale the font down when the line would overflow the safe width.
  let size = W * S.sizeRel;
  const fontFor = (px) => `${S.weight} ${px}px ${S.font}, Arial, sans-serif`;
  ctx.save();
  ctx.font = fontFor(size);
  const measured = ctx.measureText(text).width;
  const maxW = W * S.maxWidthRel;
  if (measured > maxW) {
    size *= maxW / measured;
    ctx.font = fontFor(size);
  }

  const k = getEase('outBack')(clamp((t - chunk.start) / S.pop));
  const scale = S.popFrom + (1 - S.popFrom) * k;

  ctx.translate(W / 2, H * S.y);
  ctx.scale(scale, scale);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  if (S.shadow) {
    ctx.shadowColor = S.shadow;
    ctx.shadowBlur = size * 0.25;
    ctx.shadowOffsetY = size * 0.06;
  }
  ctx.strokeStyle = S.stroke;
  ctx.lineWidth = size * S.strokeRel;
  ctx.strokeText(text, 0, 0);

  ctx.shadowColor = 'transparent';
  // Per-character subtitle color wins; `hl` only marks keywords.
  const speakerColor = chunk.speaker && S.colors ? S.colors[chunk.speaker] : null;
  ctx.fillStyle = chunk.color || speakerColor || (chunk.hl && S.highlight ? S.highlight : S.fill);
  ctx.fillText(text, 0, 0);
  ctx.restore();
}
