// Small shared helpers: maths, easing, deterministic noise, DOM.

export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;

export const ease = {
  linear: t => t,
  in: t => t * t,
  out: t => 1 - (1 - t) * (1 - t),
  outCubic: t => 1 - Math.pow(1 - t, 3),
  inOut: t => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  outBack: t => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
  outBounce: t => {
    const n = 7.5625, d = 2.75;
    if (t < 1 / d) return n * t * t;
    if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75;
    if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375;
    return n * (t -= 2.625 / d) * t + 0.984375;
  },
};

/** Deterministic 0..1 noise from integer coordinates, so the island looks the same every time. */
export function hash(x, y, s = 0) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(s | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** A tiny seeded generator for building props. */
export function rng(seed) {
  let s = (seed | 0) || 1;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}

export const $ = (sel, root = document) => root.querySelector(sel);

export function fmtCost(usd) {
  if (!usd) return '$0';
  return usd < 0.1 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

export function shortModel(model) {
  return String(model || '').replace(/^[^/]+\//, '');
}

/** Team colour keys from the replay header to CSS/3D colours. The five roster colours are kept apart in
 *  both hue and lightness, so they still read at the size of a capture pip: sky blue and deep indigo differ
 *  mostly in lightness, pinkish purple and indigo in both. Unknown keys fall back to a neutral grey. */
const TEAM_COLORS = {
  orange: { main: '#ff8a3d', soft: '#ffe7d6', dark: '#c4560f' },
  green: { main: '#2fbf87', soft: '#d6f6e8', dark: '#127a54' },
  blue: { main: '#3fa9f5', soft: '#d9eeff', dark: '#136aa8' },
  purple: { main: '#b86fe6', soft: '#f3e3ff', dark: '#8038ba' },
  indigo: { main: '#3a3fbd', soft: '#dfe1fa', dark: '#272b85' },
  red: { main: '#f0566a', soft: '#ffe0e5', dark: '#b3243a' },
  yellow: { main: '#f2b632', soft: '#fff1cc', dark: '#a87a08' },
};
const NEUTRAL = { main: '#8a8f98', soft: '#eceef1', dark: '#555b66' };
export function teamColor(key) {
  return TEAM_COLORS[key] ?? NEUTRAL;
}
