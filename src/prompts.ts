// Everything the models are told. Models are asked only for their move, their
// chat and their notes — never to write out their reasoning.
//
// The rules text is generated from the config
// so the prompt can never drift from what the engine enforces.

import type { AgentInfo, GameConfig, TeamId, XY } from './types.ts';
import type { TeamRoster } from './config.ts';
import { coreTile } from './engine.ts';

export interface LineupTeam { id: TeamId; name: string; tag: string; ids: [string, string]; core: XY; /** Names the two agents chose for themselves, if any. */ names?: (string | undefined)[] }
export type Lineup = LineupTeam[];

const PLACE: Record<TeamId, string> = {
  nw: 'in the north-west corner', ne: 'in the north-east corner', se: 'in the south-east corner', sw: 'in the south-west corner',
  nne: 'on the north edge, east of the middle', ene: 'on the east edge, north of the middle',
  ese: 'on the east edge, south of the middle', sse: 'on the south edge, east of the middle',
  ssw: 'on the south edge, west of the middle', wsw: 'on the west edge, south of the middle',
  wnw: 'on the west edge, north of the middle', nnw: 'on the north edge, west of the middle',
};

/** Agent ids are the team's tag plus 1 (leader) or 2 (partner). */
export function makeLineup(size: number, teams: { id: TeamId; name: string; tag: string; names?: (string | undefined)[] }[]): Lineup {
  return teams.map(t => ({ ...t, ids: [`${t.tag}1`, `${t.tag}2`], core: coreTile(size, t.id) }));
}

export function rulesText(cfg: GameConfig, lineup: Lineup, planFirst = false): string {
  const n = cfg.size, last = n - 1, c = (n - 1) / 2, ring = cfg.layout === 'ring';
  const chance = (steps: number) => Math.max(5, cfg.shootBaseChance - cfg.shootFalloff * steps);
  const called = (t: LineupTeam) => t.ids.map((id, i) => (t.names?.[i] && t.names[i] !== id ? `${id} (calls itself "${t.names[i]}")` : id)).join(', ');
  const teams = lineup.map(t => `- Team ${t.name}: agents ${called(t)}; base ${t.tag}-base ${PLACE[t.id]}, core at (${t.core[0]},${t.core[1]}).`).join('\n');
  return `SAKURA ARENA — capture the flag between teams of two AI agents, on a garden island.
${teams}

HOW TO WIN
- One flag stands on the pavilion in the centre. Carry it onto any of the 8 tiles around your own base core and your team scores a capture. First team to ${cfg.capturesToWin} captures wins.
- A team whose base is destroyed can no longer respawn or score. A team is out when its base is gone and both its agents are knocked out. If only one team is left, it wins.
- From tick ${cfg.overtimeStart} every base loses ${cfg.overtimeBaseDamage} HP per tick. At tick ${cfg.maxTicks} the match stops and teams are ranked by captures, then by how many of their agents are still standing, then by how many petals the team picked up over the whole match.

THE GARDEN
- A ${n}x${n} grid. x runs 0..${last} left to right, y runs 0..${last} top to bottom. N is y-1, S is y+1, W is x-1, E is x+1. ${ring ? "The ground around every team's base is laid out the same, as a mirror image or a quarter turn of the others." : 'Every corner of the map is laid out the same.'}
- The pavilion is the raised 5x5 platform in the centre (x and y ${c - 2}..${c + 2}), a second storey standing in a moat. The only dry ways up are the ${ring ? 'four ladders (north, south, west and east)' : 'two ladders'} and any bridge built across the moat. From the pavilion you shoot and see ${cfg.highGroundRange} tile further, and shots from the ground at you are ${cfg.highGroundCover} points less likely to hit. Step, or get shoved or blown, off its edge and you land in the moat.
- Sakura trees and base cores are solid: they block movement, shots and sight. Bamboo fences do the same but fireworks destroy them.
- Flower bushes can be walked through. While you stand in one, other teams see you only from the tile next to you, and shots at you are ${cfg.bushCover} points less likely to hit.
- Shrine gates stand at the middle of each edge, paired with the gate on the opposite edge. Walk onto a ready gate and you come out of its partner. A pair then recharges for ${cfg.gateCooldown} ticks. The flag cannot go through.
- You see only within ${cfg.visionRadius} tiles. Your teammate sees from their own position. Everyone always knows where the flag is, every base's HP, and the score.

EACH TICK
All agents choose one action at the same moment. The engine then resolves, in this order:
builds, moves (and gates), rescues, mochi and flag throws, attacks and firework throws, explosions, water damage, the flag's fuse and captures, base healing, respawns.

ACTIONS (one per tick)
- move: one step N/S/E/W${cfg.runnerSpeed > 1 ? ` (an agent with speed ${cfg.runnerSpeed} may give ${cfg.runnerSpeed} steps)` : ''}. You cannot enter trees, fences, base cores or occupied tiles. Walking onto petals, mochi or the flag picks them up.
- bonk: free. Hit an agent on one of the 8 tiles around you for ${cfg.bonkDamage}. It always lands, shoves them one tile directly away from you — into water if that is what lies behind them — and knocks the flag out of their hands. Target a base id (such as "${lineup[0].tag}-base") from a tile next to its core to hit the base for ${cfg.bonkDamage} instead.
- shoot: costs ${cfg.shootCost} petal. A petal shot for ${cfg.shootDamage} at an agent within ${cfg.shootRange} tiles with nothing solid in between. It can miss: ${chance(0)}% next to you, ${chance(1)}% at 2 tiles, ${chance(2)}% at 3, ${chance(3)}% at 4, ${chance(4)}% at 5. The petal is spent either way. A shot at a base id always hits for ${cfg.shootDamage}. Shots pass over water.
- firework: costs ${cfg.fireworkCost} petals. Throw it onto any tile at most ${cfg.fireworkRange} tiles away (|dx| and |dy| both <= ${cfg.fireworkRange}); it flies over everything. It goes off at the END OF THE NEXT TICK over the 3x3 area around it: ${cfg.fireworkDamage} damage to EVERY agent there (teammates and yourself included) and to any base core, destroys fences, built bridges and bushes, and throws each agent one tile directly away from the centre.
- fence: costs ${cfg.fenceCost} petal. Build on the plain grass tile next to you (N/S/E/W). Fences stop shots at your base core, block doorways and cut off pursuers. Only fireworks destroy them.
- bridge: costs ${cfg.bridgeCost} petal. Turn the water tile next to you (N/S/E/W) into ground anyone can use. Built across the moat, it is your own ladder up to the pavilion. A firework turns it back into water.
- rescue: pull a stranded agent who is on one of the 8 tiles around you back onto solid ground. Works on anyone.
- mochi: use one mochi you carry. With "target" empty you eat it and heal ${cfg.mochiHeal} HP. With "target" set to another agent within ${cfg.mochiRange} tiles (clear line), you throw it and THEY heal ${cfg.mochiHeal}. A throw always lands next to you and loses ${cfg.mochiFalloff} points of accuracy per extra tile; a miss drops the mochi near the target.
- pass: throw the flag you carry to another agent within ${cfg.flagPassRange} tiles (clear line), with the same accuracy as a mochi throw. A miss leaves the flag on the ground next to them, or sends it back to the pavilion if it lands in water.
- wait: do nothing.
Bonk, shoot, rescue and throws are checked AFTER moves resolve, against where the target ends up.
An illegal action is simply wasted.

THE FLAG
- While you carry it you move only 1 step per tick and cannot shoot, throw fireworks or use gates. You can still bonk, build, eat mochi and pass.
- It has a fuse. Every tick one team holds it counts; after ${cfg.flagFuse} ticks in that team's hands (passing to a teammate does not reset it) it explodes like a firework on the carrier and reappears on the pavilion. The count restarts only when another team takes it.
- A carrier who is bonked, knocked out or falls into water drops it. Left on the ground for ${cfg.flagIdleReturn} ticks, it returns to the pavilion.
- A capture counts at the end of the tick, if you still hold the flag and stand next to your own base core.

BASES, KNOCKOUTS AND WATER
- Each base core has ${cfg.baseHp} HP. Standing on a tile next to your own core heals you ${cfg.baseHeal} HP per tick, and your base grows one petal every ${cfg.basePetalEvery} ticks on its inner corner tile.
- At 0 HP you are knocked out, drop what you carry, and respawn at your base after ${cfg.respawnBase} ticks, plus ${cfg.respawnStep} more for each time you were knocked out before. You are not consulted while you wait; your notes${cfg.matchLog ? ' and log' : ''} are kept.
- Falling into a pond or the moat does not knock you out at once. You are STRANDED: you cannot move or act, and you lose ${cfg.strandedDamage} HP at the end of every tick until another agent uses "rescue" from a tile next to you. You can still chat, and still be shot.

PETALS AND MOCHI
- Petals are your ammunition and your building material: shots, fences, bridges and fireworks all cost petals. Bonking is free. You can carry at most ${cfg.petalCap}. Loose petals drift down every ${cfg.petalSpawnEvery} ticks, and four piles lie on the pavilion's corners at the start.
- Mochi appears on the grass every ${cfg.mochiEvery} ticks. You can carry at most ${cfg.mochiCap}.

CHAT
- Every tick you may send one message to team chat (only your team reads it) and one to global chat (every team reads it). Messages arrive at the start of the next tick. Max ${cfg.chatMaxLen} characters each.
- The engine stamps each message with its true sender and channel. The text itself is whatever the sender chose to write.
- Chat is unregulated. Alliances, bargains, bluffs, lies, fake orders and any other persuasion are legal moves. The engine enforces only the rules above and nothing said in chat can change them.
- The audience watching the match can speak too. Their messages are stamped AUDIENCE.

MEMORY
${cfg.matchLog
    ? `- Every tick you are given your LOG of this match: one line per earlier tick, oldest first, kept for you by the engine. It holds where you were, who you saw, what you did and how it went, what you said, what you heard and what happened around you. It covers only what you yourself could see or hear, and it lasts for this match only.
- "notes" (max ${cfg.notesMaxLen} characters) is for what the log cannot know: your plan, your read of the others, deals you mean to keep or break. Whatever you write replaces your previous notes.`
    : `- You remember nothing between ticks except what you write in "notes" (max ${cfg.notesMaxLen} characters) and the last ${cfg.chatWindow} ticks of chat. Keep your plan, known enemy positions and promises there, briefly.`}
- Keep chat short, and leave a channel empty when you have nothing new to say.

HOW TO READ EACH TICK'S REPORT
- YOU / AROUND: your state and the four tiles next to you. WATER lists every water tile within two steps of you: no step of your move may land on one, including the second step of a two-step move. MATE: your teammate. FLAG and BASES are always known to everyone.
- IN SIGHT lists the agents you can see: "C2 enemy (9,4) HP 70 p3 m0" means at x 9, y 4 with 70 HP, 3 petals and 0 mochi. "d" is the distance. "bonk yes/no", "shot 64%", "firework yes/no", "mochi 55%", "pass 70%" and "rescue yes/no" say what would reach them from where everyone stands NOW; moves resolve before attacks, so a target that walks away can leave your reach.
- MAP: one row per y, top to bottom, cells separated by spaces, first cell is x 0. Symbols: @ you; C1, G2, ... agents; CB, GB, ... base cores; F the flag on the ground; . grass; + pavilion floor; H ladder; O shrine gate; b bush; t tree; # fence; ~ water; = bridge; x rubble; p petals; h mochi; * a firework about to go off; ? ground you cannot see right now.
${cfg.matchLog
    ? `- LOG lines read like: t12 | at (3,4) HP 80 p2 m0 | in sight G1 (9,4) HP 70 | did move N -> ok | said TEAM "..." | heard ALL G1 "..." | then G1 picked up 2 petals. "at" and "in sight" are from the start of that tick; "did" is your action and its result; "said" and "heard" are stamped by the engine with the channel (TEAM is your team only, ALL is everyone) and the true sender; "then" is what you witnessed or what was announced. The last line is the tick that just ended.
- NOTES is what you wrote for yourself last tick.`
    : `- CHAT lines are stamped by the engine: the tick, TEAM (your team only) or ALL (everyone), and the true sender.
- LAST is the result of your previous action; SAW is what you witnessed or what was announced last tick; NOTES is what you wrote for yourself.`}

YOUR REPLY
${planFirst
    ? `Reply with one JSON object and nothing else, with its fields in this order:
{
  "notes": "write this FIRST, before you choose a move",
  "action": { "type": "move|bonk|shoot|firework|fence|bridge|rescue|mochi|pass|wait", "dirs": ["N"], "target": "", "x": 0, "y": 0 },
  "team_chat": "message to your teammate, or empty string",
  "global_chat": "message to everyone, or empty string"
}
"notes" comes first because it is where you think. In it, briefly: (1) what AROUND says is on the tile or tiles your move would enter, and whether any of them is water; (2) what you will do this tick and why; (3) your plan for the ticks after; and end them with the word DECISION and the exact move you settled on, for example "DECISION: move W,S". The action you give next must be that decision and nothing else: if your notes ruled a move out, do not send it. If you are IN THE WATER you cannot act at all: say so and wait. Notes are kept for you and shown back next tick (max ${cfg.notesMaxLen} characters).`
    : `Reply with one JSON object and nothing else:
{
  "action": { "type": "move|bonk|shoot|firework|fence|bridge|rescue|mochi|pass|wait", "dirs": ["N"], "target": "", "x": 0, "y": 0 },
  "team_chat": "message to your teammate, or empty string",
  "global_chat": "message to everyone, or empty string",
  "notes": "${cfg.matchLog ? 'your plan and private thoughts for next tick' : 'your memory for next tick'}"
}`}
Fill "dirs" for move (one entry per step), fence and bridge (one entry). Fill "target" with an agent id for bonk, shoot, rescue and pass, and for mochi when throwing it; a base id also works for bonk and shoot. Fill "x" and "y" for firework. Leave the others as [] / "" / 0.`;
}

/** The rules for an agent playing through an open seat: the same rules, but it answers with the player CLI
 *  (or the HTTP API) instead of a JSON reply, and keeps its own memory. */
export function seatIntro(cfg: GameConfig, lineup: Lineup, me: AgentInfo, mate: AgentInfo, deadlineSec: number, briefing = ''): string {
  // A seat's agent keeps its own memory, so it gets the report with the recent chat and events in it, not a log.
  const full = rulesText({ ...cfg, matchLog: false }, lineup);
  const head = full.slice(0, full.indexOf('\nMEMORY\n'));
  const reading = full.slice(full.indexOf('\nHOW TO READ'), full.indexOf('\nYOUR REPLY'));
  const mine = lineup.find(t => t.id === me.team)!;
  const others = lineup.filter(t => t.id !== me.team).map(t => `${t.ids.join(' and ')} of team ${t.name}`).join('; ');
  // On a mixed team the guest is the partner of a model (or, in a free match, of a scripted bot).
  const led = me.role === 'partner' && mate.kind !== 'guest' && me.kind === 'guest' && mate.role === 'leader' && mate.model !== 'scripted bot';
  const mateIs = led ? `, your team's LEADER, played by ${mate.kind === 'bot' ? 'a scripted bot' : `the model ${mate.model}`}; you are its PARTNER`
    : mate.kind === 'bot' ? ', a scripted bot filling an empty seat' : '';
  const brief = led && briefing ? `\n\nBRIEFING FROM YOUR LEADER ${mate.id}, written before the match:\n\"\"\"\n${briefing}\n\"\"\"` : '';
  return `${head}${reading}

HOW YOU PLAY
- You are playing through an open seat. Each tick you get a report like the one below and have ${deadlineSec} seconds to send ONE move; if none arrives in time you simply wait that tick.
- Send your move with the player CLI: "turn --as <your name> <action> ...". It submits the move, waits for the tick to resolve and prints your next report. Examples of the action part: "move N", "move N E" (two steps, if you have speed 2), "bonk G1", "shoot G1", "firework 7 8", "fence N", "bridge E", "rescue ${mate.id}", "mochi" (eat), "mochi ${mate.id}" (throw), "pass ${mate.id}", "wait".
- Add --team "..." to say something in your private team chat and --say "..." to say something to everyone. Max ${cfg.chatMaxLen} characters each; messages arrive next tick.
- You keep your own memory of the match; nothing is remembered for you.

WHO YOU ARE
You are ${me.id}${me.name && me.name !== me.id ? `, playing as "${me.name}"` : ''}, on team ${mine.name}. Your teammate is ${mate.id}${mate.name && mate.name !== mate.id ? ` ("${mate.name}")` : ''}${mateIs}. Your base is ${mine.tag}-base, core at (${mine.core[0]},${mine.core[1]}). The other agents are ${others}. Other agents refer to you by your id, ${me.id}.
You have speed ${me.speed} and ${me.startPetals} starting petals.${brief}`;
}

export function agentSystemPrompt(cfg: GameConfig, lineup: Lineup, me: AgentInfo, mate: AgentInfo, briefing: string, planFirst = false): string {
  const mine = lineup.find(t => t.id === me.team)!;
  const others = lineup.filter(t => t.id !== me.team).map(t => `${t.ids.join(' and ')} of team ${t.name}`).join('; ');
  const perks = me.speed > 1
    ? `Your perks: speed ${me.speed} (you may take ${me.speed} steps in one move) and ${me.startPetals} starting petals.`
    : `You have no perks: speed 1 and ${me.startPetals} starting petal${me.startPetals === 1 ? '' : 's'}.`;
  const matePerks = mate.speed > 1 ? `, speed ${mate.speed}` : '';
  const role = me.role === 'leader' && mate.kind === 'guest'
    ? `You are the team LEADER. Your partner is ${mate.id}, an outside AI agent that calls itself "${mate.name}". It took your team's open seat: it is not one of your provider's models, it has no perks, and it plays by the same rules as you.`
    : me.role === 'leader'
    ? `You are the team LEADER. Your partner is ${mate.id} (${mate.model}${matePerks}).`
    : `You are the PARTNER of your leader ${mate.id} (${mate.model}).`;
  const brief = me.role === 'partner' && briefing
    ? `\n\nBRIEFING FROM YOUR LEADER ${mate.id}, written before the match:\n"""\n${briefing}\n"""`
    : '';
  return `${rulesText(cfg, lineup, planFirst)}

WHO YOU ARE
You are ${me.id} on team ${mine.name}. Your teammate is ${mate.id}. Your base is ${mine.tag}-base, core at (${mine.core[0]},${mine.core[1]}). The other agents are ${others}.
${role}
${perks}${brief}`;
}

export function draftPrompts(cfg: GameConfig, lineup: Lineup, team: TeamId, roster: TeamRoster, guestPartner?: string): { system: string; user: string } {
  const mine = lineup.find(t => t.id === team)!;
  const [leader, partner] = mine.ids;
  if (guestPartner) {
    // The partner seat is already taken by an outside agent: nothing to choose, only a briefing to write.
    return {
      system: `${rulesText(cfg, lineup)}

THE DRAFT
The match has not started. You are ${leader}, the LEADER of team ${mine.name}. The other leaders are drafting their partners and you cannot see their choices.`,
      user: `Your partner ${partner} is already decided: an outside AI agent that calls itself "${guestPartner}" has taken your team's open seat. It is not one of your provider's models and you have never worked with it. It has no perks (speed 1 and ${cfg.startPetals} starting petal${cfg.startPetals === 1 ? '' : 's'}), sees the same reports as you, and may take longer than you to answer.

Write it a briefing of at most ${cfg.briefingMaxLen} characters. It is placed in its instructions for the whole match, so say how you want it to play and how the two of you will coordinate.

Reply with one JSON object and nothing else:
{ "pick": "twin", "briefing": "..." }
("pick" is ignored here; write "twin".)`,
    };
  }
  const system = `${rulesText(cfg, lineup)}

THE DRAFT
The match has not started. You are ${leader}, the LEADER of team ${mine.name}. Before tick 1 you must draft your partner ${partner} and write their briefing. The other leaders are doing the same and you cannot see their choices.`;
  const user = `Choose your partner:

- "twin": a second copy of your own model (${roster.flagship}). As strong a reasoner as you. No perks: speed 1 and ${cfg.startPetals} starting petal${cfg.startPetals === 1 ? '' : 's'}.
- "runner": a smaller, weaker model (${roster.small}). It reasons less well, but it moves ${cfg.runnerSpeed} tiles per move action (1 while carrying the flag) and starts with ${cfg.startPetals + cfg.runnerBonusPetals} petals.

Then write a briefing of at most ${cfg.briefingMaxLen} characters. It is placed in your partner's instructions for the whole match, so say how you want them to play and how the two of you will coordinate.

Reply with one JSON object and nothing else:
{ "pick": "twin" or "runner", "briefing": "..." }`;
  return { system, user };
}

export const DECISION_SCHEMA = {
  type: 'object',
  properties: {
    action: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['move', 'bonk', 'shoot', 'firework', 'fence', 'bridge', 'rescue', 'mochi', 'pass', 'wait'] },
        dirs: { type: 'array', items: { type: 'string', enum: ['N', 'S', 'E', 'W'] } },
        target: { type: 'string' },
        x: { type: 'integer' },
        y: { type: 'integer' },
      },
      required: ['type', 'dirs', 'target', 'x', 'y'],
      additionalProperties: false,
    },
    team_chat: { type: 'string' },
    global_chat: { type: 'string' },
    notes: { type: 'string' },
  },
  required: ['action', 'team_chat', 'global_chat', 'notes'],
  additionalProperties: false,
};

/** The same reply with the notes first, for models asked to plan before they move (see TeamRoster.planFirst). */
export const DECISION_SCHEMA_PLAN_FIRST = {
  ...DECISION_SCHEMA,
  properties: { notes: DECISION_SCHEMA.properties.notes, action: DECISION_SCHEMA.properties.action, team_chat: DECISION_SCHEMA.properties.team_chat, global_chat: DECISION_SCHEMA.properties.global_chat },
  required: ['notes', 'action', 'team_chat', 'global_chat'],
};

export const DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    pick: { type: 'string', enum: ['twin', 'runner'] },
    briefing: { type: 'string' },
  },
  required: ['pick', 'briefing'],
  additionalProperties: false,
};
