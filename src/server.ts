// Local spectator server: serves the viewer, lists saved replays, starts
// matches and streams live ones over Server-Sent Events.
//   node src/server.ts   →  http://127.0.0.1:4747

import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import type { Frame, MatchResult, Replay, ReplayHeader, UsageSummary } from './types.ts';
import { DEFAULT_PRESET, PRESETS } from './config.ts';
import type { MatchControl } from './match.ts';
import { makeMatchId, runMatch } from './match.ts';

const ROOT = resolve(import.meta.dirname, '..');
const VIEWER_DIR = join(ROOT, 'viewer');
const REPLAY_DIR = join(ROOT, 'replays');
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
}
const live = new Map<string, LiveMatch>();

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
    out.push(summarize(m.header, m, { live: true, result: null, ticks: Math.max(0, m.frames.length - 1), costUsd: m.frames.at(-1)?.costUsd ?? 0 }));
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

function readBody(req: IncomingMessage): Promise<any> {
  return new Promise((ok, fail) => {
    let data = '';
    req.on('data', chunk => { data += chunk; if (data.length > 10_000) { fail(new Error('body too large')); req.destroy(); } });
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
  const teams = Array.isArray(body.teams) ? body.teams.filter((t: unknown) => typeof t === 'string') : undefined;
  if (teams) {
    const known = new Set(PRESETS[preset].teams.map(t => t.key));
    if (teams.length < 2 || teams.length > 4 || new Set(teams).size !== teams.length || teams.some((t: string) => !known.has(t))) {
      throw new Error(`teams must be 2 to 4 different keys out of: ${[...known].join(', ')}`);
    }
  }
  const maxCostUsd = num(body.maxCostUsd, DEFAULT_MAX_COST, 0.01, 50);
  // Optional { <team key>: 'twin' | 'runner' }: fix a team's partner instead of holding its draft.
  const picks: Record<string, 'twin' | 'runner'> = {};
  for (const [key, v] of Object.entries(body.picks ?? {})) if (v === 'twin' || v === 'runner') picks[key] = v;
  const m: LiveMatch = {
    id: makeMatchId(preset, seed, mock), preset, seed, mock, startedAt: new Date().toISOString(),
    header: null, frames: [], done: false, result: null, usage: null, error: '', listeners: new Set(),
    control: null, paused: null, resume: null,
  };
  live.set(m.id, m);
  const finish = () => {
    m.done = true;
    broadcast(m, 'end', { result: m.result, usage: m.usage, error: m.error });
    for (const res of m.listeners) res.end();
    m.listeners.clear();
    // Keep finished matches briefly so late subscribers still get the stream.
    setTimeout(() => live.delete(m.id), 60_000).unref();
  };
  runMatch({
    preset, teams, seed, mock, id: m.id, maxCostUsd, picks, mockDelayMs: 600, replayDir: REPLAY_DIR,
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
