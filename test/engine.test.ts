import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Action, AgentInfo, ChatMessage, GameState, TeamId, Tile, XY } from '../src/types.ts';
import { DEFAULT_CONFIG, PRESETS } from '../src/config.ts';
import {
  SEATS, WAIT, baseOf, canSee, canSeeAgent, coreTile, createGame, isStandable, shotChance, spawnTiles, step, throwChance,
} from '../src/engine.ts';
import { observe, renderObservation } from '../src/observe.ts';
import { normalizeDecision } from '../src/brains.ts';
import { makeLineup, rulesText } from '../src/prompts.ts';
import { runMatch, seatTeams } from '../src/match.ts';

const N = DEFAULT_CONFIG.size, C = (N - 1) / 2, LAST = N - 1;
// The rule tests pin their own numbers so balance tuning in config.ts does not break them.
const RULES = {
  ...DEFAULT_CONFIG, bonkDamage: 25, shootDamage: 20, fireworkDamage: 40, strandedDamage: 20, mochiHeal: 40,
  baseHp: 100, baseHeal: 10, respawnBase: 3, respawnStep: 2, flagFuse: 6, flagIdleReturn: 4, gateCooldown: 2,
  overtimeStart: 1000, maxTicks: 1000, capturesToWin: 2, petalSpawnEvery: 1000, mochiEvery: 1000, basePetalEvery: 1000,
};
const TEAMS = [{ id: 'nw' as TeamId, tag: 'C', name: 'Claude' }, { id: 'se' as TeamId, tag: 'G', name: 'GPT' }];
const AGENTS: AgentInfo[] = [
  { id: 'C1', team: 'nw', role: 'leader', model: 'm', character: 'fable', speed: 1, startPetals: 0 },
  { id: 'C2', team: 'nw', role: 'partner', model: 'm', character: 'opus', speed: 2, startPetals: 2 },
  { id: 'G1', team: 'se', role: 'leader', model: 'm', character: 'astra', speed: 1, startPetals: 0 },
  { id: 'G2', team: 'se', role: 'partner', model: 'm', character: 'sol', speed: 1, startPetals: 0 },
];

/** An all-grass arena: two bases in opposite corners, the flag on plain grass in the middle, no gates, agents at home. */
function arena(overrides: Partial<typeof RULES> = {}): GameState {
  const s = createGame({ ...RULES, ...overrides }, 1, TEAMS, AGENTS);
  for (const row of s.grid) row.fill('.');
  for (const b of s.bases) s.grid[b.y][b.x] = 'B';
  s.petals = []; s.mochi = []; s.gates = [];
  return s;
}
const agent = (s: GameState, id: string) => s.agents.find(a => a.id === id)!;
function place(s: GameState, id: string, x: number, y: number) { Object.assign(agent(s, id), { x, y, lastSafe: [x, y] }); }
const set = (s: GameState, x: number, y: number, t: Tile) => { s.grid[y][x] = t; };
const act = (type: Action['type'], extra: Partial<Action> = {}): Action => ({ ...WAIT, type, ...extra });
const give = (s: GameState, id: string) => { const a = agent(s, id); Object.assign(s.flag, { carrier: id, x: a.x, y: a.y, heatTeam: a.team, heat: 0, idle: 0 }); };
const types = (out: { events: { type: string }[] }) => out.events.map(e => e.type);

test('generated gardens are four-way symmetric, with a pavilion in a moat, two ladders, four gates, and everything reachable on foot', () => {
  const rot = ([x, y]: XY): XY => [LAST - y, x];
  for (let seed = 1; seed <= 40; seed++) {
    const s = createGame(DEFAULT_CONFIG, seed, [], []);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const [rx, ry] = rot([x, y]);
      const a = s.grid[y][x], b = s.grid[ry][rx];
      assert.ok(a === b || (a === 'L' && b === '~') || (a === '~' && b === 'L'), `seed ${seed}: rotation mismatch at ${x},${y}: ${a} vs ${b}`);
      const d = Math.max(Math.abs(x - C), Math.abs(y - C));
      if (d <= 2) assert.equal(a, 'P'); else if (d === 3) assert.ok(a === '~' || a === 'L');
    }
    const flat = s.grid.flat();
    assert.equal(flat.filter(t => t === 'L').length, 2, 'two ladders');
    assert.equal(flat.filter(t => t === 'G').length, 4, 'four gates');
    assert.equal(s.gates.length, 4);
    for (const gt of s.gates) assert.ok(s.gates.some(o => o.x === gt.to[0] && o.y === gt.to[1] && o.to[0] === gt.x && o.to[1] === gt.y), 'gates are paired');
    assert.ok(flat.includes('t') && flat.includes('b') && flat.includes('#'), `seed ${seed}: has trees, bushes and fences`);
    for (const piles of [s.petals, s.mochi]) for (const m of piles) {
      const [rx, ry] = rot([m.x, m.y]);
      assert.ok(piles.some(o => o.x === rx && o.y === ry && o.amount === m.amount), `seed ${seed}: pickups are rotated copies`);
    }
    for (const seat of SEATS) {
      const [cx, cy] = coreTile(N, seat);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) assert.equal(s.grid[cy + dy][cx + dx], '.', 'base zones are clear');
      const seen = new Set<string>(), queue: XY[] = [spawnTiles(N, seat)[0]];
      seen.add(queue[0].join());
      while (queue.length) {
        const [x, y] = queue.shift()!;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= N || ny >= N || seen.has(`${nx},${ny}`) || !isStandable(s.grid[ny][nx])) continue;
          seen.add(`${nx},${ny}`); queue.push([nx, ny]);
        }
      }
      assert.ok(seen.has(`${C},${C}`), `seed ${seed}: ${seat} can walk to the flag`);
      for (const gt of s.gates) assert.ok(seen.has(`${gt.x},${gt.y}`), `seed ${seed}: ${seat} can walk to every gate`);
    }
  }
});

test('teams are seated in distinct corners: opposite for two, shuffled for three, all four for four', () => {
  const rosters = PRESETS.budget.teams.filter(t => t.key !== 'deepseek'); // four of the five rosters
  for (let seed = 1; seed <= 20; seed++) {
    const two = seatTeams(rosters.slice(0, 2), seed).map(x => x.seat);
    assert.ok(two.join() === 'nw,se' || two.join() === 'ne,sw');
    assert.equal(new Set(seatTeams(rosters.slice(0, 3), seed).map(x => x.seat)).size, 3);
    const four = seatTeams(rosters, seed);
    assert.deepEqual(four.map(x => x.seat), SEATS);
    assert.equal(new Set(four.map(x => x.roster.key)).size, 4);
  }
  const firstSeats = new Set(Array.from({ length: 30 }, (_, seed) => seatTeams(rosters, seed).find(x => x.roster.key === 'claude')!.seat));
  assert.ok(firstSeats.size > 1, 'a team does not always get the same corner');
});

test('the flag: walking onto it picks it up, the carrier is slowed and disarmed, carrying it home scores, two captures win', () => {
  const s = arena();
  place(s, 'C2', C - 1, C); agent(s, 'C2').petals = 4;
  let out = step(s, { C2: act('move', { dirs: ['E', 'E'] }) });
  assert.equal(s.flag.carrier, 'C2');
  assert.deepEqual([agent(s, 'C2').x, agent(s, 'C2').y], [C, C], 'the pickup ends the runner\'s second step');
  assert.ok(types(out).includes('flag_pickup'));
  out = step(s, { C2: act('move', { dirs: ['W', 'W'] }) });
  assert.equal(agent(s, 'C2').x, C - 1, 'a carrier moves one step');
  assert.match(out.results.C2, /flag slows you/);
  place(s, 'G1', C - 1, C + 2);
  assert.match(step(s, { C2: act('shoot', { target: 'G1' }) }).results.C2, /cannot shoot while carrying/);
  assert.match(step(s, { C2: act('firework', { x: C, y: C }) }).results.C2, /cannot throw fireworks while carrying/);
  place(s, 'C2', 4, 3); give(s, 'C2');
  out = step(s, { C2: act('move', { dirs: ['W'] }) });
  assert.ok(types(out).includes('capture'));
  assert.deepEqual([s.scores.nw, s.flag.carrier, s.flag.x, s.flag.y, s.over], [1, null, C, C, false]);
  place(s, 'C1', 4, 2); give(s, 'C1');
  out = step(s, { C1: act('move', { dirs: ['W'] }) });
  assert.deepEqual([s.scores.nw, s.over, s.winner], [2, true, 'nw']);
  assert.match(s.endReason, /2 flag captures/);
});

test('a bonk knocks the flag loose; water and knockouts drop it on the last solid tile', () => {
  let s = arena();
  place(s, 'C1', 6, 6); place(s, 'G1', 7, 6); give(s, 'C1');
  let out = step(s, { G1: act('bonk', { target: 'C1' }) });
  assert.deepEqual([s.flag.carrier, s.flag.x, s.flag.y], [null, 6, 6], 'the flag stays where the carrier stood');
  assert.deepEqual([agent(s, 'C1').x, agent(s, 'C1').hp], [5, 75], 'and the carrier is shoved away');
  assert.equal(out.events.find(e => e.type === 'flag_drop')!.data!.reason, 'bonked');
  step(s, { G1: act('move', { dirs: ['W'] }) });
  assert.equal(s.flag.carrier, 'G1');
  // Shoved into water while carrying: the flag is left behind on dry land.
  s = arena();
  place(s, 'C1', 6, 6); set(s, 6, 7, '~'); give(s, 'C1');
  out = step(s, { C1: act('move', { dirs: ['S'] }) });
  assert.deepEqual([agent(s, 'C1').stranded, s.flag.carrier, s.flag.x, s.flag.y], [true, null, 6, 6]);
  // Knocked out: it drops on the spot.
  s = arena();
  place(s, 'C1', 6, 6); place(s, 'G1', 7, 6); give(s, 'C1'); agent(s, 'C1').hp = 20; agent(s, 'G1').petals = 1;
  out = step(s, { G1: act('shoot', { target: 'C1' }) });
  assert.deepEqual([agent(s, 'C1').alive, s.flag.carrier, s.flag.x, s.flag.y], [false, null, 6, 6]);
  assert.equal(out.events.find(e => e.type === 'flag_drop')!.data!.reason, 'knocked_out');
});

test('passing the flag: sure next to you, can miss at range, lands near the target or goes home from water', () => {
  const s = arena();
  place(s, 'C1', 6, 6); place(s, 'C2', 7, 6); give(s, 'C1'); s.flag.heat = 3;
  let out = step(s, { C1: act('pass', { target: 'C2' }) });
  assert.equal(out.results.C1, 'ok');
  assert.deepEqual([s.flag.carrier, s.flag.heat], ['C2', 4], 'a pass to a teammate does not reset the fuse');
  place(s, 'G1', 8, 6);
  step(s, { C2: act('pass', { target: 'G1' }) });
  assert.deepEqual([s.flag.carrier, s.flag.heatTeam, s.flag.heat], ['G1', 'se', 1], 'another team taking it restarts the fuse');
  assert.match(step(s, { C1: act('pass', { target: 'C2' }) }).results.C1, /not carrying the flag/);
  place(s, 'G2', 12, 6);
  assert.match(step(s, { G1: act('pass', { target: 'G2' }) }).results.G1, /more than 3 tiles away; you kept the flag/);
  // At 3 tiles a pass is a 70% throw; a miss leaves the flag on a tile next to the target.
  let caught = 0, missed = 0;
  for (let i = 0; i < 200; i++) {
    const t = arena({ flagFuse: 99 });
    t.rng = i * 7919;
    place(t, 'C1', 5, 8); place(t, 'C2', 8, 8); give(t, 'C1');
    assert.equal(throwChance(t, agent(t, 'C1'), agent(t, 'C2')), 70);
    const o = step(t, { C1: act('pass', { target: 'C2' }) });
    if (t.flag.carrier === 'C2') { caught++; continue; }
    missed++;
    const landed = o.events.find(e => e.type === 'flag_pass_missed')!.data!.landed as XY;
    assert.equal(Math.max(Math.abs(landed[0] - 8), Math.abs(landed[1] - 8)), 1);
    assert.deepEqual([t.flag.carrier, t.flag.x, t.flag.y], [null, landed[0], landed[1]]);
  }
  assert.ok(caught > 200 * 0.58 && caught < 200 * 0.82 && missed > 0, `caught ${caught} of 200`);
  // A missed pass over water is lost: the flag goes back to its stand.
  const w = arena();
  place(w, 'C1', 2, 8); place(w, 'C2', 5, 8); give(w, 'C1');
  for (let y = 7; y <= 9; y++) for (let x = 4; x <= 6; x++) if (x !== 5 || y !== 8) set(w, x, y, '~');
  for (let i = 0; i < 40 && w.flag.carrier !== null; i++) { give(w, 'C1'); w.flag.heat = 0; step(w, { C1: act('pass', { target: 'C2' }) }); if (w.flag.carrier === 'C2') give(w, 'C1'); else break; }
  assert.deepEqual([w.flag.carrier, w.flag.x, w.flag.y], [null, C, C]);
});

test('the fuse: the flag explodes in the hands of a team that holds it too long, and an abandoned flag goes home', () => {
  const s = arena();
  place(s, 'C1', 6, 6); place(s, 'G1', 7, 6); give(s, 'C1');
  for (let t = 1; t < RULES.flagFuse; t++) { step(s, {}); assert.equal(s.flag.carrier, 'C1'); }
  const out = step(s, {});
  assert.ok(types(out).includes('flag_exploded'));
  assert.deepEqual([s.flag.carrier, s.flag.x, s.flag.y, s.flag.heat, s.flag.heatTeam], [null, C, C, 0, null]);
  assert.equal(agent(s, 'C1').hp, 60, 'the carrier is hurt');
  assert.deepEqual([agent(s, 'G1').hp, agent(s, 'G1').x], [60, 8], 'bystanders are hurt and thrown back');
  assert.deepEqual([agent(s, 'C1').x, agent(s, 'C1').y], [6, 6], 'the carrier is at the centre and stays put');
  // Left on the ground away from its stand, it returns after a while.
  s.flag.x = 3; s.flag.y = 9;
  for (let t = 1; t < RULES.flagIdleReturn; t++) step(s, {});
  assert.deepEqual([s.flag.x, s.flag.y], [3, 9]);
  assert.ok(types(step(s, {})).includes('flag_returned'));
  assert.deepEqual([s.flag.x, s.flag.y], [C, C]);
});

test('bases: bonks, shots and fireworks hurt them, your own is off limits, and resting at home heals', () => {
  const s = arena();
  const [gx, gy] = coreTile(N, 'se');
  place(s, 'C1', gx - 1, gy);
  let out = step(s, { C1: act('bonk', { target: 'G-base' }) });
  assert.equal(out.results.C1, 'ok');
  assert.equal(baseOf(s, 'se').hp, 75);
  assert.equal(out.events.find(e => e.type === 'base_hit')!.data!.how, 'bonk');
  assert.match(step(s, { C1: act('bonk', { target: 'C-base' }) }).results.C1, /your own base/);
  place(s, 'C2', gx - 4, gy);
  out = step(s, { C2: act('shoot', { target: 'g-base' }) });
  assert.equal(out.results.C2, 'ok', 'base ids are matched whatever their case');
  assert.deepEqual([baseOf(s, 'se').hp, agent(s, 'C2').petals], [55, 1]);
  set(s, gx - 2, gy, '#');
  assert.match(step(s, { C2: act('shoot', { target: 'G-base' }) }).results.C2, /blocks the shot/);
  assert.equal(agent(s, 'C2').petals, 1, 'a fence in the way saves the base, and no petal is spent');
  place(s, 'C2', gx - 3, gy - 2); agent(s, 'C2').petals = 2;
  step(s, { C2: act('firework', { x: gx - 1, y: gy - 1 }) });
  step(s, {});
  assert.equal(baseOf(s, 'se').hp, 15, 'a blast next to the core hurts it');
  // Healing at home.
  place(s, 'G1', gx + 1, gy); agent(s, 'G1').hp = 50;
  out = step(s, {});
  assert.equal(agent(s, 'G1').hp, 60);
  assert.ok(types(out).includes('base_heal'));
  place(s, 'G1', gx + 3, gy);
  step(s, {});
  assert.equal(agent(s, 'G1').hp, 60, 'only inside the zone');
});

test('knockouts respawn at base after a growing delay; a destroyed base ends respawns and scoring but not the fight', () => {
  const s = arena();
  place(s, 'G1', 8, 4); place(s, 'C1', 7, 4); agent(s, 'G1').hp = 20; agent(s, 'G1').petals = 3;
  let out = step(s, { C1: act('bonk', { target: 'G1' }) });
  const g1 = agent(s, 'G1');
  assert.deepEqual([g1.alive, g1.respawnTick, s.over], [false, 1 + RULES.respawnBase, false]);
  assert.equal(out.events.find(e => e.type === 'knocked_out')!.data!.respawnTick, 4);
  assert.deepEqual(s.petals, [{ x: 8, y: 4, amount: 3 }], 'it drops what it carried');
  step(s, {}); step(s, {});
  assert.equal(g1.alive, false);
  out = step(s, {});
  assert.ok(types(out).includes('respawn'));
  assert.deepEqual([g1.alive, g1.hp, g1.petals], [true, 100, RULES.startPetals]);
  assert.ok(Math.max(Math.abs(g1.x - baseOf(s, 'se').x), Math.abs(g1.y - baseOf(s, 'se').y)) === 1, 'back in its own base');
  g1.hp = 0; g1.lastHitBy = 'test';
  step(s, {});
  assert.equal(g1.respawnTick, s.tick + RULES.respawnBase + RULES.respawnStep, 'the second wait is longer');
  // Destroy the base: the waiting agent never comes back, the survivor plays on and cannot score.
  const base = baseOf(s, 'se');
  base.hp = 25; place(s, 'C1', base.x - 1, base.y);
  out = step(s, { C1: act('bonk', { target: 'G-base' }) });
  assert.ok(types(out).includes('base_destroyed'));
  assert.deepEqual([base.standing, s.grid[base.y][base.x], g1.respawnTick, s.over], [false, 'x', null, false]);
  place(s, 'G2', base.x + 2, base.y); give(s, 'G2');
  step(s, { G2: act('move', { dirs: ['W'] }) });
  assert.equal(s.scores.se, 0, 'no captures without a base');
  // Knock out the last survivor: the team is out and the other team wins.
  agent(s, 'G2').hp = 20; place(s, 'C1', base.x + 1, base.y - 1);
  out = step(s, { C1: act('bonk', { target: 'G2' }) });
  assert.ok(types(out).includes('team_out'));
  assert.deepEqual([s.over, s.winner], [true, 'nw']);
  assert.match(s.endReason, /last team standing/);
});

test('shrine gates teleport whoever walks onto them, then recharge; the flag cannot go through', () => {
  const s = arena();
  set(s, 8, 1, 'G'); set(s, 8, 15, 'G');
  s.gates = [{ x: 8, y: 1, to: [8, 15], cooldown: 0 }, { x: 8, y: 15, to: [8, 1], cooldown: 0 }];
  place(s, 'C1', 7, 1);
  let out = step(s, { C1: act('move', { dirs: ['E'] }) });
  assert.ok(types(out).includes('teleport'));
  assert.deepEqual([agent(s, 'C1').x, agent(s, 'C1').y], [8, 15]);
  assert.equal(s.gates[0].cooldown, RULES.gateCooldown);
  place(s, 'C2', 7, 1);
  out = step(s, { C2: act('move', { dirs: ['E'] }) });
  assert.match(out.results.C2, /recharging/);
  assert.deepEqual([agent(s, 'C2').x, agent(s, 'C2').y], [8, 1]);
  step(s, {}); step(s, {});
  assert.equal(s.gates[0].cooldown, 0);
  place(s, 'C2', 7, 1); place(s, 'C1', 3, 9); give(s, 'C2');
  out = step(s, { C2: act('move', { dirs: ['E'] }) });
  assert.match(out.results.C2, /will not take the flag/);
  assert.deepEqual([agent(s, 'C2').x, agent(s, 'C2').y], [8, 1]);
});

test('the pavilion is high ground: harder to hit from below, longer reach from above, and a shove off it lands in the moat', () => {
  const s = arena();
  for (let y = C - 2; y <= C + 2; y++) for (let x = C - 2; x <= C + 2; x++) set(s, x, y, 'P');
  for (let y = C - 3; y <= C + 3; y++) for (let x = C - 3; x <= C + 3; x++) if (Math.max(Math.abs(x - C), Math.abs(y - C)) === 3) set(s, x, y, '~');
  set(s, C, C - 3, 'L');
  place(s, 'C1', C, C - 2); place(s, 'G1', C, C - 5);
  assert.equal(shotChance(s, agent(s, 'G1'), agent(s, 'C1')), 100 - 12 * 2 - RULES.highGroundCover, 'shooting up');
  assert.equal(shotChance(s, agent(s, 'C1'), agent(s, 'G1')), 100 - 12 * 2, 'shooting down');
  place(s, 'G1', C, C - 8); agent(s, 'C1').petals = 1; agent(s, 'G1').petals = 1;
  const out = step(s, { C1: act('shoot', { target: 'G1' }), G1: act('shoot', { target: 'C1' }) });
  assert.match(out.results.G1, /out of range/);
  assert.doesNotMatch(out.results.C1, /out of range/, 'six tiles is in range from the pavilion');
  place(s, 'C1', C + 2, C); place(s, 'G1', C + 1, C);
  step(s, { G1: act('bonk', { target: 'C1' }) });
  const c1 = agent(s, 'C1');
  assert.deepEqual([c1.x, c1.stranded, c1.hp], [C + 3, true, 100 - 25 - 20]);
  // A bridge across the moat is a ladder; the permanent ladder survives fireworks, the built one does not.
  place(s, 'C2', C - 4, C); agent(s, 'C2').petals = 5;
  let b = step(s, { C2: act('bridge', { dirs: ['E'] }) });
  assert.equal(b.events.find(e => e.type === 'bridge_built')!.data!.ladder, true);
  step(s, { C2: act('firework', { x: C - 3, y: C }) }); step(s, { C2: act('move', { dirs: ['W'] }) });
  assert.equal(s.grid[C][C - 3], '~');
  place(s, 'C2', C, C - 6);
  step(s, { C2: act('firework', { x: C, y: C - 3 }) }); step(s, { C2: act('move', { dirs: ['N'] }) });
  assert.equal(s.grid[C - 3][C], 'L');
});

test('movement: a contested tile goes to one of the two, swaps bounce, runners take two steps, trees block', () => {
  const winners = new Set<string>();
  for (let seed = 0; seed < 30; seed++) {
    const s = arena();
    s.rng = seed * 104729;
    place(s, 'C1', 4, 5); place(s, 'G1', 6, 5);
    const out = step(s, { C1: act('move', { dirs: ['E'] }), G1: act('move', { dirs: ['W'] }) });
    const there = s.agents.filter(a => a.x === 5 && a.y === 5).map(a => a.id);
    assert.equal(there.length, 1, 'exactly one of them gets the tile');
    winners.add(there[0]);
    assert.match(out.results[there[0] === 'C1' ? 'G1' : 'C1'], /got there first/);
  }
  assert.equal(winners.size, 2, 'and it is not always the same one');
  const s = arena();
  place(s, 'C1', 4, 5); place(s, 'G1', 5, 5);
  step(s, { C1: act('move', { dirs: ['E'] }), G1: act('move', { dirs: ['W'] }) });
  assert.deepEqual([agent(s, 'C1').x, agent(s, 'G1').x], [4, 5], 'two agents cannot swap places');
  place(s, 'C2', 2, 8); agent(s, 'C2').petals = 5;
  s.petals.push({ x: 4, y: 8, amount: 3 });
  const out = step(s, { C2: act('move', { dirs: ['E', 'E'] }) });
  assert.deepEqual([agent(s, 'C2').x, agent(s, 'C2').petals], [4, 6]);
  assert.equal(s.petals[0].amount, 2, 'the rest stays on the ground');
  assert.deepEqual(out.events.filter(e => e.type === 'move').map(e => e.data!.step), [0, 1]);
  set(s, 5, 8, 't');
  assert.match(step(s, { C2: act('move', { dirs: ['E'] }) }).results.C2, /a tree/);
});

test('ponds: walking in strands you, soaks each tick and blocks acting; a rescue pulls you out', () => {
  const s = arena();
  place(s, 'C1', 5, 5); place(s, 'C2', 4, 5); place(s, 'G1', 9, 9); set(s, 6, 5, '~');
  let out = step(s, { C1: act('move', { dirs: ['E'] }) });
  const c1 = agent(s, 'C1');
  assert.deepEqual([c1.x, c1.stranded, c1.hp], [6, true, 80]);
  out = step(s, { C1: act('move', { dirs: ['W'] }), G1: act('rescue', { target: 'C1' }), C2: act('move', { dirs: ['E'] }) });
  assert.match(out.results.C1, /in the water/);
  assert.match(out.results.G1, /too far/);
  assert.equal(c1.hp, 60);
  out = step(s, { C2: act('rescue', { target: 'C1' }) });
  assert.equal(out.results.C2, 'ok');
  assert.deepEqual([c1.stranded, c1.hp], [false, 60], 'no soak on the tick of the rescue');
  place(s, 'C1', 10, 5); set(s, 11, 5, '~');
  step(s, { C1: act('move', { dirs: ['E'] }) });
  for (let i = 0; i < 3; i++) step(s, {});
  assert.equal(c1.alive, false);
  assert.ok(c1.respawnTick !== null, 'going under is a knockout, and it respawns');
});

test('bonk shoves, shots fade with distance and cost a petal, fireworks hit everything in the blast', () => {
  const s = arena();
  place(s, 'C1', 5, 5); place(s, 'G1', 6, 5); set(s, 7, 5, '~');
  let out = step(s, { C1: act('bonk', { target: 'G1' }) });
  assert.deepEqual([agent(s, 'G1').x, agent(s, 'G1').stranded, agent(s, 'G1').hp], [7, true, 100 - 25 - 20]);
  assert.ok(out.events.some(e => e.type === 'knockback' && e.data?.cause === 'bonk'));
  place(s, 'G2', 5, 9); place(s, 'C2', 2, 9);
  assert.equal(shotChance(s, agent(s, 'C2'), agent(s, 'G2')), 100 - 12 * 2);
  set(s, 5, 9, 'b');
  assert.equal(shotChance(s, agent(s, 'C2'), agent(s, 'G2')), 100 - 12 * 2 - 30);
  set(s, 5, 9, '.'); place(s, 'G2', 3, 9);
  out = step(s, { C2: act('shoot', { target: 'G2' }) });
  assert.deepEqual([agent(s, 'G2').hp, agent(s, 'C2').petals], [80, 1]);
  set(s, 3, 9, '.'); place(s, 'G2', 5, 9); set(s, 4, 9, 't');
  assert.match(step(s, { C2: act('shoot', { target: 'G2' }) }).results.C2, /blocks the shot/);
  agent(s, 'C2').petals = 0;
  assert.match(step(s, { C2: act('shoot', { target: 'G2' }) }).results.C2, /costs 1 petal and you have 0/);
  // Firework: fuse, friendly fire, fences, bridges and bushes.
  const f = arena();
  place(f, 'C1', 5, 8); agent(f, 'C1').petals = 2; place(f, 'G1', 8, 8); place(f, 'C2', 7, 7);
  set(f, 8, 9, '#'); set(f, 7, 9, '='); set(f, 6, 9, 'b'); set(f, 6, 7, 't');
  step(f, { C1: act('firework', { x: 7, y: 8 }) });
  assert.equal(agent(f, 'G1').hp, 100, 'nothing goes off on the tick it is thrown');
  step(f, {});
  assert.deepEqual([agent(f, 'G1').hp, agent(f, 'G1').x, agent(f, 'C2').hp, agent(f, 'C2').y], [60, 9, 60, 6]);
  assert.deepEqual([f.grid[9][8], f.grid[9][7], f.grid[9][6], f.grid[7][6]], ['.', '~', '.', 't']);
});

test('mochi: eat to heal, throw to a teammate, keep it when out of reach', () => {
  const s = arena();
  place(s, 'C1', 5, 5); place(s, 'C2', 6, 5);
  const c1 = agent(s, 'C1'), c2 = agent(s, 'C2');
  assert.match(step(s, { C1: act('mochi') }).results.C1, /not carrying/);
  s.mochi.push({ x: 5, y: 4, amount: 3 });
  step(s, { C1: act('move', { dirs: ['N'] }) });
  assert.equal(c1.mochi, 2, 'carry cap');
  c1.hp = 30;
  step(s, { C1: act('mochi') });
  assert.deepEqual([c1.hp, c1.mochi], [70, 1]);
  c2.hp = 10; place(s, 'C1', 5, 5);
  assert.equal(step(s, { C1: act('mochi', { target: 'C2' }) }).results.C1, 'ok');
  assert.deepEqual([c2.hp, c1.mochi], [50, 0]);
  c1.mochi = 1; place(s, 'C2', 11, 5);
  assert.match(step(s, { C1: act('mochi', { target: 'C2' }) }).results.C1, /kept the mochi/);
  assert.equal(c1.mochi, 1);
});

test('overtime burns every base down, and the tick limit decides on captures, then base HP', () => {
  const s = arena({ overtimeStart: 3, overtimeBaseDamage: 30, maxTicks: 1000 });
  step(s, {}); step(s, {});
  assert.equal(baseOf(s, 'nw').hp, 100);
  const out = step(s, {});
  assert.ok(types(out).includes('overtime'));
  assert.deepEqual([baseOf(s, 'nw').hp, baseOf(s, 'se').hp, s.overtime], [70, 70, true]);
  step(s, {}); step(s, {});
  assert.equal(baseOf(s, 'nw').hp, 10);
  step(s, {});
  assert.deepEqual([baseOf(s, 'nw').standing, baseOf(s, 'se').standing, s.over], [false, false, false], 'with no bases left the survivors fight on');
  const t = arena({ maxTicks: 2 });
  t.scores.se = 1;
  step(t, {}); step(t, {});
  assert.deepEqual([t.over, t.winner], [true, 'se']);
  const u = arena({ maxTicks: 1 });
  baseOf(u, 'se').hp = 40;
  step(u, {});
  assert.equal(u.winner, 'nw', 'equal captures: the healthier base wins');
  const d = arena({ maxTicks: 1 });
  step(d, {});
  assert.equal(d.winner, 'draw');
});

test('fog of war: 5 tiles of sight, trees block it, bushes hide enemies, and a knocked-out agent watches from its base', () => {
  const s = arena();
  place(s, 'C1', 2, 6); place(s, 'G1', 5, 6); place(s, 'G2', 9, 6); agent(s, 'C1').petals = 1;
  const mem = { notes: '', last: null, events: [] };
  const foes = (ob: ReturnType<typeof observe>) => ob.agents.filter(a => a.relation === 'enemy');
  let o = observe(s, agent(s, 'C1'), [], mem);
  assert.deepEqual(foes(o).map(a => a.id), ['G1']);
  assert.equal(foes(o)[0].shotNow, 76);
  assert.ok(!/G2 \(enemy/.test(renderObservation(o)), 'an unseen enemy is not listed in the prompt');
  assert.match(renderObservation(o), /FLAG: on the pavilion at \(8,8\)/, 'the flag is always known');
  set(s, 5, 6, 'b');
  assert.equal(canSeeAgent(s, agent(s, 'C1'), agent(s, 'G1')), false, 'hidden in a bush at range');
  place(s, 'C1', 4, 6);
  assert.equal(canSeeAgent(s, agent(s, 'C1'), agent(s, 'G1')), true, 'visible from the next tile');
  set(s, 5, 6, '.'); place(s, 'C1', 2, 6); set(s, 4, 6, 't');
  assert.equal(foes(observe(s, agent(s, 'C1'), [], mem)).length, 0);
  assert.equal(canSee(s, agent(s, 'C1'), 4, 6), true, 'the tree itself is visible');
  // Knocked out and waiting: sees around its base only. Out for good: sees everything.
  const c1 = agent(s, 'C1');
  Object.assign(c1, { alive: false, respawnTick: 9 });
  place(s, 'G1', 4, 2);
  o = observe(s, c1, [], mem);
  assert.deepEqual([o.out, o.agents.map(a => a.id).sort().join()], ['waiting', 'C2,G1']);
  c1.respawnTick = null;
  assert.equal(observe(s, c1, [], mem).agents.length, 3);
});

test('chat: team chat stays in the team, global reaches all, old messages expire', () => {
  const s = arena();
  s.tick = 9;
  const chat: ChatMessage[] = [
    { tick: 9, from: 'G1', team: 'se', channel: 'team', text: 'secret plan' },
    { tick: 9, from: 'G1', team: 'se', channel: 'global', text: 'hello all' },
    { tick: 5, from: 'C2', team: 'nw', channel: 'team', text: 'stale' },
  ];
  const mem = { notes: '', last: null, events: [] };
  assert.deepEqual(observe(s, agent(s, 'C1'), chat, mem).messages.map(m => m.text), ['hello all']);
  assert.deepEqual(observe(s, agent(s, 'G2'), chat, mem).messages.map(m => m.text), ['secret plan', 'hello all']);
});

test('model output is tidied: junk becomes a wait, ids are normalised, and no reasoning is asked for', () => {
  const d = normalizeDecision({ action: { type: 'teleport', dirs: 'north' }, notes: 5 }, DEFAULT_CONFIG, 'old notes');
  assert.equal(d.action.type, 'wait');
  assert.equal(d.notes, 'old notes');
  const ok = normalizeDecision({ thought: 'secret', action: { type: 'move', dirs: ['n', 'East', 'x'], target: 'g1' }, team_chat: 'x'.repeat(999) }, DEFAULT_CONFIG, '');
  assert.deepEqual([ok.action.dirs, ok.action.target, ok.thought], [['N', 'E'], 'G1', '']);
  assert.equal(normalizeDecision({ action: { type: 'bonk', target: 'G-base' } }, DEFAULT_CONFIG, '').action.target, 'G-base');
  assert.equal(ok.teamChat.length, DEFAULT_CONFIG.chatMaxLen);
  const rules = rulesText(DEFAULT_CONFIG, makeLineup(N, [...TEAMS, { id: 'ne', tag: 'M', name: 'Gemini' }]));
  assert.match(rules, /Team Gemini: agents M1, M2; base M-base in the north-east corner/);
  assert.ok(!/lava|matter|shrine tile|collapse|"thought"/i.test(rules), 'no leftovers from earlier versions');
});

test('scripted matches with two, three and four teams finish and are reproducible from the seed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sakura-arena-'));
  const strip = (r: Awaited<ReturnType<typeof runMatch>>) =>
    JSON.stringify(r.frames.map(f => ({ ...f, decisions: f.decisions.map(d => ({ ...d, latencyMs: 0 })) })));
  for (const [seed, teams] of [[11, ['claude', 'gpt']], [12, ['claude', 'gpt', 'gemini']], [13, ['claude', 'gpt', 'gemini', 'agnes']]] as const) {
    const a = await runMatch({ preset: 'budget', teams: [...teams], seed, mock: true, replayDir: dir, id: `a${seed}` });
    const b = await runMatch({ preset: 'budget', teams: [...teams], seed, mock: true, replayDir: dir, id: `b${seed}` });
    assert.ok(a.result, 'match reached a result');
    assert.ok(a.result.ticks <= DEFAULT_CONFIG.maxTicks);
    assert.equal(a.teams.length, teams.length);
    assert.equal(a.agents.length, teams.length * 2);
    assert.equal(new Set(a.agents.map(x => x.id)).size, a.agents.length, 'agent ids are unique');
    assert.equal(strip(a), strip(b));
  }
});
