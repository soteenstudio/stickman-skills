// Easing library. Every function takes t in [0, 1] and returns roughly [0, 1].

const BACK = 1.70158;

/** Polynomial helpers keep the table below short and uniform. */
const pow = (t, n) => Math.pow(t, n);
const inPow = (n) => (t) => pow(t, n);
const outPow = (n) => (t) => 1 - pow(1 - t, n);
const inOutPow = (n) => (t) => (t < 0.5 ? pow(2 * t, n) / 2 : 1 - pow(2 - 2 * t, n) / 2);

export const Ease = {
  linear: (t) => t,

  inQuad: inPow(2),
  outQuad: outPow(2),
  inOutQuad: inOutPow(2),

  inCubic: inPow(3),
  outCubic: outPow(3),
  inOutCubic: inOutPow(3),

  inQuart: inPow(4),
  outQuart: outPow(4),
  inOutQuart: inOutPow(4),

  outQuint: outPow(5),
  inOutQuint: inOutPow(5),

  // Exponential curves snap into motion, useful for reveals.
  inExpo: (t) => (t <= 0 ? 0 : Math.pow(2, 10 * t - 10)),
  outExpo: (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  inOutExpo: (t) =>
    t <= 0 ? 0
      : t >= 1 ? 1
        : t < 0.5 ? Math.pow(2, 20 * t - 10) / 2
          : (2 - Math.pow(2, 10 - 20 * t)) / 2,

  outSine: (t) => Math.sin((t * Math.PI) / 2),
  inOutSine: (t) => (1 - Math.cos(Math.PI * t)) / 2,

  // Overshoot curves for cartoon "pop" entrances.
  inBack: (t) => (BACK + 1) * t * t * t - BACK * t * t,
  outBack: (t) => 1 + (BACK + 1) * Math.pow(t - 1, 3) + BACK * Math.pow(t - 1, 2),
  inOutBack: (t) => {
    const k = BACK * 1.525;
    return t < 0.5
      ? (Math.pow(2 * t, 2) * ((k + 1) * 2 * t - k)) / 2
      : (Math.pow(2 * t - 2, 2) * ((k + 1) * (2 * t - 2) + k) + 2) / 2;
  },

  outElastic: (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    const period = (2 * Math.PI) / 3;
    return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * period) + 1;
  },

  // Classic four-bounce landing.
  outBounce: (t) => {
    const n = 7.5625, d = 2.75;
    if (t < 1 / d) return n * t * t;
    if (t < 2 / d) { t -= 1.5 / d; return n * t * t + 0.75; }
    if (t < 2.5 / d) { t -= 2.25 / d; return n * t * t + 0.9375; }
    t -= 2.625 / d;
    return n * t * t + 0.984375;
  },

  // Camera ease: a quick surge out of rest, then a long, soft settle -
  // the feel of a real operator stopping an arc shot.
  // Piecewise C1: quadratic ramp for the first 30%, then cubic deceleration.
  camera: (t) => (t < 0.3 ? 4.3478 * t * t : 1 - 1.7746 * Math.pow(1 - t, 3)),

  // C2 smooth camera ease (smootherstep): zero velocity AND acceleration at
  // both ends. Use for push-ins/zooms where `camera` still feels abrupt.
  cameraSmooth: (t) => t * t * t * (t * (t * 6 - 15) + 10),
  smooth: (t) => t * t * t * (t * (t * 6 - 15) + 10),

  // Whip pan: barely moving, extremely fast through the middle, soft landing.
  whip: (t) => (t < 0.5 ? 16 * pow(t, 5) : 1 - pow(2 - 2 * t, 5) / 2),

  // Binary jump used for visibility switches.
  step: (t) => (t < 1 ? 0 : 1),
};

/** Resolve an easing name (or a custom function) to a callable. */
export function getEase(e) {
  if (typeof e === 'function') return e;
  return Ease[e] || Ease.inOutCubic;
}
