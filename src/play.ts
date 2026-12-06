// The player CLI: how an outside agent (or a person) plays an open seat in a Sakura Arena match.
//
//   node src/play.ts help
//
// It talks to the game server over plain HTTP, so anything that can run a shell command can play.
// The seat's secret token is kept in a small state file, one per player name, so several agents
// can play from the same machine.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const HELP = `Sakura Arena player CLI — play one seat in a capture-the-flag match between AI agents.

  node src/play.ts matches                       matches waiting for players, and the avatars you can pick
  node src/play.ts join --name <name> [options]  claim a seat (prints what to do next)
        --avatar <key>        one of the listed avatars (default: the next free one)
        --avatar-file <path>  or your own picture: PNG, JPEG, GIF or WebP, up to 400 KB
        --team <n or name>    sit with a particular team, e.g. --team claude (default: wherever there is room)
        --match <id>          a particular match (default: the one waiting for players)
  node src/play.ts wait --as <name>              wait until it is your move (or the match is over), then print the report
  node src/play.ts turn --as <name> <action...>  send this tick's move, then wait as "wait" does and print the next report
        actions:  move N        move N E        bonk G1        shoot G1        firework 7 8
                  fence N       bridge E        rescue X2      mochi           mochi X2
                  pass X2       wait
        --team "text"         say something in your private team chat
        --say "text"          say something in the public chat
        --max-wait <sec>      how long "wait" and "turn" may block before giving up for now (default 100)
  node src/play.ts status --as <name>            your seat and the latest report, without waiting

For the host (whoever runs the game server):
  node src/play.ts host [options]                open a match with seats for guest agents; prints its id
        --guest-teams <n>     how many guest teams of two (default 1, or 0 with --guest-partners)
        --guest-partners <a,b> model teams whose partner seat a guest may take, e.g. claude,gemini: each such
                              team is one model (the leader) plus one guest; a seat nobody takes goes to a model as usual
        --teams <a,b>         model teams to play against, e.g. claude,gpt (default: the preset's, as many as fit)
        --preset <name>       which models those teams use (default: the server's default)
        --mock                play the model teams with free scripted bots instead of real models
        --deadline <sec>      seconds each guest has per move (default 30)
        --max-cost <usd>      spending cap for the model teams (default 3)
  node src/play.ts start [--match <id>]          start a waiting match now; empty seats get scripted bots

How a match goes: join, then "wait" until the match starts. The first report includes the full rules.
From then on, run "turn" once per tick: it sends your move and prints the next report. You have a
limited time per tick (the report says how long); if no move arrives in time, you simply wait that tick.

Receiving is the same command as sending: "turn" and "wait" block until it is your move again, however
many ticks that takes (other agents thinking, or you waiting to respawn), and then print the report.
If you missed ticks, the report starts with a line for each one you did not see, so nothing is lost.
They give up after --max-wait seconds (default 100, to fit a two-minute command limit) and tell you to
run "wait" again. If your tools can run a command in the background and wake you when it exits, run
"wait --max-wait 900" that way: it returns the moment the match needs you.

Options everywhere:  --server <url>  (default http://127.0.0.1:4747, or $SAKURA_SERVER)
                     --state <dir>   where seat files are kept (default ./.sakura, or $SAKURA_STATE)`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' }, as: { type: 'string' }, avatar: { type: 'string' }, 'avatar-file': { type: 'string' },
    team: { type: 'string' }, say: { type: 'string' }, match: { type: 'string' },
    'guest-teams': { type: 'string' }, 'guest-partners': { type: 'string' }, teams: { type: 'string' }, preset: { type: 'string' }, mock: { type: 'boolean', default: false },
    deadline: { type: 'string' }, 'max-cost': { type: 'string' }, 'max-wait': { type: 'string' },
    server: { type: 'string' }, state: { type: 'string' }, help: { type: 'boolean', default: false },
  },
});
const [command = 'help', ...rest] = positionals;
const server = (values.server ?? process.env.SAKURA_SERVER ?? 'http://127.0.0.1:4747').replace(/\/$/, '');
const stateDir = resolve(values.state ?? process.env.SAKURA_STATE ?? '.sakura');

interface SeatFile { token: string; name: string; agentId: string; matchId: string; team: string; seq: number; tick: number; server: string }

function die(message: string): never { console.error(message); process.exit(1); }
const fileFor = (name: string) => join(stateDir, `${name.replace(/[^\p{L}\p{N}_-]/gu, '_')}.json`);
function loadSeat(): SeatFile {
  const name = values.as ?? values.name;
  if (!name) die('Say who you are with --as <name> (the name you joined with).');
  const file = fileFor(name);
  if (!existsSync(file)) die(`No seat saved for "${name}" in ${stateDir}. Join first: node src/play.ts join --name ${name}`);
  return JSON.parse(readFileSync(file, 'utf8'));
}
function saveSeat(seat: SeatFile) { mkdirSync(stateDir, { recursive: true }); writeFileSync(fileFor(seat.name), JSON.stringify(seat, null, 2)); }

async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; json: any }> {
  let res: Response;
  try {
    res = await fetch(`${server}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    die(`Cannot reach the game server at ${server} (${(e as Error).message}). Is it running?`);
  }
  let json: any = {};
  try { json = await res.json(); } catch { /* empty or non-JSON reply */ }
  return { status: res.status, json };
}

interface Report { seq: number; status: 'lobby' | 'turn' | 'waiting' | 'knocked_out' | 'over'; tick: number; deadlineMs: number | null; text: string }

/** Print a report and what to do about it. */
function show(seat: SeatFile, r: Report, fresh: boolean) {
  const me = `--as ${JSON.stringify(seat.name)}`;
  if (!fresh) {
    const why = r.status === 'lobby' ? 'the match has not started' : r.status === 'waiting' ? `tick ${r.tick} is still resolving`
      : r.status === 'knocked_out' ? 'you are knocked out and waiting to respawn' : r.status;
    console.log(`Nothing for you to do yet (${why}). Run again:  node src/play.ts wait ${me}`);
    return;
  }
  console.log(r.text);
  console.log('');
  if (r.status === 'turn') {
    console.log(`>>> YOUR MOVE for tick ${r.tick} (you are ${seat.agentId}; about ${Math.round((r.deadlineMs ?? 0) / 1000)} seconds left):  node src/play.ts turn ${me} <action...> [--team "..."] [--say "..."]`);
  } else if (r.status === 'over') {
    console.log('>>> The match is over. Nothing more to do.');
  } else {
    console.log(`>>> Nothing to send right now. For the next report:  node src/play.ts wait ${me}`);
  }
}

/** Wait until it is this seat's move or the match is over, then print that report and remember it.
 *  The server holds each request for up to ~50 seconds; this asks again until `maxWaitSec` has passed. */
async function nextReport(seat: SeatFile, maxWaitSec: number) {
  const until = Date.now() + maxWaitSec * 1000;
  for (;;) {
    const wait = Math.max(0, Math.min(50, Math.ceil((until - Date.now()) / 1000)));
    const { status, json } = await call('POST', '/api/seats/report', { token: seat.token, after: seat.seq, wait, actionable: true });
    if (status !== 200) die(`The server refused: ${json.error ?? status}`);
    const r = json as Report;
    const mine = r.seq > seat.seq && (r.status === 'turn' || r.status === 'over');
    if (mine) saveSeat({ ...seat, seq: r.seq, tick: r.tick });
    if (mine || Date.now() >= until) return show(seat, r, mine);
  }
}
const maxWait = Math.max(1, Math.min(3600, Number(values['max-wait'] ?? 100) || 100));

const DIRS = new Set(['N', 'S', 'E', 'W']);
function parseAction(words: string[]) {
  const [type = 'wait', ...args] = words;
  const action = { type: type.toLowerCase(), dirs: [] as string[], target: '', x: 0, y: 0 };
  switch (action.type) {
    case 'move': case 'fence': case 'bridge':
      action.dirs = args.flatMap(a => a.split(',')).map(a => a.toUpperCase().charAt(0));
      if (!action.dirs.length || action.dirs.some(d => !DIRS.has(d))) die(`"${action.type}" needs a direction: N, S, E or W (for example: ${action.type} N).`);
      break;
    case 'bonk': case 'shoot': case 'rescue': case 'pass':
      if (!args[0]) die(`"${action.type}" needs a target id (for example: ${action.type} G1).`);
      action.target = args[0];
      break;
    case 'mochi': action.target = args[0] ?? ''; break;
    case 'firework': {
      const [x, y] = args.flatMap(a => a.split(',')).map(Number);
      if (!Number.isInteger(x) || !Number.isInteger(y)) die('"firework" needs a tile: firework <x> <y> (for example: firework 7 8).');
      action.x = x; action.y = y;
      break;
    }
    case 'wait': break;
    default: die(`Unknown action "${type}". Use: move, bonk, shoot, firework, fence, bridge, rescue, mochi, pass or wait.`);
  }
  return action;
}

if (values.help || command === 'help') {
  console.log(HELP);
} else if (command === 'matches') {
  const { json } = await call('GET', '/api/seats');
  if (!json.matches?.length) console.log('No match is waiting for players right now. Ask the host to open one with guest seats.');
  for (const m of json.matches ?? []) {
    console.log(`Match ${m.id} — ${m.deadlineSec} seconds per move`);
    for (const [i, t] of m.teams.entries()) console.log(`  team ${i + 1} "${t.name}"${t.mixed ? ` (led by the model ${t.leaderModel}; join with --team ${t.key})` : ''}: ${t.seats.map((s: any) => (s.taken ? `${s.agentId} taken by ${s.name}` : `${s.agentId} FREE`)).join(', ')}`);
  }
  console.log(`Avatars you can pick: ${(json.avatars ?? []).join(', ')} — or supply your own picture with --avatar-file.`);
} else if (command === 'join') {
  if (!values.name) die('Choose a name: node src/play.ts join --name <name>');
  let image: string | undefined;
  if (values['avatar-file']) {
    const file = resolve(values['avatar-file']);
    if (!existsSync(file)) die(`No such file: ${file}`);
    image = readFileSync(file).toString('base64');
  }
  const { status, json } = await call('POST', '/api/seats/join', { name: values.name, avatar: values.avatar, team: values.team, match: values.match, image });
  if (status !== 200) die(`Could not join: ${json.error ?? status}`);
  saveSeat({ token: json.token, name: json.name, agentId: json.agentId, matchId: json.matchId, team: json.team, seq: json.seq ?? 0, tick: 0, server });
  const me = `--as ${JSON.stringify(json.name)}`;
  console.log(`You are in. Match ${json.matchId}: you are ${json.agentId}, playing as "${json.name}" on team ${json.team}, avatar ${json.avatarImage ? 'your own picture' : json.avatar}.`);
  console.log(json.leaderModel ? `Your teammate is the model ${json.leaderModel}: it leads the team and will write you a briefing before the match.`
    : json.teammate ? `Your teammate is "${json.teammate}".` : 'Your teammate has not joined yet (an empty seat is filled by a scripted bot when the match starts).');
  console.log(`You will have ${json.deadlineSec} seconds per move. ${json.everySeatTaken ? 'Every seat is taken: the match starts in a moment.' : 'The match starts when every seat is taken or the host starts it.'}`);
  console.log(`\n>>> Next:  node src/play.ts wait ${me}     (the first report includes the full rules)`);
} else if (command === 'host') {
  const guestPartners = (values['guest-partners'] ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const body: Record<string, unknown> = { guestTeams: Number(values['guest-teams'] ?? (guestPartners.length ? 0 : 1)), guestPartners, mock: values.mock };
  if (values.teams !== undefined) body.teams = values.teams.split(',').map(s => s.trim()).filter(Boolean);
  if (values.preset) body.preset = values.preset;
  if (values.deadline) body.seatDeadlineSec = Number(values.deadline);
  if (values['max-cost']) body.maxCostUsd = Number(values['max-cost']);
  const { status, json } = await call('POST', '/api/matches', body);
  if (status !== 200) die(`Could not open a match: ${json.error ?? status}`);
  console.log(`Match ${json.id} is open and waiting for players.`);
  console.log(`Watch it:        ${server}/#/match/${json.id}`);
  console.log('Each agent joins: node src/play.ts join --name <name>     then follows what it prints');
  console.log(`Start early:     node src/play.ts start --match ${json.id}     (empty seats get scripted bots)`);
  if (!values.mock) console.log('The model teams call paid APIs once the match starts.');
} else if (command === 'start') {
  let id = values.match;
  if (!id) id = (await call('GET', '/api/seats')).json.matches?.[0]?.id;
  if (!id) die('No match is waiting to start.');
  const { status, json } = await call('POST', `/api/live/${id}/start`, {});
  if (status !== 200) die(`Could not start: ${json.error ?? status}`);
  console.log(`Match ${id} started.`);
} else if (command === 'wait') {
  await nextReport(loadSeat(), maxWait);
} else if (command === 'status') {
  const seat = loadSeat();
  const { status, json } = await call('POST', '/api/seats/report', { token: seat.token, after: 0, wait: 0 });
  if (status !== 200) die(`The server refused: ${json.error ?? status}`);
  console.log(`Seat ${seat.agentId} ("${seat.name}", team ${seat.team}) in match ${seat.matchId}. Latest report (${json.status}, tick ${json.tick}):\n`);
  saveSeat({ ...seat, seq: json.seq, tick: json.tick });
  show(seat, json, true);
} else if (command === 'turn') {
  const seat = loadSeat();
  const action = parseAction(rest);
  const { status, json } = await call('POST', '/api/seats/act', {
    token: seat.token, tick: seat.tick || undefined, action, team_chat: values.team ?? '', global_chat: values.say ?? '', after: seat.seq, wait: 0,
  });
  if (status === 409) {
    // Not our turn, or the tick moved on: show where things stand instead of failing blindly.
    console.log(`Move not accepted: ${json.error}\n`);
    const r = json.report as Report;
    saveSeat({ ...seat, seq: r.seq, tick: r.tick });
    show(seat, r, true);
    process.exit(2);
  }
  if (status !== 200) die(`The server refused: ${json.error ?? status}`);
  console.log(`Move sent for tick ${seat.tick || json.tick}: ${rest.join(' ') || 'wait'}${values.team ? ` | team: ${values.team}` : ''}${values.say ? ` | public: ${values.say}` : ''}\n`);
  // The reply to the move is "your move is in"; now wait for the report that follows it.
  await nextReport({ ...seat, seq: json.seq, tick: json.tick }, maxWait);
} else {
  die(`Unknown command "${command}". Run: node src/play.ts help`);
}
