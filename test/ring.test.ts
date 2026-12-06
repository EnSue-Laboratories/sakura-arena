import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentInfo, GameState, XY } from '../src/types.ts';
import { DEFAULT_CONFIG, PRESETS } from '../src/config.ts';
import { RING, SEATS, copies, coreTile, createGame, isStandable, spawnTiles } from '../src/engine.ts';
import { runMatch, seatTeams } from '../src/match.ts';
import { makeLineup, rulesText } from '../src/prompts.ts';
import { Lobby } from '../src/seats.ts';
import type { Seat } from '../src/seats.ts';

const dir = () => mkdtempSync(join(tmpdir(), 'sakura-ring-'));
const RING_CONFIG = { ...DEFAULT_CONFIG, layout: 'ring' as const, size: 21 };
const ringGame = (seed: number, sites = RING) => {
  const teams = sites.map((id, i) => ({ id, tag: 'ABCDEFGH'[i], name: `Team ${i + 1}` }));
  const agents: AgentInfo[] = teams.flatMap(t => (['leader', 'partner'] as const).map((role, i): AgentInfo =>
    ({ id: `${t.tag}${i + 1}`, team: t.id, role, model: 'm', character: 'x', speed: 1, startPetals: 2 })));
  return createGame(RING_CONFIG, seed, teams, agents);
};

/** Walking distance between two tiles, or -1. */
function steps(s: GameState, from: XY, to: XY): number {
  const n = s.cfg.size, seen = new Map([[from[1] * n + from[0], 0]]), queue: XY[] = [from];
  while (queue.length) {
    const [x, y] = queue.shift()!;
    if (x === to[0] && y === to[1]) return seen.get(y * n + x)!;
    for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= n || ny >= n || seen.has(ny * n + nx) || !isStandable(s.grid[ny][nx])) continue;
      seen.set(ny * n + nx, seen.get(y * n + x)! + 1); queue.push([nx, ny]);
    }
  }
  return -1;
}

test('the ring map gives every one of its eight base sites the same ground', () => {
  for (const seed of [1, 2, 3, 44, 905]) {
    const s = ringGame(seed);
    assert.equal(s.bases.length, 8);
    assert.equal(s.grid.flat().filter(t => t === 'L').length, 4, 'four ladders');
    assert.equal(s.gates.length, 4);
    // Every tile has the same kind of ground as its seven mirror images and quarter turns (base cores included).
    for (let y = 0; y < 21; y++) for (let x = 0; x < 21; x++) {
      for (const [mx, my] of copies(RING_CONFIG, [x, y])) assert.equal(s.grid[my][mx], s.grid[y][x], `seed ${seed}: (${x},${y}) and (${mx},${my})`);
    }
    // So the walk to the flag, to the nearest gate and to the nearest other base is the same from every site.
    const flag = RING.map(id => steps(s, spawnTiles(21, id)[0], s.flagSpawn));
    assert.ok(flag[0] > 0 && flag.every(d => d === flag[0]), `seed ${seed}: steps to the flag ${flag}`);
    // (A site's two starting tiles swap places in its mirror image, so take the nearer of the two.)
    const gate = RING.map(id => Math.min(...spawnTiles(21, id).flatMap(from => s.gates.map(g => steps(s, from, [g.x, g.y])))));
    assert.ok(gate.every(d => d === gate[0]), `seed ${seed}: steps to a gate ${gate}`);
    const piles = (list: { x: number; y: number }[]) => RING.map(id => list.filter(p => Math.abs(p.x - coreTile(21, id)[0]) + Math.abs(p.y - coreTile(21, id)[1]) <= 7).length);
    assert.equal(new Set(piles(s.petals)).size, 1, 'the same opening petals near every site');
    assert.equal(new Set(piles(s.mochi)).size, 1, 'and the same mochi');
  }
});

test('sites are checked: ring sites need the ring map, corners the corner map', () => {
  assert.throws(() => createGame(DEFAULT_CONFIG, 1, [{ id: 'nne', tag: 'A', name: 'A' }, { id: 'ssw', tag: 'B', name: 'B' }], []), /corner map/);
  assert.throws(() => createGame(RING_CONFIG, 1, [{ id: 'nw', tag: 'A', name: 'A' }, { id: 'se', tag: 'B', name: 'B' }], []), /ring map/);
  assert.throws(() => createGame({ ...RING_CONFIG, size: 17 }, 1, [], []), /at least 21/);
});

test('two to four teams are seated in corners, five to eight around the ring, never two at one site', () => {
  const rosters = [...PRESETS.budget.teams, ...new Lobby('m', ['', '', ''], new Set(), DEFAULT_CONFIG, 1000).teams.map(t => t.roster)];
  assert.equal(rosters.length, 8);
  for (let n = 2; n <= 8; n++) {
    const first = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      const seated = seatTeams(rosters.slice(0, n), seed);
      const sites = seated.map(x => x.seat);
      assert.equal(new Set(sites).size, n);
      assert.ok(sites.every(id => (n <= 4 ? SEATS : RING).includes(id)), `${n} teams sit ${sites}`);
      assert.deepEqual(seated.map(x => x.roster.key).sort(), rosters.slice(0, n).map(r => r.key).sort());
      first.add(`${seated[0].seat}:${seated[0].roster.key}`);
    }
    assert.ok(first.size > 1, 'the seed moves teams around');
  }
});

test('the rules tell agents about the map they are on', () => {
  const corner = rulesText(DEFAULT_CONFIG, makeLineup(17, [{ id: 'nw', tag: 'C', name: 'Claude' }, { id: 'se', tag: 'G', name: 'GPT' }]));
  assert.match(corner, /A 17x17 grid/);
  assert.match(corner, /base C-base in the north-west corner, core at \(2,2\)/);
  assert.match(corner, /the two ladders/);
  const ring = rulesText(RING_CONFIG, makeLineup(21, [{ id: 'nne', tag: 'C', name: 'Claude' }, { id: 'wsw', tag: 'G', name: 'GPT' }]));
  assert.match(ring, /A 21x21 grid/);
  assert.match(ring, /base C-base on the north edge, east of the middle, core at \(14,2\)/);
  assert.match(ring, /base G-base on the west edge, south of the middle, core at \(2,14\)/);
  assert.match(ring, /the four ladders \(north, south, west and east\)/);
  assert.match(ring, /x and y 8\.\.12/);
});

test('five scripted teams play a whole match on the ring map', async () => {
  const replay = await runMatch({ preset: 'budget', teams: ['claude', 'gpt', 'gemini', 'deepseek', 'agnes'], seed: 31, mock: true, replayDir: dir(), id: 'five' });
  assert.equal(replay.teams.length, 5);
  assert.deepEqual([replay.config.layout, replay.config.size], ['ring', 21]);
  assert.ok(replay.teams.every(t => RING.includes(t.id)));
  assert.equal(replay.frames[0].bases.length, 5);
  assert.equal(replay.frames[0].agents.length, 10);
  assert.ok(replay.result && replay.result.standings.length === 5);
  assert.ok(replay.frames.some(f => f.events.some(e => e.type === 'flag_pickup')), 'the bots find their way to the flag');
});

test('eight teams, three of them guest teams whose empty seats bots play, share one ring map', async () => {
  const lobby = new Lobby('m8', ['', '', ''], new Set(PRESETS.budget.teams.map(t => t.tag)), DEFAULT_CONFIG, 300);
  const rex = lobby.join({ name: 'Rex' }) as Seat;
  let seq = 0, turns = 0;
  const player = (async () => {
    for (;;) {
      const r = await rex.next(seq, 2000, true);
      if (r.seq === seq) continue;
      seq = r.seq;
      if (r.status === 'over') return;
      turns++;
      rex.submit(r.tick, { action: { type: 'wait' } });
    }
  })();
  const replay = await runMatch({
    preset: 'budget', teams: PRESETS.budget.teams.map(t => t.key), seed: 12, mock: true, replayDir: dir(), id: 'eight', maxTicks: 8,
    guests: lobby.teams.map(t => ({ roster: t.roster, seats: t.seats.map(s => (s.claimed ? { name: s.name, character: s.character, avatarImage: s.avatarImage, brain: s } : null)) })),
    seatDeadlineMs: 300,
  });
  await player;
  assert.equal(replay.teams.length, 8);
  assert.deepEqual(replay.teams.map(t => t.id).sort(), [...RING].sort());
  assert.equal(new Set(replay.teams.map(t => t.tag)).size, 8, 'every team has its own tag');
  assert.equal(replay.agents.length, 16);
  assert.equal(replay.agents.filter(a => a.kind === 'guest').length, 1);
  assert.equal(turns, 8, 'the guest was asked every tick');
});
