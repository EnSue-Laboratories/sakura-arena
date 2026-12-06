// The 3D garden: renderer, camera, island tiles, props, bases, gates, the
// flag, pickups, fireworks, characters and the labels floating over them.
// The director (director.js) drives it through the small API below; `snap`
// puts everything exactly where a frame says it is.

import * as THREE from 'three';
import * as B from './build.js';
import { Particles, Fx } from './particles.js';
import { Character } from './characters.js';
import { clamp, lerp, ease, hash, el, teamColor, agentName, isNamed, avatarUrl } from './util.js';
import { icon, svg } from './icons.js';

const DEG = Math.PI / 180;
const PAV = B.PAV;
const WET = t => t === '~' || t === '=' || t === 'L';
const N4 = [[0, -1, 'n'], [0, 1, 's'], [1, 0, 'e'], [-1, 0, 'w']];
/** One colour per gate pair: partners glow alike. */
export const GATE_COLORS = ['#22cfe0', '#ffc933', '#ff6fd1', '#9dff6a'];
const GATE_NAMES = ['A', 'B', 'C', 'D'];

// daylight, and the dusk that falls in overtime
const SKY = {
  day: { hemiTop: new THREE.Color('#fff1f6'), hemiLow: new THREE.Color('#f7b9cd'), sun: new THREE.Color('#fff6ea'), fog: new THREE.Color('#ffd3e2') },
  dusk: { hemiTop: new THREE.Color('#ffe6da'), hemiLow: new THREE.Color('#f2a6a2'), sun: new THREE.Color('#ffc9a2'), fog: new THREE.Color('#ffbfae') },
};
const FLAG_COLD = new THREE.Color('#ff5f9a'), FLAG_WARM = new THREE.Color('#ff8a1f'), FLAG_HOT = new THREE.Color('#ff2a2a');

class Timeline {
  constructor() { this.cues = []; this.t = 0; this.duration = 0; this.active = false; }
  clear() { this.cues.length = 0; this.t = 0; this.duration = 0; this.active = false; }
  add(t0, dur, cue) {
    this.cues.push({ t0, dur: Math.max(dur, 1e-4), s: 0, ...cue });
    this.duration = Math.max(this.duration, t0 + dur);
    return t0 + dur;
  }
  /** Returns true when every cue has finished. */
  update(dt) {
    this.t += dt;
    for (const c of this.cues) {
      if (c.s === 2 || this.t < c.t0) continue;
      if (c.s === 0) { c.s = 1; c.start?.(); }
      const k = clamp((this.t - c.t0) / c.dur);
      c.update?.(k);
      if (k >= 1) { c.s = 2; c.end?.(); }
    }
    return this.t >= this.duration;
  }
}

export class World {
  constructor(canvas, overlay) {
    this.canvas = canvas;
    this.overlay = overlay;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.setClearColor(0x000000, 0);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog('#ffd3e2', 50, 130);
    this.camera = new THREE.PerspectiveCamera(26, 1, 1, 300);
    this.cam = { az: 0, el: 51 * DEG, zoom: 1, dist: 30, shake: 0 };
    this.insets = { top: 0, right: 0, bottom: 0, left: 0 };

    this.hemi = new THREE.HemisphereLight('#fff1f6', '#f7b9cd', 1.55);
    this.scene.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight('#fff6ea', 2.3);
    sun.position.set(-7, 15, 8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    this.scene.add(sun, sun.target);

    this.island = new THREE.Group();
    this.scene.add(this.island);
    this.things = new THREE.Group(); // pickups, fireworks, projectiles, the flag
    this.scene.add(this.things);
    this.particles = new Particles(3500);
    this.scene.add(this.particles.points);
    this.fx = new Fx(this.particles);

    this.blastTex = B.blastTexture();
    this.blastGeo = new THREE.PlaneGeometry(3, 3).rotateX(-Math.PI / 2);
    this.zoneTex = B.zoneTexture();

    this._buildSky();

    this.size = 0;
    this.half = 0;
    this.tiles = [];
    this.grid = null;
    this.chars = new Map();
    this.plates = new Map();
    this.piles = new Map();
    this.fireworks = new Map();
    this.bases = new Map();   // team id -> base record
    this.gates = new Map();   // "x,y" -> gate record
    this.flag = null;
    this.transients = new Set();
    this.pops = [];
    this.timeline = new Timeline();
    this.timeScale = 1;
    this.time = 0;
    this.overtime = false;
    this.dusk = 0;
    this.onTickDone = null;
    this.textStack = new Map();
    this.floatLog = [];
    this.v = new THREE.Vector3();
    this.petalClock = 0;
    this.running = false;
    this._bindControls();
  }

  // ------------------------------------------------------------ set-up

  _buildSky() {
    this.clouds = [];
    const spots = [[-19, -7, -17, 1.5], [17, -9, -19, 1.9], [-22, -5, 4, 1.3], [23, -6, 2, 1.5], [0, -12, -26, 2.4], [-9, -13, 17, 1.7], [12, -14, 16, 1.4], [28, -3, -10, 1.2], [-29, -2, -8, 1.3]];
    spots.forEach(([x, y, z, s], i) => {
      const c = B.makeCloud(40 + i);
      c.position.set(x, y, z);
      c.scale.setScalar(s);
      c.userData = { x, speed: 0.12 + hash(i, 3) * 0.15, phase: hash(i, 9) * 6 };
      this.scene.add(c);
      this.clouds.push(c);
    });
    this.islets = [];
    [[-21, -4.5, -15], [20, -6, -17], [-24, -8, 7], [25, -9, 6]].forEach(([x, y, z], i) => {
      const g = B.makeIslet(70 + i * 3);
      g.position.set(x, y, z);
      g.userData = { y, phase: i * 1.7 };
      this.scene.add(g);
      this.islets.push(g);
    });
  }

  /** Builds characters and plates for a match. The island itself is built from the first frame. */
  setHeader(header) {
    this.clearMatch();
    this.header = header;
    this.cfg = header.config;
    this.size = header.config.size;
    this.half = (this.size - 1) / 2;
    this.teamInfo = Object.fromEntries(header.teams.map(t => [t.id, t]));
    const sc = this.sun.shadow.camera, reach = this.size * 0.78;
    sc.left = -reach; sc.right = reach; sc.top = reach; sc.bottom = -reach; sc.near = 1; sc.far = 46;
    sc.updateProjectionMatrix();
    for (const info of header.agents) {
      const colors = teamColor(this.teamInfo[info.team]?.color);
      const ch = new Character(info, colors);
      this.chars.set(info.id, ch);
      this.scene.add(ch.root);
      // A named agent's plate leads with its name (and its own picture, if it brought one); the id stays beside it.
      const named = isNamed(info), picture = avatarUrl(info);
      const plate = el('div', `plate${info.role === 'leader' ? ' leader' : ''}${info.speed > 1 ? ' runner' : ''}${named ? ' named' : ''}`);
      plate.style.setProperty('--team', colors.main);
      plate.style.setProperty('--team-dark', colors.dark);
      plate.style.setProperty('--team-soft', colors.soft);
      plate.innerHTML = `<span class="pname"></span><span class="pid"></span><span class="pflag">${svg('flag', 'carrying the flag')}</span><span class="pst"></span><span class="psay"></span><span class="php"><i></i></span>`;
      if (picture) { const img = el('img', 'ppic'); img.alt = ''; img.src = picture; img.addEventListener('error', () => img.remove()); plate.prepend(img); }
      if (named) plate.querySelector('.pname').textContent = agentName(info); else plate.querySelector('.pname').remove();
      plate.querySelector('.pid').textContent = info.id;
      if (info.role === 'leader') plate.querySelector('.pid').append(icon('star', 'leader'));
      if (info.speed > 1) plate.querySelector('.pid').append(icon('runner', 'runner: moves two tiles a tick'));
      this.overlay.append(plate);
      this.plates.set(info.id, { root: plate, st: plate.querySelector('.pst'), hp: plate.querySelector('.php > i'), state: '', hpv: -1 });
    }
    for (let y = 0; y < this.size; y++) {
      const row = [];
      for (let x = 0; x < this.size; x++) {
        const group = new THREE.Group();
        group.position.set(x - this.half, 0, y - this.half);
        this.island.add(group);
        row.push({ x, y, ring: Math.min(x, y, this.size - 1 - x, this.size - 1 - y), type: null, kind: null, h: 0, group, base: null, water: null, life: null, koi: null, prop: null });
      }
      this.tiles.push(row);
    }
    this.fitCamera();
  }

  clearMatch() {
    this.timeline.clear();
    for (const ch of this.chars.values()) this.scene.remove(ch.root);
    this.chars.clear();
    for (const p of this.plates.values()) p.root.remove();
    this.plates.clear();
    for (const row of this.tiles) for (const t of row) this.island.remove(t.group);
    this.tiles = [];
    for (const p of this.piles.values()) this.things.remove(p.obj);
    this.piles.clear();
    for (const f of this.fireworks.values()) this.things.remove(f.group);
    this.fireworks.clear();
    for (const b of this.bases.values()) { this.island.remove(b.zone); b.zoneMat.dispose(); b.chip.remove(); }
    this.bases.clear();
    for (const g of this.gates.values()) g.chip.remove();
    this.gates.clear();
    if (this.flag) { this.flag.obj.parent?.remove(this.flag.obj); this.things.remove(this.flag.stand, this.flag.zone); this.flag.chip.remove(); this.flag = null; }
    this._clearTransients();
    this.particles.clear();
    this.overlay.querySelectorAll('.float').forEach(n => n.remove());
    this.grid = null;
    this.header = null;
    this.indexed = false;
    this.setOvertime(false);
    this.dusk = 0;
  }

  _clearTransients() {
    for (const o of this.transients) o.parent?.remove(o);
    this.transients.clear();
    this.pops.length = 0;
  }

  /** Things that never move during a match: bases, gates, the flag's home. Read from whichever frame comes first. */
  _index(frame) {
    this.indexed = true;
    this.grid = frame.grid;
    for (const b of frame.bases ?? []) {
      const info = this.teamInfo[b.team];
      const colors = teamColor(info?.color);
      const zoneMat = new THREE.MeshBasicMaterial({ map: this.zoneTex, color: colors.main, transparent: true, opacity: 0.85, depthWrite: false });
      const zone = new THREE.Mesh(this.blastGeo, zoneMat);
      zone.position.set(b.x - this.half, 0.03, b.y - this.half);
      zone.renderOrder = 2;
      this.island.add(zone);
      const chip = el('div', 'base-chip');
      chip.style.setProperty('--team', colors.main); chip.style.setProperty('--team-dark', colors.dark); chip.style.setProperty('--team-soft', colors.soft);
      chip.innerHTML = `<b></b><span class="bhp"><i></i></span><em></em><span class="bwait"></span>`;
      chip.querySelector('b').append(icon('base'), ` ${info?.tag ?? ''}`);
      this.overlay.append(chip);
      this.bases.set(b.team, { id: b.id, team: b.team, tag: info?.tag ?? '', x: b.x, y: b.y, hp: b.hp, maxHp: b.maxHp, standing: b.standing, colors, zone, zoneMat, chip, bar: chip.querySelector('.bhp > i'), num: chip.querySelector('em'), wait: chip.querySelector('.bwait'), waitKey: '', obj: null, shake: 0, shown: '' });
    }
    // each agent's home direction follows from where its team's base stands, whatever the map
    for (const ch of this.chars.values()) { const b = this.bases.get(ch.info.team); if (b) ch.setHome(b.x - this.half, b.y - this.half); }
    const pairs = new Map();
    for (const g of frame.gates ?? []) {
      const a = `${g.x},${g.y}`, b = `${g.to[0]},${g.to[1]}`;
      const pk = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (!pairs.has(pk)) pairs.set(pk, pairs.size);
      const pair = pairs.get(pk);
      const color = GATE_COLORS[pair % GATE_COLORS.length];
      const chip = el('div', 'gate-chip');
      chip.style.setProperty('--gate', color);
      chip.innerHTML = `${svg('gate')}<b>${GATE_NAMES[pair % GATE_NAMES.length]}</b><span class="gcd"></span>`;
      this.overlay.append(chip);
      this.gates.set(a, { x: g.x, y: g.y, to: g.to, pair, name: GATE_NAMES[pair % GATE_NAMES.length], color, cooldown: g.cooldown, obj: null, chip, cd: chip.querySelector('.gcd'), shown: -1 });
    }
    // the flag stands in the middle of the pavilion
    let sx = 0, sy = 0, n = 0;
    frame.grid.forEach((row, y) => { for (let x = 0; x < row.length; x++) if (row[x] === 'P') { sx += x; sy += y; n++; } });
    const spawn = n ? [Math.round(sx / n), Math.round(sy / n)] : [Math.round(this.half), Math.round(this.half)];
    const obj = B.makeFlag();
    const stand = B.makeFlagStand();
    const zoneMat = new THREE.MeshBasicMaterial({ map: this.blastTex, transparent: true, opacity: 0, depthWrite: false });
    const zone = new THREE.Mesh(this.blastGeo, zoneMat);
    zone.renderOrder = 3; zone.visible = false;
    this.things.add(stand, zone);
    const chip = el('div', 'flag-chip');
    chip.innerHTML = `<span class="ffuse">${svg('fuse', 'fuse')}<span class="fsegs"></span><b></b></span><span class="fret">${svg('timer', 'returns to the pavilion')}<b></b></span>`;
    const segs = chip.querySelector('.fsegs');
    for (let i = 0; i < (this.cfg.flagFuse ?? 0); i++) segs.append(el('i'));
    chip.hidden = true;
    this.overlay.append(chip);
    this.flag = { obj, stand, zone, zoneMat, chip, spawn, carrier: null, x: spawn[0], y: spawn[1], heat: 0, heatTeam: null, idle: 0, resting: 'stand', shown: '', sparkClock: 0, pos: new THREE.Vector3() };
  }

  // ------------------------------------------------------------ camera

  setInsets(insets) {
    // During a video export the framing is fixed; remember the page's margins for afterwards.
    if (this.saved) { this.saved.insets = insets; return; }
    this.insets = insets;
    this.resize();
  }

  resize() {
    const ex = this.exportSize;
    const w = ex ? ex.w : this.canvas.clientWidth || window.innerWidth, h = ex ? ex.h : this.canvas.clientHeight || window.innerHeight;
    this.W = w; this.H = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.particles.mat.uniforms.uScale.value = (h * this.renderer.getPixelRatio() * 0.5) / Math.tan((this.camera.fov * DEG) / 2);
    this.fitCamera();
  }

  /** Video export renders at a fixed size with its own HUD margins and the default camera. */
  beginExport(w, h, insets) {
    this.saved = { insets: this.insets, az: this.cam.az, el: this.cam.el, zoom: this.cam.zoom, ratio: this.renderer.getPixelRatio() };
    this.exportSize = { w, h };
    this.renderer.setPixelRatio(1);
    Object.assign(this.cam, { az: 0, el: 51 * DEG, zoom: 1, shake: 0 });
    this.insets = insets;
    this.overlay.style.visibility = 'hidden';
    this.resize();
  }

  endExport() {
    if (!this.saved) return;
    const s = this.saved;
    this.saved = null;
    this.exportSize = null;
    this.renderer.setPixelRatio(s.ratio);
    Object.assign(this.cam, { az: s.az, el: s.el, zoom: s.zoom, shake: 0 });
    this.insets = s.insets;
    this.overlay.style.visibility = '';
    this.timeScale = 1;
    this.clearTexts();
    this.resize();
  }

  /** One fixed framing for the whole match: the distance at which the full island fits the screen the HUD
   *  leaves free. Nothing changes it while a match plays, so characters and tiles keep the same on-screen size. */
  fitCamera() {
    if (!this.W) return;
    const { top, right, bottom, left } = this.insets;
    const fx = Math.max(0.2, (this.W - left - right) / this.W), fy = Math.max(0.2, (this.H - top - bottom) / this.H);
    const cam = this.camera;
    cam.clearViewOffset();
    const h = (this.size || 17) / 2 + 0.2;
    const pts = [];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) pts.push([sx * h, 0, sz * h], [sx * (h - 1.5), 2.1, sz * (h - 1.5)]);
    pts.push([0, -2.6, h * 0.6]);
    let lo = 6, hi = 140;
    for (let i = 0; i < 22; i++) {
      const d = (lo + hi) / 2;
      this._place(d, 0, this.cam.el);
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      let fits = true;
      for (const p of pts) {
        this.v.set(p[0], p[1], p[2]).project(cam);
        if (Math.abs(this.v.x) > fx || Math.abs(this.v.y) > fy) { fits = false; break; }
      }
      if (fits) hi = d; else lo = d;
    }
    this.cam.dist = hi;
    cam.setViewOffset(this.W, this.H, -(left - right) / 2, -(top - bottom) / 2, this.W, this.H);
    cam.updateProjectionMatrix();
  }

  _place(dist, az, elv) {
    const c = this.camera;
    const ty = -0.4;
    c.position.set(Math.sin(az) * Math.cos(elv) * dist, ty + Math.sin(elv) * dist, Math.cos(az) * Math.cos(elv) * dist);
    c.lookAt(0, ty, 0);
  }

  _bindControls() {
    const c = this.canvas;
    let drag = null;
    c.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, az: this.cam.az, el: this.cam.el }; c.setPointerCapture(e.pointerId); });
    c.addEventListener('pointermove', e => {
      if (!drag) return;
      this.cam.az = clamp(drag.az - (e.clientX - drag.x) * 0.006, -1.2, 1.2);
      this.cam.el = clamp(drag.el + (e.clientY - drag.y) * 0.005, 28 * DEG, 84 * DEG);
    });
    const up = () => { drag = null; };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', e => { e.preventDefault(); this.cam.zoom = clamp(this.cam.zoom * Math.exp(e.deltaY * 0.0012), 0.55, 1.5); }, { passive: false });
    c.addEventListener('dblclick', () => { this.cam.az = 0; this.cam.el = 51 * DEG; this.cam.zoom = 1; });
  }

  shake(amount) { this.cam.shake = Math.max(this.cam.shake, amount); }

  // ------------------------------------------------------------ terrain

  tile(x, y) { return this.tiles[y]?.[x] ?? null; }
  tileType(x, y) { return this.tile(x, y)?.type ?? null; }
  /** How high an agent stands on this tile: 0 on the ground, PAV on the pavilion, half-way on a ladder. */
  groundY(x, y) { return this.tile(x, y)?.h ?? 0; }
  tilePos(x, y, out = new THREE.Vector3()) { return out.set(x - this.half, this.groundY(x, y), y - this.half); }

  /** For a moat tile: the direction [dx, dy] of the pavilion tile next to it, or null on an ordinary pond. */
  pavDir(x, y) {
    for (const [dx, dy] of N4) if (this.grid?.[y + dy]?.[x + dx] === 'P') return [dx, dy];
    return null;
  }

  setTile(x, y, type, { pop = false, alongX = null } = {}) {
    const t = this.tile(x, y);
    if (!t) return;
    const kind = type === 'P' ? 'pav' : WET(type) ? 'pond' : 'land';
    if (t.kind !== kind) {
      if (t.base) { t.group.remove(t.base); t.base.geometry.dispose(); }
      if (t.water) { t.group.remove(t.water); t.water = null; }
      if (t.life) { t.group.remove(t.life); t.life = null; t.koi = null; }
      t.kind = kind;
      t.base = B.makeColumn(kind, x, y, t.ring);
      t.group.add(t.base);
      if (kind === 'pond') {
        t.water = B.makeWater();
        t.group.add(t.water);
        const life = B.makePondLife(x, y);
        t.life = life.group; t.koi = life.koi;
        t.group.add(t.life);
      }
    }
    if (t.type === type) return;
    if (t.prop) { t.group.remove(t.prop); t.prop.traverse(o => { if (o.isMesh) o.geometry.dispose(); }); t.prop = null; }
    t.type = type;
    const seed = x * 71 + y * 113 + 11;
    const dir = type === '=' || type === 'L' ? this.pavDir(x, y) : null;
    t.h = type === 'P' ? PAV : type === 'L' || (type === '=' && dir) ? PAV / 2 : type === '=' ? 0.13 : 0;
    const base = [...this.bases.values()].find(b => b.x === x && b.y === y);
    if (base) base.obj = null;
    const gate = this.gates.get(`${x},${y}`);
    if (gate) gate.obj = null;
    if (type === 't') t.prop = B.makeTree(seed);
    else if (type === '#') t.prop = B.makeFence(seed);
    else if (type === 'b') t.prop = B.makeBush(seed);
    else if (type === 'L') t.prop = B.makeLadder(...(dir ?? [0, 1]), false);
    else if (type === '=') t.prop = dir ? B.makeLadder(...dir, true) : B.makeBridge(alongX ?? this._bridgeAlongX(x, y));
    else if (type === 'P') t.prop = B.makePavTrim(N4.filter(([dx, dy]) => this.grid?.[y + dy]?.[x + dx] !== 'P').map(n => n[2]));
    else if (type === 'G') { t.prop = B.makeGate(gate?.color ?? GATE_COLORS[0]); if (gate) gate.obj = t.prop; }
    else if (type === 'B') { t.prop = B.makeBase(base?.colors ?? teamColor()); if (base) base.obj = t.prop; }
    else if (type === 'x') t.prop = B.makeRubble(base?.colors ?? teamColor(), seed);
    if (t.life) t.life.visible = type === '~';
    if (t.prop) {
      t.group.add(t.prop);
      if (pop) this.pop(t.prop);
    }
  }

  _bridgeAlongX(x, y) {
    const g = this.grid;
    const land = (xx, yy) => { const c = g?.[yy]?.[xx]; return c && c !== '~' ? 1 : 0; };
    return land(x - 1, y) + land(x + 1, y) >= land(x, y - 1) + land(x, y + 1);
  }

  /** Scale a new object in with a little bounce. */
  pop(obj, dur = 0.34) {
    const s = obj.scale.x || 1;
    obj.scale.setScalar(0.01);
    this.pops.push({ obj, t: 0, dur, s });
  }

  _syncTerrain(frame) {
    this.grid = frame.grid;
    for (let y = 0; y < this.size; y++) for (let x = 0; x < this.size; x++) this.setTile(x, y, frame.grid[y][x]);
  }

  // ------------------------------------------------------------ bases and gates

  base(key) { return this.bases.get(key) ?? [...this.bases.values()].find(b => b.id === key) ?? null; }

  /** The middle of a base's house, for effects and labels. */
  basePos(b, h = 0.6) { return new THREE.Vector3(b.x - this.half, h, b.y - this.half); }

  setBaseHp(team, hp) {
    const b = this.base(team);
    if (!b) return;
    b.hp = Math.max(0, hp);
    this._baseChip(b);
  }

  /** A base takes a hit: it shudders. */
  hitBase(team) { const b = this.base(team); if (b) b.shake = 1; }

  /** The base falls: rubble where the house stood, and its zone goes grey. */
  destroyBase(team) {
    const b = this.base(team);
    if (!b) return;
    b.standing = false; b.hp = 0;
    this.setTile(b.x, b.y, 'x', { pop: true });
    this._baseLook(b);
    this._baseChip(b);
  }

  _baseLook(b) {
    b.zoneMat.color.set(b.standing ? b.colors.main : '#9a8f96');
    b.zoneMat.opacity = b.standing ? 0.85 : 0.4;
  }

  _baseChip(b) {
    const key = b.standing ? `${b.hp}` : 'down';
    if (b.shown === key) return;
    b.shown = key;
    const v = clamp(b.hp / (b.maxHp || 1));
    b.bar.style.width = `${v * 100}%`;
    b.num.textContent = b.standing ? String(Math.round(b.hp)) : 'fallen';
    b.chip.classList.toggle('down', !b.standing);
    b.chip.classList.toggle('low', b.standing && v <= 0.34);
  }

  _syncBases(frame) {
    for (const fb of frame.bases ?? []) {
      const b = this.bases.get(fb.team);
      if (!b) continue;
      b.hp = fb.hp; b.maxHp = fb.maxHp; b.standing = fb.standing; b.shake = 0;
      this._baseLook(b);
      this._baseChip(b);
    }
  }

  gateAt(x, y) { return this.gates.get(`${x},${y}`) ?? null; }

  setGateCooldown(x, y, n) {
    const g = this.gateAt(x, y);
    if (!g) return;
    g.cooldown = n;
    if (g.shown === n) return;
    g.shown = n;
    g.chip.classList.toggle('cool', n > 0);
    g.cd.replaceChildren();
    if (n > 0) g.cd.append(icon('timer', 'recharging'), ` ${n}`);
    g.chip.title = n > 0 ? `Gate ${g.name}: recharging, ${n} more tick${n === 1 ? '' : 's'}` : `Gate ${g.name}: ready`;
  }

  _syncGates(frame) {
    for (const fg of frame.gates ?? []) this.setGateCooldown(fg.x, fg.y, fg.cooldown);
  }

  // ------------------------------------------------------------ the flag

  /** The flag is carried: planted behind the carrier's shoulder, flying above its head. */
  flagAttach(id) {
    const f = this.flag, ch = this.chars.get(id);
    if (!f || !ch) return;
    ch.flagMount.add(f.obj);
    f.obj.position.set(0, 0, 0); f.obj.rotation.set(0, 0, 0.1); f.obj.scale.setScalar(1.3); f.obj.visible = true;
    f.carrier = id; f.resting = '';
    for (const c of this.chars.values()) c.hasFlag = c.id === id;
  }

  /** Lets go of the flag where it is, upright, ready to be moved by an animation. Returns the object. */
  flagFree() {
    const f = this.flag;
    if (!f) return null;
    f.obj.getWorldPosition(this.v);
    this.things.add(f.obj);
    f.obj.position.copy(this.v); f.obj.rotation.set(0, 0, 0); f.obj.scale.setScalar(1.3); f.obj.visible = true;
    f.carrier = null; f.resting = 'air';
    for (const c of this.chars.values()) c.hasFlag = false;
    return f.obj;
  }

  /** The flag at rest on a tile: upright in its stand at home, lying on the ground anywhere else. */
  flagRest(x, y) {
    const f = this.flag;
    if (!f) return;
    this.flagFree();
    const home = x === f.spawn[0] && y === f.spawn[1];
    this.tilePos(x, y, f.obj.position);
    if (home) f.obj.position.y += 0.06;
    else { f.obj.position.x -= 0.12; f.obj.rotation.set(0, 0, -0.5); } // dropped: stuck in the ground at a slant
    f.x = x; f.y = y; f.resting = home ? 'stand' : 'ground';
  }

  flagVisible(on) { if (this.flag) this.flag.obj.visible = on; }

  /** Where the flag is right now (world space, at its foot). */
  flagPos(out = new THREE.Vector3()) { return this.flag ? this.flag.obj.getWorldPosition(out) : out; }

  /** The fuse: `heat` ticks carried by `team` out of config.flagFuse; `idle` ticks left lying on the ground. */
  setFuse(heat, team, idle = 0) {
    const f = this.flag;
    if (!f) return;
    f.heat = heat; f.heatTeam = team; f.idle = idle;
  }

  _syncFlag(frame) {
    const f = this.flag, s = frame.flag;
    if (!f || !s) return;
    this.tilePos(f.spawn[0], f.spawn[1], f.stand.position);
    const carrier = s.carrier && frame.agents.find(a => a.id === s.carrier);
    if (carrier && this.chars.has(s.carrier)) { this.flagAttach(s.carrier); f.x = s.x; f.y = s.y; }
    else this.flagRest(s.x, s.y);
    this.setFuse(s.heat ?? 0, s.heatTeam ?? null, s.idle ?? 0);
  }

  // ------------------------------------------------------------ pickups and fireworks

  addPile(kind, x, y, amount, { pop = false } = {}) {
    const key = `${kind}:${x},${y}`;
    this.removePile(kind, x, y);
    const obj = new THREE.Group();
    const n = kind === 'mochi' ? Math.min(3, amount) : 1;
    for (let i = 0; i < n; i++) {
      const m = kind === 'mochi' ? B.makeMochi() : B.makePetalPile(amount, x * 31 + y * 17);
      if (kind === 'mochi') { m.position.set((i - (n - 1) / 2) * 0.2, i * 0.02, i % 2 ? 0.1 : 0); m.scale.setScalar(n > 1 ? 0.85 : 1); }
      obj.add(m);
    }
    this.tilePos(x, y, obj.position);
    const baseY = obj.position.y + 0.02;
    obj.position.y = baseY;
    this.things.add(obj);
    this.piles.set(key, { obj, kind, x, y, amount, baseY, phase: hash(x, y, 8) * 6 });
    if (pop) this.pop(obj);
    return obj;
  }

  removePile(kind, x, y) { this._dropPile(`${kind}:${x},${y}`); }

  /** Detaches a pile from bookkeeping and returns its object (still in the scene) for a pickup animation. */
  takePile(kind, x, y) {
    const key = `${kind}:${x},${y}`;
    const p = this.piles.get(key);
    if (!p) return null;
    this.piles.delete(key);
    this.transients.add(p.obj);
    return p.obj;
  }

  _dropPile(key) {
    const p = this.piles.get(key);
    if (!p) return;
    this.things.remove(p.obj);
    this.piles.delete(key);
  }

  _syncPiles(frame) {
    const want = new Map();
    for (const p of frame.petals) want.set(`petals:${p.x},${p.y}`, { kind: 'petals', ...p });
    for (const p of frame.mochi) want.set(`mochi:${p.x},${p.y}`, { kind: 'mochi', ...p });
    for (const [key, p] of [...this.piles]) {
      const w = want.get(key);
      if (!w || w.amount !== p.amount) this._dropPile(key);
    }
    for (const [key, w] of want) if (!this.piles.has(key)) this.addPile(w.kind, w.x, w.y, w.amount);
  }

  fireworkKey(f) { return `${f.x},${f.y},${f.explodeTick}`; }

  addFirework(f, { pop = false } = {}) {
    const key = this.fireworkKey(f);
    if (this.fireworks.has(key)) return;
    const group = new THREE.Group();
    const rocket = B.makeRocket();
    rocket.rotation.z = 0.12;
    group.add(rocket);
    const zoneMat = new THREE.MeshBasicMaterial({ map: this.blastTex, transparent: true, opacity: 0.8, depthWrite: false });
    const zone = new THREE.Mesh(this.blastGeo, zoneMat);
    const gy = this.groundY(f.x, f.y);
    zone.position.y = gy + 0.04;
    zone.renderOrder = 3;
    group.add(zone);
    group.position.set(f.x - this.half, 0, f.y - this.half);
    rocket.position.y = gy;
    this.things.add(group);
    this.fireworks.set(key, { group, rocket, zone, zoneMat, ...f });
    if (pop) this.pop(rocket, 0.2);
  }

  removeFireworkAt(x, y) {
    for (const [key, f] of this.fireworks) if (f.x === x && f.y === y) { this.things.remove(f.group); f.zoneMat.dispose(); this.fireworks.delete(key); return; }
  }

  _syncFireworks(frame) {
    const want = new Set(frame.fireworks.map(f => this.fireworkKey(f)));
    for (const [key, f] of [...this.fireworks]) if (!want.has(key)) { this.things.remove(f.group); f.zoneMat.dispose(); this.fireworks.delete(key); }
    for (const f of frame.fireworks) this.addFirework(f);
  }

  /** A short-lived object (projectile, thrown mochi); removed on snap. */
  spawn(obj) {
    this.things.add(obj);
    this.transients.add(obj);
    return obj;
  }
  despawn(obj) {
    obj.parent?.remove(obj);
    this.transients.delete(obj);
  }

  // ------------------------------------------------------------ characters

  char(id) { return this.chars.get(id); }

  /** Where a knocked-out agent waits: hovering beside its own base. */
  ghostSpot(ch) {
    const b = this.bases.get(ch.info.team);
    if (!b) return null;
    const side = ch.info.role === 'leader' ? -1 : 1;
    return new THREE.Vector3(b.x - this.half + side * 0.62, b.standing ? 0.35 : 0, b.y - this.half + 0.1);
  }

  /** Puts a character where an agent record says it is, in the right pose. */
  placeChar(ch, a) {
    ch.resetAnim();
    ch.hidden = !!a.hidden && a.alive;
    ch.respawnIn = a.alive ? null : a.respawnIn ?? null;
    if (!a.alive) {
      const spot = ch.respawnIn !== null ? this.ghostSpot(ch) : null;
      if (spot) { ch.setMode('ghost'); ch.root.position.copy(spot); ch.facing = ch.home; }
      else ch.setMode('gone');
    } else if (a.stranded) {
      ch.setMode('water');
      ch.root.position.set(a.x - this.half, 0, a.y - this.half);
    } else {
      ch.setMode('normal');
      this.tilePos(a.x, a.y, ch.root.position);
    }
    ch.gx = a.x; ch.gy = a.y;
  }

  setHp(id, hp) {
    const p = this.plates.get(id);
    if (!p) return;
    const max = this.header?.config.maxHp || 100;
    const v = clamp(hp / max);
    if (p.hpv === v) return;
    p.hpv = v;
    p.hp.style.width = `${v * 100}%`;
    p.root.classList.toggle('low', v <= 0.34);
  }

  /** Winners bounce on the spot once the match is over. */
  setCheer(winner) {
    for (const ch of this.chars.values()) ch.cheer = !!winner && winner !== 'draw' && ch.info.team === winner && ch.mode === 'normal';
  }

  /** Marks a name plate for a moment when its agent says something. */
  say(id, channel) {
    const p = this.plates.get(id);
    if (!p) return;
    p.root.dataset.say = channel === 'global' ? 'public' : 'team';
    p.root.querySelector('.psay').innerHTML = channel === 'global' ? svg('megaphone', 'spoke in public chat') : svg('lock') + svg('chat', 'spoke in team chat');
    clearTimeout(p.sayTimer);
    p.sayTimer = setTimeout(() => { delete p.root.dataset.say; }, 2200);
  }

  /** Overtime: the light turns to dusk (and the page tints its sky). */
  setOvertime(on) {
    this.overtime = !!on;
    document.body.classList.toggle('overtime', this.overtime);
  }

  // ------------------------------------------------------------ frame sync

  /** Everything exactly as `frame` describes, with no animation. */
  snap(frame) {
    this.timeline.clear();
    this._clearTransients();
    this.frame = frame;
    for (const p of this.plates.values()) { clearTimeout(p.sayTimer); delete p.root.dataset.say; }
    if (!this.indexed) this._index(frame);
    this._syncTerrain(frame);
    this._syncBases(frame);
    this._syncGates(frame);
    this._syncPiles(frame);
    this._syncFireworks(frame);
    for (const a of frame.agents) {
      const ch = this.chars.get(a.id);
      if (!ch) continue;
      this.placeChar(ch, a);
      this.setHp(a.id, a.hp);
    }
    this._syncFlag(frame);
    const over = (frame.events ?? []).find(e => e.type === 'game_over');
    this.setCheer(over ? over.data?.winner : null);
    this.setOvertime(frame.overtime);
  }

  clearTexts() { this.overlay.querySelectorAll('.float').forEach(n => n.remove()); this.textStack.clear(); this.floatLog.length = 0; }

  /** Floating text over a world position. */
  text(pos, str, cls = '', ic = '') {
    if (!this.W) return;
    this.v.copy(pos).project(this.camera);
    const key = `${Math.round(pos.x * 2)},${Math.round(pos.z * 2)}`;
    const now = this.time;
    const last = this.textStack.get(key);
    const level = last && now - last.at < 0.45 ? last.level + 1 : 0;
    this.textStack.set(key, { at: now, level });
    // kept in scene time as well, so the video export can draw the same labels on its own canvas
    this.floatLog.push({ x: pos.x, y: pos.y, z: pos.z, str, cls, ic, t0: now, level });
    if (this.floatLog.length > 80) this.floatLog.splice(0, this.floatLog.length - 80);
    const n = el('div', `float ${cls}`, str);
    if (ic) n.append(icon(ic));
    n.style.left = `${(this.v.x * 0.5 + 0.5) * this.W}px`;
    n.style.top = `${(-this.v.y * 0.5 + 0.5) * this.H - level * 20}px`;
    this.overlay.append(n);
    setTimeout(() => n.remove(), 1500);
  }

  // ------------------------------------------------------------ per-frame update

  start() {
    if (this.running) return;
    this.running = true;
    let last = performance.now();
    const loop = now => {
      if (!this.running) return;
      requestAnimationFrame(loop);
      const dt = Math.min(0.2, (now - last) / 1000);
      last = now;
      this.update(dt);
    };
    requestAnimationFrame(loop);
  }
  stop() { this.running = false; }

  update(dt) {
    this.time += dt;
    const t = this.time;
    if (this.timeline.active) {
      const done = this.timeline.update(dt * this.timeScale);
      if (done) { this.timeline.active = false; this.onTickDone?.(); }
    }

    for (const ch of this.chars.values()) ch.update(dt, t);

    for (let i = this.pops.length - 1; i >= 0; i--) {
      const p = this.pops[i];
      p.t += dt;
      const k = clamp(p.t / p.dur);
      p.obj.scale.setScalar(Math.max(0.01, ease.outBack(k)) * p.s);
      if (k >= 1) this.pops.splice(i, 1);
    }

    for (const row of this.tiles) for (const tl of row) {
      if (tl.koi) {
        const u = tl.koi.userData, ang = t * u.speed + u.phase;
        tl.koi.position.set(Math.cos(ang) * u.radius, -0.24, Math.sin(ang) * u.radius);
        tl.koi.rotation.y = -ang + (u.speed > 0 ? Math.PI : 0);
      }
      if (tl.type === 't' && tl.prop) this._fadeTree(tl, dt);
    }

    for (const p of this.piles.values()) {
      p.obj.rotation.y = t * 0.9 + p.phase;
      p.obj.position.y = p.baseY + (Math.sin(t * 2.6 + p.phase) * 0.5 + 0.5) * 0.05;
    }
    for (const f of this.fireworks.values()) {
      const urgent = this.frame && f.explodeTick <= this.frame.tick + 1;
      f.zoneMat.opacity = 0.5 + 0.35 * Math.sin(t * (urgent ? 11 : 6));
      f.rocket.rotation.z = 0.12 + Math.sin(t * 20) * 0.03;
      if (Math.random() < dt * 40) this.fx.fuse(this.v.set(f.group.position.x - 0.04, f.rocket.position.y + 0.5, f.group.position.z));
    }

    this._updateBases(dt, t);
    this._updateGates(dt, t);
    this._updateFlag(dt, t);

    // ambience: petals in the air, drifting clouds, bobbing islets, daylight or dusk
    this.petalClock += dt;
    if (this.size && this.petalClock > 0.11) {
      this.petalClock = 0;
      const h = this.half + 3;
      this.fx.drift((Math.random() * 2 - 0.8) * h, 2.5 + Math.random() * 3.5, (Math.random() * 2 - 1) * h);
    }
    for (const c of this.clouds) { const u = c.userData; c.position.x = u.x + Math.sin(t * 0.05 * u.speed * 8 + u.phase) * 2.2; }
    for (const g of this.islets) g.position.y = g.userData.y + Math.sin(t * 0.5 + g.userData.phase) * 0.25;
    const dusk = this.overtime ? 1 : 0;
    if (this.dusk !== dusk) {
      this.dusk = Math.abs(dusk - this.dusk) < 0.01 ? dusk : lerp(this.dusk, dusk, clamp(dt * 2.5));
      const k = this.dusk;
      this.hemi.color.lerpColors(SKY.day.hemiTop, SKY.dusk.hemiTop, k);
      this.hemi.groundColor.lerpColors(SKY.day.hemiLow, SKY.dusk.hemiLow, k);
      this.sun.color.lerpColors(SKY.day.sun, SKY.dusk.sun, k);
      this.scene.fog.color.lerpColors(SKY.day.fog, SKY.dusk.fog, k);
    }

    this.particles.update(dt);

    // camera
    const cam = this.cam;
    this._place(cam.dist * cam.zoom, cam.az, cam.el);
    if (cam.shake > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * cam.shake;
      this.camera.position.y += (Math.random() - 0.5) * cam.shake;
      cam.shake *= Math.pow(0.004, dt);
    }
    this.renderer.render(this.scene, this.camera);
    this._updateLabels();
  }

  /** A damaged base shudders when hit, smokes, and its roof slips. */
  _updateBases(dt, t) {
    for (const b of this.bases.values()) {
      if (!b.obj || !b.standing) continue;
      const frac = b.hp / (b.maxHp || 1);
      b.shake = Math.max(0, b.shake - dt * 3.2);
      b.obj.rotation.z = Math.sin(t * 48) * 0.06 * b.shake;
      b.obj.position.x = Math.sin(t * 61) * 0.03 * b.shake;
      const roof = b.obj.userData.roof;
      if (roof) {
        const slip = frac <= 0.34 ? 1 : frac <= 0.67 ? 0.45 : 0;
        roof.rotation.z = lerp(roof.rotation.z, 0.26 * slip, clamp(dt * 6));
        roof.position.x = lerp(roof.position.x, 0.1 * slip, clamp(dt * 6));
      }
      if (frac <= 0.67 && Math.random() < dt * (frac <= 0.34 ? 10 : 3.5)) {
        this.fx.smoke(this.v.set(b.x - this.half + (Math.random() - 0.5) * 0.3, 1.0, b.y - this.half + (Math.random() - 0.5) * 0.3), frac <= 0.34);
      }
    }
  }

  /** Gates glow in their pair's colour when ready and go dark while they recharge. */
  _updateGates(dt, t) {
    for (const g of this.gates.values()) {
      const u = g.obj?.userData;
      if (!u?.doorMat) continue;
      const ready = g.cooldown <= 0;
      u.doorMat.opacity = lerp(u.doorMat.opacity, ready ? 0.62 + 0.22 * Math.sin(t * 3 + g.pair * 2) : 0.1, clamp(dt * 6));
      u.ringMat.opacity = lerp(u.ringMat.opacity, ready ? 0.9 : 0.22, clamp(dt * 6));
      u.ring.rotation.y += dt * (ready ? 1.2 : 0.15);
      if (ready && Math.random() < dt * 3) {
        this.particles.emit({ x: g.x - this.half + (Math.random() - 0.5) * 0.5, y: 0.1, z: g.y - this.half - 0.3 + Math.random() * 0.3, vy: 0.5 + Math.random() * 0.5, life: 0.9, size: 0.1, sizeEnd: 0.02, color: g.color, shape: 2, spin: 3 });
      }
    }
  }

  /** The flag waves; as its fuse burns down it glows from pink to red, spits more sparks and finally marks its blast. */
  _updateFlag(dt, t) {
    const f = this.flag;
    if (!f) return;
    const max = this.cfg?.flagFuse || 1;
    const u = clamp(f.heat / max), left = max - f.heat;
    const { segs, clothMat } = f.obj.userData;
    const lying = f.resting === 'ground';
    // carried: keep the pennant flying side-on to the camera whichever way the carrier turns
    const carrier = f.carrier ? this.chars.get(f.carrier) : null;
    if (carrier && f.obj.parent === carrier.flagMount) f.obj.rotation.y = -carrier.root.rotation.y;
    segs.forEach((s, i) => { s.rotation.y = lying ? Math.sin(t * 2 - i) * 0.12 : Math.sin(t * (5 + u * 6) - i * 0.9) * (0.3 + 0.25 * u) + (i ? 0 : 0.15); });
    if (u < 0.5) clothMat.color.lerpColors(FLAG_COLD, FLAG_WARM, u * 2); else clothMat.color.lerpColors(FLAG_WARM, FLAG_HOT, u * 2 - 1);
    const danger = f.heat > 0 && left <= 2;
    const pulse = danger ? 0.5 + 0.5 * Math.sin(t * (left <= 1 ? 22 : 13)) : 0;
    clothMat.emissive.setRGB(pulse * 0.7 + u * 0.12, pulse * 0.25, 0);
    f.obj.getWorldPosition(f.pos);
    if (f.obj.visible && f.heat > 0) {
      f.sparkClock += dt * (5 + 46 * u * u);
      while (f.sparkClock > 1) { f.sparkClock -= 1; this.fx.fuse(this.v.set(f.pos.x + (lying ? 0.8 : 0.04), f.pos.y + (lying ? 1.5 : 1.75), f.pos.z)); }
    }
    // where it would go off
    f.zone.visible = f.obj.visible && danger;
    if (f.zone.visible) {
      f.zone.position.set(f.pos.x, Math.max(0, f.pos.y - (f.carrier ? 0.3 : 0.06)) + 0.045, f.pos.z);
      f.zoneMat.opacity = 0.35 + 0.45 * pulse;
    }
  }

  /** Fades a canopy when an agent stands just behind it. */
  _fadeTree(tl, dt) {
    const u = tl.prop.userData;
    let behind = false;
    for (const ch of this.chars.values()) {
      if (ch.mode === 'gone' || ch.mode === 'ghost') continue;
      const gx = ch.root.position.x + this.half, gy = ch.root.position.z + this.half;
      if (Math.abs(gx - tl.x) < 1.2 && gy < tl.y - 0.3 && gy > tl.y - 1.6) { behind = true; break; }
    }
    const target = behind ? 0.28 : 1;
    const o = u.canopyMat.opacity + (target - u.canopyMat.opacity) * clamp(dt * 8);
    u.canopyMat.opacity = o;
    u.canopyMat.transparent = o < 0.99;
    u.canopy.castShadow = o > 0.6;
  }

  /** Screen position (CSS pixels) of a world point. */
  screen(x, y, z) {
    this.v.set(x, y, z).project(this.camera);
    return [(this.v.x * 0.5 + 0.5) * this.W, (-this.v.y * 0.5 + 0.5) * this.H];
  }

  /** What a plate says about its agent: '' | 'water' | 'hidden' | 'ghost'. */
  plateState(ch) { return ch.mode === 'ghost' ? 'ghost' : ch.mode === 'water' ? 'water' : ch.hidden ? 'hidden' : ''; }

  /** How far above the flag's foot its label floats. */
  flagTop() { return this.flag?.resting === 'ground' ? 1.7 : 1.9; }

  /** The flag's label: how much fuse is left, and how long before a dropped flag goes home. */
  flagLabel() {
    const f = this.flag;
    if (!f) return null;
    const max = this.cfg?.flagFuse || 0;
    const left = max - f.heat;
    const back = f.resting === 'ground' ? Math.max(0, (this.cfg?.flagIdleReturn ?? 0) - f.idle) : null;
    return { fuse: f.heat > 0, left, max, heat: f.heat, team: f.heatTeam, back, danger: f.heat > 0 && left <= 2 };
  }

  /** Who is knocked out and waiting at a base: [{ id, n }] with n ticks to go. */
  waitingAt(team) {
    const out = [];
    for (const ch of this.chars.values()) if (ch.mode === 'ghost' && ch.info.team === team) out.push({ id: ch.id, n: ch.respawnIn });
    return out;
  }

  _updateLabels() {
    const put = (node, x, y, z, below = false) => {
      const [sx, sy] = this.screen(x, y, z);
      node.style.transform = `translate(-50%, ${below ? '0' : '-100%'}) translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
    };
    for (const [id, p] of this.plates) {
      const ch = this.chars.get(id);
      // a knocked-out agent is listed on its base's label instead
      if (!ch || ch.mode === 'gone' || ch.mode === 'ghost') { p.root.style.display = 'none'; continue; }
      p.root.style.display = '';
      // the flag flies above its carrier's head, so the carrier's plate goes under its feet
      if (ch.hasFlag) put(p.root, ch.root.position.x, ch.root.position.y - 0.1, ch.root.position.z + 0.35, true);
      else put(p.root, ch.root.position.x, ch.root.position.y + ch.plateY(), ch.root.position.z);
      const state = this.plateState(ch);
      if (state !== p.state) {
        p.state = state;
        p.root.dataset.state = state;
        p.st.replaceChildren();
        if (state === 'water') p.st.append(icon('drop'), 'in pond');
        else if (state === 'hidden') p.st.append(icon('leaf'), 'hidden');
      }
      if (!!ch.hasFlag !== (p.root.dataset.flag === '1')) { if (ch.hasFlag) p.root.dataset.flag = '1'; else delete p.root.dataset.flag; }
    }
    for (const b of this.bases.values()) {
      const wait = this.waitingAt(b.team);
      const key = wait.map(x => `${x.id}:${x.n}`).join(',');
      if (key !== b.waitKey) {
        b.waitKey = key;
        b.wait.replaceChildren();
        for (const x of wait) { const pill = el('span', 'bw'); pill.append(icon('respawn', 'knocked out, waiting to respawn'), ` ${x.id}${x.n === null || x.n === undefined ? '' : ` ${x.n}`}`); b.wait.append(pill); }
      }
    }
    for (const b of this.bases.values()) put(b.chip, b.x - this.half, b.standing ? 1.95 : 0.55, b.y - this.half);
    for (const g of this.gates.values()) put(g.chip, g.x - this.half, 1.4, g.y - this.half - 0.34);
    const f = this.flag;
    if (f) {
      const lab = this.flagLabel();
      const show = f.obj.visible && (lab.fuse || lab.back !== null);
      const key = show ? `${lab.left}:${lab.fuse}:${lab.back}:${lab.team}` : '';
      if (key !== f.shown) {
        f.shown = key;
        f.chip.hidden = !show;
        if (show) {
          f.chip.classList.toggle('danger', lab.danger);
          const fuse = f.chip.querySelector('.ffuse'), ret = f.chip.querySelector('.fret');
          fuse.hidden = !lab.fuse; ret.hidden = lab.back === null;
          fuse.querySelector('b').textContent = String(lab.left);
          [...fuse.querySelectorAll('.fsegs i')].forEach((s, i) => s.classList.toggle('on', i < lab.left));
          ret.querySelector('b').textContent = String(lab.back ?? '');
          const c = teamColor(this.teamInfo?.[lab.team]?.color);
          f.chip.style.setProperty('--team', lab.team ? c.main : '#ff6fa3');
        }
      }
      if (show) put(f.chip, f.pos.x, f.pos.y + this.flagTop(), f.pos.z);
    }
  }
}
