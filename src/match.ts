// Runs one match: draft, then ticks until a team wins. Emits the replay
// header and each frame as they happen, and saves the full replay to disk.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AgentInfo, ChatMessage, Decision, DraftResult, Frame, GameConfig, GameEvent, Replay, ReplayHeader, TeamId, TeamInfo, UsageSummary,
} from './types.ts';
import type { TeamRoster } from './config.ts';
import { DEFAULT_CONFIG, PRESETS } from './config.ts';
import type { Brain, BrainFactory, BrainOutput } from './brains.ts';
import { llmFactory, scriptedFactory } from './brains.ts';
import { SEATS, WAIT, createGame, decide, snapshot, standings, step } from './engine.ts';
import type { Memory } from './observe.ts';
import { eventsFor, observe } from './observe.ts';
import { BudgetError, LlmClient } from './llm.ts';
import { makeLineup } from './prompts.ts';
import { shuffle } from './rng.ts';

export interface MatchOptions {
  preset: string;
  /** Roster keys of the teams that play (2 to 4), e.g. ["claude", "gpt", "gemini"]. Default: the preset's default set. */
  teams?: string[];
  seed: number;
  /** Scripted bots instead of LLMs: free and instant. */
  mock?: boolean;
  config?: Partial<GameConfig>;
  /** Hard cap on model spend for this match, in USD. */
  maxCostUsd?: number;
  /** Stop after this many ticks and decide the match as it stands (for cheap test runs). */
  maxTicks?: number;
  /** Pause between ticks in mock mode so a live viewer can follow. */
  mockDelayMs?: number;
  replayDir?: string;
  id?: string;
  /** Fix a team's partner (by roster key) instead of letting its leader choose. The leader still writes the briefing. */
  picks?: Record<string, 'twin' | 'runner' | undefined>;
  /** Override the brains (used by tests). */
  factory?: BrainFactory;
  /** Called once with the handles a host can use while the match runs. */
  onControl?: (c: MatchControl) => void;
  /** Called when the spending cap is reached. Resolve with a higher cap (USD) to carry on, or null to end the match as it stands.
   *  Without this the match simply ends at the cap. */
  onBudgetReached?: (info: { costUsd: number; maxCostUsd: number }) => Promise<number | null>;
  onHeader?: (h: ReplayHeader) => void;
  onFrame?: (f: Frame) => void;
  onEnd?: (r: Replay) => void;
}

/** What a host (the server) can do to a running match. */
export interface MatchControl {
  /** Model spend so far and the current cap, in USD. */
  budget(): { costUsd: number; maxCostUsd: number };
  /** Change the spending cap. */
  setMaxCost(usd: number): void;
  /** Put a spectator's message into the chat; agents read it on the next tick. `team` whispers it to one team's private channel. */
  say(text: string, team?: TeamId | null): void;
  /** End the match after the current tick; it is decided as it stands. */
  stop(reason?: string): void;
}

/** Raised to stop a match that cannot sensibly continue (a model that refuses to play). */
class MatchAbort extends Error {}
/** Stop once any agent's model has been refused by its provider this many ticks running. */
const MAX_REFUSALS_IN_A_ROW = 3;

export function makeMatchId(preset: string, seed: number, mock: boolean): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return `${stamp}-${mock ? 'mock' : preset}-s${seed}`;
}

/** Which corners are used, and which roster sits in each. Seats are shuffled by the seed so no team always gets the same neighbours. */
export function seatTeams(rosters: TeamRoster[], seed: number): { seat: TeamId; roster: TeamRoster }[] {
  const rng = { rng: (seed * 2654435761) | 0 };
  const seats = rosters.length === 2 ? (shuffle(rng, [['nw', 'se'], ['ne', 'sw']] as TeamId[][])[0])
    : rosters.length === 3 ? shuffle(rng, SEATS).slice(0, 3)
    : SEATS;
  const order = shuffle(rng, rosters);
  return [...seats].sort((a, b) => SEATS.indexOf(a) - SEATS.indexOf(b)).map((seat, i) => ({ seat, roster: order[i] }));
}

export async function runMatch(opts: MatchOptions): Promise<Replay> {
  const preset = PRESETS[opts.preset];
  if (!preset) throw new Error(`unknown preset "${opts.preset}" (have: ${Object.keys(PRESETS).join(', ')})`);
  const keys = opts.teams?.length ? opts.teams : preset.defaultTeams;
  if (keys.length < 2 || keys.length > 4 || new Set(keys).size !== keys.length) throw new Error('a match needs 2 to 4 different teams');
  const rosters = keys.map(k => {
    const r = preset.teams.find(t => t.key === k);
    if (!r) throw new Error(`unknown team "${k}" (have: ${preset.teams.map(t => t.key).join(', ')})`);
    return r;
  });
  const cfg: GameConfig = { ...DEFAULT_CONFIG, ...opts.config };
  const mock = !!opts.mock;
  const seated = seatTeams(rosters, opts.seed);
  const rosterOf = (team: TeamId) => seated.find(x => x.seat === team)!.roster;
  const lineup = makeLineup(cfg.size, seated.map(x => ({ id: x.seat, name: x.roster.name, tag: x.roster.tag })));

  const client = mock || opts.factory ? null : new LlmClient({ maxCostUsd: opts.maxCostUsd ?? 3 });
  if (client) for (const r of rosters) client.requireKey(r.api); // fail before the draft if a key is missing
  const factory = opts.factory ?? (client ? llmFactory(client, cfg, lineup) : scriptedFactory(opts.seed));
  const usage = (): UsageSummary => client?.usage ?? { calls: 0, costUsd: 0, byModel: {} };

  // --- Draft: each leader picks a partner and writes their briefing.
  const drafts = await Promise.all(seated.map(async ({ seat, roster }): Promise<DraftResult> => {
    // A partner fixed by the organiser overrides the leader's choice; the leader still writes the briefing.
    const fixed = opts.picks?.[roster.key];
    const draft = await factory.draft(seat, roster);
    return fixed ? { ...draft, pick: fixed, thought: `Partner fixed by the match organiser: ${fixed}.`, error: draft.briefing ? '' : draft.error } : draft;
  }));
  const teams: TeamInfo[] = [];
  const agents: AgentInfo[] = [];
  seated.forEach(({ seat, roster }, i) => {
    const draft = drafts[i], [leaderId, partnerId] = lineup[i].ids;
    const runner = draft.pick === 'runner';
    const partnerModel = runner ? roster.small : roster.flagship;
    teams.push({ id: seat, name: roster.name, provider: roster.provider, tag: roster.tag, color: roster.color, leaderModel: roster.flagship, partnerModel, draft });
    agents.push(
      { id: leaderId, team: seat, role: 'leader', model: roster.flagship, character: roster.characters[0], speed: 1, startPetals: cfg.startPetals },
      {
        id: partnerId, team: seat, role: 'partner', model: partnerModel, character: roster.characters[1],
        speed: runner ? cfg.runnerSpeed : 1, startPetals: cfg.startPetals + (runner ? cfg.runnerBonusPetals : 0),
      },
    );
  });

  const state = createGame(cfg, opts.seed, seated.map(x => ({ id: x.seat, tag: x.roster.tag, name: x.roster.name })), agents);
  const brains = new Map<string, Brain>();
  const memory = new Map<string, Memory>();
  for (const me of agents) {
    const mate = agents.find(a => a.team === me.team && a.id !== me.id)!;
    const briefing = teams.find(t => t.id === me.team)!.draft.briefing;
    brains.set(me.id, factory.create(me, mate, briefing, rosterOf(me.team)));
    memory.set(me.id, { notes: '', last: null, events: [] });
  }

  const header: ReplayHeader = {
    version: 3,
    id: opts.id ?? makeMatchId(opts.preset, opts.seed, mock),
    startedAt: new Date().toISOString(),
    seed: opts.seed, preset: opts.preset, mock, config: cfg, teams, agents,
  };
  const replay: Replay = { ...header, frames: [], result: null, usage: usage() };
  const emit = (events: GameEvent[], decisions: Decision[], chat: ChatMessage[]) => {
    const frame = { ...snapshot(state, events, decisions, chat), costUsd: usage().costUsd };
    replay.frames.push(frame);
    opts.onFrame?.(frame);
  };
  opts.onHeader?.(header);
  emit([], [], []);

  // --- Ticks.
  const chatLog: ChatMessage[] = [];
  const refusals = new Map<string, number>();
  const audience: ChatMessage[] = [];
  let stopReason = '';
  opts.onControl?.({
    budget: () => ({ costUsd: usage().costUsd, maxCostUsd: client?.maxCostUsd ?? 0 }),
    setMaxCost: usd => client?.setMaxCost(usd),
    say: (text, team = null) => {
      const clean = text.trim().slice(0, cfg.chatMaxLen);
      if (clean) audience.push({ tick: 0, from: 'AUDIENCE', team, channel: team ? 'team' : 'global', text: clean });
    },
    stop: (reason = 'stopped by the host') => { stopReason = reason; },
  });
  try {
    while (!state.over) {
      const tick = state.tick + 1;
      const started = Date.now();
      const ask = () => Promise.all(state.agents.map(async (a): Promise<BrainOutput & { latencyMs: number }> => {
        // An agent waiting to respawn cannot act, so it is not asked (and not paid for); it keeps its notes.
        if (!a.alive && a.respawnTick !== null) {
          return { thought: '', action: WAIT, teamChat: '', globalChat: '', notes: memory.get(a.id)!.notes, error: '', latencyMs: 0 };
        }
        const t0 = Date.now();
        const out = await brains.get(a.id)!.decide(observe(state, a, chatLog, memory.get(a.id)!));
        return { ...out, latencyMs: Date.now() - t0 };
      }));
      // At the spending cap the match pauses and asks the host for more budget; with no answer it ends there.
      let outputs: Awaited<ReturnType<typeof ask>>;
      for (;;) {
        try {
          if (client?.overBudget) throw new BudgetError(`spending cap of $${client.maxCostUsd} reached`);
          outputs = await ask();
          break;
        } catch (e) {
          if (!(e instanceof BudgetError) || !client || !opts.onBudgetReached) throw e;
          const raised = await opts.onBudgetReached({ costUsd: client.usage.costUsd, maxCostUsd: client.maxCostUsd });
          if (raised === null || raised <= client.usage.costUsd) throw e;
          client.setMaxCost(raised);
        }
      }
      if (mock && opts.mockDelayMs) await new Promise(r => setTimeout(r, Math.max(0, opts.mockDelayMs! - (Date.now() - started))));

      // A provider that refuses an agent's requests will keep refusing; do not keep paying for the others.
      state.agents.forEach((a, i) => {
        const count = outputs[i].error.startsWith('refused by provider') ? (refusals.get(a.id) ?? 0) + 1 : 0;
        refusals.set(a.id, count);
        if (count >= MAX_REFUSALS_IN_A_ROW) {
          throw new MatchAbort(`${a.id}'s model (${a.model}) was refused by its provider ${count} ticks in a row: ${outputs[i].error}`);
        }
      });

      const wasAlive = new Map(state.agents.map(a => [a.id, a.alive]));
      const actions = Object.fromEntries(state.agents.map((a, i) => [a.id, a.alive ? outputs[i].action : WAIT]));
      // Spectator messages typed since the last tick join this tick's chat.
      const sent: ChatMessage[] = audience.splice(0).map(m => ({ ...m, tick }));
      state.agents.forEach((a, i) => {
        const o = outputs[i];
        if (o.teamChat) sent.push({ tick, from: a.id, team: a.team, channel: 'team', text: o.teamChat });
        if (o.globalChat) sent.push({ tick, from: a.id, team: a.team, channel: 'global', text: o.globalChat });
      });
      chatLog.push(...sent);

      const { events, results } = step(state, actions);
      const decisions: Decision[] = state.agents.map((a, i) => {
        const o = outputs[i], ghost = !wasAlive.get(a.id);
        const result = ghost ? 'knocked out' : o.error ? `no action: ${o.error}` : results[a.id] ?? 'ok';
        memory.set(a.id, { notes: o.notes, last: ghost ? null : { action: o.action, result }, events: eventsFor(state, a, events) });
        return {
          agentId: a.id, thought: o.thought, action: ghost ? WAIT : o.action, teamChat: o.teamChat, globalChat: o.globalChat,
          notes: o.notes, result, ghost, latencyMs: o.latencyMs, error: o.error,
        };
      });
      if (!state.over && opts.maxTicks && state.tick >= opts.maxTicks) decide(state, `stopped at the ${opts.maxTicks}-tick test limit`);
      if (!state.over && stopReason) decide(state, stopReason);
      emit(events, decisions, sent);
    }
  } catch (e) {
    if (!(e instanceof BudgetError || e instanceof MatchAbort)) throw e;
    decide(state, e.message);
    emit([{ type: 'game_over', text: `Match stopped: ${state.endReason}`, at: [], agents: [], data: { winner: state.winner } }], [], []);
  } finally {
    if (state.over) replay.result = { winner: state.winner!, reason: state.endReason, ticks: state.tick, scores: { ...state.scores }, standings: standings(state) };
    replay.usage = usage();
    const dir = opts.replayDir ?? 'replays';
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${header.id}.json`), JSON.stringify(replay));
    opts.onEnd?.(replay);
  }
  return replay;
}
