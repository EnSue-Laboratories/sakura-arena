// Run one match from the terminal:
//   node src/cli.ts --mock                                    free scripted-bot match
//   node src/cli.ts --preset budget --teams claude,gpt,gemini  real LLM match
// The replay lands in replays/ and can be watched with `npm start`.

import { parseArgs } from 'node:util';
import { DEFAULT_PRESET, PRESETS } from './config.ts';
import { describeAction } from './observe.ts';
import { runMatch } from './match.ts';

const { values } = parseArgs({
  options: {
    preset: { type: 'string', default: DEFAULT_PRESET },
    teams: { type: 'string' },
    seed: { type: 'string', default: String(Math.floor(Math.random() * 1e6)) },
    mock: { type: 'boolean', default: false },
    'max-cost': { type: 'string', default: '3' },
    'max-ticks': { type: 'string' },
    pick: { type: 'string', multiple: true },
    'no-log': { type: 'boolean', default: false },
    quiet: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  const p = PRESETS[DEFAULT_PRESET];
  console.log(`Usage: node src/cli.ts [options]
  --preset <name>    ${Object.keys(PRESETS).join(' | ')} (default ${DEFAULT_PRESET})
  --teams <a,b,..>   2 or more of: ${p.teams.map(t => t.key).join(', ')} (default ${p.defaultTeams.join(',')})
  --seed <n>         map, seating and dice seed (default random)
  --mock             scripted bots, no API calls
  --max-cost <usd>   stop the match when model spend reaches this (default 3)
  --max-ticks <n>    stop after n ticks and decide the match as it stands
  --pick <team=p>    fix a team's partner (twin or runner); its leader still writes the briefing, e.g. --pick agnes=runner (repeatable)
  --no-log           do not give model agents a log of the match so far (the older, forgetful mode)
  --quiet            only print the result`);
  process.exit(0);
}

const log = (...a: unknown[]) => { if (!values.quiet) console.log(...a); };
const picks: Record<string, 'twin' | 'runner'> = {};
for (const entry of values.pick ?? []) {
  const [team, pick] = entry.split('=');
  if (pick !== 'twin' && pick !== 'runner') { console.error(`--pick wants team=twin or team=runner, got "${entry}"`); process.exit(1); }
  picks[team] = pick;
}

const names: Record<string, string> = {};
const replay = await runMatch({
  preset: values.preset!,
  teams: values.teams?.split(',').map(s => s.trim()).filter(Boolean),
  seed: Number(values.seed),
  mock: values.mock,
  maxCostUsd: Number(values['max-cost']),
  maxTicks: values['max-ticks'] ? Number(values['max-ticks']) : undefined,
  picks,
  config: values['no-log'] ? { matchLog: false } : undefined,
  onHeader: h => {
    log(`Match ${h.id}  seed ${h.seed}`);
    for (const t of h.teams) {
      names[t.id] = t.name;
      log(`  ${t.id.toUpperCase()} ${t.name} (${t.provider}): leader ${t.leaderModel} drafted "${t.draft.pick}" → ${t.partnerModel}${t.draft.error ? `  [${t.draft.error}]` : ''}`);
      if (t.draft.thought) log(`    note: ${t.draft.thought}`);
      if (t.draft.briefing) log(`    briefing: ${t.draft.briefing}`);
    }
  },
  onFrame: f => {
    if (f.tick === 0) return;
    const who = f.agents.map(a => `${a.id}${a.alive ? `(${a.x},${a.y}) ${a.hp}hp ${a.petals}p ${a.mochi}m${a.hasFlag ? ' FLAG' : ''}${a.stranded ? ' STRANDED' : ''}${a.hidden ? ' hidden' : ''}` : a.respawnIn === null ? ' gone' : ` out(${a.respawnIn})`}`).join(' | ');
    const score = f.bases.map(b => `${names[b.team]} ${f.scores[b.team]}★ base ${b.hp}`).join(', ');
    log(`\n— tick ${f.tick} — ${score}${f.overtime ? ' — OVERTIME' : ''}\n  ${who}`);
    for (const d of f.decisions) {
      if (d.ghost) continue;
      log(`  ${d.agentId}: ${describeAction(d.action)} → ${d.result}  (${d.latencyMs} ms)`);
      if (d.thought) log(`      thinks: ${d.thought}`);
    }
    for (const m of f.chat) log(`  [${m.channel}] ${m.from}: ${m.text}`);
    for (const e of f.events) if (!['move', 'petal_spawn', 'mochi_spawn', 'base_heal'].includes(e.type) && !(e.type === 'base_hit' && e.data?.how === 'overtime')) log(`  * ${e.text}`);
  },
}).catch((e: Error) => { console.error(`Could not run the match: ${e.message}`); process.exit(1); });

const r = replay.result;
console.log(`\nResult: ${r ? `${r.winner === 'draw' ? 'draw' : `${names[r.winner] ?? r.winner} wins`} after ${r.ticks} ticks — ${r.reason}` : 'no result'}`);
if (r) console.log(`Captures: ${replay.teams.map(t => `${t.name} ${r.scores[t.id]}`).join(', ')}`);
console.log(`Replay: replays/${replay.id}.json`);
if (!replay.mock) {
  console.log(`Cost: $${replay.usage.costUsd.toFixed(4)} over ${replay.usage.calls} calls`);
  for (const [model, u] of Object.entries(replay.usage.byModel)) {
    const cached = u.promptTokens ? ` (${Math.round(((u.cachedTokens ?? 0) / u.promptTokens) * 100)}% read from cache)` : '';
    console.log(`  ${model}: ${u.calls} calls, ${u.promptTokens} in${cached} / ${u.completionTokens} out, $${u.costUsd.toFixed(4)}`);
  }
}
