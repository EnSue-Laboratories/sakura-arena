// Geometry for the garden: island columns and every prop, built from
// primitives with baked vertex colours so each prop is a single draw call.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng } from './util.js';

const BOX = new THREE.BoxGeometry(1, 1, 1);
const CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 7);
const CONE = new THREE.ConeGeometry(0.5, 1, 7);
const PYR = new THREE.ConeGeometry(0.5, 1, 4);
const ICO0 = new THREE.IcosahedronGeometry(0.5, 0);
const ICO1 = new THREE.IcosahedronGeometry(0.5, 1);

export const MAT = {
  solid: new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
  water: new THREE.MeshLambertMaterial({ color: '#8fdcef', transparent: true, opacity: 0.78, depthWrite: false }),
  cloud: new THREE.MeshLambertMaterial({ color: '#ffffff', emissive: '#6b5560', flatShading: true }),
};

const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

function paint(geo, color) {
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.set(color);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

/** One coloured, transformed primitive, ready to merge. */
export function piece(src, color, { p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1] } = {}) {
  const g = src.index ? src.toNonIndexed() : src.clone();
  g.deleteAttribute('uv');
  const sc = typeof s === 'number' ? [s, s, s] : s;
  _m.compose(new THREE.Vector3(...p), _q.setFromEuler(_e.set(r[0], r[1], r[2])), new THREE.Vector3(...sc));
  g.applyMatrix4(_m);
  return paint(g, color);
}

export function merge(pieces) {
  const g = mergeGeometries(pieces, false);
  for (const p of pieces) p.dispose();
  return g;
}

function mesh(pieces, { cast = true, receive = false, mat = MAT.solid } = {}) {
  const m = new THREE.Mesh(merge(pieces), mat);
  m.castShadow = cast;
  m.receiveShadow = receive;
  return m;
}

const box = (c, o) => piece(BOX, c, o);
const cyl = (c, o) => piece(CYL, c, o);
const ico = (c, o) => piece(ICO0, c, o);
const ball = (c, o) => piece(ICO1, c, o);

// ---------------------------------------------------------------- island

const GRASS = ['#b4e08a', '#a6d77c'];
const EARTH_TOP = '#d9a58a';
const EARTH_LOW = '#b07a86';
const ROCK_LOW = '#8f6680';
const PETALS = ['#ffc6dc', '#ffa9c9', '#ffe1ec', '#ff8fb8'];

/** A box whose side faces fade from one colour at the top to another at the bottom. */
function column(w, top, bottom, topColor, sideTop, sideBottom) {
  const g = BOX.toNonIndexed();
  g.deleteAttribute('uv');
  g.applyMatrix4(_m.makeScale(w, top - bottom, w));
  g.applyMatrix4(_m.makeTranslation(0, (top + bottom) / 2, 0));
  const pos = g.attributes.position, nor = g.attributes.normal;
  const arr = new Float32Array(pos.count * 3);
  const cTop = new THREE.Color(topColor), cA = new THREE.Color(sideTop), cB = new THREE.Color(sideBottom);
  for (let i = 0; i < pos.count; i++) {
    const c = nor.getY(i) > 0.5 ? cTop : pos.getY(i) > top - 0.01 ? cA : cB;
    arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

/** Height of the pavilion deck (the raised second storey) above the ground. */
export const PAV = 0.85;

/** The ground under one tile. `kind`: 'land' | 'pond' | 'pav' (a pavilion tile standing in the moat). `ring` is the distance from the map edge. */
export function makeColumn(kind, x, y, ring) {
  const r = rng(x * 131 + y * 977 + 7);
  const depth = 0.85 + Math.min(ring, 7) * 0.42 + r() * 0.45;
  const wet = kind !== 'land';
  const top = wet ? -0.42 : 0;
  const topColor = wet ? '#f3e2bd' : GRASS[(x + y) & 1];
  const parts = [column(1, top, -depth, topColor, wet ? '#e6c9a6' : EARTH_TOP, EARTH_LOW)];
  // A narrower chunk underneath, so the underside of the island is ragged.
  const extra = 0.3 + r() * 0.9;
  const w = 0.55 + r() * 0.3;
  const chunk = column(w, -depth, -depth - extra, EARTH_LOW, EARTH_LOW, ROCK_LOW);
  chunk.applyMatrix4(_m.makeTranslation((r() - 0.5) * (1 - w), 0, (r() - 0.5) * (1 - w)));
  parts.push(chunk);
  if (kind === 'pav') {
    // stone plinth rising out of the moat, with a plank deck on top
    parts.push(column(1, PAV - 0.1, -0.42, '#e9dfd2', '#efe6da', '#c9bcab'));
    parts.push(column(1, PAV, PAV - 0.1, (x + y) & 1 ? '#f3dcb2' : '#ecd0a0', '#d9b888', '#d9b888'));
    for (const off of [-0.25, 0.25]) parts.push(box('#dcc092', { p: [off, PAV + 0.002, 0], s: [0.012, 0.004, 1] }));
  }
  if (kind === 'land') {
    // Fallen petals and the odd tuft of grass, baked in.
    const n = Math.floor(r() * 3.2);
    for (let i = 0; i < n; i++) {
      parts.push(box(PETALS[Math.floor(r() * PETALS.length)], {
        p: [(r() - 0.5) * 0.8, 0.008, (r() - 0.5) * 0.8], r: [0, r() * 3, 0], s: [0.09, 0.012, 0.06],
      }));
    }
    if (r() < 0.22) {
      const tx = (r() - 0.5) * 0.7, tz = (r() - 0.5) * 0.7;
      for (let i = 0; i < 3; i++) {
        parts.push(piece(CONE, '#8fcf6c', { p: [tx + (i - 1) * 0.05, 0.06, tz + (r() - 0.5) * 0.05], r: [(r() - 0.5) * 0.5, 0, (r() - 0.5) * 0.5], s: [0.05, 0.13, 0.05] }));
      }
    }
  }
  const m = new THREE.Mesh(merge(parts), MAT.solid);
  m.receiveShadow = true;
  m.castShadow = kind === 'pav';
  return m;
}

const WATER_GEO = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
export function makeWater() {
  const m = new THREE.Mesh(WATER_GEO, MAT.water);
  m.position.y = -0.12;
  m.renderOrder = 1;
  return m;
}

/** Lily pads and a koi for some pond tiles. The koi is returned separately so it can swim. */
export function makePondLife(x, y) {
  const r = rng(x * 53 + y * 389 + 3);
  const g = new THREE.Group();
  const parts = [];
  const pads = r() < 0.55 ? 1 + Math.floor(r() * 2) : 0;
  for (let i = 0; i < pads; i++) {
    const px = (r() - 0.5) * 0.6, pz = (r() - 0.5) * 0.6, s = 0.2 + r() * 0.12;
    parts.push(cyl(i ? '#7cc77a' : '#6dbd72', { p: [px, -0.105, pz], s: [s, 0.02, s], r: [0, r() * 6, 0] }));
    if (r() < 0.5) parts.push(ico('#ffb3d1', { p: [px, -0.07, pz], s: [0.09, 0.07, 0.09] }), ico('#fff3a8', { p: [px, -0.045, pz], s: 0.035 }));
  }
  if (parts.length) g.add(mesh(parts, { cast: false }));
  let koi = null;
  if (r() < 0.42) {
    const white = r() < 0.4;
    koi = mesh([
      ico(white ? '#fff6ee' : '#ff8a3d', { s: [0.09, 0.05, 0.22] }),
      ico(white ? '#ff8a3d' : '#fff6ee', { p: [0, 0.01, 0.04], s: [0.07, 0.045, 0.09] }),
      box(white ? '#fff6ee' : '#ff8a3d', { p: [0, 0, -0.14], r: [0, Math.PI / 4, 0], s: [0.08, 0.02, 0.08] }),
    ], { cast: false });
    koi.userData = { phase: r() * 6.28, radius: 0.18 + r() * 0.12, speed: (r() < 0.5 ? -1 : 1) * (0.5 + r() * 0.5) };
    koi.position.y = -0.24;
    g.add(koi);
  }
  return { group: g, koi };
}

// ---------------------------------------------------------------- props

const BLOSSOM = ['#ffb7d5', '#ff9ec7', '#ffd0e4', '#ff8dbb'];

/** Sakura tree: `trunk` and `canopy` are separate meshes so the canopy can fade when it hides an agent. */
export function makeTree(seed) {
  const r = rng(seed);
  const g = new THREE.Group();
  const h = 0.7 + r() * 0.2;
  const bend = (r() - 0.5) * 0.16;
  g.add(mesh([
    cyl('#8b5a4a', { p: [0, h * 0.3, 0], s: [0.24, h * 0.6, 0.24] }),
    cyl('#9a6753', { p: [bend * 0.5, h * 0.78, 0], r: [0, 0, -bend * 1.5], s: [0.17, h * 0.5, 0.17] }),
    cyl('#9a6753', { p: [0.16, h * 0.86, 0.04], r: [0, 0, -0.9], s: [0.07, 0.32, 0.07] }),
    cyl('#8b5a4a', { p: [-0.15, h * 0.8, -0.05], r: [0, 0, 0.9], s: [0.07, 0.3, 0.07] }),
  ]));
  const blobs = [ico(BLOSSOM[0], { p: [bend, h + 0.34, 0], r: [r(), r(), r()], s: [1.02, 0.82, 1.02] })];
  const n = 5;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + r();
    const d = 0.3 + r() * 0.1, s = 0.5 + r() * 0.2;
    blobs.push(ico(BLOSSOM[1 + (i % 3)], { p: [bend + Math.cos(a) * d, h + 0.16 + r() * 0.3, Math.sin(a) * d], r: [r() * 3, r() * 3, 0], s: [s, s * 0.82, s] }));
  }
  const canopyMat = MAT.solid.clone();
  const canopy = mesh(blobs, { mat: canopyMat });
  g.add(canopy);
  g.rotation.y = r() * Math.PI * 2;
  g.userData = { canopy, canopyMat, top: h + 0.5 };
  return g;
}

export function makeFence(seed) {
  const r = rng(seed);
  const parts = [];
  const e = 0.34;
  const spots = [[-e, -e], [0, -e], [e, -e], [e, 0], [e, e], [0, e], [-e, e], [-e, 0]];
  for (const [px, pz] of spots) {
    const h = 0.6 + r() * 0.16;
    const col = r() < 0.5 ? '#9fd16b' : '#8cc25d';
    parts.push(cyl(col, { p: [px, h / 2, pz], s: [0.11, h, 0.11] }));
    parts.push(cyl('#c9e69a', { p: [px, h + 0.012, pz], s: [0.085, 0.024, 0.085] }));
    parts.push(cyl('#78ad52', { p: [px, h * 0.55, pz], s: [0.122, 0.025, 0.122] }));
  }
  for (const yy of [0.2, 0.44]) {
    parts.push(box('#ecd994', { p: [0, yy, -e], s: [e * 2 + 0.1, 0.045, 0.045] }), box('#ecd994', { p: [0, yy, e], s: [e * 2 + 0.1, 0.045, 0.045] }));
    parts.push(box('#e2cc82', { p: [-e, yy, 0], s: [0.045, 0.045, e * 2 + 0.1] }), box('#e2cc82', { p: [e, yy, 0], s: [0.045, 0.045, e * 2 + 0.1] }));
  }
  const m = mesh(parts);
  m.userData.height = 0.7;
  return m;
}

export function makeBush(seed) {
  const r = rng(seed);
  const parts = [];
  const greens = ['#7fcb7a', '#6ebd70', '#92d688'];
  const n = 7;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + r() * 0.4;
    const d = 0.3 + r() * 0.06, s = 0.36 + r() * 0.12;
    parts.push(ball(greens[i % 3], { p: [Math.cos(a) * d, 0.16 + r() * 0.05, Math.sin(a) * d], r: [r() * 3, r() * 3, 0], s: [s, s * 0.85, s] }));
    const fc = ['#ff9ec7', '#ffffff', '#ffd1e3', '#ffe38a'][Math.floor(r() * 4)];
    parts.push(ico(fc, { p: [Math.cos(a + 0.2) * (d + 0.04), 0.34 + r() * 0.06, Math.sin(a + 0.2) * (d + 0.04)], s: 0.085 }));
    if (r() < 0.6) parts.push(ico('#ffb3d1', { p: [Math.cos(a - 0.3) * (d - 0.1), 0.36, Math.sin(a - 0.3) * (d - 0.1)], s: 0.07 }));
  }
  return mesh(parts);
}

/** Arched garden bridge. `alongX`: the deck runs west-east. */
export function makeBridge(alongX) {
  const parts = [];
  const N = 6;
  const arc = u => 0.02 + 0.13 * Math.sin(Math.PI * u);
  for (let i = 0; i < N; i++) {
    const u = (i + 0.5) / N;
    const slope = Math.atan(0.13 * Math.PI * Math.cos(Math.PI * u));
    parts.push(box(i % 2 ? '#e6b98a' : '#dcaa78', { p: [-0.5 + u, arc(u) - 0.02, 0], r: [0, 0, slope], s: [1 / N + 0.02, 0.06, 0.84] }));
  }
  for (const side of [-0.42, 0.42]) {
    for (const u of [0.04, 0.5, 0.96]) parts.push(box('#e5544c', { p: [-0.5 + u, arc(u) + 0.13, side], s: [0.06, 0.3, 0.06] }));
    for (let i = 0; i < 4; i++) {
      const u = (i + 0.5) / 4;
      const slope = Math.atan(0.13 * Math.PI * Math.cos(Math.PI * u));
      parts.push(box('#f0655c', { p: [-0.5 + u, arc(u) + 0.27, side], r: [0, 0, slope], s: [0.27, 0.045, 0.05] }));
    }
    parts.push(ico('#ffd166', { p: [-0.46, arc(0.04) + 0.31, side], s: 0.08 }), ico('#ffd166', { p: [0.46, arc(0.96) + 0.31, side], s: 0.08 }));
  }
  const m = mesh(parts, { receive: true });
  if (!alongX) m.rotation.y = Math.PI / 2;
  return m;
}

/** Red lacquer edging for a pavilion tile. `open` lists the sides ('n','s','e','w') with no pavilion beyond them. */
export function makePavTrim(open) {
  const parts = [];
  const y = PAV - 0.05, e = 0.5;
  const has = k => open.includes(k);
  if (has('n')) parts.push(box('#e8483f', { p: [0, y, -e], s: [1.06, 0.12, 0.08] }));
  if (has('s')) parts.push(box('#e8483f', { p: [0, y, e], s: [1.06, 0.12, 0.08] }));
  if (has('w')) parts.push(box('#e8483f', { p: [-e, y, 0], s: [0.08, 0.12, 1.06] }));
  if (has('e')) parts.push(box('#e8483f', { p: [e, y, 0], s: [0.08, 0.12, 1.06] }));
  // a lantern post on every outer corner
  for (const [a, b, sx, sz] of [['n', 'w', -1, -1], ['n', 'e', 1, -1], ['s', 'w', -1, 1], ['s', 'e', 1, 1]]) {
    if (!has(a) || !has(b)) continue;
    const px = sx * 0.46, pz = sz * 0.46;
    parts.push(cyl('#e8483f', { p: [px, PAV + 0.22, pz], s: [0.09, 0.56, 0.09] }));
    parts.push(box('#5d2438', { p: [px, PAV + 0.52, pz], s: [0.2, 0.04, 0.2] }));
    parts.push(box('#fff0b8', { p: [px, PAV + 0.62, pz], s: [0.15, 0.16, 0.15] }));
    parts.push(piece(PYR, '#5d2438', { p: [px, PAV + 0.76, pz], r: [0, Math.PI / 4, 0], s: [0.34, 0.12, 0.34] }));
    parts.push(cyl('#c9bcab', { p: [px, -0.1, pz], s: [0.13, 0.7, 0.13] }));
  }
  if (!parts.length) return null;
  return mesh(parts);
}

/** A ladder (a steep stair) from the ground up to the pavilion deck, across one moat tile. It rises towards
 *  (dx, dy), the side the pavilion is on. `built`: the bamboo one an agent puts up, not a permanent one. */
export function makeLadder(dx, dy, built = false) {
  const parts = [];
  const rail = built ? '#8cc25d' : '#e8483f', tread = built ? '#ecd994' : '#f0d9b0', cap = built ? '#c9e69a' : '#ffd166';
  const slope = Math.atan(PAV), len = Math.hypot(1, PAV) + 0.04;
  for (const z of [-0.36, 0.36]) {
    parts.push(box(rail, { p: [0, PAV / 2 + 0.03, z], r: [0, 0, slope], s: [len, 0.09, 0.07] }));
    parts.push(box(rail, { p: [0, PAV / 2 + 0.3, z], r: [0, 0, slope], s: [len, 0.05, 0.05] }));
    for (const u of [0.04, 0.5, 0.96]) parts.push(box(rail, { p: [-0.5 + u, PAV * u + 0.17, z], s: [0.055, 0.3, 0.055] }));
    parts.push(ico(cap, { p: [-0.46, 0.36, z], s: 0.08 }), ico(cap, { p: [0.46, PAV + 0.33, z], s: 0.08 }));
    parts.push(cyl(built ? '#78ad52' : '#c9bcab', { p: [0, -0.02, z], s: [0.08, 0.8, 0.08] }));
  }
  const N = 6;
  for (let i = 0; i < N; i++) {
    const u = (i + 0.5) / N;
    parts.push(box(i % 2 ? tread : (built ? '#e2cc82' : '#e6c898'), { p: [-0.5 + u, PAV * u - 0.01, 0], s: [1 / N + 0.01, 0.05, 0.7] }));
  }
  const m = mesh(parts, { receive: true });
  m.rotation.y = Math.atan2(-dy, dx);
  return m;
}

/** A shrine gate: a small torii at the back of the tile with a glowing doorway in its pair's colour. */
export function makeGate(color) {
  const g = new THREE.Group();
  const parts = [box('#f7f1e8', { p: [0, 0.02, 0], s: [0.94, 0.04, 0.94] })];
  const z = -0.34;
  for (const x of [-0.37, 0.37]) {
    parts.push(cyl('#d8cfc2', { p: [x, 0.05, z], s: [0.17, 0.1, 0.17] }));
    parts.push(cyl('#e8483f', { p: [x, 0.58, z], s: [0.1, 1.06, 0.1] }));
  }
  parts.push(box('#e8483f', { p: [0, 0.9, z], s: [0.88, 0.07, 0.07] }));
  parts.push(box('#e8483f', { p: [0, 1.1, z], s: [1.02, 0.07, 0.1] }));
  parts.push(box('#5d2438', { p: [0, 1.17, z], s: [1.14, 0.07, 0.14] }));
  parts.push(box('#ffd166', { p: [0, 1.0, z], s: [0.1, 0.13, 0.05] }));
  g.add(mesh(parts, { receive: true }));
  const tex = portalTexture();
  const doorMat = new THREE.MeshBasicMaterial({ map: tex, color, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide });
  const door = new THREE.Mesh(new THREE.PlaneGeometry(0.64, 0.82), doorMat);
  door.position.set(0, 0.47, z);
  door.renderOrder = 3;
  const ringMat = new THREE.MeshBasicMaterial({ map: tex, color, transparent: true, opacity: 0.9, depthWrite: false });
  const ring = new THREE.Mesh(new THREE.PlaneGeometry(0.86, 0.86).rotateX(-Math.PI / 2), ringMat);
  ring.position.y = 0.048;
  ring.renderOrder = 3;
  g.add(door, ring);
  g.userData = { door, doorMat, ring, ringMat };
  return g;
}

/** A team's base: a little shrine house with lanterns on a stone plinth, and a banner on a pole. `roof` is separate so it can be knocked askew. */
export function makeBase(c) {
  const g = new THREE.Group();
  const walls = '#fff6e6';
  const parts = [
    box('#d8cfc2', { p: [0, 0.06, 0], s: [0.96, 0.12, 0.96] }),
    box('#efe7dc', { p: [0, 0.16, 0], s: [0.8, 0.08, 0.8] }),
    box(walls, { p: [0, 0.46, 0], s: [0.56, 0.52, 0.52] }),
    box(c.dark, { p: [0, 0.22, 0], s: [0.6, 0.05, 0.56] }),
    // doorway with a team-colour curtain, facing the camera
    box('#5d2438', { p: [0, 0.4, 0.262], s: [0.3, 0.38, 0.02] }),
    box(c.main, { p: [-0.075, 0.5, 0.275], s: [0.14, 0.17, 0.02] }), box(c.main, { p: [0.075, 0.5, 0.275], s: [0.14, 0.17, 0.02] }),
    box(c.soft, { p: [0, 0.5, 0.288], s: [0.07, 0.07, 0.01] }),
  ];
  for (const x of [-0.27, 0.27]) for (const z of [-0.25, 0.25]) parts.push(box('#e8483f', { p: [x, 0.46, z], s: [0.06, 0.54, 0.06] }));
  // two stone lanterns in front
  for (const x of [-0.37, 0.37]) {
    parts.push(cyl('#c9bcab', { p: [x, 0.25, 0.37], s: [0.07, 0.26, 0.07] }), box('#fff0b8', { p: [x, 0.42, 0.37], s: [0.12, 0.1, 0.12] }));
    parts.push(piece(PYR, '#8f8577', { p: [x, 0.52, 0.37], r: [0, Math.PI / 4, 0], s: [0.26, 0.1, 0.26] }));
  }
  // banner pole at the back
  parts.push(cyl('#f2e6d0', { p: [0.36, 0.9, -0.36], s: [0.045, 1.6, 0.045] }), ico('#ffd166', { p: [0.36, 1.72, -0.36], s: 0.09 }));
  parts.push(box(c.main, { p: [0.2, 1.46, -0.36], s: [0.3, 0.34, 0.02] }), box(c.soft, { p: [0.2, 1.46, -0.348], s: [0.12, 0.12, 0.01] }));
  g.add(mesh(parts, { receive: true }));
  const roof = mesh([
    piece(PYR, c.main, { p: [0, 0.93, 0], r: [0, Math.PI / 4, 0], s: [1.3, 0.4, 1.3] }),
    box(c.dark, { p: [0, 0.73, 0], s: [0.86, 0.045, 0.86] }),
    ico('#ffd166', { p: [0, 1.13, 0], s: 0.1 }),
  ]);
  g.add(roof);
  g.userData = { roof, top: 1.8 };
  return g;
}

/** What is left of a destroyed base: low rubble an agent can walk over. */
export function makeRubble(c, seed) {
  const r = rng(seed);
  const parts = [box('#cfc5b6', { p: [0, 0.035, 0], r: [0, 0.2, 0], s: [0.9, 0.07, 0.86] })];
  for (let i = 0; i < 9; i++) {
    const a = r() * 6.28, d = 0.18 + r() * 0.26, col = [c.main, c.dark, '#fff6e6', '#e8483f', '#c9bcab'][i % 5];
    parts.push(box(col, { p: [Math.cos(a) * d, 0.09 + r() * 0.05, Math.sin(a) * d], r: [r() - 0.5, r() * 3, r() - 0.5], s: [0.12 + r() * 0.2, 0.05 + r() * 0.05, 0.08 + r() * 0.08] }));
  }
  parts.push(box('#e8483f', { p: [-0.3, 0.16, -0.3], r: [0, 0, 0.35], s: [0.06, 0.3, 0.06] }));
  parts.push(cyl('#f2e6d0', { p: [0.1, 0.09, -0.34], r: [0, 0.4, Math.PI / 2 - 0.1], s: [0.045, 0.7, 0.045] }));
  parts.push(box('#6e6259', { p: [0.05, 0.075, 0.05], r: [0, 0.7, 0], s: [0.3, 0.012, 0.3] }));
  return mesh(parts, { receive: true });
}

/** The flag: a pole with a three-part pennant that can wave, and a fuse at the top. */
export function makeFlag() {
  const g = new THREE.Group();
  g.add(mesh([
    cyl('#fff6e6', { p: [0, 0.6, 0], s: [0.045, 1.2, 0.045] }),
    cyl('#ffd166', { p: [0, 0.03, 0], s: [0.1, 0.06, 0.1] }),
    ico('#ffd166', { p: [0, 1.22, 0], s: 0.1 }),
    cyl('#5d2438', { p: [0.03, 1.31, 0], r: [0, 0, -0.5], s: [0.022, 0.13, 0.022] }),
  ]));
  const clothMat = new THREE.MeshLambertMaterial({ color: '#ff5f9a', side: THREE.DoubleSide });
  const segs = [];
  let parent = g;
  for (let i = 0; i < 3; i++) {
    const w = 0.2, h = 0.4 - i * 0.07;
    const geo = new THREE.BoxGeometry(w, h, 0.014).translate(w / 2, 0, 0);
    const seg = new THREE.Mesh(geo, clothMat);
    seg.castShadow = true;
    seg.position.set(i ? 0.2 : 0.02, i ? 0 : 0.96, 0);
    parent.add(seg);
    segs.push(seg);
    parent = seg;
  }
  const mark = new THREE.Mesh(new THREE.CircleGeometry(0.075, 5), new THREE.MeshBasicMaterial({ color: '#fff3c4', side: THREE.DoubleSide }));
  mark.position.set(0.12, 0, 0.009);
  const mark2 = mark.clone(); mark2.position.z = -0.009;
  segs[0].add(mark, mark2);
  g.userData = { segs, clothMat };
  return g;
}

/** Where the flag stands when nobody has it: a low stone socket with a gold ring. */
export function makeFlagStand() {
  return mesh([
    cyl('#d8cfc2', { p: [0, 0.035, 0], s: [0.62, 0.07, 0.62] }),
    cyl('#ffd166', { p: [0, 0.075, 0], s: [0.4, 0.02, 0.4] }),
    cyl('#efe7dc', { p: [0, 0.09, 0], s: [0.2, 0.05, 0.2] }),
  ], { cast: false, receive: true });
}

export function makeMochi() {
  return mesh([
    ball('#ffc4d8', { p: [0, 0.1, 0], s: [0.3, 0.2, 0.3] }),
    ball('#86c46c', { p: [0, 0.07, 0], r: [0, 0, 0.12], s: [0.325, 0.1, 0.2] }),
    ico('#ffffff', { p: [0.05, 0.19, 0.05], s: [0.06, 0.02, 0.05] }),
  ]);
}

export function makePetalPile(amount, seed) {
  const r = rng(seed);
  const parts = [];
  const n = Math.max(1, Math.min(6, amount)) * 2 + 1;
  for (let i = 0; i < n; i++) {
    const a = r() * 6.28, d = r() * 0.16 * Math.sqrt(n / 4);
    parts.push(ico(PETALS[i % PETALS.length], { p: [Math.cos(a) * d, 0.035 + (i / n) * 0.11, Math.sin(a) * d], r: [r() - 0.5, r() * 6, r() - 0.5], s: [0.17, 0.05, 0.12] }));
  }
  return mesh(parts);
}

export function makeRocket() {
  const m = mesh([
    cyl('#ff6f91', { p: [0, 0.1, 0], s: [0.15, 0.1, 0.15] }),
    cyl('#fff4f7', { p: [0, 0.2, 0], s: [0.15, 0.1, 0.15] }),
    cyl('#ff6f91', { p: [0, 0.3, 0], s: [0.15, 0.1, 0.15] }),
    piece(CONE, '#ffd166', { p: [0, 0.42, 0], s: [0.19, 0.16, 0.19] }),
    box('#b88a5a', { p: [0.08, 0.06, 0], s: [0.025, 0.36, 0.025] }),
    cyl('#6b4a3a', { p: [-0.05, 0.4, 0], r: [0, 0, 0.7], s: [0.02, 0.14, 0.02] }),
  ]);
  return m;
}

/** A toy mallet for bonking. The handle runs along -Y so it extends an arm. */
export function makeMallet() {
  return mesh([
    cyl('#f2c48d', { p: [0, -0.2, 0], s: [0.045, 0.34, 0.045] }),
    cyl('#ff7fae', { p: [0, -0.4, 0], r: [Math.PI / 2, 0, 0], s: [0.2, 0.3, 0.2] }),
    cyl('#fff0f5', { p: [0, -0.4, 0.16], r: [Math.PI / 2, 0, 0], s: [0.21, 0.03, 0.21] }),
    cyl('#fff0f5', { p: [0, -0.4, -0.16], r: [Math.PI / 2, 0, 0], s: [0.21, 0.03, 0.21] }),
  ]);
}

export function makePetalShot() {
  const m = mesh([
    ico('#ff7fb0', { s: [0.13, 0.09, 0.24] }),
    ico('#ffd6e6', { p: [0, 0, 0.06], s: [0.08, 0.06, 0.12] }),
  ], { cast: false });
  return m;
}

export function makeCloud(seed) {
  const r = rng(seed);
  const parts = [];
  const n = 4 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const s = 1.1 + r() * 1.2;
    parts.push(ball('#ffffff', { p: [(i - n / 2) * 0.95 + r() * 0.4, r() * 0.4, (r() - 0.5) * 0.9], s: [s, s * 0.62, s * 0.9] }));
  }
  return mesh(parts, { cast: false, mat: MAT.cloud });
}

/** A small far-away islet with a tree, for depth. */
export function makeIslet(seed) {
  const r = rng(seed);
  const g = new THREE.Group();
  const w = 1.6 + r() * 1.4;
  g.add(mesh([
    piece(CYL, '#b9e28f', { p: [0, 0, 0], s: [w * 2, 0.25, w * 2] }),
    piece(CONE, '#c79a8e', { p: [0, -0.12 - w * 0.75, 0], r: [Math.PI, 0, 0], s: [w * 1.9, w * 1.5, w * 1.9] }),
  ], { cast: false }));
  const t = makeTree(seed + 5);
  t.scale.setScalar(1.3 + r() * 0.6);
  t.position.set((r() - 0.5) * w * 0.6, 0.12, (r() - 0.5) * w * 0.6);
  t.traverse(o => { o.castShadow = false; });
  g.add(t);
  return g;
}

// ---------------------------------------------------------------- textures

/** Sprite sheet for particles: soft dot, petal, star, ring (one row, four cells). */
export function particleAtlas() {
  const S = 64;
  const c = document.createElement('canvas');
  c.width = S * 4; c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.strokeStyle = '#fff';
  // dot
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.55, 'rgba(255,255,255,0.9)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, S, S);
  // petal
  g.fillStyle = '#fff';
  g.save(); g.translate(S * 1.5, S / 2);
  g.beginPath(); g.moveTo(0, -26); g.bezierCurveTo(22, -14, 20, 16, 4, 26); g.lineTo(0, 20); g.lineTo(-4, 26); g.bezierCurveTo(-20, 16, -22, -14, 0, -26); g.fill();
  g.restore();
  // star
  g.save(); g.translate(S * 2.5, S / 2);
  g.beginPath();
  for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2 - Math.PI / 2, rr = i % 2 ? 11 : 28; g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); }
  g.closePath(); g.fill(); g.restore();
  // ring
  g.lineWidth = 5; g.beginPath(); g.arc(S * 3.5, S / 2, 24, 0, Math.PI * 2); g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

/** The mat under a base: the 3x3 zone where its team heals, respawns and scores. White, tinted by the material. */
export function zoneTexture() {
  const S = 192, cell = S / 3;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(255,255,255,0.34)';
  g.beginPath(); g.roundRect(3, 3, S - 6, S - 6, 16); g.fill();
  g.strokeStyle = 'rgba(255,255,255,1)'; g.lineWidth = 6;
  g.beginPath(); g.roundRect(5, 5, S - 10, S - 10, 14); g.stroke();
  g.lineWidth = 2; g.setLineDash([5, 7]); g.strokeStyle = 'rgba(255,255,255,0.75)';
  for (let i = 1; i < 3; i++) { g.beginPath(); g.moveTo(i * cell, 10); g.lineTo(i * cell, S - 10); g.moveTo(10, i * cell); g.lineTo(S - 10, i * cell); g.stroke(); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

let _portal = null;
/** Soft rings for a gate's doorway and the mark on the ground. White, tinted by the material. */
export function portalTexture() {
  if (_portal) return _portal;
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(S / 2, S / 2, 4, S / 2, S / 2, S / 2);
  grad.addColorStop(0, 'rgba(255,255,255,0.95)'); grad.addColorStop(0.45, 'rgba(255,255,255,0.5)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, S, S);
  g.strokeStyle = 'rgba(255,255,255,0.95)';
  for (const [rad, lw] of [[50, 5], [36, 3], [22, 2.5]]) { g.lineWidth = lw; g.beginPath(); g.arc(S / 2, S / 2, rad, 0, Math.PI * 2); g.stroke(); }
  _portal = new THREE.CanvasTexture(c);
  _portal.colorSpace = THREE.SRGBColorSpace;
  return _portal;
}

/** Warning mat under a firework: the nine tiles it will hit. */
export function blastTexture() {
  const S = 192, cell = S / 3;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
    g.fillStyle = 'rgba(255,92,120,0.42)';
    g.strokeStyle = 'rgba(255,60,100,0.95)';
    g.lineWidth = 3;
    const px = x * cell + 4, py = y * cell + 4, w = cell - 8;
    g.beginPath(); g.roundRect(px, py, w, w, 9); g.fill(); g.stroke();
  }
  g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 4;
  g.beginPath(); g.arc(S / 2, S / 2, cell * 0.3, 0, Math.PI * 2); g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
