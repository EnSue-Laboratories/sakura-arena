// Local spectator server: serves the viewer, lists saved replays, starts
// matches and streams live ones over Server-Sent Events.
//   node src/server.ts   →  http://127.0.0.1:4747

import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import type { Frame, MatchResult, Replay, ReplayHeader, UsageSummary } from './types.ts';
import { DEFAULT_CONFIG, DEFAULT_PRESET, PRESETS } from './config.ts';
import type { Seat } from './seats.ts';
import { GUEST_CHARACTERS, Lobby, readAvatarImage } from './seats.ts';
import type { MatchControl } from './match.ts';
import { makeMatchId, runMatch } from './match.ts';

const ROOT = resolve(import.meta.dirname, '..');
const VIEWER_DIR = join(ROOT, 'viewer');
const REPLAY_DIR = join(ROOT, 'replays');
const AVATAR_DIR = join(REPLAY_DIR, 'avatars');
const PORT = Number(process.env.PORT ?? 4747);
const HOST = '127.0.0.1';
const DEFAULT_MAX_COST = 3;
const MAX_LIVE = 2;

interface LiveMatch {
  id: string; preset: string; seed: number; mock: boolean; startedAt: string;
  header: ReplayHeader | null;
  frames: Frame[];
  done: boolean;
  result: MatchResult | null;
  usage: UsageSummary | null;
  error: string;
  listeners: Set<ServerResponse>;
  control: MatchControl | null;
  /** Set while the match waits at its spending cap for the spectator to add budget or end it. */
  paused: { costUsd: number; maxCostUsd: number } | null;
  resume: ((cap: number | null) => void) | null;
  /** Open seats for outside agents, if this match has any. */
  lobby: Lobby | null;
  /** True until the match actually starts; a match with open seats waits here for players. */
  waiting: boolean;
  /** Starts a waiting match now; empty seats are filled by scripted bots. */
  begin: (() => void) | null;
  seatDeadlineSec: number;
  /** Names of the model teams in this match (for the seat listing). */
  modelTeams: string[];
}
const live = new Map<string, LiveMatch>();
/** Seat tokens: the secret each guest agent holds to play its seat. */
const seatsByToken = new Map<string, { seat: Seat; matchId: string }>();

function lobbyOf(m: LiveMatch) {
  return m.lobby ? { waiting: m.waiting, deadlineSec: m.seatDeadlineSec, avatars: GUEST_CHARACTERS, teams: m.lobby.describe() } : null;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.mjs': 'text/javascript; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream', '.wasm': 'application/wasm',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
};

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function sse(res: ServerResponse, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcast(m: LiveMatch, event: string, data: unknown) {
  for (const res of m.listeners) sse(res, event, data);
}

// --- replay summaries, cached by file mtime

interface Summary {
  id: string; startedAt: string; preset: string; mock: boolean; seed: number; live: boolean;
  teams: { id: string; name: string; color: string; leaderModel: string; partnerModel: string; pick: string; score: number | null }[];
  result: MatchResult | null; ticks: number; costUsd: number;
  /** Present for a live match with open seats: who has joined, and whether it is still waiting to start. */
  lobby?: ReturnType<typeof lobbyOf>;
}
const summaryCache = new Map<string, { mtime: number; summary: Summary }>();

function summarize(h: ReplayHeader | null, base: { id: string; startedAt: string; preset: string; mock: boolean; seed: number }, extra: { live: boolean; result: MatchResult | null; ticks: number; costUsd: number }): Summary {
  return {
    id: base.id, startedAt: base.startedAt, preset: base.preset, mock: base.mock, seed: base.seed, ...extra,
    teams: (h?.teams ?? []).map(t => ({
      id: t.id, name: t.name, color: t.color, leaderModel: t.leaderModel, partnerModel: t.partnerModel, pick: t.draft.pick,
      score: extra.result?.scores?.[t.id] ?? null,
    })),
  };
}

function listReplays(): Summary[] {
  const out: Summary[] = [];
  for (const m of live.values()) {
    if (m.done) continue;
    out.push({ ...summarize(m.header, m, { live: true, result: null, ticks: Math.max(0, m.frames.length - 1), costUsd: m.frames.at(-1)?.costUsd ?? 0 }), lobby: lobbyOf(m) });
  }
  if (existsSync(REPLAY_DIR)) {
    for (const file of readdirSync(REPLAY_DIR)) {
      if (!file.endsWith('.json')) continue;
      const path = join(REPLAY_DIR, file);
      const mtime = statSync(path).mtimeMs;
      let hit = summaryCache.get(file);
      if (!hit || hit.mtime !== mtime) {
        try {
          const r: Replay = JSON.parse(readFileSync(path, 'utf8'));
          if (r.version !== 3) continue; // older replays use a different format
          hit = { mtime, summary: summarize(r, r, { live: false, result: r.result, ticks: Math.max(0, r.frames.length - 1), costUsd: r.usage?.costUsd ?? 0 }) };
          summaryCache.set(file, hit);
        } catch { continue; }
      }
      if (!live.has(hit.summary.id) || live.get(hit.summary.id)!.done) out.push(hit.summary);
    }
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

// --- starting matches

function readBody(req: IncomingMessage, maxBytes = 10_000): Promise<any> {
  return new Promise((ok, fail) => {
    let data = '';
    req.on('data', chunk => { data += chunk; if (data.length > maxBytes) { fail(new Error('body too large')); req.destroy(); } });
    req.on('end', () => { try { ok(data ? JSON.parse(data) : {}); } catch { fail(new Error('body is not JSON')); } });
    req.on('error', fail);
  });
}

function startMatch(body: any): LiveMatch {
  const preset = typeof body.preset === 'string' ? body.preset : DEFAULT_PRESET;
  if (!PRESETS[preset]) throw new Error(`unknown preset "${preset}"`);
  if ([...live.values()].filter(m => !m.done).length >= MAX_LIVE) throw new Error(`already running ${MAX_LIVE} matches; wait for one to finish`);
  const num = (v: unknown, fallback: number, min: number, max: number) => {
    const n = Number(v);
    return Number.isFinite(n) && v !== '' && v !== null && v !== undefined ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const seed = Math.floor(num(body.seed, Math.floor(Math.random() * 1e6), 0, 2 ** 31 - 1));
  const mock = !!body.mock;
  // Guest teams: `guestTeams` is a count (1 to 8) or a list of team names. Each has two open seats.
  const guestNames: string[] = Array.isArray(body.guestTeams) ? body.guestTeams.map(String)
    : Array.from({ length: Math.floor(num(body.guestTeams, 0, 0, 8)) }, () => '');
  if (guestNames.length > 8) throw new Error('at most 8 guest teams');
  let teams: string[] | undefined = Array.isArray(body.teams) ? body.teams.filter((t: unknown) => typeof t === 'string') : undefined;
  if (!teams && guestNames.length) teams = PRESETS[preset].defaultTeams.slice(0, Math.max(0, 4 - guestNames.length));
  // Mixed teams: `guestPartners` lists model teams whose partner seat is open to a guest agent.
  const partnerKeys: string[] = Array.isArray(body.guestPartners) ? [...new Set<string>(body.guestPartners.map(String))] : [];
  if (!teams && partnerKeys.length) teams = [...PRESETS[preset].defaultTeams];
  if (partnerKeys.some(k => !teams!.includes(k))) throw new Error(`guestPartners must be model teams playing in this match (${(teams ?? []).join(', ')})`);
  if (teams) {
    const known = new Set(PRESETS[preset].teams.map(t => t.key));
    const total = teams.length + guestNames.length;
    if (total < 2 || total > 8 || new Set(teams).size !== teams.length || teams.some((t: string) => !known.has(t))) {
      throw new Error(`a match needs 2 to 8 teams in all: model teams out of ${[...known].join(', ')}, plus guest teams`);
    }
  }
  const seatDeadlineSec = Math.floor(num(body.seatDeadlineSec, 30, 5, 180));
  const maxCostUsd = num(body.maxCostUsd, DEFAULT_MAX_COST, 0.01, 50);
  // Optional { <team key>: 'twin' | 'runner' }: fix a team's partner instead of holding its draft.
  const picks: Record<string, 'twin' | 'runner'> = {};
  for (const [key, v] of Object.entries(body.picks ?? {})) if (v === 'twin' || v === 'runner') picks[key] = v;
  const m: LiveMatch = {
    id: makeMatchId(preset, seed, mock), preset, seed, mock, startedAt: new Date().toISOString(),
    header: null, frames: [], done: false, result: null, usage: null, error: '', listeners: new Set(),
    control: null, paused: null, resume: null, lobby: null, waiting: false, begin: null, seatDeadlineSec,
    modelTeams: PRESETS[preset].teams.filter(t => (teams ?? PRESETS[preset].defaultTeams).includes(t.key)).map(t => t.name),
  };
  if (guestNames.length || partnerKeys.length) {
    const playing = PRESETS[preset].teams.filter(t => teams!.includes(t.key));
    const taken = new Set(playing.map(t => t.tag));
    m.lobby = new Lobby(m.id, guestNames, taken, DEFAULT_CONFIG, seatDeadlineSec * 1000, playing.filter(t => partnerKeys.includes(t.key)));
    m.waiting = true;
  }
  live.set(m.id, m);
  const finish = () => {
    m.done = true;
    broadcast(m, 'end', { result: m.result, usage: m.usage, error: m.error });
    for (const res of m.listeners) res.end();
    m.listeners.clear();
    // Keep finished matches briefly so late subscribers still get the stream.
    setTimeout(() => live.delete(m.id), 60_000).unref();
  };
  const launch = () => runMatch({
    preset, teams, seed, mock, id: m.id, maxCostUsd, picks, mockDelayMs: 600, replayDir: REPLAY_DIR,
    seatDeadlineMs: seatDeadlineSec * 1000,
    guests: m.lobby?.teams.filter(t => !t.mixed).map(t => ({
      roster: t.roster,
      seats: t.seats.map(s => (s.claimed ? { name: s.name, character: s.character, avatarImage: s.avatarImage, brain: s } : null)),
    })),
    // A model team's open partner seat: taken by a guest if one claimed it, otherwise the team drafts as usual.
    partners: Object.fromEntries((m.lobby?.teams ?? []).filter(t => t.mixed && t.seats[0].claimed)
      .map(t => [t.roster.key, { name: t.seats[0].name, character: t.seats[0].character, avatarImage: t.seats[0].avatarImage, brain: t.seats[0] }])),
    onHeader: h => { m.header = h; broadcast(m, 'header', h); },
    onControl: c => { m.control = c; },
    // At the cap the match waits here until the spectator adds budget (POST .../budget) or ends it (POST .../stop).
    onBudgetReached: info => new Promise<number | null>(done => {
      m.paused = info;
      broadcast(m, 'budget', budgetOf(m));
      m.resume = cap => { m.paused = null; m.resume = null; done(cap); };
    }),
    onFrame: f => { m.frames.push(f); broadcast(m, 'frame', f); },
    onEnd: r => { m.result = r.result; m.usage = r.usage; },
  }).then(finish, e => { m.error = (e as Error).message; console.error(`match ${m.id} failed:`, e); finish(); });
  // A match with open seats waits for players; `begin` starts it (automatically once every seat is taken).
  m.begin = () => {
    if (!m.waiting) return;
    m.waiting = false;
    m.startedAt = new Date().toISOString();
    broadcast(m, 'lobby', lobbyOf(m));
    launch();
  };
  if (!m.lobby) launch();
  return m;
}

function budgetOf(m: LiveMatch) {
  const b = m.control?.budget() ?? { costUsd: 0, maxCostUsd: 0 };
  return { costUsd: m.paused?.costUsd ?? b.costUsd, maxCostUsd: m.paused?.maxCostUsd ?? b.maxCostUsd, paused: !!m.paused };
}

/** Requests that change something must be same-origin JSON posts: they can spend money. */
function refuse(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) { sendJson(res, 403, { error: 'cross-origin request refused' }); return true; }
  if (!/^application\/json/.test(req.headers['content-type'] ?? '')) { sendJson(res, 415, { error: 'send application/json' }); return true; }
  return false;
}

// --- HTTP

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? HOST}`);
  const path = decodeURIComponent(url.pathname);
  try {
    if (path === '/api/presets' && req.method === 'GET') {
      return sendJson(res, 200, {
        defaultPreset: DEFAULT_PRESET,
        presets: Object.entries(PRESETS).map(([name, p]) => ({ name, ...p })),
        defaults: { maxCostUsd: DEFAULT_MAX_COST },
      });
    }
    if (path === '/api/replays' && req.method === 'GET') return sendJson(res, 200, listReplays());

    const replayId = path.match(/^\/api\/replays\/([\w.-]+)$/)?.[1];
    if (replayId && req.method === 'GET') {
      const file = join(REPLAY_DIR, `${replayId}.json`);
      if (!existsSync(file)) return sendJson(res, 404, { error: 'no such replay' });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(readFileSync(file));
    }

    if (path === '/api/matches' && req.method === 'POST') {
      if (refuse(req, res)) return;
      try {
        const m = startMatch(await readBody(req));
        return sendJson(res, 200, { id: m.id });
      } catch (e) {
        return sendJson(res, 400, { error: (e as Error).message });
      }
    }

    // ---- Open seats: how outside agents find a match, claim a seat and play it.
    if (path === '/api/seats' && req.method === 'GET') {
      return sendJson(res, 200, {
        avatars: GUEST_CHARACTERS,
        matches: [...live.values()].filter(m => m.lobby && m.waiting).map(m => ({ id: m.id, preset: m.preset, modelTeams: m.modelTeams, ...lobbyOf(m) })),
      });
    }
    if (path === '/api/seats/join' && req.method === 'POST') {
      if (refuse(req, res)) return;
      const body = await readBody(req, 800_000).catch(e => ({ __error: (e as Error).message }));
      if (body.__error) return sendJson(res, 400, { error: body.__error });
      const open = [...live.values()].filter(m => m.lobby && m.waiting);
      const m = body.match ? open.find(x => x.id === body.match) : open[0];
      if (!m || !m.lobby) return sendJson(res, 404, { error: body.match ? `no match "${body.match}" is waiting for players` : 'no match is waiting for players right now' });
      const image = typeof body.image === 'string' && body.image ? readAvatarImage(body.image) : null;
      if (typeof image === 'string') return sendJson(res, 400, { error: image });
      const seat = m.lobby.join({ name: body.name, character: body.avatar, team: body.team });
      if (typeof seat === 'string') return sendJson(res, 400, { error: seat });
      if (image) {
        mkdirSync(AVATAR_DIR, { recursive: true });
        const file = `${m.id}-${seat.agentId}.${image.ext}`;
        writeFileSync(join(AVATAR_DIR, file), image.bytes);
        seat.avatarImage = `/avatars/${file}`;
      }
      seatsByToken.set(seat.token, { seat, matchId: m.id });
      broadcast(m, 'lobby', lobbyOf(m));
      if (m.lobby.full) setTimeout(() => m.begin?.(), 1500).unref();
      const team = m.lobby.teams.find(t => t.seats.includes(seat))!;
      const mate = team.seats.find(s => s !== seat);
      return sendJson(res, 200, {
        token: seat.token, matchId: m.id, agentId: seat.agentId, name: seat.name, team: team.roster.name, avatar: seat.character, avatarImage: seat.avatarImage,
        teammate: mate?.claimed ? mate.name : null, leaderModel: team.mixed ? team.roster.flagship : null, deadlineSec: m.seatDeadlineSec, everySeatTaken: m.lobby.full,
        // The report the agent has now seen ("seat claimed"); asking for news after this one waits for the match to start.
        seq: (await seat.next(0, 0)).seq,
      });
    }
    if ((path === '/api/seats/report' || path === '/api/seats/act') && req.method === 'POST') {
      if (refuse(req, res)) return;
      const body = await readBody(req).catch(() => ({}));
      const entry = seatsByToken.get(String(body.token ?? ''));
      if (!entry) return sendJson(res, 401, { error: 'unknown seat token; join a match first' });
      if (path === '/api/seats/act') {
        const done = entry.seat.submit(Number.isInteger(body.tick) ? body.tick : undefined, { action: body.action, team_chat: body.team_chat, global_chat: body.global_chat, notes: '' });
        if (!done.ok) return sendJson(res, 409, { error: done.error, report: await entry.seat.next(0, 0) });
      }
      const waitMs = Math.max(0, Math.min(55_000, Number(body.wait ?? 0) * 1000 || 0));
      return sendJson(res, 200, await entry.seat.next(Number(body.after ?? 0) || 0, waitMs, body.actionable === true));
    }
    const startId = path.match(/^\/api\/live\/([\w.-]+)\/start$/)?.[1];
    if (startId && req.method === 'POST') {
      if (refuse(req, res)) return;
      const m = live.get(startId);
      if (!m || !m.waiting || !m.begin) return sendJson(res, 404, { error: 'no such match waiting to start' });
      m.begin();
      return sendJson(res, 200, { started: true });
    }
    const avatarFile = path.match(/^\/avatars\/([\w.-]+\.(png|jpg|gif|webp))$/);
    if (avatarFile && req.method === 'GET') {
      const file = join(AVATAR_DIR, avatarFile[1]);
      if (!existsSync(file)) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': MIME[`.${avatarFile[2]}`], 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
      return res.end(readFileSync(file));
    }

    // Controls for a running match: add budget, end it now, or speak in its chat as the audience.
    const ctl = path.match(/^\/api\/live\/([\w.-]+)\/(budget|stop|chat)$/);
    if (ctl && req.method === 'POST') {
      if (refuse(req, res)) return;
      const m = live.get(ctl[1]);
      if (!m || m.done || !m.control) return sendJson(res, 404, { error: 'no such running match' });
      const body = await readBody(req).catch(() => ({}));
      if (ctl[2] === 'budget') {
        const cap = Number(body.maxCostUsd), spent = budgetOf(m).costUsd;
        if (!Number.isFinite(cap) || cap <= spent || cap > 200) return sendJson(res, 400, { error: `maxCostUsd must be more than the $${spent.toFixed(2)} already spent, and at most 200` });
        m.control.setMaxCost(cap);
        if (m.resume) m.resume(cap);
        broadcast(m, 'budget', budgetOf(m));
        return sendJson(res, 200, budgetOf(m));
      }
      if (ctl[2] === 'stop') {
        if (m.resume) m.resume(null); else m.control.stop('stopped by the spectator');
        return sendJson(res, 200, { stopping: true });
      }
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      const team = m.header?.teams.find(t => t.id === body.team)?.id ?? null;
      if (!text) return sendJson(res, 400, { error: 'text is empty' });
      if (body.team && !team) return sendJson(res, 400, { error: 'no such team in this match' });
      m.control.say(text, team);
      return sendJson(res, 200, { queued: true, channel: team ? 'team' : 'global', team });
    }

    const liveId = path.match(/^\/api\/live\/([\w.-]+)$/)?.[1];
    if (liveId && req.method === 'GET') {
      const m = live.get(liveId);
      if (!m) return sendJson(res, 404, { error: 'no such live match' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      // Send something at once so the browser's stream opens during the draft.
      res.write(': connected\n\n');
      if (m.lobby) sse(res, 'lobby', lobbyOf(m));
      if (m.header) sse(res, 'header', m.header);
      for (const f of m.frames) sse(res, 'frame', f);
      if (m.control) sse(res, 'budget', budgetOf(m));
      if (m.done) { sse(res, 'end', { result: m.result, usage: m.usage, error: m.error }); return res.end(); }
      m.listeners.add(res);
      // Slow LLM ticks can leave the stream idle; comments keep it alive.
      const keepAlive = setInterval(() => res.write(': waiting\n\n'), 15_000);
      res.on('close', () => { clearInterval(keepAlive); m.listeners.delete(res); });
      return;
    }

    if (req.method === 'GET' && !path.startsWith('/api/')) {
      const file = normalize(join(VIEWER_DIR, path === '/' ? 'index.html' : path));
      if (!file.startsWith(VIEWER_DIR) || !existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('not found');
      }
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      return res.end(readFileSync(file));
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJson(res, 500, { error: (e as Error).message });
    else res.end();
  }
});

server.listen(PORT, HOST, () => console.log(`Sakura Arena viewer: http://${HOST}:${PORT}`));
