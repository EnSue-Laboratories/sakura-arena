import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG, PRESETS } from '../src/config.ts';
import { agentSystemPrompt, draftPrompts, makeLineup } from '../src/prompts.ts';
import { GUEST_CHARACTERS, Lobby, cleanName, readAvatarImage } from '../src/seats.ts';
import type { Seat } from '../src/seats.ts';
import { runMatch } from '../src/match.ts';

const dir = () => mkdtempSync(join(tmpdir(), 'sakura-seats-'));
const guestsOf = (lobby: Lobby) => lobby.teams.map(t => ({
  roster: t.roster,
  seats: t.seats.map(s => (s.claimed ? { name: s.name, character: s.character, avatarImage: s.avatarImage, brain: s } : null)),
}));

/** Plays a seat the way the CLI does: ask for the next report, and answer every 'turn' with `move`. */
async function play(seat: Seat, move: (text: string, tick: number) => unknown, log: string[] = []) {
  let seq = 0;
  for (;;) {
    const r = await seat.next(seq, 2000);
    if (r.seq === seq) continue;
    seq = r.seq;
    log.push(`${r.status}:${r.tick}`);
    if (r.status === 'over') return r.text;
    if (r.status === 'turn') {
      const answer = move(r.text, r.tick);
      if (answer !== null) assert.deepEqual(seat.submit(r.tick, answer), { ok: true, tick: r.tick });
    }
  }
}

test('joining: names and avatars are checked, seats fill team by team, tokens differ', () => {
  const lobby = new Lobby('m1', ['Locals', ''], new Set(['C', 'G']), DEFAULT_CONFIG, 1000);
  assert.deepEqual(lobby.teams.map(t => [t.roster.name, t.roster.tag]), [['Locals', 'X'], ['Guests 2', 'Y']]);
  assert.match(lobby.join({ name: '' }) as string, /choose a name/);
  assert.match(lobby.join({ name: 'x'.repeat(17) }) as string, /choose a name/);
  assert.match(lobby.join({ name: 'Rex<script>' }) as string, /choose a name/);
  assert.match(lobby.join({ name: 'audience' }) as string, /reserved/);
  assert.match(lobby.join({ name: 'Rex', character: 'dragon' }) as string, /unknown avatar/);
  const rex = lobby.join({ name: 'Rex', character: 'grok' }) as Seat;
  assert.deepEqual([rex.agentId, rex.name, rex.character, rex.claimed], ['X1', 'Rex', 'grok', true]);
  assert.match(lobby.join({ name: 'rex' }) as string, /already taken/);
  const momo = lobby.join({ name: 'Momo' }) as Seat;
  assert.equal(momo.agentId, 'Y1', 'without a preference, the emptiest team is filled first');
  assert.ok(GUEST_CHARACTERS.includes(momo.character) && momo.character !== 'grok', 'an avatar nobody has yet');
  const kiki = lobby.join({ name: 'Kiki', team: 'Locals' }) as Seat;
  assert.equal(kiki.agentId, 'X2');
  assert.match(lobby.join({ name: 'Late', team: '1' }) as string, /no free seat/);
  assert.match(lobby.join({ name: 'Late', team: 'Nope' }) as string, /no guest team/);
  assert.equal(lobby.full, false);
  lobby.join({ name: 'Late' });
  assert.equal(lobby.full, true);
  assert.match(lobby.join({ name: 'Later' }) as string, /every seat/);
  assert.equal(new Set(lobby.seats.map(s => s.token)).size, 4);
  assert.ok(!JSON.stringify(lobby.describe()).includes(rex.token), 'the lobby listing never contains a token');
  assert.equal(cleanName('  Mr   Bonk  '), 'Mr Bonk');
});

test('a supplied avatar must really be a small PNG, JPEG, GIF or WebP', () => {
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(40)]);
  assert.equal((readAvatarImage(png.toString('base64')) as { ext: string }).ext, 'png');
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(20)]);
  assert.equal((readAvatarImage(webp.toString('base64')) as { ext: string }).ext, 'webp');
  assert.match(readAvatarImage(Buffer.from('<svg onload="alert(1)"></svg> padding padding').toString('base64')) as string, /must be a PNG/);
  assert.match(readAvatarImage(Buffer.alloc(500 * 1024, 1).toString('base64')) as string, /larger than/);
});

test('two guests play a whole match against scripted teams through their seats', async () => {
  const lobby = new Lobby('m2', ['Locals'], new Set(['C', 'G']), DEFAULT_CONFIG, 2000);
  const rex = lobby.join({ name: 'Rex', character: 'kimi' }) as Seat, momo = lobby.join({ name: 'Momo' }) as Seat;
  const logs: Record<string, string[]> = { rex: [], momo: [] };
  let firstReport = '';
  const said: string[] = [];
  const players = Promise.all([
    play(rex, (text, tick) => {
      if (tick === 1) firstReport = text;
      return { action: { type: 'move', dirs: [tick % 2 ? 'E' : 'S'] }, team_chat: tick === 2 ? 'Momo, with me' : '', global_chat: tick === 3 ? 'hello from Rex' : '' };
    }, logs.rex),
    play(momo, text => { const m = text.match(/TEAM X1: (.*)/); if (m) said.push(m[1]); return { action: { type: 'wait' } }; }, logs.momo),
  ]);
  const replay = await runMatch({
    preset: 'budget', teams: ['claude', 'gpt'], seed: 4, mock: true, replayDir: dir(), id: 'seats', maxTicks: 12,
    guests: guestsOf(lobby), seatDeadlineMs: 2000,
  });
  const [rexEnd] = await players;

  assert.equal(replay.teams.length, 3);
  const x1 = replay.agents.find(a => a.id === 'X1')!, x2 = replay.agents.find(a => a.id === 'X2')!;
  assert.deepEqual([x1.name, x1.kind, x1.character, x1.model], ['Rex', 'guest', 'kimi', 'guest agent']);
  assert.deepEqual([x2.name, x2.kind], ['Momo', 'guest']);
  assert.equal(replay.agents.find(a => a.id === 'C1')!.kind, 'bot', 'scripted model teams are marked as bots');
  assert.match(firstReport, /THE MATCH HAS STARTED/);
  assert.match(firstReport, /HOW YOU PLAY/);
  assert.match(firstReport, /You are X1, playing as "Rex", on team Locals\. Your teammate is X2 \("Momo"\)/);
  assert.match(firstReport, /agents X1 \(calls itself "Rex"\), X2 \(calls itself "Momo"\)/);
  assert.ok(!firstReport.includes('YOUR REPLY') && !firstReport.includes('"notes"'), 'no JSON-reply instructions for a seat');
  assert.match(firstReport, /TICK 1\//);
  const moves = replay.frames.slice(1).map(f => f.decisions.find(d => d.agentId === 'X1')!);
  assert.ok(moves.every(d => d.ghost || d.action.type === 'move'), "Rex's moves were the ones it sent");
  assert.ok(replay.frames[2].chat.some(m => m.from === 'X1' && m.channel === 'team' && m.text === 'Momo, with me'));
  assert.ok(replay.frames[3].chat.some(m => m.from === 'X1' && m.channel === 'global' && m.text === 'hello from Rex'));
  assert.deepEqual([...new Set(said)], ['Momo, with me'], "Momo read Rex's team message");
  assert.equal(said.length, DEFAULT_CONFIG.chatWindow, 'and it stays in the report for the usual chat window');
  assert.match(rexEnd, /THE MATCH IS OVER\./);
  assert.equal(logs.rex.at(-1), `over:${replay.result!.ticks}`);
  assert.ok(logs.rex.filter(x => x.startsWith('turn:')).length >= 10);
});

test('a guest who misses the deadline waits that tick; an unclaimed seat is played by a bot; stale moves are refused', async () => {
  const lobby = new Lobby('m3', ['Locals'], new Set(['C']), DEFAULT_CONFIG, 120);
  const rex = lobby.join({ name: 'Rex' }) as Seat;
  assert.deepEqual(rex.submit(1, { action: { type: 'wait' } }), { ok: false, error: 'the match has not started yet' });
  let refused: unknown = null, badAction: unknown = null;
  const player = play(rex, (_text, tick) => {
    if (tick === 2) return null; // says nothing: the deadline passes
    if (tick === 3) { refused = rex.submit(2, { action: { type: 'wait' } }); badAction = rex.submit(3, { action: { type: 'fly' } }); }
    return { action: { type: 'wait' } };
  });
  const replay = await runMatch({ preset: 'budget', teams: ['claude'], seed: 6, mock: true, replayDir: dir(), id: 'late', maxTicks: 5, guests: guestsOf(lobby), seatDeadlineMs: 120 });
  await player;
  const t2 = replay.frames[2].decisions.find(d => d.agentId === 'X1')!;
  assert.match(t2.result, /no action: no move within/);
  assert.equal(replay.frames[1].decisions.find(d => d.agentId === 'X1')!.result, 'ok');
  assert.match((refused as { error: string }).error, /that move was for tick 2, but it is now tick 3/);
  assert.match((badAction as { error: string }).error, /unknown action type/);
  const x2 = replay.agents.find(a => a.id === 'X2')!;
  assert.deepEqual([x2.kind, x2.model, x2.name], ['bot', 'scripted bot', 'X2']);
  assert.ok(replay.frames.slice(1).some(f => f.decisions.find(d => d.agentId === 'X2')!.action.type !== 'wait'), 'the bot in the empty seat plays');
});

test('a guest who misses reports is caught up on the ticks it did not see', async () => {
  const lobby = new Lobby('m4', ['Locals'], new Set(['C']), DEFAULT_CONFIG, 150);
  const rex = lobby.join({ name: 'Rex' }) as Seat;
  const reports = new Map<number, string>();
  const player = (async () => {
    let seq = 0;
    for (;;) {
      // Waits only for its own move or the end; reports about ticks resolving are passed over.
      const r = await rex.next(seq, 2000, true);
      if (r.seq === seq) continue;
      seq = r.seq;
      if (r.status === 'over') return r.text;
      assert.equal(r.status, 'turn');
      reports.set(r.tick, r.text);
      if (r.tick === 2) {
        // Looks away for a while: the deadlines for ticks 2, 3 and 4 pass.
        await new Promise(done => setTimeout(done, 520));
        continue;
      }
      assert.deepEqual(rex.submit(r.tick, { action: { type: 'wait' }, global_chat: r.tick === 1 ? 'back soon' : '' }), { ok: true, tick: r.tick });
    }
  })();
  const replay = await runMatch({ preset: 'budget', teams: ['claude'], seed: 6, mock: true, replayDir: dir(), id: 'away', maxTicks: 9, guests: guestsOf(lobby), seatDeadlineMs: 150 });
  await player;

  assert.ok(!reports.get(2)!.includes('WHILE YOU WERE AWAY'), 'nothing to catch up on while it plays every tick');
  const back = [...reports.keys()].find(t => t > 2)!;
  assert.ok(back >= 4, `it came back at tick ${back}`);
  const text = reports.get(back)!;
  assert.match(text, /^WHILE YOU WERE AWAY, ticks? 2/);
  for (let t = 2; t <= back - 2; t++) assert.match(text, new RegExp(`\\nt${t} \\| at `), `a line for tick ${t}`);
  assert.ok(!new RegExp(`\\nt${back - 1} \\| `).test(text), 'the tick just ended is in the report itself, not repeated');
  assert.match(text, /TICK \d+\/\d+ \| SCORE/, 'followed by the usual report');
  assert.ok(!reports.get(back + 1)?.includes('WHILE YOU WERE AWAY'), 'and only once');
  const x1 = (tick: number) => replay.frames[tick].decisions.find(d => d.agentId === 'X1')!;
  assert.match(x1(2).error, /no move within/);
  assert.equal(x1(back).error, '', 'its moves count again once it is back');
});

test('a guest that goes silent is marked away and stops holding ticks open; any request brings it back', async () => {
  const lobby = new Lobby('m5', ['Locals'], new Set(['C']), DEFAULT_CONFIG, 400);
  const rex = lobby.join({ name: 'Rex' }) as Seat;
  let wasAway = false, backAt = 0;
  const player = (async () => {
    // Makes no request at all while the deadlines for ticks 1, 2 and 3 pass.
    await new Promise(done => setTimeout(done, 1350));
    wasAway = rex.away;
    let seq = 0;
    for (;;) {
      const r = await rex.next(seq, 3000, true);
      if (r.seq === seq) continue;
      seq = r.seq;
      if (r.status === 'over') return;
      if (rex.submit(r.tick, { action: { type: 'wait' } }).ok && !backAt) backAt = r.tick;
    }
  })();
  const replay = await runMatch({ preset: 'budget', teams: ['claude'], seed: 6, mock: true, replayDir: dir(), id: 'gone', maxTicks: 7, guests: guestsOf(lobby), seatDeadlineMs: 400 });
  await player;
  const x1 = (tick: number) => replay.frames[tick].decisions.find(d => d.agentId === 'X1')!;
  assert.match(x1(1).error, /no move within/);
  assert.match(x1(3).error, /the agent is away/);
  assert.ok(wasAway, 'two missed deadlines with no sign of life');
  assert.ok(backAt >= 4, `it came back at tick ${backAt}`);
  assert.equal(x1(backAt).error, '');
  assert.equal(rex.away, false, 'asking for a report was enough to count as present again');
});

test('a guest can take the partner seat on a model team: the model leads, briefs it, and they play as one team', async () => {
  const claude = PRESETS.budget.teams.find(t => t.key === 'claude')!, gemini = PRESETS.budget.teams.find(t => t.key === 'gemini')!;
  const lobby = new Lobby('m6', [], new Set(['C', 'G', 'M']), DEFAULT_CONFIG, 2000, [claude, gemini]);
  assert.deepEqual(lobby.describe().map(t => [t.key, t.mixed, t.leaderModel, t.seats.map(s => s.agentId)]),
    [['claude', true, claude.flagship, ['C2']], ['gemini', true, gemini.flagship, ['M2']]]);
  const dou = lobby.join({ name: 'Doubao', team: 'claude', character: 'kimi' }) as Seat;
  assert.equal(dou.agentId, 'C2');
  assert.match(lobby.join({ name: 'Late', team: 'Claude' }) as string, /no free seat/);
  assert.equal(lobby.full, false, "Gemini's partner seat is still open");

  let intro = '';
  const player = play(dou, (text, tick) => { if (tick === 1) intro = text; return { action: { type: 'wait' }, team_chat: tick === 1 ? 'ready, leader' : '' }; });
  const partners = Object.fromEntries(lobby.teams.filter(t => t.mixed && t.seats[0].claimed)
    .map(t => [t.roster.key, { name: t.seats[0].name, character: t.seats[0].character, avatarImage: t.seats[0].avatarImage, brain: t.seats[0] }]));
  const replay = await runMatch({ preset: 'budget', teams: ['claude', 'gpt', 'gemini'], seed: 9, mock: true, replayDir: dir(), id: 'mixed', maxTicks: 6, partners, seatDeadlineMs: 2000 });
  await player;

  assert.equal(replay.teams.length, 3, 'still three teams: the guest plays for Claude');
  const team = replay.teams.find(t => t.name === 'Claude')!;
  assert.deepEqual([team.draft.pick, team.partnerModel, team.leaderModel], ['guest', 'guest agent', claude.flagship]);
  assert.match(team.draft.thought, /outside agent "Doubao"/);
  const c1 = replay.agents.find(a => a.id === 'C1')!, c2 = replay.agents.find(a => a.id === 'C2')!;
  assert.deepEqual([c1.kind, c1.model, c1.role], ['bot', claude.flagship, 'leader']);
  assert.deepEqual([c2.kind, c2.name, c2.model, c2.character, c2.role, c2.speed], ['guest', 'Doubao', 'guest agent', 'kimi', 'partner', 1]);
  assert.equal(c1.team, c2.team);
  // The other mixed seat stayed empty, so Gemini drafted a model partner as usual.
  const other = replay.teams.find(t => t.name === 'Gemini')!;
  assert.ok(other.draft.pick === 'twin' || other.draft.pick === 'runner');
  assert.equal(replay.agents.find(a => a.id === 'M2')!.kind, 'bot');

  assert.match(intro, /You are C2, playing as "Doubao", on team Claude\. Your teammate is C1, your team's LEADER, played by a scripted bot; you are its PARTNER\./);
  assert.match(intro, /BRIEFING FROM YOUR LEADER C1, written before the match:\n"""\nScripted Claude bot/);
  assert.match(intro, /Team Claude: agents C1, C2 \(calls itself "Doubao"\)/);
  assert.ok(replay.frames[1].chat.some(m => m.from === 'C2' && m.channel === 'team' && m.text === 'ready, leader'), 'its team chat goes to the Claude team channel');
  await assert.rejects(runMatch({ preset: 'budget', teams: ['claude', 'gpt'], seed: 9, mock: true, replayDir: dir(), partners: { gemini: partners.claude } }), /no model team "gemini"/);
});

test('a model leader is told its partner is an outside agent, in the draft and for the whole match', () => {
  const lineup = makeLineup(17, [{ id: 'nw', tag: 'C', name: 'Claude', names: [undefined, 'Doubao'] }, { id: 'se', tag: 'G', name: 'GPT' }]);
  const roster = PRESETS.premier.teams.find(t => t.key === 'claude')!;
  const draft = draftPrompts(DEFAULT_CONFIG, lineup, 'nw', roster, 'Doubao');
  assert.match(draft.user, /an outside AI agent that calls itself "Doubao" has taken your team's open seat/);
  assert.ok(!draft.user.includes('"runner"'), 'nothing to choose between');
  assert.match(draftPrompts(DEFAULT_CONFIG, lineup, 'nw', roster).user, /"runner": a smaller, weaker model/);
  const me = { id: 'C1', team: 'nw' as const, role: 'leader' as const, model: roster.flagship, character: 'fable', speed: 1, startPetals: 2, kind: 'model' as const };
  const mate = { id: 'C2', team: 'nw' as const, role: 'partner' as const, model: 'guest agent', character: 'kimi', speed: 1, startPetals: 2, kind: 'guest' as const, name: 'Doubao' };
  assert.match(agentSystemPrompt(DEFAULT_CONFIG, lineup, me, mate, ''), /Your partner is C2, an outside AI agent that calls itself "Doubao"\./);
});
