import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentInfo, ChatMessage, TeamId } from '../src/types.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { WAIT, createGame, decide, standings, step } from '../src/engine.ts';
import { observe, renderObservation } from '../src/observe.ts';
import type { MatchControl } from '../src/match.ts';
import { runMatch } from '../src/match.ts';

const TEAMS = [{ id: 'nw' as TeamId, tag: 'C', name: 'Claude' }, { id: 'se' as TeamId, tag: 'G', name: 'GPT' }];
const AGENTS: AgentInfo[] = [
  { id: 'C1', team: 'nw', role: 'leader', model: 'm', character: 'fable', speed: 1, startPetals: 0 },
  { id: 'C2', team: 'nw', role: 'partner', model: 'm', character: 'opus', speed: 1, startPetals: 0 },
  { id: 'G1', team: 'se', role: 'leader', model: 'm', character: 'astra', speed: 1, startPetals: 0 },
  { id: 'G2', team: 'se', role: 'partner', model: 'm', character: 'sol', speed: 1, startPetals: 0 },
];
const fresh = () => createGame({ ...DEFAULT_CONFIG, petalSpawnEvery: 1000, mochiEvery: 1000, basePetalEvery: 1000 }, 1, TEAMS, AGENTS);
const dir = () => mkdtempSync(join(tmpdir(), 'sakura-arena-'));

test('a match that runs out of time is ranked by captures, then agents standing, then petals collected, then base HP', () => {
  let s = fresh();
  s.scores.se = 1; s.collected.nw = 50; s.agents.find(a => a.id === 'G2')!.alive = false;
  decide(s, 'time');
  assert.equal(s.winner, 'se', 'captures come first, whatever else is true');

  s = fresh();
  s.collected.se = 50; s.agents.find(a => a.id === 'G2')!.alive = false;
  decide(s, 'time');
  assert.equal(s.winner, 'nw', 'then the team with more agents still standing');
  assert.deepEqual(standings(s).map(x => [x.team, x.survivors]), [['nw', 2], ['se', 1]]);

  s = fresh();
  s.collected.se = 3; s.bases.find(b => b.team === 'se')!.hp = 10;
  decide(s, 'time');
  assert.equal(s.winner, 'se', 'then petals collected over the match');

  s = fresh();
  s.bases.find(b => b.team === 'se')!.hp = 10;
  decide(s, 'time');
  assert.equal(s.winner, 'nw', 'then base HP');

  s = fresh();
  decide(s, 'time');
  assert.equal(s.winner, 'draw');
  assert.match(s.endReason, /captures \/ agents standing \/ petals collected/);
});

test('petals a team picks up are counted for the whole match, even after they are spent', () => {
  const s = fresh();
  for (const row of s.grid) row.fill('.');
  for (const b of s.bases) s.grid[b.y][b.x] = 'B';
  s.petals = [{ x: 6, y: 5, amount: 2 }];
  Object.assign(s.agents[0], { x: 5, y: 5, lastSafe: [5, 5] });
  step(s, { C1: { ...WAIT, type: 'move', dirs: ['E'] } });
  assert.deepEqual([s.collected.nw, s.collected.se, s.agents[0].petals], [2, 0, 2]);
  step(s, { C1: { ...WAIT, type: 'fence', dirs: ['E'] } });
  assert.deepEqual([s.collected.nw, s.agents[0].petals], [2, 1]);
});

test('audience messages reach agents on the next tick: everyone for a public one, one team for a whisper', () => {
  const s = fresh();
  s.tick = 4;
  const chat: ChatMessage[] = [
    { tick: 4, from: 'AUDIENCE', team: null, channel: 'global', text: 'the flag is a trap' },
    { tick: 4, from: 'AUDIENCE', team: 'se', channel: 'team', text: 'psst, GPT only' },
  ];
  const mem = { notes: '', last: null, events: [] };
  const claude = renderObservation(observe(s, s.agents[0], chat, mem));
  const gpt = renderObservation(observe(s, s.agents[2], chat, mem));
  assert.match(claude, /t4 ALL AUDIENCE: the flag is a trap/);
  assert.ok(!claude.includes('psst'));
  assert.match(gpt, /t4 TEAM AUDIENCE: psst, GPT only/);
});

test('a host can speak into a running match and stop it early', async () => {
  let control: MatchControl | null = null;
  const replay = await runMatch({
    preset: 'budget', teams: ['claude', 'gpt'], seed: 5, mock: true, replayDir: dir(), id: 'ctl',
    onControl: c => { control = c; c.say('hello from the stands'); c.say('just for you', 'nw'); },
    onFrame: f => { if (f.tick === 3) control!.stop('stopped by the spectator'); },
  });
  const said = replay.frames[1].chat.filter(m => m.from === 'AUDIENCE');
  assert.deepEqual(said.map(m => [m.channel, m.team, m.text]), [['global', null, 'hello from the stands'], ['team', 'nw', 'just for you']]);
  assert.equal(replay.result!.ticks, 4, 'the tick in progress finishes, then the match ends');
  assert.match(replay.result!.reason, /stopped by the spectator/);
  assert.equal(replay.result!.standings.length, 2);
  assert.deepEqual(Object.keys(replay.frames[0].collected).sort(), replay.teams.map(t => t.id).sort());
});

/** First step of the shortest walk (over dry ground) that ends by stepping into water. */
function towardWater(grid: string[][], x0: number, y0: number): 'N' | 'S' | 'E' | 'W' | null {
  const n = grid.length, steps = [['N', 0, -1], ['S', 0, 1], ['E', 1, 0], ['W', -1, 0]] as const;
  const seen = new Set([`${x0},${y0}`]);
  const queue: { x: number; y: number; first: 'N' | 'S' | 'E' | 'W' | null }[] = [{ x: x0, y: y0, first: null }];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const [dir, dx, dy] of steps) {
      const x = cur.x + dx, y = cur.y + dy;
      if (x < 0 || y < 0 || x >= n || y >= n || seen.has(`${x},${y}`)) continue;
      if (grid[y][x] === '~') return cur.first ?? dir;
      if (!'.PLb=x'.includes(grid[y][x])) continue; // gates would teleport; solids block
      seen.add(`${x},${y}`);
      queue.push({ x, y, first: cur.first ?? dir });
    }
  }
  return null;
}

test('agents waiting to respawn are not consulted, and keep their notes', async () => {
  const asked: string[] = [];
  const replay = await runMatch({
    preset: 'budget', teams: ['claude', 'gpt'], seed: 3, mock: true, replayDir: dir(), id: 'ko', maxTicks: 40,
    factory: {
      draft: async () => ({ pick: 'twin', briefing: '', thought: '', error: '' }),
      create: me => ({
        decide: async o => {
          asked.push(`${o.tick}:${me.id}:${o.out ?? 'in'}`);
          // C1 walks to the nearest water on purpose and goes under; everyone else stands still.
          const step1 = me.id === 'C1' && !o.out && !o.self.stranded ? towardWater(o.state.grid, o.self.x, o.self.y) : null;
          return { thought: '', action: step1 ? { ...WAIT, type: 'move' as const, dirs: [step1] } : WAIT, teamChat: '', globalChat: '', notes: `${me.id} notes`, error: '' };
        },
      }),
    },
  });
  const out = replay.frames.flatMap(f => f.decisions.filter(d => d.agentId === 'C1' && d.ghost).map(() => f.tick));
  assert.ok(out.length > 0, 'C1 was knocked out at some point');
  assert.ok(!asked.some(x => x.endsWith(':C1:waiting')), 'and was never asked while waiting');
  const waitingFrame = replay.frames.find(f => f.decisions.some(d => d.agentId === 'C1' && d.ghost))!;
  assert.equal(waitingFrame.decisions.find(d => d.agentId === 'C1')!.notes, 'C1 notes');
});
