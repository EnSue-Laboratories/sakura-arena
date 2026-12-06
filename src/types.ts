// Sakura Arena — shared data contract (version 3: capture the flag, 2-8 teams).
// Engine state, actions, events and the replay format the viewer consumes.
// Types only: this file has no runtime code. The viewer session builds
// against this file; change it only together with a note to that session.

export type Dir = 'N' | 'S' | 'E' | 'W';
/** A team is identified by the corner its base sits in. */
/** Where a team's base stands. Matches of 2 to 4 teams use the four corners; matches of 5 to 8 use
 *  the eight sites of the ring map, named by compass point. */
export type TeamId = 'nw' | 'ne' | 'se' | 'sw' | 'nne' | 'ene' | 'ese' | 'sse' | 'ssw' | 'wsw' | 'wnw' | 'nnw';
export type Role = 'leader' | 'partner';
export type XY = [number, number];

/** One action per tick:
 *  move      walk (dirs: one step, or up to `speed` steps)
 *  bonk      melee an adjacent agent or base (target); shoves an agent one tile and knocks the flag out of its hands
 *  shoot     petal shot at an agent or base in range (target); costs a petal; can miss an agent
 *  firework  throw a firework to tile x,y; it explodes at the end of the next tick
 *  fence     build a bamboo fence on the tile next to you (dirs[0])
 *  bridge    build a bridge over the pond tile next to you (dirs[0]); across the moat it is a ladder up to the pavilion
 *  rescue    pull a stranded agent next to you back onto solid ground (target)
 *  mochi     eat a mochi (target "" or your own id) or throw it to an agent (target); a throw can miss
 *  pass      throw the flag you carry to an agent (target); can miss
 *  wait      do nothing
 *  A base is targeted by its id, `Base.id` (e.g. "C-base"). */
export type ActionType = 'move' | 'bonk' | 'shoot' | 'firework' | 'fence' | 'bridge' | 'rescue' | 'mochi' | 'pass' | 'wait';

/** Terrain characters used in `grid`:
 *  '.' grass (floor)
 *  'P' pavilion floor: the raised second storey in the centre. It is an island inside the moat, reached only
 *      over a ladder ('L') or a bridge built across the moat. Falling or being shoved off it lands you in the moat.
 *  'L' ladder: permanent crossing of the moat up to the pavilion; floor
 *  'b' flower bush: floor; hides whoever stands in it; fireworks flatten it to '.'
 *  't' sakura tree: permanent obstacle; blocks movement, shots and sight
 *  '#' bamboo fence: obstacle built by agents (a few exist at the start); fireworks destroy it
 *  '~' pond (including the moat around the pavilion): stepping or being shoved in strands you; can be bridged
 *  '=' bridge over a pond: floor; a firework turns it back into pond. On the moat, draw it as a ladder.
 *  'G' shrine gate: floor; walking onto it teleports you to its paired gate (see Frame.gates)
 *  'B' base core: obstacle with hit points (see Frame.bases); blocks movement, shots and sight
 *  'x' rubble where a destroyed base core stood: floor */
export type Tile = '.' | 'P' | 'L' | 'b' | 't' | '#' | '~' | '=' | 'G' | 'B' | 'x';

export interface GameConfig {
  size: number;
  /** 'corners': a base in each corner, for 2 to 4 teams. 'ring': eight base sites around a larger map
   *  (size 21 or more), for 5 to 8 teams. Replays from before this field existed are 'corners'. */
  layout: 'corners' | 'ring';
  maxHp: number;
  bonkDamage: number;
  shootDamage: number;
  /** Petals spent per shot (spent whether it hits or misses; not spent if the target is out of range or blocked). */
  shootCost: number;
  shootRange: number;
  /** Shot hit chance in percent: shootBaseChance - shootFalloff * (round(distance) - 1), minus bushCover if the
   *  target stands in a bush, minus highGroundCover if the target is on the pavilion and the shooter is not. */
  shootBaseChance: number;
  shootFalloff: number;
  bushCover: number;
  highGroundCover: number;
  /** Extra shot range and sight for an agent standing on the pavilion. */
  highGroundRange: number;
  fireworkDamage: number;
  fireworkRange: number;
  fireworkCost: number;
  fenceCost: number;
  bridgeCost: number;
  petalCap: number;
  mochiCap: number;
  mochiHeal: number;
  mochiRange: number;
  /** Mochi and flag throw hit chance in percent: 100 - mochiFalloff * (round(distance) - 1). */
  mochiFalloff: number;
  /** A mochi appears at each of four mirrored spots every this many ticks. */
  mochiEvery: number;
  /** HP lost per tick while stranded in a pond. */
  strandedDamage: number;
  visionRadius: number;
  /** Loose petals appear (four mirrored piles) every this many ticks. */
  petalSpawnEvery: number;
  /** Each standing base grows one petal on its doorstep every this many ticks. */
  basePetalEvery: number;
  startPetals: number;
  runnerSpeed: number;
  runnerBonusPetals: number;

  // Capture the flag
  /** Captures needed to win. */
  capturesToWin: number;
  baseHp: number;
  /** HP an agent regains per tick while standing in its own base. */
  baseHeal: number;
  /** Ticks an agent waits to respawn: respawnBase + respawnStep * (its earlier knockouts). */
  respawnBase: number;
  respawnStep: number;
  flagPassRange: number;
  /** The flag explodes after one team has carried it for this many ticks in total since it last changed sides. */
  flagFuse: number;
  /** A flag left lying on the ground for this many ticks returns to the pavilion. */
  flagIdleReturn: number;
  /** Ticks a gate pair needs before it can be used again. */
  gateCooldown: number;
  /** From this tick on, every base loses overtimeBaseDamage HP per tick. */
  overtimeStart: number;
  overtimeBaseDamage: number;
  /** Hard stop: the match is decided on captures, then base HP, then agents' HP. */
  maxTicks: number;

  chatMaxLen: number;
  notesMaxLen: number;
  briefingMaxLen: number;
  /** Chat stays in an agent's inbox for this many ticks. */
  chatWindow: number;
  /** Model agents are sent a log of the match so far, one line per earlier tick, as they lived it. */
  matchLog: boolean;
  /** Past this size the oldest quarter of an agent's log is dropped. */
  logMaxChars: number;
}

/** Unused fields are ignored (see ActionType for which field each action reads). */
export interface Action {
  type: ActionType;
  dirs: Dir[];
  target: string;
  x: number;
  y: number;
}

export interface AgentState {
  id: string;
  team: TeamId;
  role: Role;
  model: string;
  speed: number;
  x: number;
  y: number;
  hp: number;
  petals: number;
  mochi: number;
  /** False while knocked out (waiting to respawn, or out for good once the base has fallen). */
  alive: boolean;
  stranded: boolean;
  strandCause: string;
  lastHitBy: string;
  deaths: number;
  /** Tick at whose end this agent respawns; null when alive or when it will never respawn. */
  respawnTick: number | null;
  /** The last solid tile this agent stood on (where a dropped flag lands). */
  lastSafe: XY;
}

export interface Pile { x: number; y: number; amount: number }
export interface Firework { x: number; y: number; owner: string; explodeTick: number }

export interface Base {
  /** Target id for bonk / shoot, e.g. "C-base". */
  id: string;
  team: TeamId;
  /** The core tile ('B', or 'x' once destroyed). The base zone is the 8 tiles around it. */
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  /** False once destroyed: the team no longer respawns and can no longer score. */
  standing: boolean;
}

export interface Flag {
  x: number;
  y: number;
  /** Agent id carrying it, or null when it lies on the ground at x,y. */
  carrier: string | null;
  /** Team whose carry time `heat` counts, or null after a respawn. */
  heatTeam: TeamId | null;
  /** Ticks that team has carried it; it explodes at config.flagFuse. */
  heat: number;
  /** Ticks it has lain on the ground away from its spawn; it returns at config.flagIdleReturn. */
  idle: number;
}

export interface Gate {
  x: number;
  y: number;
  /** The gate you come out of. */
  to: XY;
  /** Ticks until this pair works again (0 = ready). */
  cooldown: number;
}

/** Everything that happens in a tick is an event, in resolution order.
 *
 *  type               agents            at                    data
 *  ----               ------            --                    ----
 *  move               [mover]           [from, to]            { from, to, step }   step is 0 or 1 (runners take two)
 *  teleport           [who]             [from, to]            { from, to }         through a gate pair
 *  pickup             [who]             [tile]                { kind: 'petals'|'mochi', amount }
 *  fence_built        [builder]         [tile]
 *  bridge_built       [builder]         [tile]                { ladder }           ladder: true when it crosses the moat
 *  bonk               [attacker,target] [attacker, target]    { target, damage }
 *  bonk_miss          [attacker]        [attacker, target]    { target, reason }
 *  shoot              [attacker,target] [attacker, target]    { target, damage, chance }
 *  shoot_miss         [attacker]        [attacker, target]    { target, chance, reason: 'missed'|'out_of_range'|'blocked' }
 *  base_hit           [attacker?]       [attacker?, core]     { base, team, damage, hp, by, how: 'bonk'|'shoot'|'firework'|'overtime' }
 *  base_destroyed     []                [core]                { base, team }
 *  firework_thrown    [thrower]         [thrower, tile]       { x, y, explodeTick }
 *  firework_exploded  [everyone hit]    [centre]              { x, y, owner, hit: ids, damage, fences: tiles, bridges: tiles, bushes: tiles }
 *  knockback          [who]             [from, to]            { from, to, cause: 'bonk'|'firework'|'flag', by }
 *  stranded           [who]             [tile]                { cause }            fell into a pond or the moat
 *  soak               [who]             [tile]                { damage }           per-tick HP loss while stranded
 *  rescue             [rescuer,victim]  [from, to, rescuer]   { from, to }
 *  mochi_eaten        [who]             [tile]                { healed }
 *  mochi_thrown       [thrower,target]  [thrower, target]     { target, healed, chance }
 *  mochi_missed       [thrower]         [thrower, target]     { target, chance, landed: tile | null }
 *  flag_pickup        [who]             [tile]                { team }
 *  flag_drop          [who]             [from, landed]        { reason: 'bonked'|'knocked_out'|'stranded', landed }
 *  flag_pass          [thrower,target]  [thrower, target]     { target, chance }   the catch was made
 *  flag_pass_missed   [thrower]         [thrower, target]     { target, chance, landed: tile }
 *  flag_exploded      [carrier + hit]   [tile]                { carrier, team, hit: ids, damage }   the fuse ran out
 *  flag_returned      []                [from, spawn]         { reason: 'idle'|'lost' }
 *  flag_spawn         []                [spawn]
 *  capture            [carrier]         [tile]                { team, score, needed }
 *  base_heal          [who]             [tile]                { healed }
 *  knocked_out        [who]             [tile]                { cause, respawnTick: number | null }
 *  respawn            [who]             [tile]
 *  team_out           []                []                    { team }             base destroyed and nobody left standing
 *  mochi_spawn        []                [tiles]
 *  petal_spawn        []                [tiles]               { base?: team }
 *  overtime           []                []                    { damage }           emitted once, when overtime begins
 *  game_over          []                []                    { winner }
 */
export interface GameEvent {
  type: string;
  /** Human-readable line, used for the event feed and for agents' event logs. */
  text: string;
  /** Tiles where it happened, as [x, y]. */
  at: XY[];
  /** Agents involved; they always learn about the event. */
  agents: string[];
  data?: Record<string, unknown>;
}

export interface GameState {
  cfg: GameConfig;
  seed: number;
  rng: number;
  tick: number;
  grid: Tile[][];
  petals: Pile[];
  mochi: Pile[];
  fireworks: Firework[];
  agents: AgentState[];
  /** Teams in play, in seat order. */
  teams: TeamId[];
  /** Display name per team id, for event text. */
  names: Record<string, string>;
  bases: Base[];
  flag: Flag;
  flagSpawn: XY;
  gates: Gate[];
  scores: Record<string, number>;
  /** Petals each team has picked up over the whole match (its "economy"), by team id. */
  collected: Record<string, number>;
  overtime: boolean;
  over: boolean;
  winner: TeamId | 'draw' | null;
  endReason: string;
}

export interface ChatMessage {
  tick: number;
  /** An agent id, or "AUDIENCE" for a message typed by a spectator during a live match. */
  from: string;
  /** The sender's team; for an AUDIENCE message on a team channel, the team it was whispered to; null for an AUDIENCE message to everyone. */
  team: TeamId | null;
  channel: 'team' | 'global';
  text: string;
}

/** What one agent submitted for one tick. */
export interface Decision {
  agentId: string;
  /** A spectator-only caption for the move. Scripted bots fill it in; LLM agents
   *  are not asked for their reasoning, so for them it is always "". */
  thought: string;
  action: Action;
  teamChat: string;
  globalChat: string;
  notes: string;
  /** Filled in by the engine: "ok" or why the action failed. */
  result: string;
  /** True when the agent was knocked out this tick (it can still chat). */
  ghost: boolean;
  latencyMs: number;
  error: string;
}

export interface DraftResult {
  /** 'guest': the partner seat was taken by an outside agent, so the leader had no choice to make. */
  pick: 'twin' | 'runner' | 'guest';
  briefing: string;
  thought: string;
  error: string;
}

export interface TeamInfo {
  /** The corner this team's base is in. */
  id: TeamId;
  /** Display name, e.g. "Claude". */
  name: string;
  provider: string;
  /** One letter used in agent and base ids: "C" gives C1, C2 and C-base. */
  tag: string;
  /** Team colour key for the viewer: 'orange', 'green', 'blue', 'purple'. */
  color: string;
  leaderModel: string;
  partnerModel: string;
  draft: DraftResult;
}

export interface AgentInfo {
  /** Team tag plus 1 (leader) or 2 (partner), e.g. "C1", "G2". */
  id: string;
  team: TeamId;
  role: Role;
  model: string;
  /** Which character model/portrait the viewer should use: 'fable', 'opus', 'astra', 'sol', 'gemini', 'gemini_s', 'agnes', 'agnes_s'. */
  character: string;
  speed: number;
  startPetals: number;
  /** What to call this agent on screen. A guest agent chooses its own; otherwise it is the id. Absent in older replays. */
  name?: string;
  /** 'model' an LLM called by the game; 'guest' an outside agent playing through an open seat; 'bot' a scripted bot. Absent in older replays. */
  kind?: 'model' | 'guest' | 'bot';
  /** A picture the guest supplied for itself, as a URL path on the game server (e.g. "/avatars/<file>.png"), or null. When set, show it instead of the character's portrait. */
  avatarImage?: string | null;
}

/** State after a tick (frame 0 is the starting position, before any tick).
 *  Index frames by position, not by `tick`: a match stopped early appends one
 *  closing frame that repeats the previous tick number. */
export interface Frame {
  tick: number;
  /** Model spend for the match so far, in USD (0 for scripted bots). */
  costUsd: number;
  /** Rows top to bottom; grid[y][x] is a Tile character. */
  grid: string[];
  petals: Pile[];
  mochi: Pile[];
  fireworks: Firework[];
  flag: Flag;
  bases: Base[];
  gates: Gate[];
  /** Captures per team id. */
  scores: Record<string, number>;
  /** Petals each team has picked up over the whole match, by team id (the third tie-break). */
  collected: Record<string, number>;
  overtime: boolean;
  agents: {
    id: string; x: number; y: number; hp: number; petals: number; mochi: number;
    alive: boolean; stranded: boolean;
    /** Standing in a bush: other teams only see it from the next tile. Spectators always see it. */
    hidden: boolean;
    hasFlag: boolean;
    /** Ticks until it respawns; null when alive or when it is out for good. */
    respawnIn: number | null;
  }[];
  /** Everything that happened during this tick, in resolution order. */
  events: GameEvent[];
  /** What each agent submitted this tick (empty for frame 0). */
  decisions: Decision[];
  /** Chat sent this tick; other agents receive it on the next tick. */
  chat: ChatMessage[];
}

/** One team's final line. Teams are ranked by captures, then agents still standing, then petals collected, then base HP, then agents' HP. */
export interface Standing {
  team: TeamId;
  captures: number;
  /** Agents still standing at the end. */
  survivors: number;
  /** Petals picked up over the whole match. */
  collected: number;
  baseHp: number;
  agentHp: number;
}

export interface MatchResult {
  winner: TeamId | 'draw';
  reason: string;
  ticks: number;
  scores: Record<string, number>;
  /** Every team, best first. */
  standings: Standing[];
}

export interface UsageSummary {
  calls: number;
  costUsd: number;
  byModel: Record<string, {
    calls: number; costUsd: number; promptTokens: number; completionTokens: number;
    /** Of promptTokens, how many were read from the provider's prompt cache (billed at a fraction). */
    cachedTokens?: number;
    /** Of promptTokens, how many were written to the prompt cache (some providers bill these above the normal rate). */
    cacheWriteTokens?: number;
    /** Of completionTokens, how many were hidden reasoning. */
    reasoningTokens?: number;
  }>;
}

export interface ReplayHeader {
  version: 3;
  id: string;
  startedAt: string;
  seed: number;
  preset: string;
  mock: boolean;
  config: GameConfig;
  /** 2 to 8 teams, in seat order. */
  teams: TeamInfo[];
  /** Two per team, leader then partner, in the same team order. */
  agents: AgentInfo[];
}

export interface Replay extends ReplayHeader {
  frames: Frame[];
  result: MatchResult | null;
  usage: UsageSummary;
}
