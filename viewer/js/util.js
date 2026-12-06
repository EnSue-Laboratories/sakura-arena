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

/** Team colour keys from the replay header to CSS/3D colours. The eight colours a match can show (five for
 *  the model teams, three for guest teams) are kept apart in both hue and lightness, so they still read at
 *  the size of a capture pip: sky blue, deep teal and deep indigo differ mostly in lightness; orange, the
 *  red-leaning coral and the dark gold differ in hue and lightness. Unknown keys fall back to a neutral grey. */
const TEAM_COLORS = {
  orange: { main: '#ff8a3d', soft: '#ffe7d6', dark: '#c4560f' },
  green: { main: '#2fbf87', soft: '#d6f6e8', dark: '#127a54' },
  blue: { main: '#3fa9f5', soft: '#d9eeff', dark: '#136aa8' },
  purple: { main: '#b86fe6', soft: '#f3e3ff', dark: '#8038ba' },
  indigo: { main: '#3a3fbd', soft: '#dfe1fa', dark: '#272b85' },
  // guest teams, in the order they are created
  teal: { main: '#087f86', soft: '#d2f0f1', dark: '#05575c' },
  coral: { main: '#d8404f', soft: '#ffe1e3', dark: '#9c2130' },
  gold: { main: '#a67f00', soft: '#fbefc2', dark: '#6e5300' },
  red: { main: '#f0566a', soft: '#ffe0e5', dark: '#b3243a' },
  yellow: { main: '#f2b632', soft: '#fff1cc', dark: '#a87a08' },
};
const NEUTRAL = { main: '#8a8f98', soft: '#eceef1', dark: '#555b66' };
export function teamColor(key) {
  return TEAM_COLORS[key] ?? NEUTRAL;
}

// ---- where a team sits: team ids are compass points ('nw', 'ne', 'se', 'sw' on the corner map; 'nne', 'ene', ... on the ring map)

const WINDS = ['n', 'nne', 'ne', 'ene', 'e', 'ese', 'se', 'sse', 's', 'ssw', 'sw', 'wsw', 'w', 'wnw', 'nw', 'nnw'];
const WIND_WORD = { n: 'north', e: 'east', s: 'south', w: 'west' };
/** A team id as a clockwise angle from north, in radians; null for an id that is not a compass point. */
export function seatAngle(id) {
  const i = WINDS.indexOf(id);
  return i < 0 ? null : (i * Math.PI) / 8;
}
/** 'nw' -> "north-west", 'nne' -> "north-north-east". */
export function seatName(id) {
  return WINDS.includes(id) ? [...id].map(c => WIND_WORD[c]).join('-') : String(id ?? '');
}

// ---- who an agent is (AgentInfo.name / kind / avatarImage; all three are absent in older replays)

/** What to call an agent on screen: the name a guest chose, otherwise its id. */
export const agentName = a => (typeof a?.name === 'string' && a.name.trim()) || a?.id || '';
/** True when the agent has a name of its own, so the id is shown beside it. */
export const isNamed = a => !!a && agentName(a) !== a.id;
/** "Rex (X1)" for a named agent, otherwise just the id: other agents and the chat refer to ids. */
export const agentLabel = a => (isNamed(a) ? `${agentName(a)} (${a.id})` : a?.id ?? '');
/** 'model' (an LLM the game calls), 'guest' (an outside agent in an open seat) or 'bot' (scripted). */
export const agentKind = a => (a?.kind === 'guest' || a?.kind === 'bot' ? a.kind : 'model');
/** The words that go where the model name goes. */
export const agentModel = a => (agentKind(a) === 'guest' ? 'guest agent' : shortModel(a?.model));
export const KIND_ICON = { guest: ['guest', 'guest agent: an outside agent playing through an open seat'], bot: ['bot', 'scripted bot'] };

/** A guest's own picture, as a path on the game server. It is untrusted: only ever an image source or a
 *  texture, and only when it is exactly a file under /avatars/. Anything else counts as no picture. */
export function avatarUrl(a) {
  const u = a?.avatarImage;
  return typeof u === 'string' && /^\/avatars\/[\w.-]+\.(png|jpe?g|gif|webp)$/i.test(u) ? u : null;
}
