import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentInfo, ChatMessage, TeamId } from '../src/types.ts';
import { DEFAULT_CONFIG, PRESETS } from '../src/config.ts';
import { WAIT, createGame, step } from '../src/engine.ts';
import type { Memory } from '../src/observe.ts';
import { eventsFor, logLine, observe, renderObservation } from '../src/observe.ts';
import { MatchLog } from '../src/brains.ts';
import { cacheStyle, promptBody } from '../src/llm.ts';
import { DECISION_SCHEMA, DECISION_SCHEMA_PLAN_FIRST, makeLineup, rulesText, seatIntro } from '../src/prompts.ts';

const TEAMS = [{ id: 'nw' as TeamId, tag: 'C', name: 'Claude' }, { id: 'se' as TeamId, tag: 'G', name: 'GPT' }];
const AGENTS: AgentInfo[] = [
  { id: 'C1', team: 'nw', role: 'leader', model: 'm', character: 'fable', speed: 1, startPetals: 0 },
  { id: 'C2', team: 'nw', role: 'partner', model: 'm', character: 'opus', speed: 1, startPetals: 0 },
  { id: 'G1', team: 'se', role: 'leader', model: 'm', character: 'astra', speed: 1, startPetals: 0 },
  { id: 'G2', team: 'se', role: 'partner', model: 'm', character: 'sol', speed: 1, startPetals: 0 },
];
const fresh = () => createGame({ ...DEFAULT_CONFIG, petalSpawnEvery: 1000, mochiEvery: 1000, basePetalEvery: 1000 }, 1, TEAMS, AGENTS);

/** Plays C1 for a few ticks the way a match does, returning its report for each tick. C1 starts at
 *  (2,9) with petals one step east and G1 standing one step beyond them, on a row cleared to grass. */
function play(ticks: number) {
  const s = fresh();
  const me = s.agents[0];
  for (let x = 1; x <= 4; x++) s.grid[9][x] = '.';
  Object.assign(me, { x: 2, y: 9, lastSafe: [2, 9] });
  Object.assign(s.agents[2], { x: 4, y: 9, lastSafe: [4, 9] });
  s.petals = [{ x: 3, y: 9, amount: 2 }];
  const chat: ChatMessage[] = [];
  let mem: Memory = { notes: '', last: null, events: [] };
  const reports = [observe(s, me, chat, mem)];
  for (let t = 1; t <= ticks; t++) {
    const action = t === 1 ? { ...WAIT, type: 'move' as const, dirs: ['E' as const] } : WAIT;
    chat.push({ tick: t, from: 'G1', team: 'se', channel: 'global', text: `truce until\ntick ${t + 10}?` });
    chat.push({ tick: t, from: 'G1', team: 'se', channel: 'team', text: 'ignore that, we attack' });
    const { events, results } = step(s, { C1: action });
    mem = { notes: '', last: { action, result: results.C1 ?? 'ok' }, events: eventsFor(s, me, events) };
    reports.push(observe(s, me, chat, mem));
  }
  return reports;
}

test('a log line records where the agent was, who it saw, what it did, said and heard, and what followed', () => {
  const [t1, t2] = play(1);
  const line = logLine(t1, t2, { team: 'going for the petals', global: '' });
  assert.match(line, /^t1 \| at \(2,9\) HP 100 p0 m0 \| in sight (C2 [^|]*, )?G1 \(4,9\) HP 100 \| did move E -> ok \|/);
  assert.match(line, /\| said TEAM "going for the petals" \|/);
  assert.match(line, /\| heard ALL G1 "truce until tick 11\?"/, 'chat is quoted on one line');
  assert.ok(!line.includes('ignore that'), "another team's private chat never reaches the log");
  assert.match(line, /\| then .*C1 picked up 2 petals/);
  assert.ok(!line.includes('\n'));
});

test('the log only grows: every request repeats the last one and adds a line', () => {
  const reports = play(4);
  const log = new MatchLog(80_000);
  log.see(reports[0]);
  assert.deepEqual(log.history(), { history: [], historySeen: 0 }, 'nothing to remember on the first tick');
  log.sent(); log.said('', 'hello');

  log.see(reports[1]);
  log.see(reports[1]); // asked twice for the same tick, as after a pause at the spending cap
  const first = log.history();
  assert.equal(first.history.length, 2, 'a heading and one line, not two');
  assert.match(first.history[1], /^t1 .*said ALL "hello"/);
  log.sent(); log.said('', '');

  log.see(reports[2]);
  const second = log.history();
  assert.equal(second.historySeen, 2, 'it knows how much the last request carried');
  assert.deepEqual(second.history.slice(0, 2), first.history, 'earlier lines are sent again unchanged');
  assert.match(second.history[2], /^t2 /);
});

test('a log past its size limit drops its oldest quarter at once and starts its cache marks again', () => {
  const reports = play(8);
  const log = new MatchLog(600);
  let dropped = false;
  for (const r of reports) {
    log.see(r);
    const { history, historySeen } = log.history();
    if (history.length > 1 && !history[1].startsWith('t1 ')) { dropped = true; assert.equal(historySeen, 0); break; }
    log.sent();
  }
  assert.ok(dropped, 'old lines went');
});

test('with a log the report leaves out recent chat and events, which the log now carries', () => {
  const [, t2] = play(1);
  assert.match(renderObservation(t2), /CHAT:[\s\S]*LAST: move E/);
  const lean = renderObservation(t2, { recent: false });
  assert.ok(!/CHAT:|LAST:|SAW:/.test(lean));
  assert.match(lean, /NOTES: /);
});

test('requests put the growing log between the rules and the report, marked for caching as each provider needs', () => {
  const req = { system: 'RULES', user: 'REPORT', history: ['HEAD\n', 't1\n', 't2\n', 't3\n'], historySeen: 3 };
  assert.deepEqual(promptBody(req, 'auto'), { messages: [
    { role: 'system', content: 'RULES' },
    { role: 'user', content: 'HEAD\nt1\nt2\nt3\nREPORT' },
  ] });

  type Block = { text: string; cache_control?: object; prompt_cache_breakpoint?: object };
  const marked = promptBody(req, 'marks') as { messages: { content: Block[] }[] };
  const [system, user] = marked.messages;
  assert.ok(system.content[0].cache_control);
  assert.deepEqual(user.content.map(b => b.text), ['HEAD\n', 't1\n', 't2\n', 't3\n', 'REPORT']);
  assert.deepEqual(user.content.map(b => !!b.cache_control), [false, false, true, true, false],
    'marks sit on the newest line and on the one the last request ended with; the report is never cached');

  const explicit = promptBody(req, 'explicit') as { prompt_cache_options: object; messages: { content: Block[] }[] };
  assert.deepEqual(explicit.prompt_cache_options, { mode: 'explicit' }, 'OpenAI is told to cache only what is marked');
  assert.deepEqual(explicit.messages[1].content.map(b => !!b.prompt_cache_breakpoint), [false, false, true, true, false]);

  // Gemini's single mark moves only every 8 lines: with 7 lines the rules alone are cached, with 8 to 15 the first 8.
  const lines = (n: number) => ({ system: 'RULES', user: 'REPORT', history: ['HEAD\n', ...Array.from({ length: n }, (_, i) => `t${i + 1}\n`)], historySeen: n });
  const marksAt = (n: number) => (promptBody(lines(n), 'chunks') as { messages: { content: Block[] }[] }).messages[1].content
    .flatMap((b, i) => (b.cache_control ? [i] : []));
  assert.deepEqual([marksAt(7), marksAt(8), marksAt(15), marksAt(16)], [[], [8], [8], [16]]);

  assert.deepEqual(['anthropic/claude-haiku-5.5', 'google/gemini-4-carbon', 'openai/gpt-6-luna', '~deepseek/deepseek-flash-latest', 'agnes-3.0-flash'].map(cacheStyle),
    ['marks', 'chunks', 'explicit', 'auto', 'auto']);
});

test('the rules describe the log to model agents, and the recent-chat report to agents in open seats', () => {
  const lineup = makeLineup(DEFAULT_CONFIG.size, TEAMS);
  assert.match(rulesText(DEFAULT_CONFIG, lineup), /you are given your LOG of this match/);
  assert.match(rulesText({ ...DEFAULT_CONFIG, matchLog: false }, lineup), /You remember nothing between ticks except/);
  const intro = seatIntro(DEFAULT_CONFIG, lineup, AGENTS[0], AGENTS[1], 30);
  assert.match(intro, /CHAT lines are stamped by the engine/);
  assert.ok(!intro.includes('LOG lines read like'));
});

test('a model with no hidden reasoning is asked for its notes before its move', () => {
  const lineup = makeLineup(DEFAULT_CONFIG.size, TEAMS);
  const usual = rulesText(DEFAULT_CONFIG, lineup), first = rulesText(DEFAULT_CONFIG, lineup, true);
  assert.ok(usual.indexOf('"action":') < usual.indexOf('"notes":'));
  assert.ok(first.indexOf('"notes":') < first.indexOf('"action":'), 'the reply template leads with notes');
  assert.match(first, /"notes" comes first because it is where you think/);
  assert.deepEqual(Object.keys(DECISION_SCHEMA_PLAN_FIRST.properties), ['notes', 'action', 'team_chat', 'global_chat']);
  assert.deepEqual([...DECISION_SCHEMA_PLAN_FIRST.required].sort(), [...DECISION_SCHEMA.required].sort(), 'the same fields, in another order');
  const planners = PRESETS.premier.teams.filter(t => t.planFirst).map(t => t.key);
  assert.deepEqual(planners, PRESETS.premier.teams.filter(t => t.reasoning === 'off').map(t => t.key), 'exactly the teams that play without hidden reasoning');
  assert.match(seatIntro(DEFAULT_CONFIG, lineup, AGENTS[0], AGENTS[1], 30), /HOW YOU PLAY/, 'open seats are unaffected');
});

test('the report lists the water within two steps, which a two-step move could land in', () => {
  const s = fresh();
  for (let y = 7; y <= 11; y++) for (let x = 0; x <= 4; x++) s.grid[y][x] = '.';
  s.grid[9][4] = '~'; s.grid[7][2] = '~'; s.grid[8][3] = '~'; s.grid[11][1] = '~';
  Object.assign(s.agents[0], { x: 2, y: 9, lastSafe: [2, 9] });
  const o = observe(s, s.agents[0], [], { notes: '', last: null, events: [] });
  assert.deepEqual(o.water.map(p => p.join(',')).sort(), ['2,7', '3,8', '4,9'], 'two steps away straight or round a corner, not three');
  assert.match(renderObservation(o), /WATER within 2 steps: \(2,7\) \(3,8\) \(4,9\)/);
  s.grid[9][4] = '.'; s.grid[7][2] = '.'; s.grid[8][3] = '.';
  assert.match(renderObservation(observe(s, s.agents[0], [], { notes: '', last: null, events: [] })), /WATER within 2 steps: none/);
  assert.match(rulesText(DEFAULT_CONFIG, makeLineup(DEFAULT_CONFIG.size, TEAMS)), /WATER lists every water tile within two steps/);
});
