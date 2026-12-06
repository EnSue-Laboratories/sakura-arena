// Builds replays/showcase-all-events.json: a four-team match on a simple
// arena, part staged and part scripted bots, in which every event type
// happens at least once. It exists so the viewer has one replay that
// exercises every animation.
//   node scripts/showcase.ts

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Action, AgentInfo, ChatMessage, Decision, Replay, TeamId, TeamInfo } from '../src/types.ts';
import { DEFAULT_CONFIG, PRESETS } from '../src/config.ts';
import { ScriptedBrain } from '../src/brains.ts';
import type { BrainOutput } from '../src/brains.ts';
import { SEATS, WAIT, cheb, createGame, snapshot, standings, step } from '../src/engine.ts';
import { eventsFor, observe } from '../src/observe.ts';
import type { Memory, Observation } from '../src/observe.ts';

const ALL_EVENTS = [
  'move', 'teleport', 'pickup', 'fence_built', 'bridge_built', 'bonk', 'bonk_miss', 'shoot', 'shoot_miss', 'base_hit', 'base_destroyed',
  'firework_thrown', 'firework_exploded', 'knockback', 'stranded', 'soak', 'rescue', 'mochi_eaten', 'mochi_thrown', 'mochi_missed',
  'flag_pickup', 'flag_drop', 'flag_pass', 'flag_pass_missed', 'flag_exploded', 'flag_returned', 'flag_spawn', 'capture', 'base_heal',
  'knocked_out', 'respawn', 'team_out', 'mochi_spawn', 'petal_spawn', 'overtime', 'game_over',
];

// Everything is sped up so the whole story fits in a short replay.
const cfg = {
  ...DEFAULT_CONFIG, flagFuse: 12, flagIdleReturn: 5, overtimeStart: 30, overtimeBaseDamage: 10, baseHp: 150,
  mochiEvery: 6, petalSpawnEvery: 4, respawnBase: 3, maxTicks: 90,
};
const rosters = PRESETS.budget.teams;
const seats = SEATS.map((seat, i) => ({ seat, roster: rosters[i] }));
const teams: TeamInfo[] = seats.map(({ seat, roster }, i) => ({
  id: seat, name: roster.name, provider: roster.provider, tag: roster.tag, color: roster.color,
  leaderModel: 'scripted/showcase', partnerModel: 'scripted/showcase',
  draft: { pick: i % 2 ? 'twin' : 'runner', briefing: 'Get the flag home; pull me out if I fall in.', thought: `Staged showcase: ${i % 2 ? 'twin' : 'runner'}.`, error: '' },
}));
const agents: AgentInfo[] = seats.flatMap(({ seat, roster }, i) => [
  { id: `${roster.tag}1`, team: seat, role: 'leader' as const, model: 'scripted/showcase', character: roster.characters[0], speed: 1, startPetals: 4 },
  { id: `${roster.tag}2`, team: seat, role: 'partner' as const, model: 'scripted/showcase', character: roster.characters[1], speed: i % 2 ? 1 : 2, startPetals: 4 },
]);
const a = (type: Action['type'], extra: Partial<Action> = {}): Action => ({ ...WAIT, type, ...extra });
const say = (action: Action, thought: string, teamChat = '', globalChat = ''): BrainOutput =>
  ({ action, thought, teamChat, globalChat, notes: thought, error: '' });

/** Staged moves that the bots would rarely make on their own. Returns null to let the bot decide. */
function direct(o: Observation): BrainOutput | null {
  const t = o.tick, id = o.agentId, me = o.self;
  if (o.out || me.stranded) return null;
  if (id === 'C2' && t === 1) return say(a('move', { dirs: ['E'] }), 'The north gate comes out at the south edge. Stepping through.', 'Taking the gate south.');
  if (id === 'G1' && t === 1) return say(a('bridge', { dirs: ['S'] }), 'The ladders are a walk away. Build our own over the moat.', 'Building a ladder at (9,5).');
  if (id === 'G1' && (t === 2 || t === 3)) return say(a('move', { dirs: ['S'] }), 'Up the new ladder onto the pavilion.');
  if (id === 'G2' && t === 1) return say(a('fence', { dirs: ['W'] }), 'A fence here covers our side of the lane.', 'Fence at (11,3).');
  if (id === 'G2' && t === 2) return say(a('bonk', { target: 'M1' }), 'Swinging at M1 — if it is in reach.', '', 'Come here, M1.');
  if (id === 'G2' && t === 3) return say(a('firework', { x: 10, y: 4 }), 'A firework by the moat to keep the others off our ladder.', 'Firework on (10,4), stay clear.');
  const mate = o.agents.find(x => x.relation === 'teammate');
  if (mate && t <= 14 && o.hasFlag && me.team === 'nw' && mate.passNow > 0 && mate.passNow < 100) {
    return say(a('pass', { target: mate.id }), `${mate.id} is closer to home. Throwing the flag (${mate.passNow}%).`, `${mate.id}, catch!`);
  }
  if (mate && t <= 14 && me.team === 'sw' && me.mochi > 0 && mate.mochiNow > 0 && mate.mochiNow < 100 && mate.hp < 100) {
    return say(a('mochi', { target: mate.id }), `${mate.id} is hurt. Throwing a mochi (${mate.mochiNow}%).`, 'Mochi coming.');
  }
  return null;
}

async function build(seed: number): Promise<Replay | null> {
  const s = createGame(cfg, seed, seats.map(x => ({ id: x.seat, tag: x.roster.tag, name: x.roster.name })), agents);
  const n = cfg.size, c = (n - 1) / 2;
  // A tidy arena: keep the pavilion, moat, gates and bases; put the ladders north and south; add a little scenery.
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!'P~GB'.includes(s.grid[y][x]) || (s.grid[y][x] === '~' && cheb(x, y, c, c) !== 3)) s.grid[y][x] = '.';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (cheb(x, y, c, c) === 3) s.grid[y][x] = '~';
  s.grid[c - 3][c] = 'L'; s.grid[c + 3][c] = 'L';
  for (const [x, y] of [[5, 2], [11, 2], [14, 5], [14, 11], [11, 14], [5, 14], [2, 11], [2, 5]]) s.grid[y][x] = 't';
  for (const [x, y] of [[6, 1], [7, 1], [9, 15], [10, 15], [4, 9], [12, 7]]) s.grid[y][x] = 'b';
  s.petals = s.petals.filter(p => s.grid[p.y][p.x] === 'P');
  s.mochi = [{ x: 4, y: 4, amount: 1 }, { x: 12, y: 12, amount: 1 }];
  const at = (id: string) => s.agents.find(o => o.id === id)!;
  const put = (id: string, x: number, y: number, extra: object = {}) => Object.assign(at(id), { x, y, lastSafe: [x, y], ...extra });
  put('C1', 8, 7); put('C2', 7, 1);
  put('G1', 9, 4); put('G2', 12, 3);
  put('M1', 10, 8); put('M2', 13, 13, { hp: 55 });
  put('A1', 4, 12, { mochi: 2 }); put('A2', 4, 8, { hp: 30, mochi: 1 });

  const replay: Replay = {
    version: 3, id: 'showcase-all-events', startedAt: new Date().toISOString(), seed, preset: 'showcase', mock: true,
    config: cfg, teams, agents, frames: [snapshot(s, [], [], [])], result: null, usage: { calls: 0, costUsd: 0, byModel: {} },
  };
  const brains = new Map(agents.map(info => [info.id, new ScriptedBrain(info, seed)]));
  const memory = new Map<string, Memory>(agents.map(info => [info.id, { notes: '', last: null, events: [] }]));
  const chatLog: ChatMessage[] = [];
  const seen = new Set<string>();

  while (!s.over) {
    const tick = s.tick + 1;
    const outputs: BrainOutput[] = [];
    for (const o of s.agents) {
      const obs = observe(s, o, chatLog, memory.get(o.id)!);
      outputs.push(direct(obs) ?? await brains.get(o.id)!.decide(obs));
    }
    const wasAlive = new Map(s.agents.map(o => [o.id, o.alive]));
    const sent: ChatMessage[] = [];
    s.agents.forEach((o, i) => {
      if (outputs[i].teamChat) sent.push({ tick, from: o.id, team: o.team, channel: 'team', text: outputs[i].teamChat });
      if (outputs[i].globalChat) sent.push({ tick, from: o.id, team: o.team, channel: 'global', text: outputs[i].globalChat });
    });
    chatLog.push(...sent);
    const { events, results } = step(s, Object.fromEntries(s.agents.map((o, i) => [o.id, o.alive ? outputs[i].action : WAIT])));
    const decisions: Decision[] = s.agents.map((o, i) => {
      const out = outputs[i], ghost = !wasAlive.get(o.id), result = ghost ? 'knocked out' : results[o.id] ?? 'ok';
      memory.set(o.id, { notes: out.notes, last: ghost ? null : { action: out.action, result }, events: eventsFor(s, o, events) });
      return { agentId: o.id, thought: out.thought, action: ghost ? WAIT : out.action, teamChat: out.teamChat, globalChat: out.globalChat, notes: out.notes, result, ghost, latencyMs: 0, error: '' };
    });
    for (const e of events) seen.add(e.type);
    replay.frames.push(snapshot(s, events, decisions, sent));
  }
  const missing = ALL_EVENTS.filter(t => !seen.has(t));
  if (missing.length) { if (missing.length <= 2) console.log(`seed ${seed}: missing ${missing.join(', ')}`); return null; }
  replay.result = { winner: s.winner!, reason: s.endReason, ticks: s.tick, scores: { ...s.scores }, standings: standings(s) };
  return replay;
}

for (let seed = 1; seed <= 3000; seed++) {
  const replay = await build(seed);
  if (!replay) continue;
  const dir = resolve(import.meta.dirname, '..', 'replays');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${replay.id}.json`), JSON.stringify(replay));
  const name = (t: TeamId | 'draw') => replay.teams.find(x => x.id === t)?.name ?? 'draw';
  console.log(`showcase written with seed ${seed}: ${replay.frames.length - 1} ticks, winner ${name(replay.result!.winner)}, captures ${JSON.stringify(replay.result!.scores)}`);
  process.exit(0);
}
console.error('no seed produced every event type');
process.exit(1);
