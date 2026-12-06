// What one agent is allowed to know on one tick, as data (for scripted bots)
// and as text (for LLMs). Fog of war and bush stealth live here.

import type { Action, AgentState, ChatMessage, Dir, GameEvent, GameState, TeamId, XY } from './types.ts';
import {
  DIRS, agentAt, baseOf, canSee, canSeeAgent, carrierOf, cheb, dist, inBounds, inShotRange, inThrowRange, inZone,
  isHigh, lineClear, mochiAt, petalsAt, shotChance, shotRange, throwChance, viewpoint,
} from './engine.ts';

export interface SeenAgent {
  id: string; relation: 'teammate' | 'enemy'; team: TeamId; teamName: string;
  x: number; y: number; hp: number; petals: number; mochi: number;
  stranded: boolean; inBush: boolean; hasFlag: boolean; high: boolean;
  distance: number;
  bonkNow: boolean;
  /** Hit chance in percent if you shoot now; 0 when out of range or blocked. */
  shotNow: number;
  fireworkNow: boolean;
  rescueNow: boolean;
  /** Chance in percent that a mochi thrown now reaches them; 0 when out of range or blocked. */
  mochiNow: number;
  /** Chance in percent that a flag pass thrown now reaches them; 0 when out of range or blocked. */
  passNow: number;
}

export interface SeenBase {
  id: string; team: TeamId; teamName: string; mine: boolean;
  x: number; y: number; hp: number; maxHp: number; standing: boolean; score: number;
  bonkNow: boolean; shotNow: boolean;
}

export interface Observation {
  tick: number;
  agentId: string;
  /** Knocked out: 'waiting' to respawn, or 'gone' for good. */
  out: 'waiting' | 'gone' | null;
  respawnTick: number | null;
  self: AgentState;
  hasFlag: boolean;
  teammate: { id: string; alive: boolean; hp: number; stranded: boolean; hasFlag: boolean; respawnTick: number | null; pos: XY | null } | null;
  neighbours: { dir: Dir; x: number; y: number; text: string; safe: boolean }[];
  /** Every water tile within two steps: AROUND covers only one step, and a fast agent's second step lands beyond it. */
  water: XY[];
  agents: SeenAgent[];
  bases: SeenBase[];
  flag: { x: number; y: number; carrier: string | null; carrierTeam: TeamId | null; fuseLeft: number | null; returnsIn: number | null; atSpawn: boolean };
  petals: { x: number; y: number; amount: number }[];
  mochi: { x: number; y: number; amount: number }[];
  fireworks: { x: number; y: number; explodeTick: number; inBlast: boolean }[];
  mapRows: string[];
  messages: ChatMessage[];
  last: { action: Action; result: string } | null;
  events: string[];
  notes: string;
  /** Full state, for scripted bots only. Never rendered into an LLM prompt. */
  state: GameState;
}

export interface Memory {
  notes: string;
  last: { action: Action; result: string } | null;
  events: string[];
}

export function describeAction(a: Action): string {
  switch (a.type) {
    case 'move': return `move ${a.dirs.join(',')}`;
    case 'fence': case 'bridge': return `${a.type} ${a.dirs[0] ?? '?'}`;
    case 'bonk': case 'shoot': case 'rescue': case 'pass': return `${a.type} ${a.target}`;
    case 'mochi': return a.target ? `mochi → ${a.target}` : 'mochi (eat)';
    case 'firework': return `firework (${a.x},${a.y})`;
    default: return 'wait';
  }
}

/** Events everyone hears about wherever they are. */
const PUBLIC = new Set(['capture', 'flag_pickup', 'flag_drop', 'flag_pass', 'flag_pass_missed', 'flag_exploded', 'flag_returned', 'flag_spawn', 'base_destroyed', 'team_out', 'overtime']);

/** Events from the last tick that this agent was involved in, could see, or that are announced to all. */
export function eventsFor(s: GameState, a: AgentState, events: GameEvent[]): string[] {
  const mine = baseOf(s, a.team).id;
  return events
    .filter(e => !['move', 'game_over', 'petal_spawn', 'mochi_spawn', 'base_heal'].includes(e.type) || (e.type === 'base_heal' && e.agents.includes(a.id)))
    .filter(e => !(e.type === 'base_hit' && e.data?.how === 'overtime'))
    .filter(e => PUBLIC.has(e.type) || e.at.length === 0 || e.agents.includes(a.id) || (e.type === 'base_hit' && e.data?.base === mine) ||
      e.at.some(([x, y]) => canSee(s, a, x, y)))
    .map(e => e.text);
}

export function observe(s: GameState, a: AgentState, chat: ChatMessage[], mem: Memory): Observation {
  const cfg = s.cfg, n = cfg.size;
  const out = a.alive ? null : a.respawnTick !== null ? 'waiting' as const : 'gone' as const;
  const sees = (x: number, y: number) => canSee(s, a, x, y);
  const mate = s.agents.find(o => o.team === a.team && o.id !== a.id) ?? null;
  const visible = s.agents.filter(o => o.alive && o.id !== a.id && canSeeAgent(s, a, o));
  const carrier = carrierOf(s);
  const hasFlag = s.flag.carrier === a.id;
  const acting = a.alive && !a.stranded;

  const neighbours = !a.alive ? [] : (Object.keys(DIRS) as Dir[]).map(dir => {
    const x = a.x + DIRS[dir][0], y = a.y + DIRS[dir][1];
    if (!inBounds(s, x, y)) return { dir, x, y, text: 'off the map (blocked)', safe: false };
    const tile = s.grid[y][x];
    const occ = agentAt(s, x, y);
    let text: string, safe = false;
    if (tile === '~') text = cheb(x, y, (n - 1) / 2, (n - 1) / 2) === 3
      ? 'MOAT — stepping in strands you in the water (a bridge here becomes a ladder)'
      : 'POND — stepping in strands you in the water (a bridge can be built here)';
    else if (tile === 't') text = 'tree (blocked)';
    else if (tile === '#') text = 'fence (blocked)';
    else if (tile === 'B') text = `base core ${s.bases.find(b => b.x === x && b.y === y)!.id} (blocked)`;
    else {
      text = ({ '=': 'bridge (safe to walk on)', 'b': 'bush (safe; hides you)', 'P': 'pavilion floor (safe, high ground)', 'L': 'ladder (safe)',
        'G': 'shrine gate (walking on teleports you)', 'x': 'rubble (safe)' } as Record<string, string>)[tile] ?? 'grass';
      safe = true;
    }
    if (occ) { text += `, occupied by ${occ.id}${occ.stranded ? ' (stranded)' : ''}`; safe = false; }
    const petals = petalsAt(s, x, y), mochi = mochiAt(s, x, y);
    if (petals) text += `, petals x${petals.amount}`;
    if (mochi) text += `, mochi x${mochi.amount}`;
    if (!s.flag.carrier && s.flag.x === x && s.flag.y === y) text += ', THE FLAG';
    return { dir, x, y, text, safe };
  });

  const water: XY[] = [];
  if (a.alive) {
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const x = a.x + dx, y = a.y + dy;
      if (Math.abs(dx) + Math.abs(dy) === 0 || Math.abs(dx) + Math.abs(dy) > 2 || !inBounds(s, x, y)) continue;
      // A bridge the agent cannot see right now is drawn as water on its map, so it is listed as water here too.
      if (s.grid[y][x] === '~' || (s.grid[y][x] === '=' && !sees(x, y))) water.push([x, y]);
    }
  }

  const agents: SeenAgent[] = visible.map(o => ({
    id: o.id, relation: o.team === a.team ? 'teammate' as const : 'enemy' as const, team: o.team, teamName: s.names[o.team],
    x: o.x, y: o.y, hp: o.hp, petals: o.petals, mochi: o.mochi, stranded: o.stranded,
    inBush: s.grid[o.y][o.x] === 'b', hasFlag: s.flag.carrier === o.id, high: isHigh(s.grid[o.y][o.x]),
    distance: Math.round(dist(a.x, a.y, o.x, o.y) * 10) / 10,
    bonkNow: acting && cheb(a.x, a.y, o.x, o.y) <= 1,
    shotNow: acting && !hasFlag && inShotRange(s, a, o.x, o.y) ? shotChance(s, a, o) : 0,
    fireworkNow: acting && !hasFlag && cheb(a.x, a.y, o.x, o.y) <= cfg.fireworkRange,
    rescueNow: acting && o.stranded && cheb(a.x, a.y, o.x, o.y) <= 1,
    mochiNow: acting && inThrowRange(s, a, o, cfg.mochiRange) ? throwChance(s, a, o) : 0,
    passNow: acting && hasFlag && !o.stranded && inThrowRange(s, a, o, cfg.flagPassRange) ? throwChance(s, a, o) : 0,
  }));

  const bases: SeenBase[] = s.bases.map(b => ({
    id: b.id, team: b.team, teamName: s.names[b.team], mine: b.team === a.team,
    x: b.x, y: b.y, hp: b.hp, maxHp: b.maxHp, standing: b.standing, score: s.scores[b.team],
    bonkNow: acting && b.standing && b.team !== a.team && cheb(a.x, a.y, b.x, b.y) <= 1,
    shotNow: acting && !hasFlag && b.standing && b.team !== a.team && dist(a.x, a.y, b.x, b.y) <= shotRange(s, a) && lineClear(s, a.x, a.y, b.x, b.y),
  }));

  const from = viewpoint(s, a);
  const mapRows: string[] = [];
  for (let y = 0; y < n; y++) {
    let row = '';
    for (let x = 0; x < n; x++) {
      const tile = s.grid[y][x];
      const base = s.bases.find(b => b.x === x && b.y === y);
      let ch: string;
      if (a.alive && a.x === x && a.y === y) ch = '@';
      else if (base) ch = base.standing ? `${base.id[0]}B` : 'x';
      else if (!s.flag.carrier && s.flag.x === x && s.flag.y === y) ch = 'F';
      else if (!sees(x, y)) ch = ({ '~': '~', '=': '~', 't': 't', 'P': '+', 'L': 'H', 'G': 'O' } as Record<string, string>)[tile] ?? '?';
      else {
        const occ = visible.find(o => o.x === x && o.y === y);
        if (occ) ch = occ.id;
        else if (s.fireworks.some(b => b.x === x && b.y === y)) ch = '*';
        else if (mochiAt(s, x, y)) ch = 'h';
        else if (petalsAt(s, x, y)) ch = 'p';
        else ch = ({ 'P': '+', 'L': 'H', 'G': 'O' } as Record<string, string>)[tile] ?? tile;
      }
      row += ch.padStart(3);
    }
    mapRows.push(row);
  }

  return {
    tick: s.tick + 1,
    agentId: a.id,
    out,
    respawnTick: a.respawnTick,
    self: { ...a },
    hasFlag,
    teammate: mate && {
      id: mate.id, alive: mate.alive, hp: mate.hp, stranded: mate.stranded, hasFlag: s.flag.carrier === mate.id, respawnTick: mate.respawnTick,
      pos: mate.alive && sees(mate.x, mate.y) ? [mate.x, mate.y] : null,
    },
    neighbours,
    water,
    agents,
    bases,
    flag: {
      x: s.flag.x, y: s.flag.y, carrier: s.flag.carrier, carrierTeam: carrier?.team ?? null,
      fuseLeft: carrier ? cfg.flagFuse - s.flag.heat : null,
      atSpawn: !carrier && s.flag.x === s.flagSpawn[0] && s.flag.y === s.flagSpawn[1],
      returnsIn: !carrier && !(s.flag.x === s.flagSpawn[0] && s.flag.y === s.flagSpawn[1]) ? cfg.flagIdleReturn - s.flag.idle : null,
    },
    petals: s.petals.filter(m => sees(m.x, m.y)).map(m => ({ ...m })),
    mochi: s.mochi.filter(m => sees(m.x, m.y)).map(m => ({ ...m })),
    fireworks: s.fireworks.filter(b => sees(b.x, b.y)).map(b => ({
      x: b.x, y: b.y, explodeTick: b.explodeTick, inBlast: a.alive && !!from && cheb(a.x, a.y, b.x, b.y) <= 1,
    })),
    mapRows,
    // Other agents' recent messages; an agent's own are left out (it keeps its own notes).
    messages: chat.filter(m => m.tick >= s.tick + 1 - cfg.chatWindow && m.from !== a.id && (m.channel === 'global' || m.team === a.team)),
    last: mem.last,
    events: mem.events,
    notes: mem.notes,
    state: s,
  };
}

/** One line of an agent's match log: the tick of `before` as that agent lived it. `before` is its report
 *  for that tick, `after` its report for the next one (which carries how the tick turned out), and `said`
 *  is what it sent. Lines are never rewritten, so a log of them can sit in a provider's prompt cache. */
export function logLine(before: Observation, after: Observation, said: { team: string; global: string }): string {
  const quote = (text: string) => JSON.stringify(text.replace(/\s+/g, ' ').trim());
  const me = before.self;
  const parts = [`t${before.tick}`];
  parts.push(before.out === 'gone' ? 'out for good' : before.out === 'waiting' ? 'knocked out'
    : `at (${me.x},${me.y}) HP ${me.hp} p${me.petals} m${me.mochi}${me.stranded ? ' IN WATER' : ''}${before.hasFlag ? ' WITH FLAG' : ''}`);
  if (before.out !== 'gone' && before.agents.length) {
    parts.push('in sight ' + before.agents.map(a =>
      `${a.id} (${a.x},${a.y}) HP ${a.hp}${a.hasFlag ? ' flag' : ''}${a.stranded ? ' in water' : ''}`).join(', '));
  }
  if (after.last) parts.push(`did ${describeAction(after.last.action)} -> ${after.last.result}`);
  const mine = [said.team && `TEAM ${quote(said.team)}`, said.global && `ALL ${quote(said.global)}`].filter(Boolean);
  if (mine.length) parts.push('said ' + mine.join(' '));
  const heard = after.messages.filter(m => m.tick === before.tick);
  if (heard.length) parts.push('heard ' + heard.map(m => `${m.channel === 'team' ? 'TEAM' : 'ALL'} ${m.from} ${quote(m.text)}`).join(' '));
  if (after.events.length) parts.push('then ' + after.events.join(' / '));
  return parts.join(' | ');
}

/** The per-tick text. Everything that never changes (legend, how to read the lines) lives in the
 *  system prompt instead, where providers cache it; this text is paid for in full on every call.
 *  With `recent: false` the chat, last action and events are left out: the agent's match log has them. */
export function renderObservation(o: Observation, opts: { recent?: boolean } = {}): string {
  const recent = opts.recent ?? true;
  const me = o.self, s = o.state, cfg = s.cfg, n = cfg.size;
  const L: string[] = [];
  const yn = (b: boolean) => (b ? 'yes' : 'no');
  const pct = (v: number) => (v > 0 ? `${v}%` : 'no');
  const myBase = o.bases.find(b => b.mine)!;
  L.push(`TICK ${o.tick}/${cfg.maxTicks} | SCORE ${o.bases.map(b => `${b.teamName} ${b.score}`).join(', ')} | ` +
    (s.overtime ? `OVERTIME: bases lose ${cfg.overtimeBaseDamage} HP per tick` : `overtime at tick ${cfg.overtimeStart}`));

  if (o.out === 'gone') {
    L.push(`YOU ${me.id}: OUT for good (your base is destroyed). You see the whole map and can still chat; your action is ignored.`);
  } else if (o.out === 'waiting') {
    L.push(`YOU ${me.id}: KNOCKED OUT, back at your base at the end of tick ${o.respawnTick}. You can still chat; your action is ignored.`);
  } else {
    const status = me.stranded
      ? `IN THE WATER: you cannot act and lose ${cfg.strandedDamage} HP per tick until someone next to you uses "rescue"`
      : [
        s.grid[me.y][me.x] === 'b' ? 'hidden in a bush' : '',
        isHigh(s.grid[me.y][me.x]) ? 'on the pavilion' : '',
        inZone(baseOf(s, me.team), me.x, me.y) && myBase.standing ? `in your base (+${cfg.baseHeal} HP/tick)` : '',
      ].filter(Boolean).join(', ') || 'OK';
    L.push(`YOU ${me.id} at (${me.x},${me.y}) | HP ${me.hp}/${cfg.maxHp} | petals ${me.petals}/${cfg.petalCap} | mochi ${me.mochi}/${cfg.mochiCap} | speed ${o.hasFlag ? 1 : me.speed} | ${status}`);
    if (o.hasFlag) L.push(`YOU CARRY THE FLAG: fuse ${o.flag.fuseLeft}. Step onto a tile next to your core (${myBase.x},${myBase.y}) to score.`);
    L.push('AROUND: ' + o.neighbours.map(nb => `${nb.dir} (${nb.x},${nb.y}) ${nb.text}`).join(' | '));
    if (!me.stranded) L.push(`WATER within 2 steps: ${o.water.length ? o.water.map(([x, y]) => `(${x},${y})`).join(' ') : 'none'}`);
  }

  if (o.teammate) {
    const t = o.teammate;
    L.push(!t.alive
      ? `MATE ${t.id}: knocked out${t.respawnTick === null ? ' for good' : `, back at the end of tick ${t.respawnTick}`}`
      : `MATE ${t.id}: HP ${t.hp}${t.stranded ? ', IN THE WATER' : ''}${t.hasFlag ? ', HAS THE FLAG' : ''}, ${t.pos ? `at (${t.pos[0]},${t.pos[1]})` : 'out of sight'}`);
  }

  const f = o.flag;
  L.push('FLAG: ' + (f.carrier
    ? `${f.carrier === me.id ? 'you carry it' : `carried by ${f.carrier} at (${f.x},${f.y})`}, fuse ${f.fuseLeft}`
    : f.atSpawn ? `on the pavilion at (${f.x},${f.y})` : `on the ground at (${f.x},${f.y}), returns in ${f.returnsIn}`));

  L.push('BASES: ' + o.bases.map(b => {
    const reach = b.mine || !b.standing || o.out ? '' : `, bonk ${yn(b.bonkNow)}, shot ${yn(b.shotNow)}`;
    return `${b.id}${b.mine ? ' (yours)' : ''} (${b.x},${b.y}) ${b.standing ? `HP ${b.hp}` : 'DESTROYED'}${reach}`;
  }).join(' | '));

  L.push(o.out === 'gone' ? 'AGENTS:' : 'IN SIGHT:' + (o.agents.length ? '' : ' nobody'));
  for (const a of o.agents) {
    const flags = [a.stranded ? 'IN WATER' : '', a.hasFlag ? 'HAS FLAG' : '', a.inBush ? 'in bush' : '', a.high ? 'on pavilion' : ''].filter(Boolean).join(', ');
    let line = `  ${a.id} ${a.relation === 'teammate' ? 'mate' : 'enemy'} (${a.x},${a.y}) HP ${a.hp} p${a.petals} m${a.mochi}${flags ? ` ${flags}` : ''}`;
    if (!o.out && !me.stranded) {
      line += ` | d ${a.distance} | bonk ${yn(a.bonkNow)}, shot ${pct(a.shotNow)}, firework ${yn(a.fireworkNow)}, mochi ${pct(a.mochiNow)}`;
      if (o.hasFlag) line += `, pass ${pct(a.passNow)}`;
      if (a.stranded) line += `, rescue ${yn(a.rescueNow)}`;
    }
    L.push(line);
  }

  for (const b of o.fireworks) {
    const when = b.explodeTick <= o.tick ? 'the END OF THIS TICK' : `the end of tick ${b.explodeTick}`;
    L.push(`FIREWORK at (${b.x},${b.y}) goes off at ${when}, blast x ${b.x - 1}..${b.x + 1} y ${b.y - 1}..${b.y + 1}${b.inBlast ? ' — YOU ARE IN IT' : ''}`);
  }
  const list = (piles: { x: number; y: number; amount: number }[]) =>
    piles.length ? piles.map(m => `(${m.x},${m.y})x${m.amount}`).join(' ') : 'none';
  const pairs = s.gates.filter(gt => gt.x < gt.to[0] || (gt.x === gt.to[0] && gt.y < gt.to[1]));
  L.push(`PETALS: ${list(o.petals)} | MOCHI: ${list(o.mochi)} | GATES: ${pairs.map(gt => `(${gt.x},${gt.y})<>(${gt.to[0]},${gt.to[1]}) ${gt.cooldown > 0 ? `recharging ${gt.cooldown}` : 'ready'}`).join(', ')}`);

  L.push('MAP:');
  L.push('    ' + Array.from({ length: n }, (_, x) => String(x)).join(' '));
  o.mapRows.forEach((row, y) => L.push(`y${y}: ${row.trim().split(/\s+/).join(' ')}`));

  if (recent) {
    if (o.messages.length) {
      L.push('CHAT:');
      for (const m of o.messages) L.push(`  t${m.tick} ${m.channel === 'team' ? 'TEAM' : 'ALL'} ${m.from}: ${m.text}`);
    }
    if (o.last) L.push(`LAST: ${describeAction(o.last.action)} -> ${o.last.result}`);
    if (o.events.length) L.push('SAW: ' + o.events.join(' / '));
  }
  L.push(`NOTES: ${o.notes || '(empty)'}`);
  return L.join('\n');
}
