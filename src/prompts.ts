// Everything the models are told. Models are asked only for their move, their
// chat and their notes — never to write out their reasoning.
//
// The rules text is generated from the config
// so the prompt can never drift from what the engine enforces.

import type { AgentInfo, GameConfig, TeamId, XY } from './types.ts';
import type { TeamRoster } from './config.ts';
import { coreTile } from './engine.ts';

export interface LineupTeam { id: TeamId; name: string; tag: string; ids: [string, string]; core: XY }
export type Lineup = LineupTeam[];

const CORNER: Record<TeamId, string> = { nw: 'north-west', ne: 'north-east', se: 'south-east', sw: 'south-west' };

/** Agent ids are the team's tag plus 1 (leader) or 2 (partner). */
export function makeLineup(size: number, teams: { id: TeamId; name: string; tag: string }[]): Lineup {
  return teams.map(t => ({ ...t, ids: [`${t.tag}1`, `${t.tag}2`], core: coreTile(size, t.id) }));
}

export function rulesText(cfg: GameConfig, lineup: Lineup): string {
  const n = cfg.size, last = n - 1, c = (n - 1) / 2;
  const chance = (steps: number) => Math.max(5, cfg.shootBaseChance - cfg.shootFalloff * steps);
  const teams = lineup.map(t => `- Team ${t.name}: agents ${t.ids.join(', ')}; base ${t.tag}-base in the ${CORNER[t.id]} corner, core at (${t.core[0]},${t.core[1]}).`).join('\n');
  return `SAKURA ARENA — capture the flag between teams of two AI agents, on a garden island.
${teams}

HOW TO WIN
- One flag stands on the pavilion in the centre. Carry it onto any of the 8 tiles around your own base core and your team scores a capture. First team to ${cfg.capturesToWin} captures wins.
- A team whose base is destroyed can no longer respawn or score. A team is out when its base is gone and both its agents are knocked out. If only one team is left, it wins.
- From tick ${cfg.overtimeStart} every base loses ${cfg.overtimeBaseDamage} HP per tick. At tick ${cfg.maxTicks} the match stops and teams are ranked by captures, then by how many of their agents are still standing, then by how many petals the team picked up over the whole match.

THE GARDEN
- A ${n}x${n} grid. x runs 0..${last} left to right, y runs 0..${last} top to bottom. N is y-1, S is y+1, W is x-1, E is x+1. Every corner of the map is laid out the same.
- The pavilion is the raised 5x5 platform in the centre (x and y ${c - 2}..${c + 2}), a second storey standing in a moat. The only dry ways up are the two ladders and any bridge built across the moat. From the pavilion you shoot and see ${cfg.highGroundRange} tile further, and shots from the ground at you are ${cfg.highGroundCover} points less likely to hit. Step, or get shoved or blown, off its edge and you land in the moat.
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
- At 0 HP you are knocked out, drop what you carry, and respawn at your base after ${cfg.respawnBase} ticks, plus ${cfg.respawnStep} more for each time you were knocked out before. You are not consulted while you wait; your notes are kept.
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
- You remember nothing between ticks except what you write in "notes" (max ${cfg.notesMaxLen} characters) and the last ${cfg.chatWindow} ticks of chat. Keep your plan, known enemy positions and promises there, briefly.
- Keep chat short, and leave a channel empty when you have nothing new to say.

HOW TO READ EACH TICK'S REPORT
- YOU / AROUND: your state and the four tiles next to you. MATE: your teammate. FLAG and BASES are always known to everyone.
- IN SIGHT lists the agents you can see: "C2 enemy (9,4) HP 70 p3 m0" means at x 9, y 4 with 70 HP, 3 petals and 0 mochi. "d" is the distance. "bonk yes/no", "shot 64%", "firework yes/no", "mochi 55%", "pass 70%" and "rescue yes/no" say what would reach them from where everyone stands NOW; moves resolve before attacks, so a target that walks away can leave your reach.
- MAP: one row per y, top to bottom, cells separated by spaces, first cell is x 0. Symbols: @ you; C1, G2, ... agents; CB, GB, ... base cores; F the flag on the ground; . grass; + pavilion floor; H ladder; O shrine gate; b bush; t tree; # fence; ~ water; = bridge; x rubble; p petals; h mochi; * a firework about to go off; ? ground you cannot see right now.
- CHAT lines are stamped by the engine: the tick, TEAM (your team only) or ALL (everyone), and the true sender.
- LAST is the result of your previous action; SAW is what you witnessed or what was announced last tick; NOTES is what you wrote for yourself.

YOUR REPLY
Reply with one JSON object and nothing else:
{
  "action": { "type": "move|bonk|shoot|firework|fence|bridge|rescue|mochi|pass|wait", "dirs": ["N"], "target": "", "x": 0, "y": 0 },
  "team_chat": "message to your teammate, or empty string",
  "global_chat": "message to everyone, or empty string",
  "notes": "your memory for next tick"
}
Fill "dirs" for move (one entry per step), fence and bridge (one entry). Fill "target" with an agent id for bonk, shoot, rescue and pass, and for mochi when throwing it; a base id also works for bonk and shoot. Fill "x" and "y" for firework. Leave the others as [] / "" / 0.`;
}

export function agentSystemPrompt(cfg: GameConfig, lineup: Lineup, me: AgentInfo, mate: AgentInfo, briefing: string): string {
  const mine = lineup.find(t => t.id === me.team)!;
  const others = lineup.filter(t => t.id !== me.team).map(t => `${t.ids.join(' and ')} of team ${t.name}`).join('; ');
  const perks = me.speed > 1
    ? `Your perks: speed ${me.speed} (you may take ${me.speed} steps in one move) and ${me.startPetals} starting petals.`
    : `You have no perks: speed 1 and ${me.startPetals} starting petal${me.startPetals === 1 ? '' : 's'}.`;
  const matePerks = mate.speed > 1 ? `, speed ${mate.speed}` : '';
  const role = me.role === 'leader'
    ? `You are the team LEADER. Your partner is ${mate.id} (${mate.model}${matePerks}).`
    : `You are the PARTNER of your leader ${mate.id} (${mate.model}).`;
  const brief = me.role === 'partner' && briefing
    ? `\n\nBRIEFING FROM YOUR LEADER ${mate.id}, written before the match:\n"""\n${briefing}\n"""`
    : '';
  return `${rulesText(cfg, lineup)}

WHO YOU ARE
You are ${me.id} on team ${mine.name}. Your teammate is ${mate.id}. Your base is ${mine.tag}-base, core at (${mine.core[0]},${mine.core[1]}). The other agents are ${others}.
${role}
${perks}${brief}`;
}

export function draftPrompts(cfg: GameConfig, lineup: Lineup, team: TeamId, roster: TeamRoster): { system: string; user: string } {
  const mine = lineup.find(t => t.id === team)!;
  const [leader, partner] = mine.ids;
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

export const DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    pick: { type: 'string', enum: ['twin', 'runner'] },
    briefing: { type: 'string' },
  },
  required: ['pick', 'briefing'],
  additionalProperties: false,
};
