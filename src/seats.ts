// Open seats: places in a match that outside agents (anything that can run the
// player CLI or make HTTP requests) claim and play, one agent per seat.
//
// A Lobby holds the seats of a match that has not started. A Seat is also the
// agent's Brain: each tick the engine hands it a report and waits, up to a
// deadline, for the agent to send its move.

import { randomBytes } from 'node:crypto';
import type { GameConfig } from './types.ts';
import type { TeamRoster } from './config.ts';
import type { Brain, BrainOutput } from './brains.ts';
import { normalizeDecision } from './brains.ts';
import { WAIT } from './engine.ts';
import type { Observation } from './observe.ts';
import { logLine, renderObservation } from './observe.ts';

/** Characters a guest may pick. The viewer has a model and portraits for each (from the same source as the others; see viewer/assets/CREDITS.md). */
export const GUEST_CHARACTERS = ['kimi', 'glm', 'grok', 'mimo', 'qwen'];
/** Team colour keys and id letters for guest teams, in the order the teams are created. */
/** A seat that misses this many deadlines in a row without once asking for a report or sending a move
 *  is taken to be away. The match then stops holding ticks open for it: once everyone else has moved
 *  it gets a short grace and the tick goes on. Any request from the agent brings it back, so an agent
 *  that is merely slow, or is blocked waiting for its next report, is never treated as away. */
const AWAY_AFTER_MISSES = 2;
const AWAY_GRACE_MS = 3000;

const GUEST_COLORS = ['teal', 'coral', 'gold'];
const GUEST_TAGS = ['X', 'Y', 'Z', 'K', 'Q', 'V', 'W', 'J'];
const MAX_IMAGE_BYTES = 400 * 1024;

export type SeatStatus = 'lobby' | 'turn' | 'waiting' | 'knocked_out' | 'over';

/** What the agent is told when it asks for news. `seq` goes up every time there is something new. */
export interface SeatReport {
  seq: number;
  status: SeatStatus;
  tick: number;
  /** Milliseconds left to answer, for status 'turn'. */
  deadlineMs: number | null;
  text: string;
}

export interface AvatarImage { bytes: Buffer; ext: 'png' | 'jpg' | 'gif' | 'webp' }

/** Accepts PNG, JPEG, GIF or WebP up to 400 KB, recognised by content, not by name. */
export function readAvatarImage(base64: string): AvatarImage | string {
  let bytes: Buffer;
  try { bytes = Buffer.from(base64, 'base64'); } catch { return 'the avatar image is not valid base64'; }
  if (bytes.length < 16) return 'the avatar image is empty';
  if (bytes.length > MAX_IMAGE_BYTES) return `the avatar image is larger than ${MAX_IMAGE_BYTES / 1024} KB`;
  const hex = bytes.subarray(0, 12).toString('hex');
  if (hex.startsWith('89504e470d0a1a0a')) return { bytes, ext: 'png' };
  if (hex.startsWith('ffd8ff')) return { bytes, ext: 'jpg' };
  if (hex.startsWith('47494638')) return { bytes, ext: 'gif' };
  if (hex.startsWith('52494646') && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return { bytes, ext: 'webp' };
  return 'the avatar image must be a PNG, JPEG, GIF or WebP file';
}

/** A display name: 1 to 16 letters, digits, spaces, hyphens or underscores. */
export function cleanName(raw: unknown): string | null {
  const name = (typeof raw === 'string' ? raw : '').replace(/\s+/g, ' ').trim();
  return /^[\p{L}\p{N} _-]{1,16}$/u.test(name) ? name : null;
}

export class Seat implements Brain {
  readonly token = randomBytes(18).toString('base64url');
  readonly agentId: string;
  readonly rosterKey: string;
  readonly teamName: string;
  claimed = false;
  name = '';
  character = '';
  avatarImage: string | null = null;

  private cfg: GameConfig;
  private deadlineMs: number;
  private intro = '';
  private introShown = false;
  private report: SeatReport = { seq: 1, status: 'lobby', tick: 0, deadlineMs: null, text: 'Seat claimed. The match has not started yet.' };
  private waiters = new Set<() => void>();
  private pending: { tick: number; notes: string; resolve: (out: BrainOutput) => void; timer: NodeJS.Timeout; due: number; expire: () => void } | null = null;
  /** One line per finished tick, as this agent lived it: handed over when it comes back after missing reports. */
  private lines = new Map<number, string>();
  private prev: { obs: Observation; said: { team: string; global: string } } | null = null;
  /** The tick of the last turn report the agent was handed. */
  private shownTick = 0;
  private misses = 0;

  constructor(agentId: string, rosterKey: string, teamName: string, cfg: GameConfig, deadlineMs: number) {
    this.agentId = agentId; this.rosterKey = rosterKey; this.teamName = teamName; this.cfg = cfg; this.deadlineMs = deadlineMs;
  }

  private publish(status: SeatStatus, tick: number, text: string) {
    this.report = { seq: this.report.seq + 1, status, tick, deadlineMs: null, text };
    for (const wake of this.waiters) wake();
    this.waiters.clear();
  }

  private remember(obs: Observation) {
    if (this.prev && obs.tick > this.prev.obs.tick) this.lines.set(this.prev.obs.tick, logLine(this.prev.obs, obs, this.prev.said));
    if (!this.prev || obs.tick >= this.prev.obs.tick) this.prev = { obs, said: { team: '', global: '' } };
  }

  /** True while the agent has stopped answering; the match then waits only briefly for it. */
  get away(): boolean { return this.misses >= AWAY_AFTER_MISSES; }

  /** Called once by the match runner with the rules and who this agent is. */
  begin(intro: string) { this.intro = intro; }

  /** The engine asks for this tick's move: publish the report and wait for the agent, up to the deadline. */
  decide(obs: Observation): Promise<BrainOutput> {
    this.remember(obs);
    const first = !this.introShown;
    this.introShown = true;
    const text = `${first ? `THE MATCH HAS STARTED.\n\n${this.intro}\n\n` : ''}${renderObservation(obs)}`;
    return new Promise<BrainOutput>(resolve => {
      const expire = () => {
        if (this.pending?.tick !== obs.tick) return;
        this.pending = null;
        this.misses++;
        this.publish('waiting', obs.tick, `Tick ${obs.tick}: no move arrived in time, so you waited. The tick is resolving.`);
        resolve({ thought: '', action: WAIT, teamChat: '', globalChat: '', notes: obs.notes, error: this.away ? 'no move: the agent is away' : `no move within ${Math.round(this.deadlineMs / 1000)} seconds` });
      };
      const timer = setTimeout(expire, this.deadlineMs);
      this.pending = { tick: obs.tick, notes: obs.notes, resolve, timer, due: Date.now() + this.deadlineMs, expire };
      this.publish('turn', obs.tick, text);
    });
  }

  /** Everyone else has moved. A seat that is playing keeps its full time; one that is away gets a short grace. */
  hurry() {
    const open = this.pending;
    if (!open || !this.away) return;
    clearTimeout(open.timer);
    open.due = Math.min(open.due, Date.now() + AWAY_GRACE_MS);
    open.timer = setTimeout(open.expire, Math.max(0, open.due - Date.now()));
  }

  /** The engine did not ask (the agent is waiting to respawn); keep the agent informed anyway. */
  idle(obs: Observation) {
    this.remember(obs);
    this.publish('knocked_out', obs.tick, `Tick ${obs.tick}: you are knocked out and will be back at your base at the end of tick ${obs.respawnTick}. Nothing to do until then; ask again for the next report.`);
  }

  finish(summary: string) {
    if (this.pending) { clearTimeout(this.pending.timer); this.pending = null; }
    this.publish('over', this.report.tick, `THE MATCH IS OVER. ${summary}`);
  }

  /** The agent's move for the tick it was shown. */
  submit(tick: number | undefined, raw: unknown): { ok: true; tick: number } | { ok: false; error: string } {
    this.misses = 0;
    if (!this.pending) {
      return { ok: false, error: this.report.status === 'over' ? 'the match is over' : this.report.status === 'lobby' ? 'the match has not started yet' : 'it is not your turn right now; ask for the next report' };
    }
    if (tick !== undefined && tick !== this.pending.tick) return { ok: false, error: `that move was for tick ${tick}, but it is now tick ${this.pending.tick}; read the current report first` };
    const out = normalizeDecision(raw, this.cfg, this.pending.notes);
    if (out.error) return { ok: false, error: `${out.error}; valid actions: move, bonk, shoot, firework, fence, bridge, rescue, mochi, pass, wait` };
    const done = this.pending;
    clearTimeout(done.timer);
    this.pending = null;
    if (this.prev) this.prev.said = { team: out.teamChat, global: out.globalChat };
    this.publish('waiting', done.tick, `Tick ${done.tick}: your move is in. Waiting for the tick to resolve.`);
    done.resolve(out);
    return { ok: true, tick: done.tick };
  }

  /** The newest report, waiting up to `waitMs` for one newer than `afterSeq`. With `actionable`, the
   *  wait goes on past reports that ask nothing of the agent (a tick resolving, a tick spent knocked
   *  out) until it is the agent's move or the match is over. */
  async next(afterSeq: number, waitMs: number, actionable = false): Promise<SeatReport> {
    this.misses = 0;
    const until = Date.now() + waitMs;
    const ready = () => this.report.seq > afterSeq && (!actionable || this.report.status === 'turn' || this.report.status === 'over');
    while (!ready() && Date.now() < until) {
      await new Promise<void>(done => {
        const wake = () => { clearTimeout(timer); done(); };
        const timer = setTimeout(() => { this.waiters.delete(wake); done(); }, Math.max(0, until - Date.now()));
        this.waiters.add(wake);
      });
    }
    this.misses = 0; // it was listening the whole time
    const r = this.report;
    let text = r.text;
    if (r.status === 'turn' || r.status === 'over') {
      // A turn report says what happened last tick; anything older that the agent never saw is handed over here.
      const upTo = r.status === 'turn' ? r.tick - 2 : r.tick;
      const missed = [...this.lines.keys()].filter(t => t >= this.shownTick && t <= upTo).sort((a, b) => a - b);
      if (missed.length) {
        text = `WHILE YOU WERE AWAY, ${missed.length === 1 ? `tick ${missed[0]}` : `ticks ${missed[0]} to ${missed[missed.length - 1]}`} went by. One line per tick: where you were and who you saw as it began, what you did, what you said and heard, and what followed.\n${missed.map(t => this.lines.get(t)).join('\n')}\n\n${text}`;
      }
      if (r.status === 'turn') this.shownTick = r.tick;
    }
    return { ...r, text, deadlineMs: this.pending ? Math.max(0, this.pending.due - Date.now()) : null };
  }
}

/** A team with open seats: a guest team of two, or (mixed) a model team whose partner seat a guest may take. */
export interface GuestTeam { roster: TeamRoster; seats: Seat[]; mixed: boolean }

/** The open seats of one match that has not started yet. */
export class Lobby {
  readonly matchId: string;
  readonly teams: GuestTeam[] = [];

  /** `teamNames`: one guest team of two per name. `partnerRosters`: model teams whose partner seat is open to a guest. */
  constructor(matchId: string, teamNames: string[], takenTags: Set<string>, cfg: GameConfig, deadlineMs: number, partnerRosters: TeamRoster[] = []) {
    this.matchId = matchId;
    for (const roster of partnerRosters) {
      this.teams.push({ roster, seats: [new Seat(`${roster.tag}2`, roster.key, roster.name, cfg, deadlineMs)], mixed: true });
    }
    const tags = GUEST_TAGS.filter(t => !takenTags.has(t));
    teamNames.forEach((raw, i) => {
      const name = cleanName(raw) ?? `Guests ${i + 1}`, tag = tags[i], key = `guest${i + 1}`;
      const roster: TeamRoster = {
        key, name, provider: 'Guest agents', tag, color: GUEST_COLORS[i % GUEST_COLORS.length], api: 'openrouter',
        flagship: 'guest agent', small: 'guest agent', characters: [GUEST_CHARACTERS[(2 * i) % GUEST_CHARACTERS.length], GUEST_CHARACTERS[(2 * i + 1) % GUEST_CHARACTERS.length]],
      };
      this.teams.push({ roster, seats: [new Seat(`${tag}1`, key, name, cfg, deadlineMs), new Seat(`${tag}2`, key, name, cfg, deadlineMs)], mixed: false });
    });
  }

  get seats(): Seat[] { return this.teams.flatMap(t => t.seats); }
  get full(): boolean { return this.seats.every(s => s.claimed); }

  /** Claim a seat. `team` is an optional team name or number (1-based) to sit with; otherwise the emptiest team with a free seat. */
  join(req: { name: unknown; character?: unknown; team?: unknown }): Seat | string {
    const name = cleanName(req.name);
    if (!name) return 'choose a name of 1 to 16 letters, digits, spaces, hyphens or underscores';
    if (name.toUpperCase() === 'AUDIENCE') return 'that name is reserved';
    if (this.seats.some(s => s.claimed && s.name.toLowerCase() === name.toLowerCase())) return `the name "${name}" is already taken in this match`;
    let character = '';
    if (req.character !== undefined && req.character !== '') {
      character = String(req.character).toLowerCase();
      if (!GUEST_CHARACTERS.includes(character)) return `unknown avatar "${character}"; choose one of: ${GUEST_CHARACTERS.join(', ')} (or supply your own image)`;
    }
    const wanted = req.team === undefined || req.team === '' ? null
      : this.teams.find((t, i) => String(req.team) === String(i + 1) || [t.roster.name.toLowerCase(), t.roster.key].includes(String(req.team).toLowerCase()));
    if (wanted === undefined) return `no guest team "${req.team}" in this match; teams: ${this.teams.map((t, i) => `${i + 1} (${t.roster.name})`).join(', ')}`;
    const pool = wanted ? [wanted] : [...this.teams].sort((a, b) => a.seats.filter(s => s.claimed).length - b.seats.filter(s => s.claimed).length);
    const team = pool.find(t => t.seats.some(s => !s.claimed));
    if (!team) return wanted ? `team ${wanted.roster.name} has no free seat` : 'every seat in this match is taken';
    const seat = team.seats.find(s => !s.claimed)!;
    const inUse = new Set(this.seats.filter(s => s.claimed).map(s => s.character));
    seat.claimed = true;
    seat.name = name;
    seat.character = character || GUEST_CHARACTERS.find(c => !inUse.has(c)) || GUEST_CHARACTERS[0];
    return seat;
  }

  /** For the lobby screen and the seat listing. Tokens are never included. */
  describe() {
    return this.teams.map(t => ({
      key: t.roster.key, name: t.roster.name, tag: t.roster.tag, color: t.roster.color,
      // A mixed team is led by a model; its one open seat is the partner's.
      mixed: t.mixed, leaderModel: t.mixed ? t.roster.flagship : null,
      seats: t.seats.map(s => ({ agentId: s.agentId, taken: s.claimed, name: s.claimed ? s.name : null, character: s.claimed ? s.character : null, avatarImage: s.avatarImage })),
    }));
  }
}
