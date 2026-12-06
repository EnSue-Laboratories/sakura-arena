// One match on screen: loads a saved replay or follows a live stream, and
// runs playback (play / pause / step / scrub / follow-live).

import { playTick } from './director.js';
import { $ } from './util.js';

const getJson = async path => {
  const res = await fetch(path, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
};

/** The command an outside agent runs to take a seat. A bare `join` goes to the default server address and to
 *  the first match that is waiting, so the address and the match id are added only when they are needed. */
function joinCommand(id, first) {
  const here = location.origin;
  return `node src/play.ts join --name <name>${here === 'http://127.0.0.1:4747' ? '' : ` --server ${here}`}${first ? '' : ` --match ${id}`}`;
}

export class MatchView {
  constructor(world, hud) {
    this.world = world;
    this.hud = hud;
    this.gen = 0; // bumps whenever a different match is opened, to drop stale callbacks
    this._reset();
    world.onTickDone = () => this._tickDone();
    this._bind();
  }

  _reset() {
    this.id = null; this.header = null; this.frames = []; this.result = null; this.usage = null; this.error = '';
    this.live = false; this.ended = false; this.cur = 0; this.playing = false; this.follow = false; this.speed = 1;
    this.animating = false; this.scrubbing = false; this.exporting = false; this.resultSeen = false; this.introSeen = false; this.marksKey = '';
    this.logs = { global: [] }; // latest-message lookups: one log per team (private) plus the public one
    this.firstKo = -1;         // index of the frame with the match's first knock-out
    this.hasThoughts = false; // LLM agents write no thoughts; scripted bots do
    this.budget = null;       // live matches: { costUsd, maxCostUsd, paused } as the server last reported it
    this.stopping = false;    // the spectator asked for the match to end; waiting for the server to close it
    this.lobby = null;        // matches with open seats: { waiting, deadlineSec, avatars, teams } as the server last reported it
    this.seatInfo = null;     // for the waiting room: the model teams that will also play, and whether starting spends money
    this.seatInfoAsked = false;
    this.lastFrameAt = 0;     // when the newest live frame arrived: about when the agents were asked for their next move
    this.indexed = 0;
    this.es?.close(); this.es = null;
    clearTimeout(this.introTimer);
    clearTimeout(this.waitTimer);
    clearTimeout(this.resultTimer);
  }

  // ------------------------------------------------------------ opening

  async open(id) {
    const gen = ++this.gen;
    this._reset();
    this.id = id;
    this.controls?.reset();
    this.world.clearMatch();
    this.hud.clearBanners();
    this.hud.toggleHistory(null, false);
    this.hud.showMessage('Opening the match…', '', { spinner: true });
    try {
      let entry = null;
      try { entry = (await getJson('/api/replays')).find(r => r.id === id) ?? null; } catch { /* fall through */ }
      if (gen !== this.gen) return;
      if (entry && !entry.live) return this._useReplay(await getJson(`/api/replays/${encodeURIComponent(id)}`), gen);
      if (entry?.lobby?.waiting) this.lobby = entry.lobby; // a match with open seats that has not started: straight to its waiting room
      this._connect(gen, !entry || !entry.teams?.length);
    } catch (e) {
      if (gen !== this.gen) return;
      this.hud.showMessage('This match could not be opened', `Nothing is saved or running under “${id}”.`, { back: true });
    }
  }

  close() {
    this.gen++;
    this._reset();
    this.controls?.reset();
    this.world.clearMatch();
    this.hud.clearBanners();
    this.hud.hideVeil();
  }

  _useReplay(replay, gen = this.gen) {
    if (gen !== this.gen) return;
    if (replay.version !== 3) {
      this.hud.showMessage('Old replay', 'This replay was recorded by an earlier version of the game and cannot be shown here.', { back: true });
      return;
    }
    const { frames, result, usage, ...header } = replay;
    this.live = false; this.ended = true;
    this.result = result ?? null; this.usage = usage ?? null;
    this._setHeader(header);
    for (const f of frames) this._push(f);
    this._first();
  }

  _connect(gen, drafting) {
    this.live = true;
    const draftNote = 'Each team leader is picking a partner and writing its briefing. The garden opens when all of them are done.';
    if (this.lobby?.waiting) this._waitingRoom();
    else this.hud.showMessage(drafting ? 'Drafting…' : 'Connecting…', drafting ? draftNote : '', { spinner: true });
    const es = this.es = new EventSource(`/api/live/${encodeURIComponent(this.id)}`);
    let n = 0; // index of the next frame on this connection (the server resends every frame after a reconnect)
    es.onopen = () => {
      if (gen !== this.gen) return;
      n = 0;
      if (!this.header && !this.lobby?.waiting) this.hud.showMessage('Drafting…', draftNote, { spinner: true });
    };
    // Open seats: sent on connect, whenever a seat is taken, and when the match starts (waiting: false).
    es.addEventListener('lobby', e => {
      if (gen !== this.gen) return;
      const was = !!this.lobby?.waiting;
      this.lobby = JSON.parse(e.data);
      if (this.header) return;
      if (this.lobby.waiting) this._waitingRoom();
      else if (was || this.hud.veilKind() === 'lobby') this.hud.showMessage('The match is starting…', this.seatInfo?.paid ? draftNote : '', { spinner: true });
    });
    es.addEventListener('header', e => {
      if (gen !== this.gen || this.header) return;
      this._setHeader(JSON.parse(e.data));
    });
    es.addEventListener('frame', e => {
      if (gen !== this.gen || !this.header) return;
      const frame = JSON.parse(e.data);
      const i = n++;
      if (i < this.frames.length) return; // already have it
      this.lastFrameAt = performance.now();
      this._push(frame);
      if (this.frames.length === 1) this._first();
      else this._arrived();
    });
    // The spending cap: sent on connect, when the cap changes and when the match pauses at it.
    es.addEventListener('budget', e => {
      if (gen !== this.gen) return;
      this.setBudget(JSON.parse(e.data));
    });
    es.addEventListener('end', e => {
      es.close();
      if (gen !== this.gen) return;
      const d = JSON.parse(e.data);
      this.live = false; this.ended = true; this.es = null;
      this.stopping = false; if (this.budget) this.budget.paused = false;
      clearTimeout(this.waitTimer); this.hud.waiting(false);
      this.result = d.result ?? null; this.usage = d.usage ?? null; this.error = d.error || '';
      if (!this.header || !this.frames.length) {
        this.hud.showMessage('The match failed before it started', this.error || 'No frames were produced.', { back: true });
        return;
      }
      this.hud.transport(this);
      if (!this.animating && this.cur >= this.frames.length - 1) this._finish();
    });
    es.onerror = async () => {
      if (gen !== this.gen || this.ended) return;
      if (es.readyState !== EventSource.CLOSED) return; // the browser is retrying
      es.close(); this.es = null;
      // Refused outright: the match finished and aged out of the live list.
      try {
        const replay = await getJson(`/api/replays/${encodeURIComponent(this.id)}`);
        if (gen !== this.gen) return;
        const keep = this.cur;
        const had = this.frames.length;
        this.frames = []; this.logs = { global: [] }; this.firstKo = -1; this.indexed = 0;
        if (!had) return this._useReplay(replay, gen);
        const { frames, result, usage } = replay;
        for (const f of frames) this._push(f);
        this.live = false; this.ended = true; this.result = result ?? null; this.usage = usage ?? null;
        this.stopping = false; if (this.budget) this.budget.paused = false;
        this.cur = Math.min(keep, this.frames.length - 1);
        this.hud.transport(this);
        if (!this.animating && this.playing) this._next();
      } catch {
        if (gen !== this.gen) return;
        this.live = false; this.ended = true;
        this.stopping = false; if (this.budget) this.budget.paused = false;
        if (!this.frames.length) this.hud.showMessage('This match could not be opened', `Nothing is saved or running under “${this.id}”.`, { back: true });
        else this.hud.transport(this);
      }
    };
  }

  /** Shows (or refreshes) the waiting room of a match whose open seats are still being taken. */
  _waitingRoom() {
    const info = this.seatInfo;
    this.hud.showWaitingRoom({
      id: this.id, lobby: this.lobby, modelTeams: info?.modelTeams ?? null, rosters: info?.rosters ?? null, mock: !!info?.mock,
      paid: info ? info.paid : true, // until we know better, starting takes two clicks
      command: joinCommand(this.id, info?.first ?? true),
    }, { onStart: () => this.post('start') });
    if (!this.seatInfoAsked) { this.seatInfoAsked = true; this._loadSeatInfo(this.gen); }
  }

  /** The waiting room also shows the model teams and whether starting spends money; the lobby event carries neither. */
  async _loadSeatInfo(gen) {
    let info = { modelTeams: [], rosters: null, mock: false, paid: true, first: true };
    try {
      const [seats, presets, replays] = await Promise.all([getJson('/api/seats'), getJson('/api/presets'), getJson('/api/replays')]);
      const mine = seats.matches?.find(m => m.id === this.id), entry = replays.find(r => r.id === this.id);
      const preset = presets.presets?.find(p => p.name === (mine?.preset ?? entry?.preset));
      const modelTeams = (mine?.modelTeams ?? []).map(name => { const t = preset?.teams?.find(x => x.name === name); return { name, color: t?.color, tag: t?.tag ?? '' }; });
      const rosters = Object.fromEntries((preset?.teams ?? []).map(t => [t.key, t])); // for the model leader of a mixed team
      if (mine && entry) info = { modelTeams, rosters, mock: !!entry.mock, paid: !entry.mock && modelTeams.length > 0, first: seats.matches[0].id === this.id };
    } catch { /* keep the cautious defaults */ }
    if (gen !== this.gen) return;
    this.seatInfo = info;
    if (this.lobby?.waiting && !this.header) this._waitingRoom();
  }

  /** For the "thinking" chip: how long guests have per move, and about when this tick's question went out. */
  _waitInfo() {
    return this.lobby?.deadlineSec ? { deadlineSec: this.lobby.deadlineSec, since: this.lastFrameAt || performance.now() } : null;
  }

  _setHeader(header) {
    this.header = header;
    this.world.setHeader(header);
    this.hud.build(header);
    this.controls?.sync(this);
  }

  /** The server's word on spend and cap. While `paused` is true no frames arrive: nobody is thinking. */
  setBudget(b) {
    const was = !!this.budget?.paused;
    this.budget = { costUsd: Number(b.costUsd) || 0, maxCostUsd: Number(b.maxCostUsd) || 0, paused: !!b.paused };
    if (this.budget.paused) { clearTimeout(this.waitTimer); this.hud.waiting(false); }
    else if (was && this.live && this.playing && !this.animating && this.cur >= this.frames.length - 1) this.hud.waiting(true, this.frames[this.cur], this._waitInfo());
    this.controls?.sync(this);
  }

  /** A spectator's request to the running match: 'chat' { text, team? }, 'budget' { maxCostUsd } or 'stop' {}.
   *  Resolves to { data } or { error }; { stale: true } when another match was opened meanwhile. */
  async post(what, body = {}) {
    const gen = this.gen;
    try {
      const res = await fetch(`/api/live/${encodeURIComponent(this.id)}/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (gen !== this.gen) return { stale: true };
      if (!res.ok || data.error) return { error: data.error || `The server answered ${res.status}.` };
      return { data };
    } catch {
      return gen !== this.gen ? { stale: true } : { error: 'The server could not be reached.' };
    }
  }

  /** Adds a frame and indexes its chat: one log per team's private channel, one for the public channel. */
  _push(frame) {
    const fi = this.frames.length;
    this.frames.push(frame);
    const ghosts = new Set((frame.decisions ?? []).filter(d => d.ghost).map(d => d.agentId));
    if (!this.hasThoughts && (frame.decisions ?? []).some(d => d.thought?.trim())) this.hasThoughts = true;
    // A spectator's message goes last within its tick, so an agent speaking on the same channel in the same tick does not hide it.
    const chat = [...(frame.chat ?? [])].sort((a, b) => (a.from === 'AUDIENCE') - (b.from === 'AUDIENCE'));
    for (const msg of chat) {
      const rec = { ...msg, fi, ghost: ghosts.has(msg.from) };
      (msg.channel === 'global' ? this.logs.global : (this.logs[msg.team] ??= [])).push(rec);
    }
    if (this.firstKo < 0 && (frame.events ?? []).some(e => e.type === 'knocked_out')) this.firstKo = fi;
    if ((frame.events ?? []).some(e => e.type === 'capture' || e.type === 'base_destroyed' || e.type === 'overtime')) this.marksKey = `${this.id}:${fi}`;
    else if (!this.marksKey) this.marksKey = `${this.id}:0`;
  }

  chatLog(ch) { return this.logs[ch] ?? []; }

  latestChat(ch, i) {
    const log = this.logs[ch] ?? [];
    for (let k = log.length - 1; k >= 0; k--) if (log[k].fi <= i) return log[k];
    return null;
  }

  latestThought(id, i) {
    for (let f = Math.min(i, this.frames.length - 1); f >= 1; f--) {
      const d = (this.frames[f].decisions ?? []).find(x => x.agentId === id);
      const text = d?.thought?.trim();
      if (text) return { fi: f, text };
    }
    return null;
  }

  /** The first frame is in: show the board and the draft card. */
  _first() {
    this._show(0);
    const start = () => {
      clearTimeout(this.introTimer);
      if (this.hud.veilKind() === 'intro') this.hud.hideVeil();
      this.introSeen = true;
      this.follow = this.live;
      this.play();
    };
    this.hud.showIntro(this, { onStart: start, live: this.live });
    if (this.live) this.introTimer = setTimeout(start, 7000);
  }

  // ------------------------------------------------------------ playback

  _hooks(i = this.cur) {
    const hud = this.hud;
    return {
      hp: (id, v) => hud.hp(id, v),
      expr: (id, name, secs) => hud.expr(id, name, secs),
      banner: b => hud.banner(b),
      baseHp: (team, v) => hud.baseHp(team, v),
      score: (team, n) => hud.score(team, n),
      flag: partial => hud.setFlag(partial),
      out: (id, back) => hud.out(id, back),
      overtime: () => hud.overtime(true),
      firstKo: i === this.firstKo,
    };
  }

  /** Snap straight to frame i. */
  _show(i) {
    this.animating = false;
    clearTimeout(this.waitTimer);
    clearTimeout(this.resultTimer);
    this.hud.waiting(false);
    if (this.hud.veilKind() === 'result' && i < this.frames.length - 1) this.hud.hideVeil(); // scrubbing away from the end closes the result card
    this.cur = Math.max(0, Math.min(i, this.frames.length - 1));
    const f = this.frames[this.cur];
    this.hud.resetExpr();
    this.world.clearTexts();
    this.world.snap(f);
    this.hud.showFrame(this.cur, this);
    this.hud.commit(f, this);
    this.hud.transport(this);
  }

  _speedNow() {
    let s = this.speed;
    if (this.live && this.follow) {
      const backlog = this.frames.length - 1 - this.cur;
      if (backlog > 1) s *= Math.min(4, 1 + backlog * 0.6);
    }
    return s;
  }

  /** Animate from the current frame to the next one. */
  _advance() {
    if (this.cur >= this.frames.length - 1) return false;
    if (this.live && this.follow && this.frames.length - 1 - this.cur > 14) this._show(this.frames.length - 3);
    clearTimeout(this.waitTimer);
    this.hud.waiting(false);
    const prev = this.frames[this.cur];
    this.cur++;
    this.animating = true;
    this.world.timeScale = this._speedNow();
    this.hud.showFrame(this.cur, this);
    this.hud.transport(this);
    playTick(this.world, prev, this.frames[this.cur], this._hooks());
    return true;
  }

  _tickDone() {
    if (!this.animating) return;
    this.animating = false;
    const f = this.frames[this.cur];
    this.world.snap(f);
    this.hud.commit(f, this);
    this.hud.transport(this);
    if (this.playing) this._next();
    else if (this.cur >= this.frames.length - 1 && this.ended) this._finish();
  }

  _next() {
    if (this._advance()) return;
    if (this.live && !this.ended) { // caught up: wait for the next frame
      this.follow = true;
      this.hud.transport(this);
      clearTimeout(this.waitTimer);
      const gen = this.gen;
      this.waitTimer = setTimeout(() => { if (gen === this.gen && this.live && this.playing && !this.animating && !this.budget?.paused && this.cur >= this.frames.length - 1) this.hud.waiting(true, this.frames[this.cur], this._waitInfo()); }, 1100);
      return;
    }
    this._finish();
  }

  /** Reached the last frame of a finished match. */
  _finish() {
    this.playing = false;
    if (!this.resultSeen && (this.result || this.error)) {
      this.resultSeen = true;
      clearTimeout(this.resultTimer);
      const gen = this.gen;
      this.resultTimer = setTimeout(() => { if (gen === this.gen && this.cur >= this.frames.length - 1 && !this.hud.veilKind()) this.showResult(); }, 1400);
    }
    this.hud.transport(this);
  }

  /** A new live frame arrived. */
  _arrived() {
    this.hud.transport(this);
    if (this.playing && !this.animating && this.introSeen) this._advance();
  }

  play() {
    if (!this.frames.length) return;
    if (this.cur >= this.frames.length - 1 && (this.ended || !this.live)) { this.resultSeen = false; this._show(0); }
    this.playing = true;
    this.hud.transport(this);
    if (!this.animating) this._next();
  }

  pause() {
    this.playing = false;
    this.hud.transport(this);
  }

  toggle() {
    if (this.hud.veilKind() === 'intro') { this.hud.hideVeil(); this.introSeen = true; clearTimeout(this.introTimer); this.follow = this.live; return this.play(); }
    if (this.playing) this.pause(); else this.play();
  }

  goto(i, { keepPlaying = false } = {}) {
    if (!this.frames.length) return;
    if (!keepPlaying) this.playing = false;
    const last = this.frames.length - 1;
    i = Math.max(0, Math.min(i, last));
    if (this.live && i < last) this.follow = false;
    this.hud.clearBanners();
    this._show(i);
  }

  step(dir) {
    if (!this.frames.length) return;
    this.playing = false;
    if (dir < 0) return this.goto(this.cur - 1);
    if (this.animating) return this.goto(this.cur); // finish the tick that is playing
    if (!this._advance() && this.ended) this._finish();
    if (this.live) this.follow = false;
  }

  jumpLive() {
    if (!this.live) return;
    this.follow = true;
    this._show(this.frames.length - 1);
    this.playing = true;
    this.hud.transport(this);
  }

  setSpeed(s) {
    this.speed = s;
    $('#speed').value = String(s);
    if (this.animating) this.world.timeScale = this._speedNow();
  }

  showResult() {
    this.hud.showResult(this, {
      onReplay: () => { this.hud.hideVeil(); this.resultSeen = true; this._show(0); this.play(); },
      onClose: () => this.hud.hideVeil(),
      onExport: () => this.onExport?.(),
    });
  }

  showDraft() {
    if (!this.header) return;
    if (this.hud.veilKind() === 'intro') { this.hud.hideVeil(); if (!this.introSeen) this.toggle(); return; }
    const first = !this.introSeen;
    this.hud.showIntro(this, { live: first && this.live, onStart: () => { this.hud.hideVeil(); if (first) { this.introSeen = true; this.follow = this.live; this.play(); } } });
  }

  // ------------------------------------------------------------ controls

  _bind() {
    $('#b-play').addEventListener('click', () => this.toggle());
    $('#b-prev').addEventListener('click', () => this.step(-1));
    $('#b-next').addEventListener('click', () => this.step(1));
    $('#b-first').addEventListener('click', () => this.goto(0));
    $('#b-live').addEventListener('click', () => this.jumpLive());
    $('#b-draft').addEventListener('click', () => this.showDraft());
    $('#b-result').addEventListener('click', () => this.showResult());
    $('#speed').addEventListener('change', e => this.setSpeed(Number(e.target.value)));
    const scrub = $('#scrub');
    scrub.addEventListener('input', () => { this.scrubbing = true; this.goto(Number(scrub.value)); });
    scrub.addEventListener('change', () => { this.scrubbing = false; this.hud.transport(this); });
    $('#veil').addEventListener('click', e => {
      if (e.target !== e.currentTarget) return;
      const kind = this.hud.veilKind();
      if (kind === 'result') this.hud.hideVeil();
      else if (kind === 'intro') this.showDraft();
    });
  }

  /** Keyboard shortcuts; returns true when the key was used. */
  key(e) {
    if (!this.header) return false;
    // While a video is exporting the playhead must not move: Escape cancels, everything else is ignored.
    if (this.exporting) { if (e.key === 'Escape') this.onCancelExport?.(); return true; }
    if (this.hud.veilKind() === 'export') { if (e.key === 'Escape') this.hud.hideVeil(); return true; }
    const speeds = [0.5, 1, 2, 4];
    switch (e.key) {
      case ' ': this.toggle(); return true;
      case 'ArrowLeft': this.step(-1); return true;
      case 'ArrowRight': this.step(1); return true;
      case 'Home': this.goto(0); return true;
      case 'End': this.goto(this.frames.length - 1); if (this.ended) this._finish(); return true;
      case 'l': case 'L': this.jumpLive(); return true;
      case 'd': case 'D': this.showDraft(); return true;
      case 'h': case 'H': this.hud.toggleHistory(null, $('#history').hidden); return true;
      case 't': case 'T': return !!this.controls?.focusChat();
      case '1': case '2': case '3': case '4': this.setSpeed(speeds[Number(e.key) - 1]); return true;
      case '-': case '_': this.setSpeed(speeds[Math.max(0, speeds.indexOf(this.speed) - 1)]); return true;
      case '=': case '+': this.setSpeed(speeds[Math.min(speeds.length - 1, speeds.indexOf(this.speed) + 1)]); return true;
      case 'Escape':
        if (this.hud.veilKind() === 'result') { this.hud.hideVeil(); return true; }
        if (this.hud.veilKind() === 'intro') { this.showDraft(); return true; }
        if (!$('#history').hidden) { this.hud.toggleHistory(null, false); return true; }
        return false;
      default: return false;
    }
  }
}
