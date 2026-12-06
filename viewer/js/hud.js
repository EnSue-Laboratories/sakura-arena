// Everything drawn in HTML around the 3D view: one panel per team (in the
// screen corner matching its corner of the map), the centre bar (tick,
// captures, flag and fuse, overtime), public chat, callouts, transport,
// the history drawer and the teams / result cards.

import { $, el, clamp, fmtCost, shortModel, teamColor } from './util.js';
import { portraitUrl } from './characters.js';
import { icon, svg } from './icons.js';

export const DIR = { N: ['up', 'north'], S: ['down', 'south'], E: ['right', 'east'], W: ['left', 'west'] };
export const ACT_ICON = { move: 'move', bonk: 'bonk', shoot: 'shoot', firework: 'firework', fence: 'fence', bridge: 'bridge', rescue: 'rescue', mochi: 'mochi', pass: 'pass', wait: 'wait' };
export const STATUS_ICON = { 'in pond': 'drop', hidden: 'leaf', out: 'ghost', back: 'respawn' };
export const CORNER = { nw: 'north-west', ne: 'north-east', se: 'south-east', sw: 'south-west' };
const EXPRESSIONS = ['neutral', 'happy', 'angry', 'shocked', 'sad', 'smug', 'thinking'];

const targetName = t => String(t ?? '').replace(/-base$/, ' base');

/** What an agent chose, as plain words; `dirs` are the compass steps to draw as arrows after it. */
export function describeAction(d) {
  const a = d.action ?? {};
  switch (a.type) {
    case 'move': return { text: 'move', dirs: a.dirs ?? [] };
    case 'bonk': return { text: `bonk ${targetName(a.target)}`, dirs: [] };
    case 'shoot': return { text: `shoot ${targetName(a.target)}`, dirs: [] };
    case 'firework': return { text: `firework at ${a.x},${a.y}`, dirs: [] };
    case 'fence': return { text: 'fence', dirs: (a.dirs ?? []).slice(0, 1) };
    case 'bridge': return { text: 'bridge', dirs: (a.dirs ?? []).slice(0, 1) };
    case 'rescue': return { text: `rescue ${a.target}`, dirs: [] };
    case 'mochi': return { text: !a.target || a.target === d.agentId ? 'eat mochi' : `mochi to ${a.target}`, dirs: [] };
    case 'pass': return { text: `pass to ${a.target}`, dirs: [] };
    case 'wait': return { text: 'wait', dirs: [] };
    default: return { text: a.type ? String(a.type) : '', dirs: [] };
  }
}

/** An agent's status words for the card, from its frame record. */
export function agentStatus(a) {
  if (!a.alive) return a.respawnIn === null || a.respawnIn === undefined ? { key: 'out', text: 'out' } : { key: 'back', text: `back in ${a.respawnIn}` };
  if (a.stranded) return { key: 'in pond', text: 'in pond' };
  if (a.hidden) return { key: 'hidden', text: 'hidden' };
  return { key: '', text: '' };
}

/** What the flag is doing, as the centre bar words it. `agents`/`teams` are lookups by id. */
export function flagWords(f, cfg, agents, teams) {
  const max = cfg.flagFuse || 0;
  const fuse = f.heat > 0 ? { left: Math.max(0, max - f.heat), max, team: f.heatTeam } : null;
  if (f.gone) return { where: 'gone', text: f.why === 'captured' ? 'Flag captured!' : f.why === 'exploded' ? 'The flag blew up' : 'A new flag is on its way', fuse: null, team: f.why === 'captured' ? f.whyTeam ?? null : null };
  if (f.carrier) {
    const team = agents[f.carrier]?.team;
    return { where: 'carried', text: `${f.carrier} has the flag`, who: f.carrier, team, fuse };
  }
  if (f.home) return { where: 'home', text: 'Flag at the pavilion', fuse: null, team: null };
  const back = Math.max(0, (cfg.flagIdleReturn ?? 0) - (f.idle ?? 0));
  return { where: 'ground', text: 'Flag on the ground', back, team: fuse?.team ?? null, fuse, fuseOwner: fuse?.team ? teams[fuse.team]?.name : '' };
}

export const AUDIENCE = 'AUDIENCE';
export const isAudience = msg => msg?.from === AUDIENCE;

/** The models a team plays with, short and without repeats (a twin uses its leader's model). */
export function teamModels(header, teamId) {
  return [...new Set(header.agents.filter(a => a.team === teamId).map(a => shortModel(a.model)).filter(Boolean))];
}

/** The final table, best team first. Uses `result.standings` when the replay has it; older replays get
 *  the same columns worked out from the last frame, in seat order and without ranks or a collected count. */
export function standingRows(m, header) {
  const last = m.frames.at(-1), r = m.result;
  const row = (team, s, rank) => {
    const base = last?.bases?.find(b => b.team === team.id);
    const mine = (last?.agents ?? []).filter(a => header.agents.find(x => x.id === a.id)?.team === team.id);
    const baseHp = s?.baseHp ?? (base?.standing ? base.hp : 0);
    return {
      rank, team, won: !!r && r.winner === team.id,
      captures: s?.captures ?? r?.scores?.[team.id] ?? last?.scores?.[team.id] ?? 0,
      survivors: s?.survivors ?? mine.filter(a => a.alive).length,
      size: header.agents.filter(a => a.team === team.id).length,
      collected: s?.collected ?? last?.collected?.[team.id] ?? null,
      baseHp, baseMax: base?.maxHp ?? header.config.baseHp ?? 1, standing: baseHp > 0,
      models: teamModels(header, team.id),
    };
  };
  const byId = Object.fromEntries(header.teams.map(t => [t.id, t]));
  const ranked = (r?.standings ?? []).filter(s => byId[s.team]);
  if (ranked.length === header.teams.length) return ranked.map((s, i) => row(byId[s.team], s, i + 1));
  return header.teams.map(t => row(t, null, null));
}

export class Hud {
  constructor(actions) {
    this.actions = actions; // { goto(i), refreshHistory(), live(m) } supplied by the page
    this.root = $('#match');
    this.cards = new Map();   // agent id -> card parts
    this.panels = new Map();  // team id -> panel parts
    this.exprTimers = new Map();
    this.bannerQueue = [];
    this.bannerNow = null;
    this.histTab = 'global';
    this.flag = { carrier: null, home: true, gone: false, heat: 0, heatTeam: null, idle: 0 };
    this.publicSlot = $('#public-chat');
    this.publicSlot.addEventListener('click', () => this.toggleHistory('global', true));
    $('#hist-close').addEventListener('click', () => this.toggleHistory(null, false));
    $('#b-history').addEventListener('click', () => this.toggleHistory(this.histTab, $('#history').hidden));
  }

  // ------------------------------------------------------------ build

  build(header) {
    this.header = header;
    this.cfg = header.config;
    this.agents = Object.fromEntries(header.agents.map(a => [a.id, a]));
    this.teams = Object.fromEntries(header.teams.map(t => [t.id, t]));
    this.cards.clear();
    this.panels.clear();
    for (const t of this.exprTimers.values()) clearTimeout(t);
    this.exprTimers.clear();
    this.clearBanners();
    this.flag = { carrier: null, home: true, gone: false, heat: 0, heatTeam: null, idle: 0 };
    this.flagKey = '';

    const box = $('#panels');
    box.replaceChildren();
    box.dataset.teams = String(header.teams.length);
    const line = $('#scoreline');
    line.replaceChildren();
    const need = this.cfg.capturesToWin ?? 1;
    for (const team of header.teams) {
      const c = teamColor(team.color);
      const panel = el('section', `tpanel ${team.id}`);
      for (const node of [panel]) { node.style.setProperty('--team', c.main); node.style.setProperty('--team-soft', c.soft); node.style.setProperty('--team-dark', c.dark); }
      panel.innerHTML = `
        <header class="tp-head">
          <span class="tp-tag"></span>
          <div class="tp-name"><b></b><small></small></div>
          <span class="tp-col" hidden>${svg('basket')}<b></b></span>
          <div class="tp-caps"></div>
        </header>
        <div class="tp-base"><span class="tp-bic">${svg('base', 'base')}</span><div class="bar"><i></i></div><em></em></div>
        <div class="tp-agents"></div>
        <button class="tchat" type="button"></button>`;
      $('.tp-tag', panel).textContent = team.tag;
      $('.tp-name b', panel).textContent = team.name;
      $('.tp-name small', panel).textContent = team.provider === team.name ? '' : team.provider; // "DeepSeek DeepSeek" says nothing twice
      $('.tp-caps', panel).title = `Captures: first to ${need} wins`;
      for (let i = 0; i < need; i++) $('.tp-caps', panel).append(icon('flag', '', 'cap'));
      $('.tp-col', panel).title = 'Petals this team has picked up over the whole match: the third tie-break, after captures and agents still standing';
      $('.tp-base', panel).title = 'Base: the team heals and respawns here, and scores by bringing the flag into it';
      const chat = $('.tchat', panel);
      chat.dataset.key = 'unset';
      chat.addEventListener('click', () => this.toggleHistory(team.id, true));
      for (const a of header.agents.filter(x => x.team === team.id)) $('.tp-agents', panel).append(this._card(a, team));
      box.append(panel);

      const sc = el('span', 'sc');
      sc.style.setProperty('--team', c.main); sc.style.setProperty('--team-dark', c.dark);
      sc.title = team.name;
      sc.append(el('b', null, team.tag));
      for (let i = 0; i < need; i++) sc.append(el('i', 'pip'));
      line.append(sc);

      this.panels.set(team.id, { root: panel, caps: [...panel.querySelectorAll('.cap')], bar: $('.tp-base .bar > i', panel), num: $('.tp-base em', panel), baseRow: $('.tp-base', panel), col: $('.tp-col', panel), colNum: $('.tp-col b', panel), chat, pips: [...sc.querySelectorAll('.pip')], sc, score: 0, standing: true });
    }
    this._slotShell();
    this._histTabs();
    $('#cost-chip').textContent = header.mock ? 'scripted bots · free' : '$0';
    $('#cost-chip').classList.toggle('paid', !header.mock);
    // warm the portrait cache so expression changes do not flicker
    for (const a of header.agents) for (const e of [...EXPRESSIONS, 'avatar']) { const img = new Image(); img.src = this.portrait(a.id, e); }
  }

  portrait(id, expr = 'neutral') {
    return portraitUrl(this.agents[id]?.character, expr);
  }

  _card(a) {
    const card = el('div', 'agent');
    card.dataset.id = a.id;
    card.innerHTML = `
      <div class="face"><img alt=""></div>
      <div class="who">
        <div class="l1"><b class="aid"></b><span class="badges"></span><small class="amodel"></small><span class="fbadge" title="Carrying the flag">${svg('flag')}</span><span class="status"></span></div>
        <div class="hpbar"><i></i><span></span></div>
        <div class="l3"><span class="pet" title="Petals: shots, fences, bridges and fireworks cost petals"></span><span class="moc" title="Mochi: heals"></span><span class="act"></span></div>
      </div>
      <div class="thought" title="A caption from the scripted bot: only spectators see this"></div>`;
    $('.aid', card).textContent = a.id;
    const badges = $('.badges', card);
    if (a.role === 'leader') badges.append(icon('star', 'leader'));
    if (a.speed > 1) badges.append(icon('runner', 'runner: moves two tiles a tick'));
    card.title = `${a.id} · ${a.role === 'leader' ? 'leader' : a.speed > 1 ? 'runner' : 'twin'} · ${a.model}`;
    $('.amodel', card).textContent = shortModel(a.model);
    $('.amodel', card).title = `Model: ${a.model}`;
    $('.face img', card).src = this.portrait(a.id);
    $('.thought', card).append(icon('thought'), el('span', 'tt'));
    $('.thought', card).addEventListener('click', () => card.classList.toggle('open'));
    this.cards.set(a.id, {
      root: card, img: $('.face img', card), status: $('.status', card), hp: $('.hpbar > i', card), hpText: $('.hpbar > span', card),
      pet: $('.pet', card), moc: $('.moc', card), act: $('.act', card), thought: $('.thought', card), thoughtText: $('.thought .tt', card), base: 'neutral', team: a.team,
    });
    return card;
  }

  _slotShell() {
    const s = this.publicSlot;
    s.innerHTML = `<span class="slot-head">${svg('megaphone')}<b>Everyone</b></span><span class="slot-body"></span>`;
    s.title = 'Public chat: every agent can read it. Click for history.';
    s.dataset.key = 'unset';
  }

  // ------------------------------------------------------------ per frame

  /** What agents decided and said, as of frame index `i`. Shown as the tick starts playing. */
  showFrame(i, m) {
    const frame = m.frames[i];
    if (!frame) return;
    this.fi = i;
    $('#tick-num').textContent = frame.tick;
    if (!this.header.mock) $('#cost-chip').textContent = fmtCost(frame.costUsd);

    const dec = Object.fromEntries((frame.decisions ?? []).map(d => [d.agentId, d]));
    for (const [id, c] of this.cards) {
      const d = dec[id];
      c.act.className = 'act';
      c.act.replaceChildren();
      c.act.title = '';
      if (!d) c.act.textContent = i === 0 ? 'ready' : '';
      else if (d.ghost) { c.act.append(icon('ghost'), ' knocked out'); c.act.classList.add('ghost'); }
      else {
        const ok = !d.result || d.result === 'ok';
        const what = describeAction(d);
        if (ACT_ICON[d.action?.type]) c.act.append(icon(ACT_ICON[d.action.type]));
        c.act.append(` ${what.text} `);
        for (const dir of what.dirs) if (DIR[dir]) c.act.append(icon(...DIR[dir])); else c.act.append(String(dir));
        if (!ok) { c.act.append(el('em', null, String(d.result).replace(/^failed:\s*/, ''))); c.act.classList.add('fail'); c.act.title = d.result; }
        if (d.error) { const em = el('em', 'err'); em.append(icon('warn', 'error'), ` ${d.error}`); c.act.append(em); c.act.classList.add('fail'); c.act.title = d.error; }
      }
      const th = m.latestThought(id, i);
      const text = th?.text ?? '';
      c.thought.classList.toggle('empty', !text);
      if (c.thoughtText.textContent !== text) {
        c.thoughtText.textContent = text;
        if (th && th.fi === i) { c.thought.classList.remove('fresh'); void c.thought.offsetWidth; c.thought.classList.add('fresh'); }
      }
    }
    for (const [team, p] of this.panels) this._chat(p.chat, m.latestChat(team, i), i, true);
    this._chat(this.publicSlot, m.latestChat('global', i), i, false);
    if (!$('#history').hidden) this.renderHistory(m, i);
  }

  /** The latest message of one channel: a team's private line, or the public bar. */
  _chat(s, msg, i, isPrivate) {
    const key = msg ? `${msg.fi}:${msg.from}:${msg.text}` : '';
    if (s.dataset.key === key) return;
    s.dataset.key = key;
    const body = isPrivate ? s : $('.slot-body', s);
    body.replaceChildren();
    if (isPrivate) body.append(icon('lock', 'private team chat'));
    if (!msg) {
      body.append(el('span', 'quiet', isPrivate ? 'team chat: nothing yet' : 'nothing said yet'));
      if (isPrivate) s.title = 'Private team chat: only teammates can read it. Click for history.';
      return;
    }
    s.classList.toggle('aud-msg', isAudience(msg));
    if (isAudience(msg)) {
      // typed by a spectator: neutral, never a team's colour or a character's face
      body.append(this.audienceChip(), el('span', 'text', msg.text), el('span', 'when', `t${msg.tick}`));
      s.title = `The audience at tick ${msg.tick}${isPrivate ? `, whispered to ${this.teams[msg.team]?.name ?? 'this team'} only` : ', to everyone'}: ${msg.text}`;
    } else {
      const c = teamColor(this.teams[msg.team]?.color);
      const who = el('b', 'from', msg.from);
      if (msg.ghost) who.append(' ', icon('ghost', 'speaking while knocked out'));
      who.style.color = c.dark;
      if (!isPrivate) {
        const img = el('img', 'mini'); img.alt = ''; img.src = this.portrait(msg.from, 'avatar');
        img.style.background = c.soft; img.style.borderColor = c.main;
        body.append(img);
      }
      body.append(who, el('span', 'text', msg.text), el('span', 'when', `t${msg.tick}`));
      s.title = `${msg.from} at tick ${msg.tick}${isPrivate ? ' (private)' : ''}: ${msg.text}`;
    }
    if (msg.fi === i) { s.classList.remove('fresh'); void s.offsetWidth; s.classList.add('fresh'); }
  }

  /** The label on a message typed by a spectator. */
  audienceChip() {
    const chip = el('span', 'aud');
    chip.append(icon('eye'), 'Audience');
    return chip;
  }

  /** Numbers and status as of the end of a frame. */
  commit(frame, m) {
    const max = this.cfg.maxHp;
    const over = (frame.events ?? []).find(e => e.type === 'game_over');
    const winner = over?.data?.winner ?? (m?.result && m.frames.at(-1) === frame ? m.result.winner : null);
    for (const a of frame.agents) {
      const c = this.cards.get(a.id);
      if (!c) continue;
      this.hp(a.id, a.hp);
      c.pet.replaceChildren(icon('petal', 'petals'), ` ${a.petals}`);
      c.moc.replaceChildren(icon('mochi', 'mochi'), ` ${a.mochi}`);
      c.moc.classList.toggle('none', !a.mochi);
      this._status(c, agentStatus(a));
      c.root.classList.toggle('carrier', !!a.hasFlag);
      c.root.classList.toggle('dead', !a.alive);
      c.root.classList.toggle('stranded', !!a.stranded && a.alive);
      c.base = !a.alive ? 'sad' : a.stranded ? 'shocked' : winner && winner === c.team ? 'happy' : a.hp <= max * 0.3 ? 'angry' : 'neutral';
      if (!this.exprTimers.has(a.id)) c.img.src = this.portrait(a.id, c.base);
    }
    for (const b of frame.bases ?? []) this.baseHp(b.team, b.hp, b);
    for (const [team, p] of this.panels) {
      this.score(team, frame.scores?.[team] ?? 0);
      const got = frame.collected?.[team]; // older replays do not count it
      p.col.hidden = got === undefined || got === null;
      if (!p.col.hidden && p.colNum.textContent !== String(got)) p.colNum.textContent = String(got);
      const mine = frame.agents.filter(a => this.agents[a.id]?.team === team);
      const out = !p.standing && mine.every(a => !a.alive && (a.respawnIn === null || a.respawnIn === undefined));
      p.root.classList.toggle('out', out);
      p.sc.classList.toggle('out', out);
    }
    const f = frame.flag;
    if (f) this.setFlag({ carrier: f.carrier, home: !f.carrier && !f.idle && this._isHome(f, m), gone: false, why: '', whyTeam: null, heat: f.heat ?? 0, heatTeam: f.heatTeam ?? null, idle: f.idle ?? 0 }, true);
    this.overtime(!!frame.overtime, frame.tick);
  }

  _isHome(f, m) {
    const s = m?.frames?.[0]?.flag;
    return s ? s.x === f.x && s.y === f.y : !f.idle;
  }

  _status(c, st) {
    const key = `${st.key}:${st.text}`;
    if (c.status.dataset.k === key) return;
    c.status.dataset.k = key;
    c.status.dataset.s = st.key;
    c.status.replaceChildren();
    if (st.key) c.status.append(icon(STATUS_ICON[st.key]), ` ${st.text}`);
  }

  hp(id, hp) {
    const c = this.cards.get(id);
    if (!c) return;
    const v = clamp(hp / this.cfg.maxHp);
    c.hp.style.width = `${v * 100}%`;
    c.hp.classList.toggle('low', v <= 0.34);
    c.hp.classList.toggle('mid', v > 0.34 && v <= 0.67);
    c.hpText.textContent = Math.max(0, Math.round(hp));
  }

  /** Knocked out mid-tick: `back` = ticks until it respawns, null = out for good, undefined = it is back. */
  out(id, back) {
    const c = this.cards.get(id);
    if (!c) return;
    if (back === undefined) { this._status(c, { key: '', text: '' }); c.root.classList.remove('dead'); return; }
    this._status(c, back === null ? { key: 'out', text: 'out' } : { key: 'back', text: `back in ${back}` });
    c.root.classList.add('dead');
    c.root.classList.remove('carrier', 'stranded');
  }

  baseHp(team, hp, base = null) {
    const p = this.panels.get(team);
    if (!p) return;
    const maxHp = base?.maxHp ?? p.maxHp ?? this.cfg.baseHp ?? 1;
    p.maxHp = maxHp;
    p.standing = base ? base.standing : hp > 0;
    const v = clamp(hp / maxHp);
    p.bar.style.width = `${v * 100}%`;
    p.bar.classList.toggle('low', v <= 0.34);
    p.bar.classList.toggle('mid', v > 0.34 && v <= 0.67);
    p.num.textContent = p.standing ? String(Math.max(0, Math.round(hp))) : 'destroyed';
    p.baseRow.classList.toggle('down', !p.standing);
    if (p.shownHp !== undefined && hp < p.shownHp) { p.baseRow.classList.remove('hit'); void p.baseRow.offsetWidth; p.baseRow.classList.add('hit'); }
    p.shownHp = hp;
  }

  score(team, n) {
    const p = this.panels.get(team);
    if (!p) return;
    const bump = n > p.score;
    p.score = n;
    p.caps.forEach((c, i) => c.classList.toggle('on', i < n));
    p.pips.forEach((c, i) => c.classList.toggle('on', i < n));
    if (bump) { p.root.classList.remove('scored'); void p.root.offsetWidth; p.root.classList.add('scored'); }
  }

  /** The flag line in the centre bar. `partial` updates what is known; a commit passes everything. */
  setFlag(partial, full = false) {
    Object.assign(this.flag, partial);
    if (!full && partial.carrier) this.flag.gone = false;
    const w = flagWords(this.flag, this.cfg, this.agents, this.teams);
    const key = JSON.stringify(w);
    if (key === this.flagKey) return;
    this.flagKey = key;
    const box = $('#flag-state');
    box.replaceChildren();
    box.className = `flag-state ${w.where}`;
    const c = w.team ? teamColor(this.teams[w.team]?.color) : null;
    box.style.setProperty('--team', c?.main ?? 'var(--pink)');
    box.style.setProperty('--team-dark', c?.dark ?? 'var(--ink)');
    box.style.setProperty('--team-soft', c?.soft ?? 'var(--pink-soft)');
    if (w.who) { const img = el('img', 'mini'); img.alt = ''; img.src = this.portrait(w.who, 'avatar'); box.append(img); } else box.append(icon('flag'));
    box.append(el('b', 'ftext', w.text));
    if (w.where === 'ground') box.append(el('span', 'fback', w.back > 0 ? `back to the pavilion in ${w.back}` : 'about to return'));
    if (w.fuse) {
      const fuse = el('span', `fuse${w.fuse.left <= 2 ? ' danger' : ''}`);
      fuse.title = `Fuse: the flag explodes when one team has carried it for ${w.fuse.max} ticks. ${w.fuse.left} left${w.fuseOwner ? ` for ${w.fuseOwner}` : ''}.`;
      fuse.append(icon('fuse', 'fuse'));
      const segs = el('span', 'segs');
      for (let i = 0; i < w.fuse.max; i++) segs.append(el('i', i < w.fuse.left ? 'on' : ''));
      fuse.append(segs, el('b', null, String(w.fuse.left)));
      box.append(fuse);
    }
    this.root.classList.toggle('fuse-danger', !!w.fuse && w.fuse.left <= 2);
  }

  /** Overtime chip: a quiet countdown before it starts, loud once it has. */
  overtime(on = true, tick = null) {
    const chip = $('#ot-chip');
    const start = this.cfg.overtimeStart;
    let text = '', cls = 'ot-chip';
    let detail = '';
    if (on) { text = 'OVERTIME'; detail = ` · bases lose ${this.cfg.overtimeBaseDamage ?? ''} HP a tick`; cls += ' on'; }
    else if (tick !== null && typeof start === 'number' && start - tick <= 8 && start - tick > 0) { text = `overtime in ${start - tick}`; cls += ' soon'; }
    if (chip.dataset.t !== text) {
      chip.dataset.t = text;
      chip.className = cls;
      chip.replaceChildren();
      if (text) chip.append(icon('timer'), el('span', 'ot-word', ` ${text}`));
      if (detail) chip.append(el('span', 'ot-detail', detail));
      chip.title = on ? `Overtime: every base loses ${this.cfg.overtimeBaseDamage ?? ''} HP each tick until the match is decided` : '';
    }
    this.root.classList.toggle('overtime', !!on);
  }

  /** Show an expression portrait; `secs` 0 keeps it until the next commit. */
  expr(id, name, secs) {
    const c = this.cards.get(id);
    if (!c) return;
    clearTimeout(this.exprTimers.get(id));
    this.exprTimers.delete(id);
    c.img.src = this.portrait(id, name);
    c.root.classList.remove('react'); void c.root.offsetWidth; c.root.classList.add('react');
    if (secs > 0) this.exprTimers.set(id, setTimeout(() => { this.exprTimers.delete(id); c.img.src = this.portrait(id, c.base); }, secs * 1000));
    else c.base = name;
  }

  /** Live match, caught up: the agents are choosing their next action. */
  waiting(on, frame) {
    if (!!on === !!this.isWaiting) return;
    this.isWaiting = !!on;
    $('#centre').classList.toggle('waiting', !!on);
    for (const [id, c] of this.cards) {
      if (this.exprTimers.has(id)) continue;
      const alive = frame?.agents.find(a => a.id === id)?.alive;
      c.img.src = this.portrait(id, on && alive && c.base === 'neutral' ? 'thinking' : c.base);
    }
  }

  resetExpr() {
    for (const t of this.exprTimers.values()) clearTimeout(t);
    this.exprTimers.clear();
  }

  // ------------------------------------------------------------ callouts

  banner(b) {
    if (b.minor && (this.bannerNow || this.bannerQueue.length)) return; // small moments never queue behind big ones
    this.bannerQueue.push({ ...b, fi: this.fi ?? 0 });
    if (this.bannerQueue.length > 4) this.bannerQueue.splice(0, this.bannerQueue.length - 4);
    this._nextBanner();
  }

  clearBanners() {
    this.bannerQueue.length = 0;
    this.bannerNow = null;
    clearTimeout(this.bannerTimer);
    $('#banners').replaceChildren();
  }

  /** One callout at a time. A callout that others are waiting behind gives way sooner, and one that has
   *  fallen more than a tick behind the action is dropped (unless it is a big one). */
  _nextBanner() {
    const now = performance.now();
    const cur = this.bannerNow;
    if (cur) {
      if (!this.bannerQueue.length) return;
      const due = cur.t0 + (cur.big ? 1500 : 900);
      clearTimeout(this.bannerTimer);
      this.bannerTimer = setTimeout(() => this._endBanner(), Math.max(0, Math.min(due, cur.t0 + cur.hold) - now));
      return;
    }
    let b = this.bannerQueue.shift();
    while (b && !b.big && b.fi < (this.fi ?? 0) - 1) b = this.bannerQueue.shift();
    if (!b) return;
    const n = el('div', `banner ${b.kind ?? ''}${b.big ? ' big' : ''}`);
    const c = b.team ? teamColor(this.teams[b.team]?.color) : null;
    if (c) { n.style.setProperty('--accent', c.main); n.style.setProperty('--accent-soft', c.soft); }
    const text = el('div', 'btext');
    text.append(el('b', null, b.title), el('span', null, b.sub ?? ''));
    const medal = el('span', 'bicon');
    medal.append(icon(b.icon ?? 'blossom'));
    n.append(medal, text);
    for (let i = 0; i < 5; i++) { const p = el('i', 'bpetal'); p.style.setProperty('--i', i); n.append(p); }
    $('#banners').append(n);
    const hold = b.big ? 2800 : b.minor ? 1200 : 1900;
    this.bannerNow = { node: n, t0: now, hold, big: !!b.big };
    this.bannerTimer = setTimeout(() => this._endBanner(), hold);
    if (this.bannerQueue.length) this._nextBanner();
  }

  _endBanner() {
    const cur = this.bannerNow;
    if (!cur) return;
    cur.node.classList.add('out');
    setTimeout(() => cur.node.remove(), 280);
    this.bannerNow = null;
    this._nextBanner();
  }

  // ------------------------------------------------------------ transport

  transport(m) {
    const last = Math.max(0, m.frames.length - 1);
    const scrub = $('#scrub');
    if (Number(scrub.max) !== last) scrub.max = last;
    if (!m.scrubbing) scrub.value = m.cur;
    scrub.style.setProperty('--p', last ? `${(m.cur / last) * 100}%` : '0%');
    const lastTick = m.frames.at(-1)?.tick ?? 0;
    $('#tick-label').textContent = `${m.frames[m.cur]?.tick ?? 0} / ${lastTick}${m.live ? '+' : ''}`;
    const play = $('#b-play');
    if (play.dataset.state !== String(m.playing)) { play.dataset.state = String(m.playing); play.replaceChildren(icon(m.playing ? 'pause' : 'play')); }
    play.classList.toggle('on', m.playing);
    const liveBtn = $('#b-live');
    liveBtn.hidden = !m.live;
    liveBtn.classList.toggle('on', m.live && m.follow && m.playing);
    $('#b-result').hidden = !m.resultSeen || m.live; // no spoilers before the end has been watched
    // A match with no thoughts (LLM agents write none) gets no Thoughts tab.
    const thoughtsTab = $('#hist-tabs .tab[data-tab="thoughts"]');
    if (thoughtsTab && thoughtsTab.hidden !== !m.hasThoughts) {
      thoughtsTab.hidden = !m.hasThoughts;
      $('#b-history').title = m.hasThoughts ? 'Chat, thought and event history (H)' : 'Chat and event history (H)';
      if (!m.hasThoughts && this.histTab === 'thoughts') this.toggleHistory('global', !$('#history').hidden);
    }
    const exp = $('#b-export');
    exp.setAttribute('aria-disabled', String(!!m.live));
    exp.classList.toggle('off', !!m.live);
    exp.title = m.live ? 'Export video: available once the match has finished' : 'Export video';
    if (this.marksFor !== m.marksKey) { this.marksFor = m.marksKey; this._marks(m); }
    this.actions.live?.(m);
  }

  /** Ticks on the scrub bar: captures (in the team's colour), fallen bases and the start of overtime. */
  _marks(m) {
    const box = $('#marks');
    box.replaceChildren();
    const last = Math.max(1, m.frames.length - 1);
    m.frames.forEach((f, i) => {
      for (const e of f.events ?? []) {
        if (e.type !== 'capture' && e.type !== 'base_destroyed' && e.type !== 'overtime') continue;
        const mark = el('i', `mark ${e.type}`);
        mark.style.left = `${(i / last) * 100}%`;
        mark.title = e.text || e.type;
        const team = e.data?.team;
        if (team) mark.style.setProperty('--team', teamColor(this.teams[team]?.color).main);
        box.append(mark);
      }
    });
  }

  // ------------------------------------------------------------ history drawer

  _histTabs() {
    const tabs = $('#hist-tabs');
    tabs.replaceChildren();
    const defs = [...this.header.teams.map(t => [t.id, t.name, 'lock', teamColor(t.color)]), ['global', 'Public', 'megaphone'], ['thoughts', 'Thoughts', 'thought'], ['events', 'Events', '']];
    for (const [key, label, ic, c] of defs) {
      const b = el('button', 'tab');
      if (ic) b.append(icon(ic, ic === 'lock' ? 'private' : ''), ' ');
      b.append(label);
      if (c) b.style.setProperty('--team-dark', c.dark);
      b.type = 'button'; b.dataset.tab = key;
      b.addEventListener('click', () => this.toggleHistory(key, true));
      tabs.append(b);
    }
    if (!defs.some(d => d[0] === this.histTab)) this.histTab = 'global';
  }

  toggleHistory(tab, open) {
    const h = $('#history');
    if (tab) this.histTab = tab;
    h.hidden = !open;
    $('#b-history').classList.toggle('on', open);
    for (const b of h.querySelectorAll('.tab')) b.classList.toggle('on', b.dataset.tab === this.histTab);
    if (open) this.actions.refreshHistory();
  }

  renderHistory(m, i) {
    const list = $('#hist-list');
    const tab = this.histTab;
    const rows = [];
    if (tab === 'events') {
      for (let f = 1; f <= i; f++) for (const e of m.frames[f].events ?? []) if (e.text) rows.push({ fi: f, tick: m.frames[f].tick, who: '', text: e.text, team: null });
    } else if (tab === 'thoughts') {
      for (let f = 1; f <= i; f++) for (const d of m.frames[f].decisions ?? []) if (d.thought?.trim()) rows.push({ fi: f, tick: m.frames[f].tick, who: d.agentId, ghost: d.ghost, text: d.thought, team: this.agents[d.agentId]?.team });
    } else {
      for (const msg of m.chatLog(tab)) if (msg.fi <= i) rows.push({ fi: msg.fi, tick: msg.tick, who: msg.from, ghost: msg.ghost, text: msg.text, team: msg.team });
    }
    const key = `${tab}:${rows.length}:${i}`;
    if (list.dataset.key === key) return;
    list.dataset.key = key;
    list.replaceChildren();
    if (!rows.length) { list.append(el('p', 'dim empty', 'Nothing yet.')); return; }
    for (const r of rows.slice(-300)) {
      const row = el('button', 'hrow');
      row.type = 'button';
      const c = r.team ? teamColor(this.teams[r.team]?.color) : null;
      row.append(el('span', 'ht', `t${r.tick}`));
      if (r.who === AUDIENCE) row.append(this.audienceChip());
      else if (r.who) { const w = el('b', null, r.who); if (c) w.style.color = c.dark; if (r.ghost) w.append(' ', icon('ghost', 'while knocked out')); row.append(w); }
      row.append(el('span', 'hx', r.text));
      row.addEventListener('click', () => this.actions.goto(r.fi));
      list.append(row);
    }
    list.scrollTop = list.scrollHeight;
  }

  // ------------------------------------------------------------ veils (teams, drafting, result, errors)

  hideVeil() { const v = $('#veil'); v.hidden = true; v.replaceChildren(); v.dataset.kind = ''; }
  veilKind() { const v = $('#veil'); return v.hidden ? '' : v.dataset.kind; }

  _veil(kind, card) {
    const v = $('#veil');
    v.replaceChildren(card);
    v.dataset.kind = kind;
    v.hidden = false;
    return card;
  }

  showMessage(title, text, { spinner = false, back = false } = {}) {
    const card = el('div', 'vcard small');
    if (spinner) { const sp = el('div', 'spinner'); for (let i = 0; i < 5; i++) sp.append(el('i')); card.append(sp); }
    card.append(el('h2', null, title));
    if (text) card.append(el('p', 'dim', text));
    if (back) { const a = el('a', 'btn', 'Back to the lobby'); a.href = '#/'; card.append(a); }
    this._veil('message', card);
  }

  showIntro(m, { onStart, live }) {
    const h = this.header, cfg = this.cfg;
    const card = el('div', `vcard intro n${h.teams.length}`);
    card.append(el('h2', null, 'The teams'));
    const text = v => String(v ?? '').trim();
    const need = cfg.capturesToWin ?? 1;
    card.append(el('p', 'dim', `Capture the flag: carry it from the pavilion in the middle into your own base. First team to ${need} capture${need === 1 ? '' : 's'} wins. Each team is a leader and a partner: a twin of the leader, or a fast runner that moves two tiles a tick.`));
    const row = el('div', 'intro-row');
    for (const team of h.teams) {
      const c = teamColor(team.color);
      const leader = h.agents.find(a => a.team === team.id && a.role === 'leader');
      const partner = h.agents.find(a => a.team === team.id && a.role === 'partner');
      const p = el('section', 'draft');
      p.style.setProperty('--team', c.main); p.style.setProperty('--team-soft', c.soft); p.style.setProperty('--team-dark', c.dark);
      const head = el('div', 'draft-head');
      const faces = el('div', 'faces');
      for (const a of [leader, partner]) if (a) { const img = el('img'); img.alt = a.id; img.src = this.portrait(a.id, a === leader ? 'thinking' : 'neutral'); faces.append(img); }
      const title = el('div', 'draft-title');
      title.append(el('b', null, team.name), el('small', null, `${team.provider} · ${CORNER[team.id] ?? team.id} corner`));
      const why = text(team.draft?.thought), brief = text(team.draft?.briefing);
      const kind = team.draft?.pick === 'runner' ? 'runner' : 'twin';
      // Only a leader that actually briefed its partner "picked" it; otherwise just say what the partner is.
      const pick = el('span', 'pick', brief ? `picked a ${kind}` : `${kind} partner`);
      head.append(faces, title, pick);
      p.append(head);
      const models = el('dl', 'models');
      const mdl = (a, fallback) => { const dd = el('dd', null, shortModel(a?.model ?? fallback)); dd.title = a?.model ?? fallback ?? ''; return dd; };
      models.append(el('dt', null, `${leader?.id ?? ''} leader`), mdl(leader, team.leaderModel), el('dt', null, `${partner?.id ?? ''} ${kind}`), mdl(partner, team.partnerModel));
      p.append(models);
      if (team.draft?.error) p.append(el('p', 'draft-error', `Draft failed, defaults used: ${team.draft.error}`));
      // Empty text means there is nothing to show: no heading, no empty box.
      if (why && brief) { p.append(el('h3', null, 'Why')); p.append(el('p', 'draft-thought', why)); }
      else if (why) p.append(el('p', 'draft-note', why)); // a note with no briefing, e.g. the organiser fixed the partner
      if (brief) { p.append(el('h3', null, 'Briefing to the partner')); p.append(el('p', 'draft-brief', brief)); }
      row.append(p);
    }
    card.append(row);
    const foot = el('div', 'vfoot');
    foot.append(el('span', 'dim', `${h.preset} preset · seed ${h.seed}${h.mock ? ' · scripted bots' : ''}`));
    const btn = el('button', 'btn primary', live ? 'Watch live' : m.cur > 0 ? 'Close' : 'Watch the match');
    btn.type = 'button';
    btn.addEventListener('click', onStart);
    foot.append(btn);
    card.append(foot);
    this._veil('intro', card);
    btn.focus();
  }

  showResult(m, { onReplay, onClose, onExport }) {
    const h = this.header;
    const card = el('div', 'vcard result');
    const r = m.result;
    const team = r && r.winner !== 'draw' ? this.teams[r.winner] : null;
    const c = team ? teamColor(team.color) : null;
    if (c) { card.style.setProperty('--team', c.main); card.style.setProperty('--team-soft', c.soft); card.style.setProperty('--team-dark', c.dark); }
    const faces = el('div', 'faces big');
    for (const a of h.agents) {
      if (team && a.team !== team.id) continue;
      if (!team && a.role !== 'leader') continue;
      const img = el('img'); img.alt = a.id; img.src = this.portrait(a.id, team ? 'happy' : 'neutral');
      const tc = teamColor(this.teams[a.team]?.color);
      img.style.borderColor = tc.main; img.style.background = tc.soft;
      faces.append(img);
    }
    card.append(faces);
    card.append(el('h2', null, !r ? 'Match stopped' : team ? `${team.name} wins` : 'Draw'));
    if (r?.reason) card.append(el('p', 'reason', r.reason));
    if (m.error) card.append(el('p', 'draft-error', m.error));

    // every team, best first: rank, captures, agents standing, petals collected, base
    const last = m.frames.at(-1);
    const need = this.cfg.capturesToWin ?? 1;
    const rows = standingRows(m, h);
    const ranked = rows.some(x => x.rank), counted = rows.some(x => x.collected !== null);
    const table = el('div', `standings${ranked ? '' : ' unranked'}${counted ? '' : ' uncounted'}`);
    table.setAttribute('role', 'table');
    table.style.setProperty('--need', String(Math.max(need, ...rows.map(x => x.captures))));
    const head = el('div', 'st-row st-head');
    head.setAttribute('role', 'row');
    for (const [cls, label, tip] of [['st-rank', '#', ''], ['st-name', 'Team', ''], ['st-caps', 'Captures', 'Flags carried home: the first thing teams are ranked by'], ['st-who', 'Standing', 'Agents still standing at the end: the second tie-break'], ['st-col', 'Collected', 'Petals picked up over the whole match: the third tie-break'], ['st-base', 'Base', 'Base hit points left: the fourth tie-break']]) {
      const th = el('span', cls, label); th.setAttribute('role', 'columnheader'); if (tip) th.title = tip; head.append(th);
    }
    table.append(head);
    for (const x of rows) {
      const t = x.team, tc = teamColor(t.color);
      const row = el('div', `st-row${x.won ? ' won' : ''}`);
      row.setAttribute('role', 'row');
      row.style.setProperty('--team', tc.main); row.style.setProperty('--team-soft', tc.soft); row.style.setProperty('--team-dark', tc.dark);
      const name = el('div', 'st-name');
      const nm = el('b', null, t.name);
      if (x.won) nm.append(' ', icon('trophy', 'winner'));
      const mdl = el('small', null, x.models.join(' · '));
      mdl.title = h.agents.filter(a => a.team === t.id).map(a => `${a.id}: ${a.model}`).join('\n');
      name.append(nm, mdl);
      const caps = el('div', 'st-caps');
      for (let i = 0; i < Math.max(need, x.captures); i++) caps.append(icon('flag', '', i < x.captures ? 'cap on' : 'cap'));
      caps.append(el('span', null, String(x.captures)));
      const who = el('div', 'st-who', `${x.survivors} of ${x.size}`);
      const col = el('div', 'st-col');
      if (x.collected !== null) col.append(icon('basket'), ` ${x.collected}`);
      const bcell = el('div', 'st-base');
      bcell.append(icon('base', 'base'));
      if (x.standing) {
        const bar = el('div', 'bar'); const fill = el('i'); fill.style.width = `${clamp(x.baseHp / (x.baseMax || 1)) * 100}%`; bar.append(fill);
        bcell.append(bar, el('span', null, String(x.baseHp)));
      } else bcell.append(el('span', 'down', 'destroyed'));
      row.append(el('div', 'st-rank', x.rank ? String(x.rank) : ''), name, caps, who, col, bcell);
      for (const cell of row.children) cell.setAttribute('role', 'cell');
      table.append(row);
    }
    card.append(table);

    const stats = el('div', 'stats');
    const stat = (k, v) => { const s = el('div', 'stat'); s.append(el('b', null, v), el('small', null, k)); stats.append(s); };
    stat('ticks', String(r?.ticks ?? last?.tick ?? 0));
    stat('cost', h.mock ? 'free' : fmtCost(m.usage?.costUsd ?? last?.costUsd ?? 0));
    stat('LLM calls', String(m.usage?.calls ?? 0));
    card.append(stats);
    const by = Object.entries(m.usage?.byModel ?? {});
    if (by.length) {
      const usage = el('table', 'usage');
      const cached = by.some(([, u]) => typeof u.cachedTokens === 'number');
      usage.innerHTML = `<thead><tr><th>Model</th><th>Calls</th><th>Prompt tok.</th>${cached ? '<th title="Prompt tokens read from the provider\'s cache, billed at a fraction">of which cached</th>' : ''}<th>Completion tok.</th><th>Cost</th></tr></thead>`;
      const tb = el('tbody');
      for (const [model, u] of by) {
        const tr = el('tr');
        tr.append(el('td', null, shortModel(model)), el('td', null, String(u.calls)), el('td', null, (u.promptTokens ?? 0).toLocaleString()), ...(cached ? [el('td', null, typeof u.cachedTokens === 'number' ? `${u.cachedTokens.toLocaleString()}${u.promptTokens ? ` (${Math.round((u.cachedTokens / u.promptTokens) * 100)}%)` : ''}` : '')] : []), el('td', null, (u.completionTokens ?? 0).toLocaleString()), el('td', null, fmtCost(u.costUsd)));
        tb.append(tr);
      }
      usage.append(tb);
      card.append(usage);
    }
    const foot = el('div', 'vfoot');
    const back = el('a', 'btn', 'Lobby'); back.href = '#/';
    const again = el('button', 'btn', 'Watch again'); again.type = 'button'; again.addEventListener('click', onReplay);
    const close = el('button', 'btn primary', 'Look at the board'); close.type = 'button'; close.addEventListener('click', onClose);
    const exp = el('button', 'btn'); exp.type = 'button'; exp.append(icon('video'), ' Export video'); exp.addEventListener('click', onExport);
    foot.append(back, again, exp, close);
    card.append(foot);
    this._veil('result', card);
    close.focus();
  }
}
