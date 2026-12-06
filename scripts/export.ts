// Turns a saved replay into plain files that are easy to read or hand to another agent:
//   node scripts/export.ts <replay id>            (default: the newest real-model replay)
// Writes exports/<id>/ with a tick-by-tick transcript, the chat on its own, and the actions as CSV and JSONL.

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Replay, TeamId } from '../src/types.ts';
import { describeAction } from '../src/observe.ts';
import { makeLineup, rulesText } from '../src/prompts.ts';

const root = resolve(import.meta.dirname, '..');
const replayDir = join(root, 'replays');
const wanted = process.argv[2];
const file = wanted
  ? `${wanted.replace(/\.json$/, '')}.json`
  : readdirSync(replayDir).filter(f => f.endsWith('.json') && !f.includes('mock') && !f.startsWith('showcase')).sort().pop();
if (!file) { console.error('No real-model replay found; give a replay id.'); process.exit(1); }
const r: Replay = JSON.parse(readFileSync(join(replayDir, file), 'utf8'));
if (r.version !== 3) { console.error(`${file} is a version ${r.version} replay; this exporter reads version 3.`); process.exit(1); }

const team = (id: TeamId | null) => r.teams.find(t => t.id === id);
const teamOfAgent = (agentId: string) => team(r.agents.find(a => a.id === agentId)?.team ?? null);
const corner: Record<string, string> = { nw: 'north-west', ne: 'north-east', se: 'south-east', sw: 'south-west' };
const short = (model: string) => model.split('/').pop()!;
const who = (id: TeamId | 'draw') => (id === 'draw' ? 'Draw' : team(id)?.name ?? id);
const out = join(root, 'exports', r.id);
mkdirSync(out, { recursive: true });

// ---------------------------------------------------------------- header shared by the readable files
const head: string[] = [];
head.push(`# Sakura Arena match ${r.id}`, '');
head.push('Capture the flag between teams of two AI agents. Every tick all agents act at once; each also writes to a private team chat and a public chat that every team reads. Chat is unregulated: bluffing and lying are legal moves. Agents were not asked to explain their reasoning, so this log has their actions, their chat and their private notes, but no thoughts.', '');
head.push(`- Played: ${r.startedAt}  |  seed ${r.seed}  |  roster "${r.preset}"`);
if (r.result) {
  head.push(`- Result: **${who(r.result.winner)}${r.result.winner === 'draw' ? '' : ' wins'}** after ${r.result.ticks} ticks — ${r.result.reason}`);
  head.push(`- Captures: ${r.teams.map(t => `${t.name} ${r.result!.scores[t.id]}`).join(', ')}`);
}
head.push(`- Model spend: $${r.usage.costUsd.toFixed(2)} over ${r.usage.calls} calls`, '');
head.push('## Teams', '');
head.push('| Team | Corner | Leader | Partner | Draft |', '| --- | --- | --- | --- | --- |');
for (const t of r.teams) {
  const [leader, partner] = r.agents.filter(a => a.team === t.id);
  head.push(`| ${t.name} (${t.provider}) | ${corner[t.id]} | ${leader.id} = ${short(leader.model)} | ${partner.id} = ${short(partner.model)}${partner.speed > 1 ? ' (runner, 2 steps per move)' : ''} | ${t.draft.pick} |`);
}
head.push('');
for (const t of r.teams) if (t.draft.briefing) head.push(`**${t.name} leader's briefing to its partner:** ${t.draft.briefing}`, '');
head.push('Agent ids are the team letter plus 1 (leader) or 2 (partner). Base ids are the letter plus "-base". Coordinates are (x,y) with x across and y down, starting at 0. "AUDIENCE" is a spectator typing into the match.', '');

// ---------------------------------------------------------------- transcript.md
const T = [...head, '## Tick by tick', ''];
const quiet = new Set(['move', 'petal_spawn', 'mochi_spawn', 'base_heal', 'pickup']);
for (const f of r.frames.slice(1)) {
  const flag = f.flag.carrier ? `carried by ${f.flag.carrier}` : `on the ground at (${f.flag.x},${f.flag.y})`;
  T.push(`### Tick ${f.tick}${f.overtime ? ' (overtime)' : ''}`);
  T.push(`Score: ${r.teams.map(t => `${t.name} ${f.scores[t.id]}`).join(', ')}. Base HP: ${f.bases.map(b => `${team(b.team)?.name} ${b.standing ? b.hp : 'destroyed'}`).join(', ')}. Flag ${flag}.`, '');
  T.push('Actions:');
  for (const d of f.decisions) {
    const a = f.agents.find(x => x.id === d.agentId)!;
    const where = a.alive ? `at (${a.x},${a.y}), ${a.hp} HP, ${a.petals} petals, ${a.mochi} mochi${a.hasFlag ? ', HAS THE FLAG' : ''}${a.stranded ? ', IN THE WATER' : ''}` : a.respawnIn === null ? 'out for good' : `knocked out, back in ${a.respawnIn}`;
    T.push(d.ghost ? `- ${d.agentId}: (knocked out) — now ${where}` : `- ${d.agentId}: ${describeAction(d.action)} → ${d.result} — now ${where}`);
  }
  const teamChat = f.chat.filter(m => m.channel === 'team'), pub = f.chat.filter(m => m.channel === 'global');
  if (teamChat.length) {
    T.push('', 'Team chat (private to each team):');
    for (const m of teamChat) T.push(`- [${team(m.team)?.name ?? '?'}] ${m.from}: ${m.text}`);
  }
  if (pub.length) {
    T.push('', 'Public chat:');
    for (const m of pub) T.push(`- ${m.from}: ${m.text}`);
  }
  const events = f.events.filter(e => !quiet.has(e.type) && !(e.type === 'base_hit' && e.data?.how === 'overtime'));
  if (events.length) {
    T.push('', 'What happened:');
    for (const e of events) T.push(`- ${e.text}`);
  }
  T.push('');
}
writeFileSync(join(out, 'transcript.md'), T.join('\n'));

// ---------------------------------------------------------------- chat.md (chat only, by channel)
const C = [...head];
C.push('## Public chat', '');
for (const f of r.frames) for (const m of f.chat) if (m.channel === 'global') C.push(`- t${m.tick} **${m.from}** (${m.from === 'AUDIENCE' ? 'spectator' : teamOfAgent(m.from)?.name}): ${m.text}`);
for (const t of r.teams) {
  C.push('', `## ${t.name} team chat (private)`, '');
  for (const f of r.frames) for (const m of f.chat) if (m.channel === 'team' && m.team === t.id) C.push(`- t${m.tick} **${m.from}**: ${m.text}`);
}
writeFileSync(join(out, 'chat.md'), C.join('\n') + '\n');

// ---------------------------------------------------------------- notes.md (each agent's private notes over time)
const N = [...head, '## Private notes', '', 'Each agent rewrites a short note to itself every tick; it is the only memory it has besides recent chat. Only ticks where the note changed are listed.', ''];
for (const a of r.agents) {
  N.push(`### ${a.id} (${teamOfAgent(a.id)?.name}, ${short(a.model)})`, '');
  let last = '';
  for (const f of r.frames) {
    const d = f.decisions.find(x => x.agentId === a.id);
    if (!d || d.ghost || !d.notes || d.notes === last) continue;
    last = d.notes;
    N.push(`- t${f.tick}: ${d.notes.replace(/\s+/g, ' ')}`);
  }
  N.push('');
}
writeFileSync(join(out, 'notes.md'), N.join('\n'));

// ---------------------------------------------------------------- actions.csv / actions.jsonl / chat.jsonl / events.jsonl
const csv = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const rows = [['tick', 'agent', 'team', 'model', 'action', 'dirs', 'target', 'x', 'y', 'result', 'x_after', 'y_after', 'hp_after', 'petals_after', 'mochi_after', 'has_flag', 'in_water', 'alive', 'latency_ms'].join(',')];
const actionLines: string[] = [], chatLines: string[] = [], eventLines: string[] = [];
for (const f of r.frames.slice(1)) {
  for (const d of f.decisions) {
    const a = f.agents.find(x => x.id === d.agentId)!, info = r.agents.find(x => x.id === d.agentId)!;
    const type = d.ghost ? 'knocked_out' : d.action.type;
    rows.push([f.tick, d.agentId, teamOfAgent(d.agentId)?.name, short(info.model), type, d.ghost ? '' : d.action.dirs.join(' '), d.ghost ? '' : d.action.target,
      type === 'firework' ? d.action.x : '', type === 'firework' ? d.action.y : '', d.result, a.x, a.y, a.hp, a.petals, a.mochi, a.hasFlag, a.stranded, a.alive, d.latencyMs].map(csv).join(','));
    actionLines.push(JSON.stringify({
      tick: f.tick, agent: d.agentId, team: teamOfAgent(d.agentId)?.name, model: info.model, action: d.ghost ? null : d.action, result: d.result,
      after: { x: a.x, y: a.y, hp: a.hp, petals: a.petals, mochi: a.mochi, hasFlag: a.hasFlag, inWater: a.stranded, alive: a.alive },
      teamChat: d.teamChat, publicChat: d.globalChat, notes: d.notes,
    }));
  }
  for (const m of f.chat) chatLines.push(JSON.stringify({ tick: m.tick, channel: m.channel === 'global' ? 'public' : 'team', from: m.from, team: team(m.team)?.name ?? null, text: m.text }));
  for (const e of f.events) eventLines.push(JSON.stringify({ tick: f.tick, type: e.type, text: e.text, agents: e.agents, at: e.at, data: e.data ?? null }));
}
writeFileSync(join(out, 'actions.csv'), rows.join('\n') + '\n');
writeFileSync(join(out, 'actions.jsonl'), actionLines.join('\n') + '\n');
writeFileSync(join(out, 'chat.jsonl'), chatLines.join('\n') + '\n');
writeFileSync(join(out, 'events.jsonl'), eventLines.join('\n') + '\n');

// ---------------------------------------------------------------- rules.md (what the agents were told)
const lineup = makeLineup(r.config.size, r.teams.map(t => ({ id: t.id, name: t.name, tag: t.tag })));
writeFileSync(join(out, 'rules.md'), `# The rules as given to every agent\n\nGenerated from this match's settings with the current rules text; wording may differ slightly from what was sent on the day.\n\n\`\`\`text\n${rulesText(r.config, lineup)}\n\`\`\`\n`);

writeFileSync(join(out, 'README.md'), [
  ...head,
  '## Files', '',
  '| File | What it is |', '| --- | --- |',
  '| `transcript.md` | The whole match tick by tick: score, every agent\'s action and result, team chat, public chat, and what happened. Start here. |',
  '| `chat.md` | Only the chat: public chat, then each team\'s private channel. |',
  '| `notes.md` | Each agent\'s private notes to itself, whenever they changed. |',
  '| `rules.md` | The rules text the agents play by. |',
  '| `actions.csv` | One row per agent per tick: action, result and the agent\'s state afterwards. |',
  '| `actions.jsonl` | The same as JSON lines, with each agent\'s chat and notes for that tick. |',
  '| `chat.jsonl` | Every chat message as JSON lines. |',
  '| `events.jsonl` | Every game event as JSON lines (hits, captures, knockouts, ...). |',
  '',
].join('\n'));

console.log(`exported ${r.id} → exports/${r.id}/`);
for (const f of readdirSync(out).sort()) console.log(`  ${f.padEnd(16)} ${(readFileSync(join(out, f)).length / 1024).toFixed(0)} KB`);
