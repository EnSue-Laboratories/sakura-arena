// Brains decide what an agent does each tick. LlmBrain asks a model; ScriptedBrain
// is a free, deterministic bot for tests and demos.

import type { Action, ActionType, AgentInfo, Dir, DraftResult, GameConfig, GameState, TeamId, XY } from './types.ts';
import type { ApiName, TeamRoster } from './config.ts';
import type { Observation } from './observe.ts';
import { logLine, renderObservation } from './observe.ts';
import { DIRS, WAIT, agentAt, baseOf, cheb, inBounds, inZone, isHazard, isStandable, mochiAt, petalsAt } from './engine.ts';
import { randomUUID } from 'node:crypto';
import { BudgetError, LlmClient, parseJsonReply } from './llm.ts';
import type { Lineup } from './prompts.ts';
import { DECISION_SCHEMA, DECISION_SCHEMA_PLAN_FIRST, DRAFT_SCHEMA, agentSystemPrompt, draftPrompts } from './prompts.ts';
import { nextFloat, nextInt, pick } from './rng.ts';

export interface BrainOutput {
  thought: string;
  action: Action;
  teamChat: string;
  globalChat: string;
  notes: string;
  error: string;
}

export interface Brain {
  decide(obs: Observation): Promise<BrainOutput>;
  /** Told once, before tick 1, the rules and who it is (only seats use this). */
  begin?(intro: string): void;
  /** Told each tick it is NOT consulted because it is waiting to respawn. */
  idle?(obs: Observation): void;
  /** Told, while its decide() is still open, that every agent able to answer promptly has answered. */
  hurry?(): void;
  /** Told the outcome when the match ends. */
  finish?(summary: string): void;
}

export interface BrainFactory {
  /** `guestPartner` is the name of the outside agent that took this team's partner seat, if one did. */
  draft(team: TeamId, roster: TeamRoster, guestPartner?: string): Promise<DraftResult>;
  create(me: AgentInfo, mate: AgentInfo, briefing: string, roster: TeamRoster): Brain;
}

const ACTION_TYPES: ActionType[] = ['move', 'bonk', 'shoot', 'firework', 'fence', 'bridge', 'rescue', 'mochi', 'pass', 'wait'];
const str = (v: unknown, max: number) => (typeof v === 'string' ? v : '').trim().slice(0, max);

/** Turn whatever the model sent into a well-formed decision; junk becomes "wait". */
export function normalizeDecision(raw: any, cfg: GameConfig, previousNotes: string): BrainOutput {
  const a = raw?.action ?? {};
  const type: ActionType = ACTION_TYPES.includes(a.type) ? a.type : 'wait';
  const dirs = (Array.isArray(a.dirs) ? a.dirs : typeof a.dir === 'string' ? [a.dir] : [])
    .map((d: unknown) => String(d).toUpperCase().charAt(0))
    .filter((d: string): d is Dir => d in DIRS)
    .slice(0, 4);
  // Agent ids are upper case ("C1"); base ids keep their form ("C-base") and are matched case-insensitively.
  const target = str(a.target, 12);
  return {
    thought: '', // models are not asked for their reasoning; only scripted bots fill this in
    action: { type, dirs, target: /-base$/i.test(target) ? target : target.toUpperCase(), x: Math.trunc(Number(a.x)) || 0, y: Math.trunc(Number(a.y)) || 0 },
    teamChat: str(raw?.team_chat, cfg.chatMaxLen),
    globalChat: str(raw?.global_chat, cfg.chatMaxLen),
    notes: typeof raw?.notes === 'string' ? str(raw.notes, cfg.notesMaxLen) : previousNotes,
    error: ACTION_TYPES.includes(a.type) ? '' : `unknown action type ${JSON.stringify(a.type)}`,
  };
}

// ----------------------------------------------------------------- match log

const LOG_HEAD = 'YOUR LOG OF THIS MATCH SO FAR (one line per tick, oldest first):\n';

/** What one agent has lived through this match, one line per tick. Lines are only ever added at the
 *  end, so each call repeats the previous call's text and the provider's prompt cache can cover it. */
export class MatchLog {
  private lines: string[] = [];
  private chars = 0;
  private seen = 0;
  private prev: { obs: Observation; said: { team: string; global: string } } | null = null;
  private maxChars: number;

  constructor(maxChars: number) { this.maxChars = maxChars; }

  /** Call with every tick's report, before deciding: it closes the previous tick's line. */
  see(obs: Observation) {
    // The same tick can be asked twice (a match paused at its spending cap asks again).
    if (this.prev && obs.tick > this.prev.obs.tick) {
      const line = logLine(this.prev.obs, obs, this.prev.said) + '\n';
      this.lines.push(line); this.chars += line.length;
      if (this.chars > this.maxChars) {
        // Dropping from the front changes the text every provider has cached, so it is done rarely and in bulk.
        const dropped = this.lines.splice(0, Math.ceil(this.lines.length / 4));
        this.chars -= dropped.reduce((n, l) => n + l.length, 0);
        this.seen = 0;
      }
    }
    if (!this.prev || obs.tick >= this.prev.obs.tick) this.prev = { obs, said: { team: '', global: '' } };
  }

  /** Call with what the agent sent on the tick last passed to see(). */
  said(team: string, global: string) { if (this.prev) this.prev.said = { team, global }; }

  /** The log as the entries of a chat request's history, and how many of them the last request carried. */
  history(): { history: string[]; historySeen: number } {
    return this.lines.length ? { history: [LOG_HEAD, ...this.lines], historySeen: this.seen } : { history: [], historySeen: 0 };
  }

  /** Call after a request that carried history() went out. */
  sent() { this.seen = this.lines.length ? this.lines.length + 1 : 0; }
}

// ----------------------------------------------------------------- LLM brain

export class LlmBrain implements Brain {
  private client: LlmClient;
  private api: ApiName;
  private model: string;
  private system: string;
  private cfg: GameConfig;
  private reasoning: TeamRoster['reasoning'];
  private maxTokens: number | undefined;
  private log: MatchLog | null;
  private schema: object;
  private session = randomUUID();

  constructor(client: LlmClient, api: ApiName, model: string, system: string, cfg: GameConfig, roster?: Pick<TeamRoster, 'reasoning' | 'maxTokens' | 'planFirst'>) {
    this.client = client; this.api = api; this.model = model; this.system = system; this.cfg = cfg;
    this.reasoning = roster?.reasoning; this.maxTokens = roster?.maxTokens;
    this.schema = roster?.planFirst ? DECISION_SCHEMA_PLAN_FIRST : DECISION_SCHEMA;
    this.log = cfg.matchLog ? new MatchLog(cfg.logMaxChars) : null;
  }

  /** A tick spent waiting to respawn still goes in the log: the agent hears chat and announcements. */
  idle(obs: Observation) { this.log?.see(obs); }

  async decide(obs: Observation): Promise<BrainOutput> {
    this.log?.see(obs);
    try {
      const past = this.log?.history();
      const user = this.log ? `${past!.history.length ? '\nTHIS TICK:\n' : ''}${renderObservation(obs, { recent: false })}` : renderObservation(obs);
      const call = this.client.chat({
        api: this.api, model: this.model, system: this.system, user, ...past, session: this.session,
        schemaName: 'decision', schema: this.schema, reasoning: this.reasoning, maxTokens: this.maxTokens,
      });
      this.log?.sent();
      const out = normalizeDecision(parseJsonReply(await call), this.cfg, obs.notes);
      this.log?.said(out.teamChat, out.globalChat);
      return out;
    } catch (e) {
      if (e instanceof BudgetError) throw e;
      // Timeouts and broken replies cost the agent its turn, nothing more.
      return { thought: '', action: WAIT, teamChat: '', globalChat: '', notes: obs.notes, error: (e as Error).message };
    }
  }
}

export function llmFactory(client: LlmClient, cfg: GameConfig, lineup: Lineup): BrainFactory {
  return {
    async draft(team, roster, guestPartner) {
      const { system, user } = draftPrompts(cfg, lineup, team, roster, guestPartner);
      try {
        const raw = parseJsonReply(await client.chat({ api: roster.api, model: roster.flagship, system, user, schemaName: 'draft', schema: DRAFT_SCHEMA, reasoning: roster.reasoning, maxTokens: roster.maxTokens }));
        return {
          pick: guestPartner ? 'guest' : raw?.pick === 'twin' ? 'twin' : 'runner',
          briefing: str(raw?.briefing, cfg.briefingMaxLen),
          thought: '',
          error: guestPartner || raw?.pick === 'twin' || raw?.pick === 'runner' ? '' : 'no valid pick; defaulted to runner',
        };
      } catch (e) {
        if (e instanceof BudgetError) throw e;
        return guestPartner ? { pick: 'guest', briefing: '', thought: '', error: `briefing failed (${(e as Error).message})` }
          : { pick: 'runner', briefing: '', thought: '', error: `draft failed (${(e as Error).message}); defaulted to runner` };
      }
    },
    create: (me, mate, briefing, roster) => new LlmBrain(client, roster.api, me.model, agentSystemPrompt(cfg, lineup, me, mate, briefing, roster.planFirst), cfg, roster),
  };
}

// ------------------------------------------------------------- scripted bot

/** Shortest dry route to the nearest tile matching `goal`. Gates are avoided unless they are the goal. */
function route(s: GameState, fromX: number, fromY: number, goal: (x: number, y: number) => boolean): Dir[] | null {
  const n = s.cfg.size, key = (x: number, y: number) => y * n + x;
  const prev = new Map<number, { from: number; dir: Dir }>();
  const queue: XY[] = [[fromX, fromY]];
  const seen = new Set([key(fromX, fromY)]);
  while (queue.length) {
    const [x, y] = queue.shift()!;
    if ((x !== fromX || y !== fromY) && goal(x, y)) {
      const path: Dir[] = [];
      for (let k = key(x, y); prev.has(k); k = prev.get(k)!.from) path.unshift(prev.get(k)!.dir);
      return path;
    }
    for (const dir of Object.keys(DIRS) as Dir[]) {
      const nx = x + DIRS[dir][0], ny = y + DIRS[dir][1];
      if (!inBounds(s, nx, ny) || seen.has(key(nx, ny))) continue;
      if (!isStandable(s.grid[ny][nx]) || agentAt(s, nx, ny)) continue;
      if (s.grid[ny][nx] === 'G' && !goal(nx, ny)) continue;
      seen.add(key(nx, ny));
      prev.set(key(nx, ny), { from: key(x, y), dir });
      queue.push([nx, ny]);
    }
  }
  return null;
}

const TAUNTS = ['The flag is ours.', 'We can see you in that bush.', 'Truce? You take the next flag, we take this one.', 'Your teammate is in the moat, go help them.', 'Nice fence. Shame about the firework.', 'Gang up on the leaders with us?'];

export class ScriptedBrain implements Brain {
  private rng: { rng: number };

  constructor(me: AgentInfo, seed: number) {
    this.rng = { rng: (seed * 7919 + me.id.charCodeAt(0) * 31 + me.id.charCodeAt(1)) | 0 };
  }

  async decide(o: Observation): Promise<BrainOutput> {
    const s = o.state, cfg = s.cfg, me = o.self;
    const out = (thought: string, action: Action, teamChat = '', globalChat = ''): BrainOutput =>
      ({ thought, action, teamChat, globalChat, notes: `tick ${o.tick}: ${thought}`, error: '' });
    const act = (type: ActionType, extra: Partial<Action> = {}): Action => ({ ...WAIT, type, ...extra });
    const chance = (p: number) => nextFloat(this.rng) < p;
    const speed = o.hasFlag ? 1 : me.speed;
    const steps = (path: Dir[] | null) => (path && path.length ? act('move', { dirs: path.slice(0, speed) }) : null);
    const go = (goal: (x: number, y: number) => boolean) => steps(route(s, me.x, me.y, goal));

    if (o.out === 'gone') return out('Out for good; watching.', WAIT, '', chance(0.1) ? 'Good luck to whoever is left.' : '');
    if (o.out === 'waiting') return out(`Knocked out; back at tick ${o.respawnTick}.`, WAIT, chance(0.3) ? `I respawn at tick ${o.respawnTick}.` : '');
    if (me.stranded) return out('In the water. Calling for help.', WAIT, `HELP, I am in the water at (${me.x},${me.y})!`, chance(0.3) ? 'Pull me out and I will owe you one.' : '');

    const myBase = baseOf(s, me.team), home = (x: number, y: number) => inZone(myBase, x, y);
    const inBlast = (x: number, y: number) => s.fireworks.some(b => b.explodeTick <= o.tick && cheb(x, y, b.x, b.y) <= 1);
    const mate = o.agents.find(a => a.relation === 'teammate');
    const foes = o.agents.filter(a => a.relation === 'enemy' && !a.stranded).sort((a, b) => a.hp - b.hp);
    const bonkable = foes.filter(a => a.bonkNow);
    const dunks = (t: { x: number; y: number }) => {
      const bx = t.x + Math.sign(t.x - me.x), by = t.y + Math.sign(t.y - me.y);
      return inBounds(s, bx, by) && isHazard(s.grid[by][bx]);
    };

    if (inBlast(me.x, me.y)) {
      const escape = go((x, y) => !inBlast(x, y));
      if (escape) return out('Firework about to go off; getting out of the blast.', escape);
    }

    // Carrying the flag: run it home, or pass when cornered.
    if (o.hasFlag) {
      const run = go(home);
      const fuse = o.flag.fuseLeft ?? 99;
      if (mate && mate.passNow >= 70 && (bonkable.length || (run === null) || fuse <= 3) &&
          cheb(mate.x, mate.y, myBase.x, myBase.y) <= cheb(me.x, me.y, myBase.x, myBase.y)) {
        return out(`Passing the flag to ${mate.id}.`, act('pass', { target: mate.id }), `${mate.id}, flag coming to you!`);
      }
      if (run) return out(`Carrying the flag home (fuse ${fuse}).`, run, `I have the flag at (${me.x},${me.y}), escort me.`, chance(0.08) ? pick(this.rng, TAUNTS) : '');
      if (bonkable[0]) return out(`Blocked; bonking ${bonkable[0].id}.`, act('bonk', { target: bonkable[0].id }));
      return out('Holding the flag; no clear way home.', WAIT, 'I am stuck with the flag, clear a path!');
    }

    if (mate?.stranded) {
      if (mate.rescueNow) return out(`Pulling ${mate.id} out.`, act('rescue', { target: mate.id }), 'Got you.');
      if (me.mochi > 0 && mate.hp <= 40 && mate.mochiNow >= 55) return out(`Throwing ${mate.id} a mochi to buy time.`, act('mochi', { target: mate.id }), 'Mochi incoming, hold on!');
      const toMate = go((x, y) => cheb(x, y, mate.x, mate.y) <= 1);
      if (toMate) return out(`Running to rescue ${mate.id}.`, toMate, 'On my way!');
    }
    if (me.mochi > 0 && me.hp <= cfg.maxHp - cfg.mochiHeal) return out('Hurt; eating a mochi.', act('mochi'));
    if (me.mochi > 0 && mate && mate.hp <= 45 && mate.mochiNow >= 70) return out(`${mate.id} is hurt; throwing a mochi.`, act('mochi', { target: mate.id }), 'Catch!');

    // The enemy carrier is the priority target: a bonk knocks the flag loose.
    const thief = foes.find(a => a.hasFlag);
    if (thief) {
      if (thief.bonkNow) return out(`${thief.id} has the flag and is next to me; bonking it loose.`, act('bonk', { target: thief.id }), `Bonking ${thief.id}, grab the flag!`);
      if (thief.shotNow >= 60 && me.petals >= cfg.shootCost) return out(`Shooting the flag carrier ${thief.id} (${thief.shotNow}%).`, act('shoot', { target: thief.id }));
      const chase = go((x, y) => cheb(x, y, thief.x, thief.y) <= 1);
      if (chase) return out(`Chasing the flag carrier ${thief.id}.`, chase, `${thief.id} has the flag at (${thief.x},${thief.y}).`);
    }
    if (bonkable[0]) {
      const t = bonkable.find(dunks) ?? bonkable[0];
      return out(dunks(t) ? `${t.id} has water behind them; bonking them in.` : `${t.id} is next to me; bonking.`, act('bonk', { target: t.id }), '', dunks(t) && chance(0.5) ? 'Splash.' : '');
    }
    const enemyBase = o.bases.find(b => b.bonkNow);
    if (enemyBase) return out(`Next to ${enemyBase.id}; hitting it.`, act('bonk', { target: enemyBase.id }), `Hitting ${enemyBase.id}.`);

    if (me.hp <= 35 && myBase.standing && !home(me.x, me.y)) {
      const retreat = go(home);
      if (retreat) return out('Badly hurt; heading home to heal.', retreat, 'Falling back to heal.');
    }
    if (home(me.x, me.y) && me.hp < cfg.maxHp - cfg.baseHeal && !foes.length) return out('Resting at base.', WAIT);

    const blastTarget = foes.find(a => a.fireworkNow && cheb(me.x, me.y, a.x, a.y) >= 2);
    if (blastTarget && me.petals >= cfg.fireworkCost && chance(0.35)) {
      return out(`Firework on ${blastTarget.id}.`, act('firework', { x: blastTarget.x, y: blastTarget.y }), `Firework on (${blastTarget.x},${blastTarget.y}), stay clear.`);
    }
    const target = me.petals >= cfg.shootCost ? foes.filter(a => a.shotNow >= 64).sort((a, b) => b.shotNow - a.shotNow)[0] : undefined;
    if (target) return out(`Shooting ${target.id} (${target.shotNow}%).`, act('shoot', { target: target.id }), `${target.id} at (${target.x},${target.y})`, chance(0.08) ? pick(this.rng, TAUNTS) : '');

    // Nobody to fight: go for the flag, escort our carrier, or (partners, late) lean on an enemy base.
    const f = o.flag;
    if (!f.carrier) {
      const toFlag = go((x, y) => x === f.x && y === f.y);
      const mateCloser = mate && cheb(mate.x, mate.y, f.x, f.y) + 2 < cheb(me.x, me.y, f.x, f.y);
      if (toFlag && !(mateCloser && me.role === 'partner')) return out('Going for the flag.', toFlag, chance(0.2) ? `Heading for the flag at (${f.x},${f.y}).` : '');
      if (!toFlag && me.petals >= cfg.bridgeCost) {
        const moat = o.neighbours.find(nb => inBounds(s, nb.x, nb.y) && s.grid[nb.y][nb.x] === '~' && cheb(nb.x, nb.y, f.x, f.y) < cheb(me.x, me.y, f.x, f.y));
        if (moat) return out('No dry way to the flag; building a ladder.', act('bridge', { dirs: [moat.dir] }), 'Building our own ladder.');
      }
    } else if (f.carrierTeam === me.team && mate) {
      const escort = go((x, y) => cheb(x, y, mate.x, mate.y) <= 2);
      if (escort && cheb(me.x, me.y, mate.x, mate.y) > 2) return out(`Escorting ${mate.id}.`, escort, 'Covering you.');
    }
    if (me.role === 'partner' && (s.overtime || chance(0.15))) {
      const foeBase = o.bases.filter(b => !b.mine && b.standing).sort((a, b) => cheb(me.x, me.y, a.x, a.y) - cheb(me.x, me.y, b.x, b.y))[0];
      if (foeBase) {
        if (foeBase.shotNow && me.petals >= cfg.shootCost && chance(0.5)) return out(`Shooting ${foeBase.id}.`, act('shoot', { target: foeBase.id }));
        const siege = go((x, y) => cheb(x, y, foeBase.x, foeBase.y) === 1);
        if (siege) return out(`Marching on ${foeBase.id}.`, siege, `Going after ${foeBase.id}.`, chance(0.1) ? pick(this.rng, TAUNTS) : '');
      }
    }
    if (me.mochi < cfg.mochiCap) {
      const toMochi = go((x, y) => !!mochiAt(s, x, y) && cheb(x, y, me.x, me.y) <= 5);
      if (toMochi) return out('Going for a mochi.', toMochi);
    }
    if (me.petals < cfg.petalCap) {
      const toPetals = go((x, y) => !!petalsAt(s, x, y) && cheb(x, y, me.x, me.y) <= 5);
      if (toPetals) return out('Collecting petals.', toPetals);
    }
    const toFlag = go((x, y) => cheb(x, y, f.x, f.y) <= 1);
    if (toFlag) return out('Closing in on the flag.', toFlag);
    const options = o.neighbours.filter(nb => nb.safe);
    if (options.length) return out('Wandering.', act('move', { dirs: [options[nextInt(this.rng, options.length)].dir] }));
    return out('Nothing useful to do.', WAIT);
  }
}

export function scriptedFactory(seed: number): BrainFactory {
  return {
    async draft(team, roster, guestPartner) {
      const pick = guestPartner ? 'guest' : team === 'nw' || team === 'se' ? 'runner' : 'twin';
      return { pick, briefing: `Scripted ${roster.name} bot: get the flag home, bonk their carrier, pull me out if I fall in.`, thought: `Scripted draft: ${pick}.`, error: '' };
    },
    create: me => new ScriptedBrain(me, seed),
  };
}
