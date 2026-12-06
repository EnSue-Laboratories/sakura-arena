// The referee. Pure game rules: no I/O, no LLM calls. `step` takes every
// agent's action for one tick and resolves them simultaneously.

import type {
  Action, AgentInfo, AgentState, Base, ChatMessage, Decision, Dir, Frame, GameConfig,
  GameEvent, GameState, Pile, Standing, TeamId, Tile, XY,
} from './types.ts';
import { nextFloat, nextInt, shuffle } from './rng.ts';

export const DIRS: Record<Dir, XY> = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
export const WAIT: Action = { type: 'wait', dirs: [], target: '', x: 0, y: 0 };
export const SEATS: TeamId[] = ['nw', 'ne', 'se', 'sw'];
/** The eight base sites of the ring map, clockwise from north-north-east, as offsets from the centre.
 *  Every site is 12 steps from the centre and 8 from the foot of the nearest ladder, and each is the
 *  mirror image or a quarter turn of every other, so no site is better than another. */
const RING_SITES: Partial<Record<TeamId, XY>> = {
  nne: [4, -8], ene: [8, -4], ese: [8, 4], sse: [4, 8], ssw: [-4, 8], wsw: [-8, 4], wnw: [-8, -4], nnw: [-4, -8],
};
export const RING = Object.keys(RING_SITES) as TeamId[];
/** The ring map needs room for its base sites. */
export const RING_SIZE = 21;

export const inBounds = (s: GameState, x: number, y: number) =>
  x >= 0 && y >= 0 && x < s.cfg.size && y < s.cfg.size;
export const cheb = (ax: number, ay: number, bx: number, by: number) =>
  Math.max(Math.abs(ax - bx), Math.abs(ay - by));
export const dist = (ax: number, ay: number, bx: number, by: number) =>
  Math.hypot(ax - bx, ay - by);
/** Pond: entering strands you. */
export const isHazard = (t: Tile) => t === '~';
/** Ground an agent can stand on safely. */
export const isStandable = (t: Tile) => '.PLb=Gx'.includes(t);
/** Trees, fences and base cores block movement, shots and sight. */
export const isSolid = (t: Tile) => t === 't' || t === '#' || t === 'B';
/** The pavilion and the ladders up to it count as high ground. */
export const isHigh = (t: Tile) => t === 'P';

export function agentAt(s: GameState, x: number, y: number): AgentState | undefined {
  return s.agents.find(a => a.alive && a.x === x && a.y === y);
}
const pileAt = (piles: Pile[], x: number, y: number) => piles.find(p => p.x === x && p.y === y);
export const petalsAt = (s: GameState, x: number, y: number) => pileAt(s.petals, x, y);
export const mochiAt = (s: GameState, x: number, y: number) => pileAt(s.mochi, x, y);
export const baseOf = (s: GameState, team: TeamId) => s.bases.find(b => b.team === team)!;
/** True if the tile is one of the 8 tiles around this base's core. */
export const inZone = (b: Base, x: number, y: number) => cheb(x, y, b.x, b.y) === 1;
export const carrierOf = (s: GameState) => (s.flag.carrier ? s.agents.find(a => a.id === s.flag.carrier) : undefined);

/** True if no tree, fence or base core lies strictly between the two tiles (symmetric Bresenham). */
export function lineClear(s: GameState, x0: number, y0: number, x1: number, y1: number): boolean {
  if (x0 > x1 || (x0 === x1 && y0 > y1)) [x0, y0, x1, y1] = [x1, y1, x0, y0];
  const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx - dy, x = x0, y = y0;
  for (;;) {
    if (x === x1 && y === y1) return true;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
    if (x === x1 && y === y1) return true;
    if (isSolid(s.grid[y][x])) return false;
  }
}

const highBonus = (s: GameState, x: number, y: number) => (isHigh(s.grid[y][x]) ? s.cfg.highGroundRange : 0);

/** Where a knocked-out agent watches from: its base while it waits to respawn. */
export function viewpoint(s: GameState, a: AgentState): XY | null {
  if (a.alive) return [a.x, a.y];
  const base = baseOf(s, a.team);
  return a.respawnTick !== null && base.standing ? [base.x, base.y] : null; // null: out for good, sees everything
}

/** Can `a` see what is on this tile? */
export function canSee(s: GameState, a: AgentState, x: number, y: number): boolean {
  const from = viewpoint(s, a);
  if (!from) return true;
  return dist(from[0], from[1], x, y) <= s.cfg.visionRadius + highBonus(s, from[0], from[1]) && lineClear(s, from[0], from[1], x, y);
}

/** An agent standing in a bush is seen only by teammates and by agents on the next tile. */
export function canSeeAgent(s: GameState, a: AgentState, o: AgentState): boolean {
  if (!canSee(s, a, o.x, o.y)) return false;
  const from = viewpoint(s, a);
  if (!from || a.team === o.team || s.grid[o.y][o.x] !== 'b') return true;
  return cheb(from[0], from[1], o.x, o.y) <= 1;
}

export const shotRange = (s: GameState, a: AgentState) => s.cfg.shootRange + highBonus(s, a.x, a.y);

export function inShotRange(s: GameState, a: AgentState, x: number, y: number): boolean {
  return dist(a.x, a.y, x, y) <= shotRange(s, a) && lineClear(s, a.x, a.y, x, y);
}

/** Chance in percent that a petal shot from a lands on b (assuming range and line of sight). */
export function shotChance(s: GameState, a: AgentState, b: AgentState): number {
  const steps = Math.max(0, Math.round(dist(a.x, a.y, b.x, b.y)) - 1);
  const bush = s.grid[b.y][b.x] === 'b' ? s.cfg.bushCover : 0;
  const high = isHigh(s.grid[b.y][b.x]) && !isHigh(s.grid[a.y][a.x]) ? s.cfg.highGroundCover : 0;
  return Math.max(5, Math.min(100, s.cfg.shootBaseChance - s.cfg.shootFalloff * steps - bush - high));
}

/** Chance in percent that something thrown from a (a mochi, the flag) reaches b. */
export function throwChance(s: GameState, a: AgentState, b: AgentState): number {
  const steps = Math.max(0, Math.round(dist(a.x, a.y, b.x, b.y)) - 1);
  return Math.max(5, Math.min(100, 100 - s.cfg.mochiFalloff * steps));
}

export function inThrowRange(s: GameState, a: AgentState, b: AgentState, range: number): boolean {
  return dist(a.x, a.y, b.x, b.y) <= range && lineClear(s, a.x, a.y, b.x, b.y);
}

// ---------------------------------------------------------------- map setup

/** Base core tile for each corner or ring site. */
export function coreTile(size: number, seat: TeamId): XY {
  const site = RING_SITES[seat], c = (size - 1) / 2;
  if (site) return [c + site[0], c + site[1]];
  const lo = 2, hi = size - 3;
  return ({ nw: [lo, lo], ne: [hi, lo], se: [hi, hi], sw: [lo, hi] } as Record<string, XY>)[seat];
}

/** The copies of a tile under the map's symmetry: four quarter turns, and on the ring map their mirror images too. */
export function copies(cfg: GameConfig, p: XY): XY[] {
  const n = cfg.size, out: XY[] = [p];
  for (let i = 0; i < 3; i++) out.push([n - 1 - out[i][1], out[i][0]]);
  return cfg.layout === 'ring' ? [...out, ...out.map(([x, y]): XY => [y, x])] : out;
}

/** Where a team's two agents start: the two zone tiles facing the centre. */
export function spawnTiles(size: number, seat: TeamId): [XY, XY] {
  const [x, y] = coreTile(size, seat), c = (size - 1) / 2;
  const dx = Math.sign(c - x), dy = Math.sign(c - y);
  return [[x + dx, y], [x, y + dy]];
}

/** The zone tile diagonal to the core, facing the centre: petals grow here. */
export function doorstep(size: number, seat: TeamId): XY {
  const [x, y] = coreTile(size, seat), c = (size - 1) / 2;
  return [x + Math.sign(c - x), y + Math.sign(c - y)];
}

function walkable(grid: Tile[][], from: XY, to: XY): boolean {
  const n = grid.length, seen = new Set([from[1] * n + from[0]]), queue: XY[] = [from];
  while (queue.length) {
    const [x, y] = queue.shift()!;
    if (x === to[0] && y === to[1]) return true;
    for (const [dx, dy] of Object.values(DIRS)) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= n || ny >= n || seen.has(ny * n + nx) || !isStandable(grid[ny][nx])) continue;
      seen.add(ny * n + nx); queue.push([nx, ny]);
    }
  }
  return false;
}

/** The garden: four-way rotationally symmetric, so every corner is the same.
 *  - The pavilion (5x5, the "second floor") stands in the centre, ringed by a
 *    moat. Two permanent ladders cross the moat on opposite sides; the flag
 *    spawns on the pavilion's centre tile.
 *  - A base core sits in each corner, whether or not a team plays there.
 *  - Four shrine gates sit at the middle of each edge, paired with the opposite edge.
 *  - Ponds, trees, fences and bushes are scattered from the seed in one
 *    quadrant and copied to the other three. */
function buildGarden(s: GameState): void {
  if (s.cfg.layout === 'ring') return buildRingGarden(s);
  const n = s.cfg.size, c = (n - 1) / 2, g = s.grid;
  const rot = ([x, y]: XY): XY => [n - 1 - y, x];
  const four = (p: XY): XY[] => { const out = [p]; for (let i = 0; i < 3; i++) out.push(rot(out[i])); return out; };
  const all = (p: XY, t: Tile) => { for (const [x, y] of four(p)) g[y][x] = t; };
  for (const row of g) row.fill('.');

  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const d = cheb(x, y, c, c);
    if (d <= 2) g[y][x] = 'P'; else if (d === 3) g[y][x] = '~';
  }
  // Ladders north and south, or west and east: every corner has one equally close.
  const ladders: XY[] = nextInt(s, 2) === 0 ? [[c, c - 3], [c, c + 3]] : [[c - 3, c], [c + 3, c]];
  for (const [x, y] of ladders) g[y][x] = 'L';
  s.flagSpawn = [c, c];

  all([c, 1], 'G');
  const gate = (a: XY, b: XY) => s.gates.push({ x: a[0], y: a[1], to: b, cooldown: 0 }, { x: b[0], y: b[1], to: a, cooldown: 0 });
  gate([c, 1], [c, n - 2]); gate([1, c], [n - 2, c]);

  // Keep clear: every base zone, the approaches to all four moat crossings, the gates and their doorsteps.
  const reserved = (x: number, y: number) =>
    SEATS.some(seat => { const [bx, by] = coreTile(n, seat); return cheb(x, y, bx, by) <= 2; }) ||
    x === c || y === c || cheb(x, y, c, c) <= 3;
  const free = (p: XY) => four(p).every(([x, y]) => g[y][x] === '.' && !reserved(x, y));
  const reachable = () => {
    const goals: XY[] = [[c, c - 4], [c, c + 4], [c - 4, c], [c + 4, c], [c, 1], [1, c], [c, c]];
    return SEATS.every(seat => goals.every(goal => walkable(g, spawnTiles(n, seat)[0], goal)));
  };
  const scatter = (tile: Tile, count: number, options: XY[][]) => {
    for (const piece of shuffle(s, options)) {
      if (count <= 0) break;
      if (!piece.every(free)) continue;
      for (const p of piece) all(p, tile);
      if (reachable()) count--; else for (const p of piece) all(p, '.');
    }
  };
  // Candidates live in the north-west quadrant, outside the base and the centre cross.
  const q = c - 1; // last column/row of the quadrant
  scatter('~', 2, [[[5, 1], [5, 2]], [[6, 3], [7, 3]], [[1, 5], [1, 6]], [[3, 6], [3, 7]], [[6, 0], [7, 0]], [[0, 6], [0, 7]]]);
  scatter('t', 3, [[[5, 3]], [[3, 5]], [[6, 2]], [[2, 6]], [[q, 4]], [[4, q]], [[5, 0]], [[0, 5]], [[6, 4]], [[4, 6]]]);
  scatter('#', 1, [[[q, 2]], [[2, q]], [[5, 4]], [[4, 5]]]);
  scatter('b', 2, [[[6, 1], [7, 1]], [[1, 6], [1, 7]], [[q, 3], [q, 4]], [[3, q], [4, q]], [[5, 5]], [[6, 4], [7, 4]]]);

  // Opening pickups: petals on the pavilion's corners, and a few loose piles and a mochi per quadrant.
  for (const p of four([c - 2, c - 2])) s.petals.push({ x: p[0], y: p[1], amount: 2 });
  const open = (p: XY) => free(p) && !petalsAt(s, p[0], p[1]) && !mochiAt(s, p[0], p[1]);
  const drop = (piles: Pile[], amount: number) => {
    for (let tries = 0; tries < 80; tries++) {
      const p: XY = [nextInt(s, c), nextInt(s, c)];
      if (!open(p)) continue;
      for (const [x, y] of four(p)) piles.push({ x, y, amount });
      return;
    }
  };
  drop(s.petals, 1); drop(s.petals, 1); drop(s.mochi, 1);
}

/** The ring garden, for 5 to 8 teams: the same pavilion and moat on a larger map, with eight base
 *  sites around it. The map is symmetric under quarter turns and mirror images, which maps every site
 *  onto every other, so all teams get the same ground whichever sites are in use.
 *  - Four ladders cross the moat (north, south, west, east); every site is equally far from one.
 *  - Gates stand at the middle of each edge, as on the corner map.
 *  - Ponds, trees, fences and bushes are scattered from the seed and copied to all eight images. */
function buildRingGarden(s: GameState): void {
  const n = s.cfg.size, c = (n - 1) / 2, g = s.grid;
  const all = (p: XY, t: Tile) => { for (const [x, y] of copies(s.cfg, p)) g[y][x] = t; };
  for (const row of g) row.fill('.');
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const d = cheb(x, y, c, c);
    if (d <= 2) g[y][x] = 'P'; else if (d === 3) g[y][x] = '~';
  }
  all([c, c - 3], 'L');
  s.flagSpawn = [c, c];
  all([c, 1], 'G');
  const gate = (a: XY, b: XY) => s.gates.push({ x: a[0], y: a[1], to: b, cooldown: 0 }, { x: b[0], y: b[1], to: a, cooldown: 0 });
  gate([c, 1], [c, n - 2]); gate([1, c], [n - 2, c]);

  // Keep clear: every base site, the centre lines (the way to the ladders and gates) and the moat's bank.
  const reserved = (x: number, y: number) =>
    RING.some(seat => { const [bx, by] = coreTile(n, seat); return cheb(x, y, bx, by) <= 2; }) ||
    x === c || y === c || cheb(x, y, c, c) <= 4;
  const inside = ([x, y]: XY) => x >= 0 && y >= 0 && x < n && y < n;
  const free = (p: XY) => inside(p) && copies(s.cfg, p).every(([x, y]) => g[y][x] === '.' && !reserved(x, y));
  const goals: XY[] = [[c, c - 4], [c, c + 4], [c - 4, c], [c + 4, c], [c, 1], [1, c], [c, c]];
  const reachable = () => RING.every(seat => goals.every(goal => walkable(g, spawnTiles(n, seat)[0], goal)));
  /** Places `count` pieces of `length` tiles in a row, each with all its mirror images, never cutting a base off. */
  const scatter = (tile: Tile, count: number, length: number) => {
    for (let tries = 0; tries < 400 && count > 0; tries++) {
      const x = nextInt(s, n), y = nextInt(s, n);
      const piece: XY[] = Array.from({ length }, (_, i): XY => [x + i, y]);
      if (!piece.every(free)) continue;
      for (const p of piece) all(p, tile);
      if (reachable()) count--; else for (const p of piece) all(p, '.');
    }
  };
  scatter('~', 1, 2); scatter('~', 1, 1);
  scatter('t', 2, 1);
  scatter('#', 1, 1);
  scatter('b', 1, 2); scatter('b', 1, 1);

  // Opening pickups: petals on the pavilion's corners, and loose piles and a mochi near every site.
  for (const p of copies(s.cfg, [c - 2, c - 2]).slice(0, 4)) s.petals.push({ x: p[0], y: p[1], amount: 2 });
  const open = (p: XY) => free(p) && !petalsAt(s, p[0], p[1]) && !mochiAt(s, p[0], p[1]);
  const drop = (piles: Pile[], amount: number) => {
    for (let tries = 0; tries < 200; tries++) {
      const p: XY = [nextInt(s, n), nextInt(s, n)];
      if (p[0] === p[1] || p[0] + p[1] === n - 1 || !open(p)) continue; // on a diagonal a tile is its own mirror image
      for (const [x, y] of copies(s.cfg, p)) piles.push({ x, y, amount });
      return;
    }
  };
  drop(s.petals, 1); drop(s.petals, 1); drop(s.mochi, 1);
}

export interface TeamSeat { id: TeamId; tag: string; name: string }

export function createGame(cfg: GameConfig, seed: number, teams: TeamSeat[], agents: AgentInfo[]): GameState {
  const n = cfg.size, ring = cfg.layout === 'ring';
  if (n < (ring ? RING_SIZE : 17) || n % 2 === 0) throw new Error(`size must be odd and at least ${ring ? RING_SIZE : 17}`);
  const sites = ring ? RING : SEATS;
  if (teams.some(t => !sites.includes(t.id)) || new Set(teams.map(t => t.id)).size !== teams.length) {
    throw new Error(`teams on the ${ring ? 'ring' : 'corner'} map sit at different sites out of: ${sites.join(', ')}`);
  }
  const c = (n - 1) / 2;
  const s: GameState = {
    cfg, seed, rng: seed | 0, tick: 0,
    grid: Array.from({ length: n }, () => Array<Tile>(n).fill('.')),
    petals: [], mochi: [], fireworks: [], agents: [],
    teams: teams.map(t => t.id), names: Object.fromEntries(teams.map(t => [t.id, t.name])),
    bases: [], flag: { x: c, y: c, carrier: null, heatTeam: null, heat: 0, idle: 0 }, flagSpawn: [c, c], gates: [],
    scores: Object.fromEntries(teams.map(t => [t.id, 0])), collected: Object.fromEntries(teams.map(t => [t.id, 0])), overtime: false,
    over: false, winner: null, endReason: '',
  };
  buildGarden(s);
  for (const t of teams) {
    const [x, y] = coreTile(n, t.id);
    s.grid[y][x] = 'B';
    s.bases.push({ id: `${t.tag}-base`, team: t.id, x, y, hp: cfg.baseHp, maxHp: cfg.baseHp, standing: true });
  }
  for (const info of agents) {
    const [x, y] = spawnTiles(n, info.team)[info.role === 'leader' ? 0 : 1];
    s.agents.push({
      id: info.id, team: info.team, role: info.role, model: info.model, speed: info.speed,
      x, y, hp: cfg.maxHp, petals: Math.min(cfg.petalCap, info.startPetals), mochi: 0,
      alive: true, stranded: false, strandCause: '', lastHitBy: '', deaths: 0, respawnTick: null, lastSafe: [x, y],
    });
  }
  return s;
}

// ------------------------------------------------------------------ the tick

type Push = (type: string, text: string, at: XY[], agents: string[], data?: Record<string, unknown>) => void;

export interface StepOutput {
  events: GameEvent[];
  /** Per agent: "ok", or why its action failed. */
  results: Record<string, string>;
}

export function step(s: GameState, actions: Record<string, Action>): StepOutput {
  if (s.over) throw new Error('game is over');
  const cfg = s.cfg, n = cfg.size, c = (n - 1) / 2, flag = s.flag;
  s.tick++;
  const events: GameEvent[] = [];
  const push: Push = (type, text, at, agents, data) => events.push({ type, text, at, agents, data });
  const results: Record<string, string> = {};
  const fail = (a: AgentState, why: string) => { results[a.id] = `failed: ${why}`; };
  const P = (x: number, y: number) => `(${x},${y})`;
  const roll = (chance: number) => nextFloat(s) * 100 < chance;
  const team = (id: TeamId) => `team ${s.names[id]}`;

  const living = s.agents.filter(a => a.alive);
  // Random processing order each tick, so no seat wins ties.
  const order = shuffle(s, living);
  const act = new Map<string, Action>();
  for (const a of order) {
    const raw = actions[a.id] ?? WAIT;
    results[a.id] = 'ok';
    if (a.stranded && raw.type !== 'wait') { fail(a, 'you are in the water and cannot act'); act.set(a.id, WAIT); }
    else if (flag.carrier === a.id && (raw.type === 'shoot' || raw.type === 'firework')) {
      fail(a, `you cannot ${raw.type === 'shoot' ? 'shoot' : 'throw fireworks'} while carrying the flag`); act.set(a.id, WAIT);
    } else act.set(a.id, raw);
  }

  // ---- helpers
  const take = (a: AgentState, piles: Pile[], kind: 'petals' | 'mochi', cap: number) => {
    const pile = pileAt(piles, a.x, a.y);
    if (!pile) return;
    const amount = Math.min(pile.amount, cap - a[kind]);
    if (amount <= 0) return;
    a[kind] += amount; pile.amount -= amount;
    if (kind === 'petals') s.collected[a.team] += amount;
    if (pile.amount === 0) piles.splice(piles.indexOf(pile), 1);
    push('pickup', `${a.id} picked up ${kind === 'mochi' ? (amount === 1 ? 'a mochi' : `${amount} mochi`) : `${amount} petal${amount === 1 ? '' : 's'}`} at ${P(a.x, a.y)}`,
      [[a.x, a.y]], [a.id], { kind, amount });
  };
  const droppedBy = new Set<string>(); // agents who lost the flag this tick cannot scoop it straight back up
  const takeFlag = (a: AgentState) => {
    flag.carrier = a.id; flag.x = a.x; flag.y = a.y; flag.idle = 0;
    if (flag.heatTeam !== a.team) { flag.heatTeam = a.team; flag.heat = 0; }
    push('flag_pickup', `${a.id} picked up the flag at ${P(a.x, a.y)}`, [[a.x, a.y]], [a.id], { team: a.team });
  };
  const pickUp = (a: AgentState) => {
    take(a, s.petals, 'petals', cfg.petalCap); take(a, s.mochi, 'mochi', cfg.mochiCap);
    if (!flag.carrier && flag.x === a.x && flag.y === a.y && !droppedBy.has(a.id)) takeFlag(a);
  };
  const returnFlag = (reason: 'idle' | 'lost', from: XY) => {
    const [fx, fy] = s.flagSpawn;
    Object.assign(flag, { x: fx, y: fy, carrier: null, heatTeam: null, heat: 0, idle: 0 });
    push('flag_returned', `The flag returned to the pavilion at ${P(fx, fy)}`, [from, [fx, fy]], [], { reason });
  };
  /** Put a loose flag on a tile: whoever stands there catches it; water sends it home. */
  const placeFlag = (x: number, y: number, from: XY) => {
    flag.carrier = null; flag.idle = 0;
    if (!inBounds(s, x, y) || !isStandable(s.grid[y][x])) return returnFlag('lost', from);
    flag.x = x; flag.y = y;
    const catcher = agentAt(s, x, y);
    if (catcher && !catcher.stranded && !droppedBy.has(catcher.id)) takeFlag(catcher);
  };
  const dropFlag = (a: AgentState, reason: 'bonked' | 'knocked_out' | 'stranded', where: XY) => {
    if (flag.carrier !== a.id) return;
    droppedBy.add(a.id);
    push('flag_drop', `${a.id} dropped the flag at ${P(where[0], where[1])}`, [[a.x, a.y], where], [a.id], { reason, landed: where });
    placeFlag(where[0], where[1], [a.x, a.y]);
  };
  const strand = (a: AgentState, cause: string) => {
    if (a.stranded) return;
    a.stranded = true; a.strandCause = cause;
    push('stranded', `${a.id} ${cause} at ${P(a.x, a.y)} and is splashing in the water`, [[a.x, a.y]], [a.id], { cause });
    dropFlag(a, 'stranded', a.lastSafe);
  };
  /** Called whenever an agent arrives on, or is left standing on, a tile. */
  const land = (a: AgentState, cause: string) => {
    if (isHazard(s.grid[a.y][a.x])) return strand(a, cause);
    a.lastSafe = [a.x, a.y];
    if (flag.carrier === a.id) { flag.x = a.x; flag.y = a.y; }
    pickUp(a);
  };
  const drop = (piles: Pile[], x: number, y: number, amount: number) => {
    const pile = pileAt(piles, x, y);
    if (pile) pile.amount += amount; else piles.push({ x, y, amount });
  };
  const resolveKnockouts = () => {
    for (const a of s.agents) {
      if (!a.alive || a.hp > 0) continue;
      const solid = isStandable(s.grid[a.y][a.x]);
      const cause = a.lastHitBy === 'water' ? `went under in the water (${a.strandCause})` : `knocked out by ${a.lastHitBy}`;
      dropFlag(a, 'knocked_out', solid ? [a.x, a.y] : a.lastSafe);
      a.alive = false; a.hp = 0; a.deaths++;
      if (solid) {
        if (a.petals > 0) drop(s.petals, a.x, a.y, a.petals);
        if (a.mochi > 0) drop(s.mochi, a.x, a.y, a.mochi);
      }
      a.petals = 0; a.mochi = 0; a.stranded = false;
      a.respawnTick = baseOf(s, a.team).standing ? s.tick + cfg.respawnBase + cfg.respawnStep * (a.deaths - 1) : null;
      push('knocked_out', `${a.id} is knocked out: ${cause}${a.respawnTick === null ? ' — and will not return' : `; back at the end of tick ${a.respawnTick}`}`,
        [[a.x, a.y]], [a.id], { cause, respawnTick: a.respawnTick });
    }
  };
  /** Shove an agent one tile; returns false if something is in the way. */
  const shove = (a: AgentState, dx: number, dy: number, cause: 'bonk' | 'firework' | 'flag', by: string, strandCause: string): boolean => {
    if (!a.alive || a.stranded || (dx === 0 && dy === 0)) return false;
    const x = a.x + dx, y = a.y + dy;
    if (!inBounds(s, x, y) || isSolid(s.grid[y][x]) || agentAt(s, x, y)) return false;
    const from: XY = [a.x, a.y];
    a.x = x; a.y = y;
    push('knockback', `${a.id} was sent flying to ${P(x, y)}`, [from, [x, y]], [a.id], { from, to: [x, y], cause, by });
    land(a, strandCause);
    return true;
  };
  const hitBase = (b: Base, damage: number, by: string, how: 'bonk' | 'shoot' | 'firework' | 'overtime', attacker?: AgentState) => {
    if (!b.standing) return;
    b.hp = Math.max(0, b.hp - damage);
    push('base_hit', how === 'overtime' ? `${b.id} lost ${damage} HP to overtime (${b.hp} left)` : `${by} hit ${b.id} for ${damage} (${b.hp} left)`,
      attacker ? [[attacker.x, attacker.y], [b.x, b.y]] : [[b.x, b.y]], attacker ? [attacker.id] : [],
      { base: b.id, team: b.team, damage, hp: b.hp, by, how });
    if (b.hp > 0) return;
    b.standing = false; s.grid[b.y][b.x] = 'x';
    for (const a of s.agents) if (a.team === b.team && !a.alive) a.respawnTick = null;
    push('base_destroyed', `${b.id} was destroyed: ${team(b.team)} can no longer respawn or score`, [[b.x, b.y]], [], { base: b.id, team: b.team });
  };
  /** A blast: damage and knockback for agents, damage for base cores. */
  const blast = (x: number, y: number, by: string, cause: 'firework' | 'flag', spare?: AgentState) => {
    const caught = order.filter(a => a.alive && cheb(a.x, a.y, x, y) <= 1);
    for (const a of caught) { a.hp -= cfg.fireworkDamage; a.lastHitBy = by; }
    for (const b of s.bases) if (cheb(b.x, b.y, x, y) <= 1) hitBase(b, cfg.fireworkDamage, by, 'firework');
    return { caught, after: () => {
      resolveKnockouts();
      for (const a of caught) {
        if (a === spare) continue;
        shove(a, Math.sign(a.x - x), Math.sign(a.y - y), cause, by, `was blown into the water by ${by}`);
      }
    } };
  };

  // 1. Building. Fences and bridges go up before anyone moves.
  for (const a of order) {
    const ac = act.get(a.id)!;
    if (ac.type !== 'fence' && ac.type !== 'bridge') continue;
    const d = ac.dirs[0];
    if (!d) { fail(a, 'no direction given'); continue; }
    const x = a.x + DIRS[d][0], y = a.y + DIRS[d][1];
    const cost = ac.type === 'fence' ? cfg.fenceCost : cfg.bridgeCost;
    if (!inBounds(s, x, y)) { fail(a, 'that is off the map'); continue; }
    if (a.petals < cost) { fail(a, `not enough petals (need ${cost}, have ${a.petals})`); continue; }
    if (agentAt(s, x, y)) { fail(a, `${P(x, y)} is occupied by ${agentAt(s, x, y)!.id}`); continue; }
    const tile = s.grid[y][x];
    if (ac.type === 'fence') {
      if (tile !== '.') { fail(a, `a fence needs plain grass; ${P(x, y)} is ${tileName(tile)}`); continue; }
      if (petalsAt(s, x, y) || mochiAt(s, x, y) || (!flag.carrier && flag.x === x && flag.y === y)) { fail(a, `there is something lying on ${P(x, y)}; pick it up first`); continue; }
      s.grid[y][x] = '#';
      push('fence_built', `${a.id} put up a fence at ${P(x, y)}`, [[x, y]], [a.id]);
    } else {
      if (tile !== '~') { fail(a, `a bridge needs pond water; ${P(x, y)} is ${tileName(tile)}`); continue; }
      const ladder = cheb(x, y, c, c) === 3;
      s.grid[y][x] = '=';
      push('bridge_built', ladder ? `${a.id} built a ladder across the moat at ${P(x, y)}` : `${a.id} built a bridge at ${P(x, y)}`, [[x, y]], [a.id], { ladder });
    }
    a.petals -= cost;
  }

  // 2. Movement, one step at a time so 2-speed agents interleave fairly.
  const moveNotes = new Map<string, string[]>();
  const note = (a: AgentState, text: string) => moveNotes.set(a.id, [...(moveNotes.get(a.id) ?? []), text]);
  const extraSteps = new Set<string>();
  const moved = new Set<string>();
  const speedOf = (a: AgentState) => (flag.carrier === a.id ? 1 : a.speed);
  const maxSteps = Math.max(1, ...living.map(a => a.speed)) + 1;
  for (let i = 0; i < maxSteps; i++) {
    const props: { a: AgentState; x: number; y: number; ok: boolean }[] = [];
    for (const a of order) {
      const ac = act.get(a.id)!;
      if (ac.type !== 'move' || a.stranded || !a.alive) continue;
      if (i === 0 && ac.dirs.length === 0) { note(a, 'no direction given'); continue; }
      if (i >= ac.dirs.length) continue;
      if (i >= speedOf(a)) { extraSteps.add(a.id); continue; }
      const d = ac.dirs[i];
      const x = a.x + DIRS[d][0], y = a.y + DIRS[d][1];
      if (!inBounds(s, x, y)) { note(a, `step ${i + 1} (${d}) blocked: edge of the map`); continue; }
      if (isSolid(s.grid[y][x])) { note(a, `step ${i + 1} (${d}) blocked: ${tileName(s.grid[y][x])} at ${P(x, y)}`); continue; }
      props.push({ a, x, y, ok: true });
    }
    // Two agents going for the same tile: one gets it (the tick's random order decides), the rest stay put.
    for (const p of props) {
      const first = props.find(q => q.x === p.x && q.y === p.y)!;
      if (first !== p) {
        p.ok = false;
        note(p.a, `step ${i + 1} blocked: ${first.a.id} went for ${P(p.x, p.y)} at the same moment and got there first`);
      }
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const p of props) {
        if (!p.ok) continue;
        const occ = agentAt(s, p.x, p.y);
        if (!occ) continue;
        const leaving = props.find(q => q.a === occ && q.ok);
        const swapping = leaving && leaving.x === p.a.x && leaving.y === p.a.y;
        if (!leaving || swapping) {
          p.ok = false; changed = true;
          note(p.a, `step ${i + 1} blocked: ${occ.id} is on ${P(p.x, p.y)}`);
        }
      }
    }
    for (const p of props) {
      if (!p.ok) continue;
      const from: XY = [p.a.x, p.a.y];
      p.a.x = p.x; p.a.y = p.y; moved.add(p.a.id);
      push('move', `${p.a.id} moved to ${P(p.x, p.y)}`, [from, [p.x, p.y]], [p.a.id], { from, to: [p.x, p.y], step: i });
    }
    for (const p of props) if (p.ok) land(p.a, isHigh(s.grid[p.a.lastSafe[1]][p.a.lastSafe[0]]) ? 'stepped off the pavilion into the moat' : 'walked into the pond');
  }
  for (const [id, notes] of moveNotes) results[id] = `failed: ${notes.join('; ')}`;
  for (const id of extraSteps) {
    const a = living.find(o => o.id === id)!, speed = speedOf(a);
    results[id] += ` (${flag.carrier === id ? 'the flag slows you to 1 step' : `your speed is ${speed}`}: only the first ${speed === 1 ? 'step' : `${speed} steps`} counted)`;
  }

  // 2b. Shrine gates: whoever walked onto a ready gate comes out of its partner.
  for (const a of order) {
    if (!moved.has(a.id) || !a.alive || a.stranded || s.grid[a.y][a.x] !== 'G') continue;
    const gate = s.gates.find(gt => gt.x === a.x && gt.y === a.y)!;
    const why = flag.carrier === a.id ? 'the gate will not take the flag'
      : gate.cooldown > 0 ? `the gate is recharging for ${gate.cooldown} more tick${gate.cooldown === 1 ? '' : 's'}`
      : agentAt(s, gate.to[0], gate.to[1]) ? `${agentAt(s, gate.to[0], gate.to[1])!.id} is standing on the far gate` : '';
    if (why) { results[a.id] = `ok, but you were not teleported: ${why}`; continue; }
    const from: XY = [a.x, a.y];
    [a.x, a.y] = gate.to; a.lastSafe = [a.x, a.y];
    for (const gt of s.gates) if ((gt.x === from[0] && gt.y === from[1]) || (gt.x === a.x && gt.y === a.y)) gt.cooldown = cfg.gateCooldown + 1;
    push('teleport', `${a.id} stepped through the gate at ${P(from[0], from[1])} and came out at ${P(a.x, a.y)}`, [from, [a.x, a.y]], [a.id], { from, to: [a.x, a.y] });
  }

  // 3. Rescues: pull a stranded agent back onto solid ground before it soaks.
  for (const a of order) {
    const ac = act.get(a.id)!;
    if (ac.type !== 'rescue' || !a.alive) continue;
    const v = s.agents.find(o => o.alive && o.id === ac.target);
    if (!v) { fail(a, `no agent called "${ac.target}" is on the field`); continue; }
    if (!v.stranded) { fail(a, `${v.id} is not stranded`); continue; }
    if (cheb(a.x, a.y, v.x, v.y) > 1) { fail(a, `too far: you must be next to ${v.id}`); continue; }
    const freeAround = (cx: number, cy: number) => {
      const out: XY[] = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx, y = cy + dy;
        if (inBounds(s, x, y) && isStandable(s.grid[y][x]) && !agentAt(s, x, y)) out.push([x, y]);
      }
      return out;
    };
    let spots = freeAround(v.x, v.y);
    if (!spots.length) spots = freeAround(a.x, a.y);
    if (!spots.length) { fail(a, `no free ground near ${v.id} to pull them onto`); continue; }
    spots.sort((p, q) => dist(p[0], p[1], a.x, a.y) + dist(p[0], p[1], v.x, v.y) - dist(q[0], q[1], a.x, a.y) - dist(q[0], q[1], v.x, v.y) || p[1] - q[1] || p[0] - q[0]);
    const from: XY = [v.x, v.y];
    [v.x, v.y] = spots[0];
    v.stranded = false; v.strandCause = ''; v.lastSafe = [v.x, v.y];
    push('rescue', `${a.id} pulled ${v.id} out of the water onto ${P(v.x, v.y)}`, [from, [v.x, v.y], [a.x, a.y]], [a.id, v.id], { from, to: [v.x, v.y] });
    pickUp(v);
  }

  // 4. Throws to other agents: mochi, and the flag. Either can miss.
  const around: XY[] = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  for (const a of order) {
    const ac = act.get(a.id)!;
    if (!a.alive || (ac.type !== 'mochi' && ac.type !== 'pass')) continue;
    const isFlag = ac.type === 'pass';
    if (isFlag ? flag.carrier !== a.id : a.mochi < 1) { fail(a, isFlag ? 'you are not carrying the flag' : 'you are not carrying a mochi'); continue; }
    const heal = (t: AgentState) => { const before = t.hp; t.hp = Math.min(cfg.maxHp, t.hp + cfg.mochiHeal); return t.hp - before; };
    if (!isFlag && (!ac.target || ac.target === a.id)) {
      a.mochi--;
      const healed = heal(a);
      push('mochi_eaten', `${a.id} ate a mochi and healed ${healed}`, [[a.x, a.y]], [a.id], { healed });
      continue;
    }
    const t = s.agents.find(o => o.alive && o.id === ac.target);
    const thing = isFlag ? 'flag' : 'mochi', range = isFlag ? cfg.flagPassRange : cfg.mochiRange;
    if (!t || t === a) { fail(a, t ? 'you cannot pass to yourself' : `no agent called "${ac.target}" is on the field`); continue; }
    if (dist(a.x, a.y, t.x, t.y) > range) { fail(a, `${t.id} is more than ${range} tiles away; you kept the ${thing}`); continue; }
    if (!lineClear(s, a.x, a.y, t.x, t.y)) { fail(a, `something solid is between you and ${t.id}; you kept the ${thing}`); continue; }
    const chance = throwChance(s, a, t), spots: XY[] = [[a.x, a.y], [t.x, t.y]];
    const caught = roll(chance) && !(isFlag && t.stranded);
    const [ox, oy] = around[nextInt(s, around.length)];
    const lx = t.x + ox, ly = t.y + oy;
    if (isFlag) {
      droppedBy.add(a.id);
      if (caught) {
        push('flag_pass', `${a.id} threw the flag to ${t.id}`, spots, [a.id, t.id], { target: t.id, chance });
        flag.carrier = null; flag.x = t.x; flag.y = t.y; takeFlag(t);
      } else {
        results[a.id] = `failed: the throw missed ${t.id} and the flag landed near ${P(lx, ly)}`;
        push('flag_pass_missed', `${a.id} threw the flag to ${t.id} but missed; it came down at ${P(lx, ly)}`, spots, [a.id], { target: t.id, chance, landed: [lx, ly] });
        placeFlag(lx, ly, [a.x, a.y]);
      }
      continue;
    }
    a.mochi--;
    if (caught) {
      const healed = heal(t);
      push('mochi_thrown', `${a.id} threw a mochi to ${t.id}, healing ${healed}`, spots, [a.id, t.id], { target: t.id, healed, chance });
      continue;
    }
    const lands = inBounds(s, lx, ly) && isStandable(s.grid[ly][lx]);
    results[a.id] = `failed: the throw missed ${t.id}${lands ? ` and the mochi landed at ${P(lx, ly)}` : ' and the mochi was lost'}`;
    push('mochi_missed', `${a.id} threw a mochi to ${t.id} but missed; ${lands ? `it landed at ${P(lx, ly)}` : 'it was lost'}`,
      spots, [a.id], { target: t.id, chance, landed: lands ? [lx, ly] : null });
    if (lands) {
      drop(s.mochi, lx, ly, 1);
      const catcher = agentAt(s, lx, ly);
      if (catcher && !catcher.stranded) take(catcher, s.mochi, 'mochi', cfg.mochiCap);
    }
  }

  // 5. Attacks and firework throws. Damage lands all at once, so trades happen.
  const hits: { target: AgentState; amount: number; by: string }[] = [];
  const shoves: { a: AgentState; t: AgentState }[] = [];
  for (const a of order) {
    const ac = act.get(a.id)!;
    if (ac.type === 'bonk' || ac.type === 'shoot') {
      const base = s.bases.find(b => b.id.toUpperCase() === ac.target.toUpperCase());
      if (base) {
        if (base.team === a.team) { fail(a, 'that is your own base'); continue; }
        if (!base.standing) { fail(a, `${base.id} is already destroyed`); continue; }
        if (ac.type === 'bonk') {
          if (cheb(a.x, a.y, base.x, base.y) > 1) { fail(a, `${base.id} is not next to you`); continue; }
          hitBase(base, cfg.bonkDamage, a.id, 'bonk', a);
        } else {
          if (a.petals < cfg.shootCost) { fail(a, `a petal shot costs ${cfg.shootCost} petal and you have ${a.petals}`); continue; }
          if (dist(a.x, a.y, base.x, base.y) > shotRange(s, a)) { fail(a, `${base.id} is out of range; no petal spent`); continue; }
          if (!lineClear(s, a.x, a.y, base.x, base.y)) { fail(a, `something solid blocks the shot at ${base.id}; no petal spent`); continue; }
          a.petals -= cfg.shootCost;
          hitBase(base, cfg.shootDamage, a.id, 'shoot', a);
        }
        continue;
      }
      const t = s.agents.find(o => o.alive && o.id === ac.target);
      if (!t || t === a) { fail(a, t ? 'you cannot attack yourself' : `no agent or base called "${ac.target}" is on the field`); continue; }
      const spots: XY[] = [[a.x, a.y], [t.x, t.y]];
      if (ac.type === 'bonk') {
        if (cheb(a.x, a.y, t.x, t.y) > 1) {
          const why = `${t.id} is not next to you`;
          fail(a, why);
          push('bonk_miss', `${a.id} swung at ${t.id} and hit nothing (${why})`, spots, [a.id], { target: t.id, reason: 'out_of_range' });
          continue;
        }
        hits.push({ target: t, amount: cfg.bonkDamage, by: `${a.id} (bonk)` });
        shoves.push({ a, t });
        push('bonk', `${a.id} bonked ${t.id} for ${cfg.bonkDamage}`, spots, [a.id, t.id], { target: t.id, damage: cfg.bonkDamage });
        continue;
      }
      if (a.petals < cfg.shootCost) { fail(a, `a petal shot costs ${cfg.shootCost} petal${cfg.shootCost === 1 ? '' : 's'} and you have ${a.petals}`); continue; }
      const chance = shotChance(s, a, t);
      const aimed = dist(a.x, a.y, t.x, t.y) > shotRange(s, a) ? 'out_of_range' : !lineClear(s, a.x, a.y, t.x, t.y) ? 'blocked' : '';
      if (!aimed) a.petals -= cfg.shootCost; // the petal is spent whether or not it lands
      const reason = aimed || (roll(chance) ? '' : 'missed');
      if (reason) {
        const why = reason === 'out_of_range' ? `${t.id} is out of range; no petal spent` : reason === 'blocked' ? `something solid blocks the shot at ${t.id}; no petal spent` : `the shot missed (${chance}% chance)`;
        fail(a, why);
        push('shoot_miss', `${a.id} shot at ${t.id} and missed (${why})`, spots, [a.id], { target: t.id, chance, reason });
        continue;
      }
      hits.push({ target: t, amount: cfg.shootDamage, by: `${a.id} (shot)` });
      push('shoot', `${a.id} shot ${t.id} for ${cfg.shootDamage}`, spots, [a.id, t.id], { target: t.id, damage: cfg.shootDamage, chance });
    } else if (ac.type === 'firework') {
      const { x, y } = ac;
      if (!Number.isInteger(x) || !Number.isInteger(y) || !inBounds(s, x, y)) { fail(a, 'target is off the map'); continue; }
      if (a.petals < cfg.fireworkCost) { fail(a, `not enough petals (need ${cfg.fireworkCost}, have ${a.petals})`); continue; }
      if (cheb(a.x, a.y, x, y) > cfg.fireworkRange) { fail(a, `${P(x, y)} is more than ${cfg.fireworkRange} tiles away`); continue; }
      a.petals -= cfg.fireworkCost;
      s.fireworks.push({ x, y, owner: a.id, explodeTick: s.tick + 1 });
      push('firework_thrown', `${a.id} threw a firework to ${P(x, y)}; it goes off at the end of tick ${s.tick + 1}`,
        [[a.x, a.y], [x, y]], [a.id], { x, y, explodeTick: s.tick + 1 });
    }
  }
  for (const h of hits) { h.target.hp -= h.amount; h.target.lastHitBy = h.by; }
  // A bonk knocks the flag out of the target's hands, then shoves them one tile away.
  for (const { t } of shoves) if (flag.carrier === t.id) dropFlag(t, 'bonked', [t.x, t.y]);
  resolveKnockouts();
  for (const { a, t } of shoves) shove(t, Math.sign(t.x - a.x), Math.sign(t.y - a.y), 'bonk', a.id, `was bonked into the water by ${a.id}`);

  // 6. Fireworks thrown last tick go off.
  const due = s.fireworks.filter(b => b.explodeTick <= s.tick);
  s.fireworks = s.fireworks.filter(b => b.explodeTick > s.tick);
  for (const b of due) {
    const by = `${b.owner}'s firework`;
    const fences: XY[] = [], bridges: XY[] = [], bushes: XY[] = [];
    const { caught, after } = blast(b.x, b.y, by, 'firework');
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = b.x + dx, y = b.y + dy;
      if (!inBounds(s, x, y)) continue;
      if (s.grid[y][x] === '#') { s.grid[y][x] = '.'; fences.push([x, y]); }
      else if (s.grid[y][x] === '=') { s.grid[y][x] = '~'; bridges.push([x, y]); }
      else if (s.grid[y][x] === 'b') { s.grid[y][x] = '.'; bushes.push([x, y]); }
    }
    const plural = (k: number, word: string) => `${k} ${word}${k > 1 ? (word.endsWith('sh') ? 'es' : 's') : ''}`;
    const parts = [`${by} went off at ${P(b.x, b.y)}`];
    if (caught.length) parts.push(`hitting ${caught.map(a => a.id).join(', ')} for ${cfg.fireworkDamage}`);
    if (fences.length) parts.push(`flattening ${plural(fences.length, 'fence')}`);
    if (bridges.length) parts.push(`destroying ${plural(bridges.length, 'bridge')}`);
    if (bushes.length) parts.push(`burning away ${plural(bushes.length, 'bush')}`);
    push('firework_exploded', parts.join(', '), [[b.x, b.y]], caught.map(a => a.id),
      { x: b.x, y: b.y, owner: b.owner, hit: caught.map(a => a.id), damage: cfg.fireworkDamage, fences, bridges, bushes });
    after();
    for (const a of order) if (a.alive && !a.stranded && isHazard(s.grid[a.y][a.x])) strand(a, `fell in when ${by} destroyed the bridge`);
    if (!flag.carrier && isHazard(s.grid[flag.y][flag.x])) returnFlag('lost', [flag.x, flag.y]);
  }

  // 7. Stranded agents lose HP in the cold water.
  for (const a of order) {
    if (!a.alive || !a.stranded) continue;
    a.hp -= cfg.strandedDamage; a.lastHitBy = 'water';
    push('soak', `${a.id} lost ${cfg.strandedDamage} HP in the cold water at ${P(a.x, a.y)}`, [[a.x, a.y]], [a.id], { damage: cfg.strandedDamage });
  }
  resolveKnockouts();

  // 8. The flag: pick-ups by whoever stands on it, the fuse, and captures.
  if (!flag.carrier) {
    const stander = agentAt(s, flag.x, flag.y);
    if (stander && !stander.stranded && !droppedBy.has(stander.id)) takeFlag(stander);
  }
  let carrier = carrierOf(s);
  if (carrier) {
    flag.x = carrier.x; flag.y = carrier.y;
    const base = baseOf(s, carrier.team);
    if (base.standing && inZone(base, carrier.x, carrier.y)) {
      const score = ++s.scores[carrier.team];
      push('capture', `${carrier.id} carried the flag home: ${team(carrier.team)} has ${score} of ${cfg.capturesToWin} captures`,
        [[carrier.x, carrier.y]], [carrier.id], { team: carrier.team, score, needed: cfg.capturesToWin });
      const [fx, fy] = s.flagSpawn;
      Object.assign(flag, { x: fx, y: fy, carrier: null, heatTeam: null, heat: 0, idle: 0 });
      push('flag_spawn', `A new flag stands on the pavilion at ${P(fx, fy)}`, [[fx, fy]], []);
    } else if (++flag.heat >= cfg.flagFuse) {
      const by = 'the flag exploding';
      const { caught, after } = blast(carrier.x, carrier.y, by, 'flag', carrier);
      push('flag_exploded', `The flag's fuse ran out in ${carrier.id}'s hands at ${P(carrier.x, carrier.y)}${caught.length ? `, hitting ${caught.map(a => a.id).join(', ')} for ${cfg.fireworkDamage}` : ''}`,
        [[carrier.x, carrier.y]], caught.map(a => a.id), { carrier: carrier.id, team: carrier.team, hit: caught.map(a => a.id), damage: cfg.fireworkDamage });
      const from: XY = [carrier.x, carrier.y];
      droppedBy.add(carrier.id); flag.carrier = null;
      after();
      returnFlag('lost', from);
    }
  } else if (flag.x !== s.flagSpawn[0] || flag.y !== s.flagSpawn[1]) {
    if (++flag.idle >= cfg.flagIdleReturn) returnFlag('idle', [flag.x, flag.y]);
  }
  carrier = carrierOf(s);

  // 9. Resting in your own base heals.
  for (const a of order) {
    const base = baseOf(s, a.team);
    if (!a.alive || a.stranded || !base.standing || !inZone(base, a.x, a.y) || a.hp >= cfg.maxHp) continue;
    const before = a.hp;
    a.hp = Math.min(cfg.maxHp, a.hp + cfg.baseHeal);
    push('base_heal', `${a.id} rested at ${base.id} and healed ${a.hp - before}`, [[a.x, a.y]], [a.id], { healed: a.hp - before });
  }

  // 10. Overtime: every base starts to burn down, so the match must end.
  if (s.tick >= cfg.overtimeStart) {
    if (!s.overtime) {
      s.overtime = true;
      push('overtime', `Overtime: every base now loses ${cfg.overtimeBaseDamage} HP each tick`, [], [], { damage: cfg.overtimeBaseDamage });
    }
    for (const b of s.bases) hitBase(b, cfg.overtimeBaseDamage, 'overtime', 'overtime');
  }

  // 11. Respawns.
  for (const a of s.agents) {
    if (a.alive || a.respawnTick === null || a.respawnTick > s.tick) continue;
    const base = baseOf(s, a.team);
    if (!base.standing) { a.respawnTick = null; continue; }
    const spots = [...spawnTiles(n, a.team), ...around.map(([dx, dy]): XY => [base.x + dx, base.y + dy])]
      .filter(([x, y]) => isStandable(s.grid[y][x]) && !agentAt(s, x, y));
    if (!spots.length) continue; // base is crowded; try again next tick
    Object.assign(a, { x: spots[0][0], y: spots[0][1], alive: true, hp: cfg.maxHp, petals: cfg.startPetals, mochi: 0, stranded: false, respawnTick: null, lastHitBy: '' });
    a.lastSafe = [a.x, a.y];
    push('respawn', `${a.id} is back at ${base.id}`, [[a.x, a.y]], [a.id]);
    pickUp(a);
  }

  // 12. New pickups, and gates recharge.
  const empty = (x: number, y: number) => s.grid[y][x] === '.' && !petalsAt(s, x, y) && !mochiAt(s, x, y) && !agentAt(s, x, y) &&
    !s.bases.some(b => cheb(x, y, b.x, b.y) <= 1);
  const scatter = (piles: Pile[], type: string, text: string) => {
    for (let tries = 0; tries < 60; tries++) {
      const p: XY = [nextInt(s, n), nextInt(s, n)];
      const tiles = copies(cfg, p).filter(([x, y], i, list) => list.findIndex(o => o[0] === x && o[1] === y) === i);
      if (!tiles.every(([x, y]) => empty(x, y))) continue;
      for (const [x, y] of tiles) piles.push({ x, y, amount: 1 });
      push(type, `${text} at ${tiles.map(t => P(t[0], t[1])).join(', ')}`, tiles, []);
      return;
    }
  };
  if (s.tick % cfg.petalSpawnEvery === 0) scatter(s.petals, 'petal_spawn', 'Petals drifted down');
  if (s.tick % cfg.mochiEvery === 0) scatter(s.mochi, 'mochi_spawn', 'Mochi appeared');
  if (s.tick % cfg.basePetalEvery === 0) {
    for (const b of s.bases) {
      if (!b.standing) continue;
      const [x, y] = doorstep(n, b.team), pile = petalsAt(s, x, y);
      if (pile && pile.amount >= 3) continue;
      drop(s.petals, x, y, 1);
      push('petal_spawn', `A petal grew at ${b.id}`, [[x, y]], [], { base: b.team });
      const keeper = agentAt(s, x, y);
      if (keeper && !keeper.stranded) take(keeper, s.petals, 'petals', cfg.petalCap);
    }
  }
  for (const gt of s.gates) if (gt.cooldown > 0) gt.cooldown--;

  // 13. Is it over?
  const inPlay = (t: TeamId) => baseOf(s, t).standing || s.agents.some(a => a.team === t && a.alive);
  for (const t of s.teams) {
    if (!inPlay(t) && !events.some(e => e.type === 'team_out' && e.data?.team === t) && !outTeams(s).has(t)) {
      outTeams(s).add(t);
      push('team_out', `${team(t)} is out of the match`, [], [], { team: t });
    }
  }
  const champion = s.teams.find(t => s.scores[t] >= cfg.capturesToWin);
  const remaining = s.teams.filter(inPlay);
  if (champion) finish(s, champion, `${cfg.capturesToWin} flag captures`);
  else if (remaining.length === 1 && s.teams.length > 1) finish(s, remaining[0], 'last team standing');
  else if (remaining.length === 0) decide(s, 'every team went out on the same tick');
  else if (s.tick >= cfg.maxTicks) decide(s, `the ${cfg.maxTicks}-tick limit was reached`);
  if (s.over) push('game_over', s.winner === 'draw' ? `Draw: ${s.endReason}` : `${team(s.winner as TeamId)} wins: ${s.endReason}`, [], [], { winner: s.winner });

  return { events, results };
}

const OUT = new WeakMap<GameState, Set<TeamId>>();
function outTeams(s: GameState): Set<TeamId> {
  let set = OUT.get(s);
  if (!set) OUT.set(s, set = new Set());
  return set;
}

function finish(s: GameState, winner: TeamId | 'draw', reason: string) {
  s.over = true; s.winner = winner; s.endReason = reason;
}

const rankKey = (st: Standing) => [st.captures, st.survivors, st.collected, st.baseHp, st.agentHp];

/** Every team's final line, best first: captures, then agents still standing, then petals collected, then base HP, then agents' HP. */
export function standings(s: GameState): Standing[] {
  return s.teams.map((team): Standing => {
    const alive = s.agents.filter(a => a.team === team && a.alive);
    return { team, captures: s.scores[team], survivors: alive.length, collected: s.collected[team], baseHp: baseOf(s, team).hp, agentHp: alive.reduce((sum, a) => sum + a.hp, 0) };
  }).sort((a, b) => {
    const ka = rankKey(a), kb = rankKey(b);
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return kb[i] - ka[i];
    return 0;
  });
}

/** Decide a match that did not end by captures or elimination. A tie on every measure is a draw. */
export function decide(s: GameState, why: string) {
  const table = standings(s);
  const tied = table.length > 1 && rankKey(table[0]).every((v, i) => v === rankKey(table[1])[i]);
  const summary = table.map(st => `${s.names[st.team]} ${st.captures}/${st.survivors}/${st.collected}`).join(', ');
  finish(s, tied ? 'draw' : table[0].team, `${why}; decided on captures / agents standing / petals collected (${summary})`);
}

export function tileName(t: Tile): string {
  return {
    '.': 'grass', 'P': 'pavilion floor', 'L': 'a ladder', 'b': 'a bush', 't': 'a tree', '#': 'a fence', '~': 'water',
    '=': 'a bridge', 'G': 'a shrine gate', 'B': 'a base core', 'x': 'rubble',
  }[t];
}

export function snapshot(s: GameState, events: GameEvent[], decisions: Decision[], chat: ChatMessage[]): Frame {
  return {
    tick: s.tick,
    costUsd: 0, // filled in by the match runner
    grid: s.grid.map(row => row.join('')),
    petals: s.petals.map(m => ({ ...m })),
    mochi: s.mochi.map(m => ({ ...m })),
    fireworks: s.fireworks.map(b => ({ ...b })),
    flag: { ...s.flag },
    bases: s.bases.map(b => ({ ...b })),
    gates: s.gates.map(gt => ({ ...gt, to: [...gt.to] as XY })),
    scores: { ...s.scores },
    collected: { ...s.collected },
    overtime: s.overtime,
    agents: s.agents.map(a => ({
      id: a.id, x: a.x, y: a.y, hp: a.hp, petals: a.petals, mochi: a.mochi,
      alive: a.alive, stranded: a.stranded, hidden: a.alive && s.grid[a.y][a.x] === 'b',
      hasFlag: s.flag.carrier === a.id,
      respawnIn: a.alive || a.respawnTick === null ? null : Math.max(0, a.respawnTick - s.tick),
    })),
    events, decisions, chat,
  };
}
