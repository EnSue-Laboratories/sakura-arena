// The HUD as the video export draws it. With 5 to 8 teams the panels stand in a column down each side, scaled to fit. HTML is not part of a WebGL capture,
// so this paints the essentials onto the recording canvas with the 2D API:
// a panel per team in its corner, the centre bar (tick, captures, flag and
// fuse, overtime), public chat, callouts, name plates, base / gate / flag
// labels, floating numbers and the result card. Everything is laid out for
// 1920x1080 and scaled for other sizes; all timing uses scene time, never
// the wall clock, so frames come out the same however long they take to draw.

import * as THREE from 'three';
import { svg, ICON_NAMES } from './icons.js';
import { describeAction, agentStatus, flagWords, standingRows, isAudience, ACT_ICON, DIR, STATUS_ICON } from './hud.js';
import { teamColor, fmtCost, clamp, ease, agentName, isNamed, agentKind, agentModel, KIND_ICON } from './util.js';

const W = 1920, H = 1080;
const C = {
  ink: '#5a2946', soft: '#8c5f7b', faint: '#b693a8', paper: 'rgba(255,255,255,0.9)', line: 'rgba(226,132,170,0.5)',
  pink: '#ff6fa3', pinkDeep: '#e44b86', pinkSoft: '#ffe1ec', good: '#1fa56b', warn: '#f08a24', bad: '#e8425f', water: '#2f9fd6',
  aud: '#3f3a4a', audSoft: '#ecebf0',
};
const EXPRESSIONS = ['neutral', 'happy', 'angry', 'shocked', 'sad', 'smug', 'thinking', 'avatar'];
const PW = 350, TOP = 96, EDGE = 20, BAR_H = 64, AGENT_H = 70, THOUGHT_H = 24, CHAT_H = 50;
const PGAP = 8; // between stacked panels
const STATUS_COL = { 'in pond': ['#136f9e', '#d7f0fb'], hidden: ['#2c7a35', '#dcf3d8'], out: ['#6f5568', '#ece3ea'], back: ['#6f5568', '#ece3ea'] };

const loadImage = url => new Promise((ok, fail) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => fail(new Error(`could not load ${url}`)); im.src = url; });

export class ExportHud {
  /** Screen margins the HUD covers, for the camera fit (in output pixels). */
  insets(scale) {
    const side = (PW * this.panelScale() + 34) * scale;
    return { top: TOP * scale, bottom: (BAR_H + EDGE + 18) * scale, left: side, right: side };
  }

  /** Five to eight teams: how much the stacked panels shrink so that the taller column fits the frame. */
  panelScale() {
    if (!this.many) return 1;
    const c = this.hud.columns, n = Math.max(1, c?.west.length ?? 4, c?.east.length ?? 4);
    return Math.min(1, (H - TOP - EDGE - (n - 1) * PGAP) / (n * this.panelH));
  }

  constructor({ header, match, world, hud, width }) {
    this.header = header; this.cfg = header.config; this.m = match; this.w = world; this.hud = hud;
    this.s = width / W;
    this.font = getComputedStyle(document.body).fontFamily;
    this.teams = Object.fromEntries(header.teams.map(t => [t.id, { ...t, c: teamColor(t.color) }]));
    this.agents = header.agents;
    this.agentById = Object.fromEntries(header.agents.map(a => [a.id, a]));
    this.st = Object.fromEntries(header.agents.map(a => [a.id, { hp: header.config.maxHp, petals: 0, mochi: 0, alive: true, status: { key: '', text: '' }, carrier: false, stranded: false, act: null, thought: '', base: 'neutral', expr: null, exprUntil: 0 }]));
    this.ts = Object.fromEntries(header.teams.map(t => [t.id, { score: 0, hp: header.config.baseHp ?? 0, maxHp: header.config.baseHp ?? 1, standing: true, out: false, chat: null, collected: null, scoredAt: -9, hitAt: -9 }]));
    this.many = header.teams.length > 4;
    this.thoughts = match.hasThoughts && !this.many; // stacked panels have no room for the bots' captions
    this.panelH = 12 + 40 + 28 + 2 * (AGENT_H + (this.thoughts ? THOUGHT_H : 0)) + CHAT_H + 14;
    this.publicMsg = null;
    this.flag = { carrier: null, home: true, gone: false, heat: 0, heatTeam: null, idle: 0 };
    this.ot = { on: false, soon: 0 };
    this.tick = 0; this.cost = 0;
    this.queue = []; this.banner_ = null;
    this.result = null;
    this.icons = new Map(); this.tinted = new Map(); this.images = new Map();
    this.v = new THREE.Vector3();
  }

  async preload() {
    const jobs = [];
    for (const name of ICON_NAMES) {
      const markup = svg(name).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" ');
      jobs.push(loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`).then(im => this.icons.set(name, im)));
    }
    // A guest's own picture that cannot be loaded must not stop the export: that agent falls back to its character's portraits.
    await Promise.all(this.agents.map(a => {
      const own = this.hud.ownPic(a.id);
      return own ? loadImage(own).then(im => this.images.set(own, im), () => this.hud.noPic.add(a.id)) : null;
    }));
    for (const a of this.agents) for (const e of EXPRESSIONS) {
      const url = this.hud.portrait(a.id, e);
      if (!this.images.has(url)) { this.images.set(url, null); jobs.push(loadImage(url).then(im => this.images.set(url, im))); }
    }
    await Promise.all(jobs);
  }

  // ------------------------------------------------------------ state (mirrors what the live HUD shows)

  /** Decisions, thoughts and chat as tick `i` starts. */
  frameStart(i) {
    const m = this.m, frame = m.frames[i];
    this.fi = i;
    this.tick = frame.tick;
    this.cost = frame.costUsd ?? 0;
    const dec = Object.fromEntries((frame.decisions ?? []).map(d => [d.agentId, d]));
    for (const a of this.agents) {
      const st = this.st[a.id], d = dec[a.id];
      if (!d) st.act = i === 0 ? { text: 'ready' } : null;
      else if (d.ghost) st.act = { icon: 'ghost', text: 'knocked out', ghost: true };
      else {
        const what = describeAction(d);
        const ok = !d.result || d.result === 'ok';
        st.act = { icon: ACT_ICON[d.action?.type], text: what.text, dirs: what.dirs, fail: d.error ? d.error : ok ? '' : String(d.result).replace(/^failed:\s*/, '') };
      }
      st.thought = m.latestThought(a.id, i)?.text ?? '';
    }
    for (const t of this.header.teams) this.ts[t.id].chat = m.latestChat(t.id, i);
    this.publicMsg = m.latestChat('global', i);
  }

  /** Numbers and status at the end of a frame. */
  commit(frame) {
    const max = this.cfg.maxHp;
    const over = (frame.events ?? []).find(e => e.type === 'game_over');
    const winner = over?.data?.winner ?? null;
    for (const a of frame.agents) {
      const st = this.st[a.id];
      if (!st) continue;
      st.hp = a.hp; st.petals = a.petals; st.mochi = a.mochi; st.alive = a.alive; st.carrier = !!a.hasFlag; st.stranded = !!a.stranded && a.alive;
      st.status = agentStatus(a);
      const team = this.agentById[a.id]?.team;
      st.base = !a.alive ? 'sad' : a.stranded ? 'shocked' : winner && winner === team ? 'happy' : a.hp <= max * 0.3 ? 'angry' : 'neutral';
    }
    for (const b of frame.bases ?? []) { const t = this.ts[b.team]; if (t) { t.hp = b.hp; t.maxHp = b.maxHp; t.standing = b.standing; } }
    for (const t of this.header.teams) {
      const ts = this.ts[t.id];
      ts.score = frame.scores?.[t.id] ?? 0;
      ts.collected = frame.collected?.[t.id] ?? null; // older replays do not count it
      const mine = frame.agents.filter(a => this.agentById[a.id]?.team === t.id);
      ts.out = !ts.standing && mine.every(a => !a.alive && (a.respawnIn === null || a.respawnIn === undefined));
    }
    const f = frame.flag, home = this.m.frames[0]?.flag;
    if (f) this.flag = { why: '', whyTeam: null, carrier: f.carrier, home: !f.carrier && !f.idle && (!home || (home.x === f.x && home.y === f.y)), gone: false, heat: f.heat ?? 0, heatTeam: f.heatTeam ?? null, idle: f.idle ?? 0 };
    const start = this.cfg.overtimeStart;
    this.ot = { on: !!frame.overtime, soon: !frame.overtime && typeof start === 'number' && start - frame.tick <= 8 && start - frame.tick > 0 ? start - frame.tick : 0 };
  }

  hp(id, v) { if (this.st[id]) this.st[id].hp = v; }
  expr(id, name, secs) {
    const st = this.st[id];
    if (!st) return;
    if (secs > 0) { st.expr = name; st.exprUntil = this.w.time + secs; } else { st.base = name; st.expr = null; }
  }
  banner(b) {
    if (b.minor && (this.banner_ || this.queue.length)) return;
    this.queue.push({ ...b, fi: this.fi ?? 0 }); if (this.queue.length > 4) this.queue.splice(0, this.queue.length - 4);
  }
  baseHp(team, hp) { const t = this.ts[team]; if (!t) return; if (hp < t.hp) t.hitAt = this.w.time; t.hp = hp; if (hp <= 0) t.standing = false; }
  score(team, n) { const t = this.ts[team]; if (!t) return; if (n > t.score) t.scoredAt = this.w.time; t.score = n; }
  setFlag(partial) { Object.assign(this.flag, partial); if (partial.carrier) this.flag.gone = false; }
  out(id, back) {
    const st = this.st[id];
    if (!st) return;
    if (back === undefined) { st.status = { key: '', text: '' }; st.alive = true; return; }
    st.status = back === null ? { key: 'out', text: 'out' } : { key: 'back', text: `back in ${back}` };
    st.alive = false; st.carrier = false; st.stranded = false;
  }
  overtime(on = true) { this.ot = { on, soon: 0 }; }
  showResult() { this.result = { t0: this.w.time }; }

  // ------------------------------------------------------------ drawing helpers

  f(ctx, size, weight = 700, italic = false) { ctx.font = `${italic ? 'italic ' : ''}${weight} ${size}px ${this.font}`; }

  fit(ctx, str, maxW) {
    str = String(str ?? '');
    if (ctx.measureText(str).width <= maxW) return str;
    let lo = 0, hi = str.length;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ctx.measureText(`${str.slice(0, mid)}…`).width <= maxW) lo = mid; else hi = mid - 1; }
    return `${str.slice(0, lo).trimEnd()}…`;
  }

  /** Word-wraps to `maxW`; `indent` shortens the first line (for text that follows a name). */
  wrap(ctx, str, maxW, maxLines, indent = 0) {
    const lines = [];
    let line = '';
    const full = maxW;
    maxW = full - indent;
    const push = () => { lines.push(line); line = ''; maxW = full; };
    for (const word of String(str ?? '').split(/\s+/)) {
      if (!word) continue;
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width <= maxW) { line = test; continue; }
      if (line) push();
      // a single word wider than the line (or unspaced CJK): break it by characters
      let rest = word;
      while (ctx.measureText(rest).width > maxW && rest.length > 1) {
        let n = rest.length;
        while (n > 1 && ctx.measureText(rest.slice(0, n)).width > maxW) n--;
        lines.push(rest.slice(0, n)); rest = rest.slice(n);
      }
      line = rest;
    }
    if (line) push();
    if (lines.length > maxLines) {
      const kept = lines.slice(0, maxLines);
      kept[maxLines - 1] = this.fit(ctx, `${kept[maxLines - 1]} ${lines[maxLines]}`, maxW - 2).replace(/…?$/, '…');
      return kept;
    }
    return lines;
  }

  icon(ctx, name, color, x, y, size) {
    const key = `${name}|${color}`;
    let c = this.tinted.get(key);
    if (!c) {
      const im = this.icons.get(name);
      if (!im) return;
      c = document.createElement('canvas'); c.width = c.height = 96;
      const g = c.getContext('2d');
      g.drawImage(im, 0, 0, 96, 96);
      g.globalCompositeOperation = 'source-in';
      g.fillStyle = color; g.fillRect(0, 0, 96, 96);
      this.tinted.set(key, c);
    }
    ctx.drawImage(c, x, y, size, size);
  }

  panel(ctx, x, y, w, h, r, { fill = C.paper, stroke = C.line, lineWidth = 1.5, shadow = true, dash = null } = {}) {
    ctx.save();
    ctx.beginPath(); ctx.roundRect(x, y, w, h, r);
    if (shadow) { ctx.shadowColor = 'rgba(200,90,135,0.2)'; ctx.shadowBlur = 20 * this.s; ctx.shadowOffsetY = 6 * this.s; }
    ctx.fillStyle = fill; ctx.fill();
    ctx.shadowColor = 'transparent';
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineWidth; if (dash) ctx.setLineDash(dash); ctx.stroke(); }
    ctx.restore();
  }

  pill(ctx, text, x, y, { size = 13, fg = C.ink, bg = '#efe3ea', padX = 9, h = 22, align = 'left', weight = 800, iconName = '' } = {}) {
    this.f(ctx, size, weight);
    const iw = iconName ? size + 4 : 0;
    const w = ctx.measureText(text).width + padX * 2 + iw;
    const x0 = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
    ctx.fillStyle = bg; ctx.beginPath(); ctx.roundRect(x0, y, w, h, h / 2); ctx.fill();
    if (iconName) this.icon(ctx, iconName, fg, x0 + padX - 1, y + (h - size) / 2 - 0.5, size + 1);
    ctx.fillStyle = fg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(text, x0 + padX + iw, y + h / 2 + 1);
    return w;
  }

  /** The charcoal "Audience" label on a message typed by a spectator. Returns its width. */
  audience(ctx, x, cy, size = 14) {
    const h = size + 9;
    this.f(ctx, size, 800);
    const w = ctx.measureText('Audience').width + size + 18;
    ctx.fillStyle = C.aud; ctx.beginPath(); ctx.roundRect(x, cy - h / 2, w, h, h / 2); ctx.fill();
    this.icon(ctx, 'eye', '#fff', x + 6, cy - (size + 2) / 2, size + 2);
    ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.fillText('Audience', x + size + 11, cy + 1);
    return w;
  }

  face(ctx, id, expr, cx, cy, r, c, { gray = false, avatar = false } = {}) {
    const own = this.hud.ownPic(id); // its own picture is shown whole (centre crop), whatever the expression
    const im = this.images.get(own ?? this.hud.portrait(id, avatar ? 'avatar' : expr));
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = c.soft; ctx.fill();
    ctx.clip();
    if (im) {
      if (gray) ctx.filter = 'grayscale(0.75)';
      if (own) { const side = Math.min(im.width, im.height); ctx.drawImage(im, (im.width - side) / 2, (im.height - side) / 2, side, side, cx - r, cy - r, r * 2, r * 2); }
      else if (avatar) ctx.drawImage(im, cx - r, cy - r, r * 2, r * 2);
      else { const sw = im.width / 1.5; ctx.drawImage(im, (im.width - sw) / 2, im.height * 0.1, sw, sw, cx - r, cy - r, r * 2, r * 2); } // same crop as the cards
    }
    ctx.restore();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.strokeStyle = c.main; ctx.lineWidth = Math.max(2.5, r * 0.07); ctx.stroke();
  }

  project(x, y, z) {
    this.v.set(x, y, z).project(this.w.camera);
    return [(this.v.x * 0.5 + 0.5) * W, (-this.v.y * 0.5 + 0.5) * H];
  }

  // ------------------------------------------------------------ frame

  /** The pink sky behind the island (the page draws it in CSS; the 3D canvas itself is transparent). Output pixels. */
  drawSky(ctx, w, h) {
    if (!this.sky || this.sky.width !== w || this.sky.height !== h) {
      const paint = (stops, glows) => {
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const g = c.getContext('2d');
        const lin = g.createLinearGradient(0, 0, 0, h);
        stops.forEach(([at, col]) => lin.addColorStop(at, col));
        g.fillStyle = lin; g.fillRect(0, 0, w, h);
        for (const [cx, cy, rx, ry, rgb, a] of glows) {
          g.save(); g.translate(cx * w, cy * h); g.scale(rx * w, ry * h);
          const rad = g.createRadialGradient(0, 0, 0, 0, 0, 1);
          rad.addColorStop(0, `rgba(${rgb},${a})`); rad.addColorStop(0.7, `rgba(${rgb},0)`);
          g.fillStyle = rad; g.fillRect(-1, -1, 2, 2); g.restore();
        }
        return c;
      };
      this.sky = paint([[0, '#ffc7dd'], [0.38, '#ffdbe8'], [0.68, '#ffeef1'], [1, '#ffd9e6']], [[0.15, 1, 0.7, 0.6, '255,190,215', 0.7], [0.78, 0.08, 0.6, 0.45, '255,250,235', 0.95]]);
      this.dusk = paint([[0, '#f59a9a'], [0.4, '#ffb9a0'], [0.7, '#ffd9b8'], [1, '#f7a6a6']], [[0.15, 1, 0.7, 0.6, '240,120,130', 0.6], [0.78, 0.08, 0.6, 0.45, '255,226,170', 0.95]]);
    }
    ctx.drawImage(this.sky, 0, 0);
    if (this.w.dusk > 0.01) { ctx.save(); ctx.globalAlpha = this.w.dusk; ctx.drawImage(this.dusk, 0, 0); ctx.restore(); }
  }

  draw(ctx) {
    ctx.save();
    ctx.scale(this.s, this.s);
    ctx.textBaseline = 'middle';
    if (this.ot.on) this.drawVignette(ctx);
    this.drawWorldLabels(ctx);
    this.drawPlates(ctx);
    this.drawFloats(ctx);
    this.drawTop(ctx);
    for (const t of this.header.teams) this.drawPanel(ctx, t.id);
    this.drawPublic(ctx);
    this.drawBanner(ctx);
    if (this.result) this.drawResult(ctx);
    ctx.restore();
  }

  drawVignette(ctx) {
    const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.45, W / 2, H / 2, H * 0.95);
    g.addColorStop(0, 'rgba(232,66,95,0)'); g.addColorStop(1, 'rgba(232,66,95,0.3)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }

  /** The fuse meter: a flame, one segment per tick left, and the number. Returns its width. */
  fuse(ctx, x, y, fz, { h = 30, seg = 8 } = {}) {
    const danger = fz.left <= 2, pulse = danger ? 0.65 + 0.35 * Math.sin(this.w.time * 12) : 1;
    this.f(ctx, h * 0.6, 800);
    const numW = ctx.measureText(String(fz.left)).width;
    const w = 10 + h * 0.62 + 4 + fz.max * (seg + 2) + 6 + numW + 12;
    ctx.save();
    ctx.globalAlpha *= pulse;
    ctx.beginPath(); ctx.roundRect(x, y, w, h, h / 2);
    ctx.fillStyle = danger ? C.bad : '#fff1dc'; ctx.fill();
    ctx.strokeStyle = danger ? '#fff' : '#f5b25c'; ctx.lineWidth = 2; ctx.stroke();
    const fg = danger ? '#fff' : '#b25a05';
    this.icon(ctx, 'fuse', fg, x + 8, y + h * 0.19, h * 0.62);
    let sx = x + 10 + h * 0.62 + 4;
    for (let i = 0; i < fz.max; i++) {
      ctx.fillStyle = i < fz.left ? (danger ? '#fff' : '#f08a24') : danger ? 'rgba(255,255,255,0.3)' : 'rgba(178,90,5,0.18)';
      ctx.beginPath(); ctx.roundRect(sx, y + h * 0.25, seg, h * 0.5, 2.5); ctx.fill();
      sx += seg + 2;
    }
    ctx.fillStyle = fg; ctx.textAlign = 'left'; ctx.fillText(String(fz.left), sx + 5, y + h / 2 + 1);
    ctx.restore();
    return w;
  }

  drawTop(ctx) {
    // brand
    this.panel(ctx, EDGE, 18, 232, 60, 30);
    this.icon(ctx, 'blossom', C.pink, 36, 32, 32);
    this.f(ctx, 23, 800); ctx.fillStyle = C.ink; ctx.textAlign = 'left'; ctx.fillText('Sakura Arena', 76, 49);
    // cost
    const costText = this.header.mock ? 'scripted bots' : fmtCost(this.cost);
    this.f(ctx, 19, 700);
    const cw = ctx.measureText(costText).width + 44;
    this.panel(ctx, W - EDGE - cw, 18, cw, 60, 30, this.header.mock ? {} : { fill: '#fff1dc', stroke: '#f5c78a' });
    ctx.fillStyle = this.header.mock ? C.soft : '#8a4a05'; ctx.textAlign = 'center'; ctx.fillText(costText, W - EDGE - cw / 2, 49);

    // centre bar: measure, then draw
    const need = this.cfg.capturesToWin ?? 1;
    const fw = flagWords(this.flag, this.cfg, this.agentById, this.teams);
    const tc = fw.team ? this.teams[fw.team]?.c : null;
    this.f(ctx, 38, 800); const tickW = ctx.measureText(String(this.tick)).width;
    const scoreW = this.header.teams.length * (30 + need * 17 + 14) - 14;
    this.f(ctx, 21, 800); const textW = ctx.measureText(fw.text).width;
    const extra = fw.where === 'ground' ? (fw.back > 0 ? `back in ${fw.back}` : 'returning') : '';
    this.f(ctx, 16, 700); const extraW = extra ? ctx.measureText(extra).width + 12 : 0;
    const fuseW = fw.fuse ? 10 + 30 * 0.62 + 4 + fw.fuse.max * 10 + 6 + 20 + 12 + 12 : 0;
    const otText = this.ot.on ? `OVERTIME · bases -${this.cfg.overtimeBaseDamage ?? ''} HP a tick` : this.ot.soon ? `overtime in ${this.ot.soon}` : '';
    this.f(ctx, 16, 800); const otW = otText ? ctx.measureText(otText).width + (this.ot.on ? 52 : 34) : 0;
    const w = 28 + 44 + tickW + 22 + scoreW + 22 + 40 + textW + extraW + fuseW + (otW ? otW + 16 : 0) + 28;
    const x0 = (W - w) / 2, y0 = 16, cy = y0 + BAR_H / 2;
    // eight score chips with a fuse and overtime can outgrow the space between the brand and the cost: shrink the bar to fit
    const room = W - 2 * (EDGE + 232 + 24), squeeze = Math.min(1, room / w);
    ctx.save();
    if (squeeze < 1) { ctx.translate(W / 2, cy); ctx.scale(squeeze, squeeze); ctx.translate(-W / 2, -cy); }
    this.panel(ctx, x0, y0, w, BAR_H, BAR_H / 2, this.ot.on ? { stroke: C.bad, lineWidth: 3 } : {});
    let x = x0 + 28;
    this.f(ctx, 13, 800); ctx.fillStyle = C.soft; ctx.textAlign = 'left'; ctx.fillText('TICK', x, cy + 2); x += 44;
    this.f(ctx, 38, 800); ctx.fillStyle = C.ink; ctx.fillText(String(this.tick), x, cy + 1); x += tickW + 11;
    ctx.strokeStyle = C.line; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x, y0 + 14); ctx.lineTo(x, y0 + BAR_H - 14); ctx.stroke(); x += 11;
    for (const t of this.header.teams) {
      const ts = this.ts[t.id], c = this.teams[t.id].c;
      ctx.save(); if (ts.out) ctx.globalAlpha = 0.4;
      ctx.fillStyle = c.main; ctx.beginPath(); ctx.roundRect(x, cy - 13, 26, 26, 8); ctx.fill();
      this.f(ctx, 16, 800); ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.fillText(t.tag, x + 13, cy + 1);
      x += 30;
      for (let i = 0; i < need; i++) {
        ctx.beginPath(); ctx.arc(x + 6.5, cy, 6.5, 0, Math.PI * 2);
        if (i < ts.score) { ctx.fillStyle = c.main; ctx.fill(); } else { ctx.strokeStyle = c.main; ctx.lineWidth = 2.5; ctx.stroke(); }
        x += 17;
      }
      ctx.restore();
      x += 14;
    }
    x -= 14 - 11;
    ctx.strokeStyle = C.line; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x, y0 + 14); ctx.lineTo(x, y0 + BAR_H - 14); ctx.stroke(); x += 11;
    if (fw.who) this.face(ctx, fw.who, 'neutral', x + 16, cy, 16, tc ?? teamColor(), { avatar: true });
    else this.icon(ctx, 'flag', tc?.main ?? C.pinkDeep, x + 3, cy - 13, 26);
    x += 40;
    this.f(ctx, 21, 800); ctx.fillStyle = fw.where === 'home' || fw.where === 'gone' ? C.soft : tc?.dark ?? C.ink; ctx.textAlign = 'left'; ctx.fillText(fw.text, x, cy + 1); x += textW;
    if (extra) { this.f(ctx, 16, 700); ctx.fillStyle = C.soft; ctx.fillText(extra, x + 12, cy + 1); x += extraW; }
    if (fw.fuse) { x += 12; x += this.fuse(ctx, x, cy - 15, fw.fuse); }
    if (otText) {
      x += 16;
      if (this.ot.on) {
        const pulse = 0.75 + 0.25 * Math.sin(this.w.time * 6);
        ctx.save(); ctx.globalAlpha = pulse;
        ctx.fillStyle = C.bad; ctx.beginPath(); ctx.roundRect(x, cy - 15, otW, 30, 15); ctx.fill();
        this.icon(ctx, 'timer', '#fff', x + 10, cy - 9, 18);
        this.f(ctx, 16, 800); ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.fillText(otText, x + 34, cy + 1);
        ctx.restore();
      } else {
        this.icon(ctx, 'timer', C.warn, x, cy - 9, 18);
        this.f(ctx, 16, 800); ctx.fillStyle = C.warn; ctx.textAlign = 'left'; ctx.fillText(otText, x + 24, cy + 1);
      }
    }
    ctx.restore();
  }

  /** A team's panel, in the screen corner that matches its corner of the map. */
  drawPanel(ctx, id) {
    const t = this.teams[id], ts = this.ts[id], c = t.c, now = this.w.time;
    const h = this.panelH;
    let top = id === 'nw' || id === 'ne', k = 1;
    let x = id === 'nw' || id === 'sw' ? EDGE : W - EDGE - PW;
    let y = top ? TOP : H - EDGE - h;
    if (this.many) {
      // a column down each side, in the order the live HUD uses (by where the bases stand)
      const c = this.hud.columns, east = !!c?.east.includes(id), row = (east ? c?.east : c?.west)?.indexOf(id) ?? -1;
      if (row < 0) return;
      k = this.panelScale(); top = true;
      x = (east ? W - EDGE - PW * k : EDGE) / k;
      y = (TOP + row * (h * k + PGAP)) / k;
    }
    ctx.save();
    if (k !== 1) ctx.scale(k, k);
    if (ts.out) ctx.globalAlpha = 0.72;
    const flash = clamp(1 - (now - ts.scoredAt) / 0.9);
    if (flash > 0) { ctx.beginPath(); ctx.roundRect(x - 8 * flash, y - 8 * flash, PW + 16 * flash, h + 16 * flash, 24); ctx.fillStyle = c.main; ctx.globalAlpha = flash * 0.8; ctx.fill(); ctx.globalAlpha = ts.out ? 0.72 : 1; }
    this.panel(ctx, x, y, PW, h, 20);
    ctx.save(); ctx.beginPath(); ctx.roundRect(x, y, PW, h, 20); ctx.clip(); ctx.fillStyle = c.main; ctx.fillRect(x, top ? y : y + h - 7, PW, 7); ctx.restore();

    // head: tag, name, provider, capture flags
    let cy = y + 12 + 20;
    ctx.fillStyle = c.main; ctx.beginPath(); ctx.roundRect(x + 14, cy - 16, 32, 32, 10); ctx.fill();
    this.f(ctx, 20, 800); ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.fillText(t.tag, x + 30, cy + 1);
    this.f(ctx, 22, 800); ctx.fillStyle = c.dark; ctx.textAlign = 'left'; ctx.fillText(t.name, x + 56, cy + 1);
    const nw = ctx.measureText(t.name).width;
    const need = this.cfg.capturesToWin ?? 1;
    const capsW = need * 28;
    let colW = 0;
    if (ts.collected !== null) { // petals picked up all match: the third tie-break
      this.f(ctx, 15, 800);
      colW = ctx.measureText(String(ts.collected)).width + 34;
      const px = x + PW - 14 - capsW - 8 - colW;
      ctx.fillStyle = c.soft; ctx.beginPath(); ctx.roundRect(px, cy - 12, colW, 24, 12); ctx.fill();
      this.icon(ctx, 'basket', c.dark, px + 6, cy - 8, 16);
      ctx.fillStyle = c.dark; ctx.textAlign = 'left'; ctx.fillText(String(ts.collected), px + 25, cy + 1);
      colW += 8;
    }
    this.f(ctx, 14, 600); ctx.fillStyle = C.soft; ctx.textAlign = 'left';
    const provW = PW - 56 - nw - 10 - capsW - colW - 20;
    if (provW > 40 && t.provider !== t.name) ctx.fillText(this.fit(ctx, t.provider, provW), x + 56 + nw + 10, cy + 3);
    for (let i = 0; i < need; i++) {
      ctx.save(); if (i >= ts.score) ctx.globalAlpha *= 0.28;
      this.icon(ctx, 'flag', c.main, x + PW - 14 - capsW + i * 28, cy - 13, 26);
      ctx.restore();
    }
    // base
    cy += 34;
    const shake = clamp(1 - (now - ts.hitAt) / 0.35) * Math.sin(now * 60) * 4;
    this.icon(ctx, 'base', ts.standing ? c.dark : C.faint, x + 14 + shake, cy - 10, 20);
    if (ts.standing) {
      const bx = x + 42 + shake, bw = PW - 42 - 14 - 44, v = clamp(ts.hp / (ts.maxHp || 1));
      ctx.fillStyle = '#f6dfe8'; ctx.beginPath(); ctx.roundRect(bx, cy - 6, bw, 12, 6); ctx.fill();
      if (v > 0) { ctx.fillStyle = v <= 0.34 ? C.bad : c.main; ctx.beginPath(); ctx.roundRect(bx, cy - 6, Math.max(12, bw * v), 12, 6); ctx.fill(); }
      this.f(ctx, 15, 800); ctx.fillStyle = c.dark; ctx.textAlign = 'right'; ctx.fillText(String(Math.max(0, Math.round(ts.hp))), x + PW - 14, cy + 1);
    } else { this.f(ctx, 13, 800); ctx.fillStyle = C.faint; ctx.textAlign = 'left'; ctx.fillText('DESTROYED', x + 42, cy + 1); }
    // agents
    let ay = cy + 16;
    for (const a of this.agents.filter(q => q.team === id)) { this.drawAgent(ctx, a, c, x, ay); ay += AGENT_H + (this.thoughts ? THOUGHT_H : 0); }
    // the team's latest private message
    const my = ay + 2, mh = CHAT_H - 6;
    ctx.fillStyle = c.soft; ctx.beginPath(); ctx.roundRect(x + 12, my, PW - 24, mh, 11); ctx.fill();
    this.icon(ctx, 'lock', c.dark, x + 20, my + mh / 2 - 8, 16);
    const msg = ts.chat;
    if (!msg) { this.f(ctx, 15, 500, true); ctx.fillStyle = C.faint; ctx.textAlign = 'left'; ctx.fillText('team chat: nothing yet', x + 44, my + mh / 2 + 1); }
    else if (isAudience(msg)) {
      ctx.fillStyle = C.audSoft; ctx.beginPath(); ctx.roundRect(x + 12, my, PW - 24, mh, 11); ctx.fill();
      ctx.strokeStyle = 'rgba(63,58,74,0.4)'; ctx.lineWidth = 1.5; ctx.stroke();
      this.icon(ctx, 'lock', C.aud, x + 20, my + mh / 2 - 8, 16);
      const aw = this.audience(ctx, x + 42, my + 14, 12);
      this.f(ctx, 14.5, 500); ctx.fillStyle = C.ink; ctx.textAlign = 'left';
      const lines = this.wrap(ctx, msg.text, PW - 24 - 44 - 8, 2, aw + 6);
      lines.forEach((ln, k) => ctx.fillText(ln, x + 44 + (k === 0 ? aw + 6 : 0), my + 14 + k * 18));
    } else {
      this.f(ctx, 15, 800); ctx.fillStyle = (this.teams[msg.team]?.c ?? c).dark; ctx.textAlign = 'left';
      const from = this.fit(ctx, this.hud.label(msg.from), 150);
      ctx.fillText(from, x + 44, my + 14);
      const fw = ctx.measureText(from).width;
      this.f(ctx, 14.5, 500); ctx.fillStyle = C.ink;
      const lines = this.wrap(ctx, msg.text, PW - 24 - 44 - 8, 2, fw + 8);
      lines.forEach((ln, k) => ctx.fillText(ln, x + 44 + (k === 0 ? fw + 8 : 0), my + 14 + k * 18));
    }
    ctx.restore();
  }

  drawAgent(ctx, a, c, x, y) {
    const st = this.st[a.id], max = this.cfg.maxHp;
    ctx.save();
    if (!st.alive) ctx.globalAlpha *= 0.72;
    if (st.carrier) {
      const g = ctx.createLinearGradient(x + 8, 0, x + PW - 8, 0);
      g.addColorStop(0, c.soft); g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.roundRect(x + 8, y, PW - 16, AGENT_H - 4, 12); ctx.fill();
      ctx.fillStyle = c.main; ctx.beginPath(); ctx.roundRect(x + 8, y + 4, 4, AGENT_H - 12, 2); ctx.fill();
    }
    const expr = st.expr && this.w.time < st.exprUntil ? st.expr : st.base;
    this.face(ctx, a.id, expr, x + 44, y + 33, 27, st.stranded ? { ...c, main: C.water } : c, { gray: !st.alive });
    const tx = x + 82, right = x + PW - 14;
    let rx = tx;
    this.f(ctx, 20, 800); ctx.fillStyle = c.dark; ctx.textAlign = 'left';
    if (isNamed(a)) { // the name a guest chose leads; its id follows on a small chip
      const nm = this.fit(ctx, agentName(a), 132);
      ctx.fillText(nm, rx, y + 13); rx += ctx.measureText(nm).width + 6;
      this.f(ctx, 13, 800);
      const iw = ctx.measureText(a.id).width + 10;
      ctx.fillStyle = c.soft; ctx.beginPath(); ctx.roundRect(rx, y + 3, iw, 20, 6); ctx.fill();
      ctx.fillStyle = c.dark; ctx.fillText(a.id, rx + 5, y + 14); rx += iw + 5;
    } else { ctx.fillText(a.id, rx, y + 13); rx += ctx.measureText(a.id).width + 6; }
    if (a.role === 'leader') { this.icon(ctx, 'star', c.main, rx, y + 5, 15); rx += 17; }
    if (a.speed > 1) { this.icon(ctx, 'runner', c.main, rx, y + 4, 17); rx += 19; }
    const kind = KIND_ICON[agentKind(a)];
    if (kind) { this.icon(ctx, kind[0], C.soft, rx, y + 5, 15); rx += 18; }
    if (st.carrier) { ctx.fillStyle = c.main; ctx.beginPath(); ctx.roundRect(rx + 2, y + 3, 30, 20, 10); ctx.fill(); this.icon(ctx, 'flag', '#fff', rx + 9, y + 5, 16); rx += 36; }
    let free = right;
    if (st.status.key) {
      const [fg, bg] = STATUS_COL[st.status.key];
      free -= this.pill(ctx, st.status.text, right, y + 3, { fg, bg, align: 'right', iconName: STATUS_ICON[st.status.key], size: 13, h: 21 }) + 6;
    }
    // which model this agent is
    if (free - rx > 44) { this.f(ctx, 13, 700); ctx.fillStyle = C.soft; ctx.textAlign = 'left'; ctx.fillText(this.fit(ctx, agentModel(a), free - rx - 2), rx + 2, y + 14); }
    // HP
    const bw = right - tx, v = clamp(st.hp / max);
    ctx.fillStyle = '#f6dfe8'; ctx.beginPath(); ctx.roundRect(tx, y + 27, bw, 15, 7.5); ctx.fill();
    if (v > 0) { ctx.fillStyle = v <= 0.34 ? C.bad : v <= 0.67 ? '#f5a623' : '#2fbf7f'; ctx.beginPath(); ctx.roundRect(tx, y + 27, Math.max(15, bw * v), 15, 7.5); ctx.fill(); }
    this.f(ctx, 12.5, 800); ctx.fillStyle = '#4a2238'; ctx.textAlign = 'right'; ctx.fillText(String(Math.max(0, Math.round(st.hp))), right - 7, y + 35);
    // inventory, and what it chose this tick
    this.f(ctx, 15, 800); ctx.fillStyle = C.ink; ctx.textAlign = 'left';
    this.icon(ctx, 'petal', C.pinkDeep, tx, y + 47, 16); ctx.fillText(String(st.petals), tx + 19, y + 56);
    ctx.save(); if (!st.mochi) ctx.globalAlpha *= 0.4;
    this.icon(ctx, 'mochi', C.ink, tx + 44, y + 47, 16); ctx.fillText(String(st.mochi), tx + 63, y + 56);
    ctx.restore();
    if (st.act) {
      const ax = tx + 88, aw = right - ax;
      this.f(ctx, 15, 800);
      const dirsW = (st.act.dirs ?? []).filter(d => DIR[d]).length * 16;
      const main = this.fit(ctx, st.act.text, aw - 22 - dirsW - (st.act.fail ? 20 : 0));
      const mw = ctx.measureText(main).width;
      let cx = right - mw - dirsW - (st.act.icon ? 21 : 0) - (st.act.fail ? 20 : 0);
      const col = st.act.fail ? C.bad : st.act.ghost ? C.faint : C.ink;
      if (st.act.icon) { this.icon(ctx, st.act.icon, col, cx, y + 47, 17); cx += 21; }
      ctx.fillStyle = col; ctx.textAlign = 'left'; ctx.fillText(main, cx, y + 56); cx += mw + 2;
      for (const d of st.act.dirs ?? []) if (DIR[d]) { this.icon(ctx, DIR[d][0], col, cx, y + 48, 15); cx += 16; }
      if (st.act.fail) this.icon(ctx, 'warn', C.bad, cx + 3, y + 47, 17);
    }
    if (this.thoughts && st.thought) {
      const ty = y + AGENT_H - 3;
      ctx.fillStyle = 'rgba(255,225,236,0.7)'; ctx.beginPath(); ctx.roundRect(x + 14, ty, PW - 28, THOUGHT_H - 3, 9); ctx.fill();
      this.icon(ctx, 'thought', C.pinkDeep, x + 19, ty + 3, 14);
      this.f(ctx, 13.5, 500, true); ctx.fillStyle = '#6d3f5c'; ctx.textAlign = 'left';
      ctx.fillText(this.fit(ctx, st.thought, PW - 28 - 30), x + 38, ty + (THOUGHT_H - 3) / 2 + 1);
    }
    ctx.restore();
  }

  /** Public chat: one bar at the bottom, the latest message only. */
  drawPublic(ctx) {
    const x = PW + 44, w = W - 2 * (PW + 44), y = H - EDGE - BAR_H;
    this.panel(ctx, x, y, w, BAR_H, 18, { fill: 'rgba(255,255,255,0.95)', stroke: 'rgba(228,75,134,0.6)', dash: [7, 6], lineWidth: 2 });
    this.icon(ctx, 'megaphone', C.pinkDeep, x + 16, y + BAR_H / 2 - 10, 20);
    this.f(ctx, 13, 800); ctx.fillStyle = C.pinkDeep; ctx.textAlign = 'left'; ctx.fillText('EVERYONE', x + 42, y + BAR_H / 2 + 1);
    const px = x + 134, pr = x + w - 18, msg = this.publicMsg;
    if (!msg) { this.f(ctx, 18, 500, true); ctx.fillStyle = C.faint; ctx.fillText('nothing said yet', px, y + BAR_H / 2 + 1); return; }
    let tx;
    if (isAudience(msg)) tx = px + this.audience(ctx, px, y + BAR_H / 2, 17) + 14;
    else {
      const mc = this.teams[msg.team]?.c ?? teamColor();
      this.face(ctx, msg.from, 'neutral', px + 22, y + BAR_H / 2, 22, mc, { avatar: true });
      this.f(ctx, 20, 800); ctx.fillStyle = mc.dark; ctx.textAlign = 'left';
      const from = this.hud.label(msg.from);
      ctx.fillText(from, px + 54, y + BAR_H / 2 + 1);
      tx = px + 54 + ctx.measureText(from).width + 12;
      if (msg.ghost) { this.icon(ctx, 'ghost', mc.dark, tx - 6, y + BAR_H / 2 - 9, 18); tx += 18; }
    }
    this.f(ctx, 14, 600); ctx.fillStyle = C.faint; ctx.textAlign = 'right';
    const when = `t${msg.tick}`;
    ctx.fillText(when, pr, y + BAR_H / 2 + 1);
    this.f(ctx, 18, 500); ctx.fillStyle = C.ink; ctx.textAlign = 'left';
    const lines = this.wrap(ctx, msg.text, pr - tx - ctx.measureText(when).width - 14, 2);
    lines.forEach((ln, k) => ctx.fillText(ln, tx, y + BAR_H / 2 + 1 + (k - (lines.length - 1) / 2) * 23));
  }

  drawBanner(ctx) {
    const now = this.w.time;
    // one callout at a time; it gives way sooner when others wait, and stale ones are dropped (as in the live HUD)
    const cur = this.banner_;
    if (cur && (now >= cur.t0 + cur.hold || (this.queue.length && now >= cur.t0 + (cur.big ? 1.5 : 0.9)))) this.banner_ = null;
    if (!this.banner_ && this.queue.length) {
      let b = this.queue.shift();
      while (b && !b.big && b.fi < (this.fi ?? 0) - 1) b = this.queue.shift();
      if (b) this.banner_ = { ...b, t0: now, hold: b.big ? 2.8 : b.minor ? 1.2 : 1.9 };
    }
    const b = this.banner_;
    if (!b) return;
    const age = now - b.t0, kin = clamp(age / 0.3), kout = clamp((b.t0 + b.hold - now) / 0.25);
    const big = !!b.big, h = big ? 86 : 66, med = big ? 62 : 46;
    this.f(ctx, big ? 34 : 26, 800);
    const title = String(b.title ?? ''), tw = ctx.measureText(title).width;
    this.f(ctx, big ? 18 : 16, 600);
    const subText = this.fit(ctx, b.sub ?? '', 640), sw = ctx.measureText(subText).width;
    const w = med + 34 + Math.max(tw, sw) + 34;
    const accent = b.team ? this.teams[b.team]?.c.main ?? C.pink : C.pink, soft = b.team ? this.teams[b.team]?.c.soft ?? C.pinkSoft : C.pinkSoft;
    ctx.save();
    ctx.globalAlpha = Math.min(kin, kout);
    const scale = 0.86 + 0.14 * ease.outBack(kin);
    ctx.translate(W / 2, 98 + h / 2 - (1 - kin) * 16); ctx.scale(scale, scale);
    const x = -w / 2, y = -h / 2;
    ctx.beginPath(); ctx.roundRect(x - 5, y - 5, w + 10, h + 10, h / 2 + 5); ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.fill();
    this.panel(ctx, x, y, w, h, h / 2, { fill: '#fffafc', stroke: accent, lineWidth: 3 });
    ctx.beginPath(); ctx.arc(x + 10 + med / 2, 0, med / 2, 0, Math.PI * 2); ctx.fillStyle = soft; ctx.fill(); ctx.strokeStyle = accent; ctx.lineWidth = 2.5; ctx.stroke();
    this.icon(ctx, b.icon ?? 'blossom', accent, x + 10 + med * 0.2, -med * 0.3, med * 0.6);
    ctx.textAlign = 'left';
    this.f(ctx, big ? 34 : 26, 800); ctx.fillStyle = C.ink; ctx.fillText(title, x + med + 26, subText ? (big ? -11 : -9) : 0);
    if (subText) { this.f(ctx, big ? 18 : 16, 600); ctx.fillStyle = C.soft; ctx.fillText(subText, x + med + 26, big ? 22 : 17); }
    ctx.restore();
  }

  drawPlates(ctx) {
    for (const ch of this.w.chars.values()) {
      if (ch.mode === 'gone' || ch.mode === 'ghost') continue; // a knocked-out agent is listed on its base's label
      const p = ch.root.position;
      // the flag flies above its carrier, so the carrier's plate sits under its feet
      const [sx, sy0] = ch.hasFlag ? this.project(p.x, p.y - 0.1, p.z + 0.35) : this.project(p.x, p.y + ch.plateY(), p.z);
      const a = ch.info, c = this.teams[a.team]?.c ?? teamColor();
      const state = this.w.plateState(ch);
      const label = state === 'water' ? 'in pond' : state === 'hidden' ? 'hidden' : '';
      const sic = { water: 'drop', hidden: 'leaf' }[state] ?? '';
      // a named agent's plate leads with its name (and its own picture, if it brought one); the id follows smaller
      const named = isNamed(a), own = this.hud.ownPic(a.id), pic = own ? this.images.get(own) : null;
      this.f(ctx, 15, 800);
      const nameStr = named ? this.fit(ctx, agentName(a), 124) : '';
      const nameW = named ? ctx.measureText(nameStr).width + 5 : 0;
      this.f(ctx, named ? 12 : 15, 800);
      const idW = ctx.measureText(a.id).width;
      this.f(ctx, 12, 700);
      const labW = label ? ctx.measureText(label).width + 4 : 0;
      const flagW = ch.hasFlag ? 24 : 0;
      const picW = pic ? 23 : 0;
      const inner = picW + nameW + idW + (a.role === 'leader' ? 13 : 0) + (a.speed > 1 ? 15 : 0) + flagW + (sic ? 18 : 0) + labW;
      const w = Math.max(50, inner + 14), h = 30;
      const sy = ch.hasFlag ? sy0 + h : sy0;
      const x = sx - w / 2, y = sy - h;
      ctx.save();
      const border = state === 'water' ? C.water : c.main;
      if (ch.hasFlag) { ctx.beginPath(); ctx.roundRect(x - 3, y - 3, w + 6, h + 6, 12); ctx.fillStyle = c.main; ctx.fill(); }
      this.panel(ctx, x, y, w, h, 9, { fill: state === 'water' ? '#e9f8ff' : 'rgba(255,255,255,0.94)', stroke: border, lineWidth: 2, shadow: false, dash: state === 'hidden' ? [5, 4] : null });
      let cx = sx - inner / 2;
      if (pic) {
        const side = Math.min(pic.width, pic.height);
        ctx.save(); ctx.beginPath(); ctx.arc(cx + 9, y + 11, 9, 0, Math.PI * 2); ctx.fillStyle = c.soft; ctx.fill(); ctx.clip();
        ctx.drawImage(pic, (pic.width - side) / 2, (pic.height - side) / 2, side, side, cx, y + 2, 18, 18); ctx.restore();
        ctx.beginPath(); ctx.arc(cx + 9, y + 11, 9, 0, Math.PI * 2); ctx.strokeStyle = c.main; ctx.lineWidth = 1.5; ctx.stroke();
        cx += picW;
      }
      ctx.fillStyle = c.dark; ctx.textAlign = 'left';
      if (named) { this.f(ctx, 15, 800); ctx.fillText(nameStr, cx, y + 11); cx += nameW; }
      this.f(ctx, named ? 12 : 15, 800); ctx.fillText(a.id, cx, y + 11.5); cx += idW + 2;
      if (a.role === 'leader') { this.icon(ctx, 'star', c.main, cx, y + 5, 11); cx += 11; }
      if (a.speed > 1) { this.icon(ctx, 'runner', c.main, cx, y + 4, 13); cx += 13; }
      if (ch.hasFlag) { ctx.fillStyle = c.main; ctx.beginPath(); ctx.roundRect(cx + 3, y + 3, 19, 15, 7.5); ctx.fill(); this.icon(ctx, 'flag', '#fff', cx + 7, y + 5, 11); cx += 24; }
      if (sic) { this.icon(ctx, sic, C.ink, cx + 3, y + 4, 14); cx += 18; }
      if (label) { this.f(ctx, 12, 700); ctx.fillStyle = C.ink; ctx.fillText(label, cx + 2, y + 11); }
      const v = this.w.plates.get(ch.id)?.hpv ?? 1;
      ctx.fillStyle = '#f3d6e1'; ctx.beginPath(); ctx.roundRect(x + 7, y + 21, w - 14, 5, 2.5); ctx.fill();
      if (v > 0) { ctx.fillStyle = v <= 0.34 ? C.bad : '#2fbf7f'; ctx.beginPath(); ctx.roundRect(x + 7, y + 21, Math.max(5, (w - 14) * v), 5, 2.5); ctx.fill(); }
      ctx.restore();
    }
  }

  /** Labels over the bases (HP), the gates (pair letter, recharge) and the flag (fuse, return countdown). */
  drawWorldLabels(ctx) {
    const w = this.w, half = w.half;
    for (const b of w.bases.values()) {
      const [sx, sy] = this.project(b.x - half, b.standing ? 1.95 : 0.55, b.y - half);
      const wait = w.waitingAt(b.team).map(q => `${q.id}${q.n === null || q.n === undefined ? '' : ` ${q.n}`}`);
      this.f(ctx, 13, 800);
      const pills = wait.map(t => ({ t, w: ctx.measureText(t).width + 30 }));
      const waitW = pills.reduce((n, q) => n + q.w + 4, 0);
      const c = b.colors, cw = (b.standing ? 132 : 96) + waitW, h = 26, x = sx - cw / 2, y = sy - h;
      ctx.save();
      if (!b.standing) ctx.globalAlpha = 0.8;
      this.panel(ctx, x, y, cw, h, 11, { fill: 'rgba(255,255,255,0.94)', stroke: c.main, lineWidth: 2, shadow: false, dash: b.standing ? null : [3, 4] });
      this.icon(ctx, 'base', b.standing ? c.dark : C.soft, x + 7, y + 5, 16);
      this.f(ctx, 15, 800); ctx.fillStyle = b.standing ? c.dark : C.soft; ctx.textAlign = 'left'; ctx.fillText(b.tag, x + 26, y + h / 2 + 1);
      if (b.standing) {
        const v = clamp(b.hp / (b.maxHp || 1)), bx = x + 42, bw = 50;
        ctx.fillStyle = '#f3d6e1'; ctx.beginPath(); ctx.roundRect(bx, y + 10, bw, 7, 3.5); ctx.fill();
        if (v > 0) { ctx.fillStyle = v <= 0.34 ? C.bad : c.main; ctx.beginPath(); ctx.roundRect(bx, y + 10, Math.max(7, bw * v), 7, 3.5); ctx.fill(); }
        ctx.textAlign = 'right'; ctx.fillText(String(Math.round(b.hp)), x + 124, y + h / 2 + 1);
      } else { this.f(ctx, 13, 800); ctx.fillText('fallen', x + 42, y + h / 2 + 1); }
      let px = x + (b.standing ? 132 : 96) - 2;
      for (const q of pills) { this.pill(ctx, q.t, px, y + 3, { size: 13, h: 20, padX: 7, fg: '#6f5568', bg: '#ece3ea', iconName: 'respawn' }); px += q.w + 4; }
      ctx.restore();
    }
    for (const g of w.gates.values()) {
      const [sx, sy] = this.project(g.x - half, 1.4, g.y - half - 0.34);
      const cool = g.cooldown > 0, cw = cool ? 74 : 44, h = 24, x = sx - cw / 2, y = sy - h;
      this.panel(ctx, x, y, cw, h, 12, { fill: cool ? 'rgba(236,227,234,0.94)' : 'rgba(255,255,255,0.94)', stroke: g.color, lineWidth: 2.5, shadow: false, dash: cool ? [4, 4] : null });
      this.icon(ctx, 'gate', cool ? C.soft : C.ink, x + 6, y + 5, 14);
      this.f(ctx, 14, 800); ctx.fillStyle = cool ? C.soft : C.ink; ctx.textAlign = 'left'; ctx.fillText(g.name, x + 23, y + h / 2 + 1);
      if (cool) { this.icon(ctx, 'timer', C.soft, x + 38, y + 5, 14); ctx.fillText(String(g.cooldown), x + 55, y + h / 2 + 1); }
    }
    const f = w.flag, lab = w.flagLabel();
    if (f && lab && f.obj.visible && (lab.fuse || lab.back !== null)) {
      const [sx, sy] = this.project(f.pos.x, f.pos.y + w.flagTop(), f.pos.z);
      const c = lab.team ? this.teams[lab.team]?.c : null;
      if (lab.fuse) {
        const fw = 10 + 26 * 0.62 + 4 + lab.max * 8 + 6 + 16 + 12;
        ctx.save();
        ctx.beginPath(); ctx.roundRect(sx - fw / 2 - 3, sy - 32, fw + 6, 32, 16); ctx.fillStyle = c?.main ?? C.pink; ctx.fill();
        this.fuse(ctx, sx - fw / 2, sy - 29, lab, { h: 26, seg: 6 });
        ctx.restore();
      }
      if (lab.back !== null) this.pill(ctx, `home in ${lab.back}`, sx, sy - (lab.fuse ? 60 : 28), { align: 'center', size: 14, h: 24, padX: 10, fg: C.soft, bg: 'rgba(255,255,255,0.94)', iconName: 'timer' });
    }
  }

  drawFloats(ctx) {
    const now = this.w.time;
    for (const fl of this.w.floatLog) {
      const k = (now - fl.t0) / 1.3;
      if (k < 0 || k >= 1) continue;
      const cls = fl.cls ?? '';
      const size = cls.includes('big') ? 46 : cls.includes('pow') ? 30 : cls.includes('ko') ? 32 : cls.includes('dmg') ? 28 : cls.includes('heal') ? 26 : cls.includes('tag') ? 15 : 20;
      const color = cls.includes('big') ? '#ff4f8b' : cls.includes('pow') ? '#ff7a1a' : cls.includes('ko') ? '#4a2238' : cls.includes('heal') ? C.good : cls.includes('gain') ? C.pinkDeep : cls.includes('miss') ? '#8d7a8a' : cls.includes('tag') ? C.ink : cls.includes('ember') ? C.warn : cls.includes('gate') ? '#0fa5b5' : cls.includes('water') ? C.water : C.bad;
      const [sx, sy0] = this.project(fl.x, fl.y, fl.z);
      const rise = cls.includes('pow') || cls.includes('ko') ? 0.3 + 0.9 * ease.out(k) : 0.4 + 1.9 * ease.out(k);
      const sy = sy0 - fl.level * 30 - rise * size;
      const pop = k < 0.14 ? 0.6 + 0.55 * (k / 0.14) : k < 0.3 ? 1.15 - 0.15 * ((k - 0.14) / 0.16) : 1;
      ctx.save();
      ctx.globalAlpha = Math.min(1, k / 0.1) * (k > 0.8 ? (1 - k) / 0.2 : 1);
      ctx.translate(sx, sy); ctx.scale(pop, pop);
      this.f(ctx, size, 900, cls.includes('miss'));
      const tw = ctx.measureText(fl.str).width, iw = fl.ic ? size + 4 : 0;
      ctx.textAlign = 'left';
      if (cls.includes('tag')) {
        ctx.fillStyle = '#fff'; ctx.strokeStyle = C.line; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.roundRect(-tw / 2 - 9, -size / 2 - 5, tw + 18, size + 10, size); ctx.fill(); ctx.stroke();
      } else {
        ctx.lineJoin = 'round'; ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(4, size * 0.22);
        ctx.strokeText(fl.str, -(tw + iw) / 2, 0);
      }
      ctx.fillStyle = color;
      ctx.fillText(fl.str, -(tw + iw) / 2, 0);
      if (fl.ic) this.icon(ctx, fl.ic, color, -(tw + iw) / 2 + tw + 4, -size / 2, size);
      ctx.restore();
    }
  }

  drawResult(ctx) {
    const m = this.m, r = m.result, k = clamp((this.w.time - this.result.t0) / 0.45);
    const team = r && r.winner !== 'draw' ? this.teams[r.winner] : null;
    const c = team?.c ?? { main: C.pink, soft: C.pinkSoft, dark: C.ink };
    const rows = standingRows(m, this.header), last = m.frames.at(-1);
    const need = Math.max(this.cfg.capturesToWin ?? 1, ...rows.map(q => q.captures));
    ctx.save();
    ctx.globalAlpha = k;
    ctx.fillStyle = 'rgba(255,214,229,0.62)'; ctx.fillRect(0, 0, W, H);
    const w = 980, h = 384 + rows.length * 58, x = (W - w) / 2, y = (H - h) / 2 + (1 - ease.out(k)) * 24;
    this.panel(ctx, x, y, w, h, 30, { fill: '#fffafc' });
    ctx.save(); ctx.beginPath(); ctx.roundRect(x, y, w, h, 30); ctx.clip(); ctx.fillStyle = c.main; ctx.fillRect(x, y, w, 10); ctx.restore();
    const faces = this.agents.filter(a => (team ? a.team === team.id : a.role === 'leader'));
    const fr = 50, fgap = fr * 2 - 14, fx0 = W / 2 - ((faces.length - 1) * fgap) / 2;
    faces.forEach((a, i) => this.face(ctx, a.id, team ? 'happy' : 'neutral', fx0 + i * fgap, y + 84, fr, this.teams[a.team]?.c ?? c));
    ctx.textAlign = 'center';
    this.f(ctx, 52, 800); ctx.fillStyle = c.dark;
    ctx.fillText(!r ? 'Match stopped' : team ? `${team.name} wins` : 'Draw', W / 2, y + 180);
    this.f(ctx, 21, 600); ctx.fillStyle = C.soft;
    ctx.fillText(this.fit(ctx, r?.reason ?? m.error ?? '', w - 80), W / 2, y + 224);
    // every team, best first: rank, captures, agents standing, petals collected, base
    const rx = x + 40, rw = w - 80, hy = y + 262;
    const ranked = rows.some(q => q.rank), counted = rows.some(q => q.collected !== null);
    const col = { rank: rx + 30, name: rx + 58, caps: rx + 330, who: rx + 330 + need * 28 + 64, got: rx + 590, base: rx + 700 };
    col.who = Math.min(col.who, col.got - 100);
    this.f(ctx, 13, 800); ctx.fillStyle = C.soft; ctx.textAlign = 'left';
    for (const [label, at] of [[ranked ? '#' : '', col.rank - 5], ['TEAM', col.name], ['CAPTURES', col.caps], ['STANDING', col.who], [counted ? 'COLLECTED' : '', col.got], ['BASE', col.base]]) if (label) ctx.fillText(label, at, hy);
    rows.forEach((q, i) => {
      const t = q.team, tc = this.teams[t.id].c, ry = y + 280 + i * 58;
      ctx.fillStyle = tc.soft; ctx.beginPath(); ctx.roundRect(rx, ry, rw, 50, 14); ctx.fill();
      ctx.fillStyle = tc.main; ctx.beginPath(); ctx.roundRect(rx, ry, 8, 50, [14, 0, 0, 14]); ctx.fill();
      if (q.won) { ctx.strokeStyle = tc.main; ctx.lineWidth = 3; ctx.beginPath(); ctx.roundRect(rx, ry, rw, 50, 14); ctx.stroke(); }
      if (q.rank) { this.f(ctx, 24, 800); ctx.fillStyle = tc.dark; ctx.textAlign = 'center'; ctx.fillText(String(q.rank), col.rank, ry + 26); }
      // team, and the models it played with
      this.f(ctx, 22, 800); ctx.fillStyle = tc.dark; ctx.textAlign = 'left'; ctx.fillText(t.name, col.name, ry + 18);
      if (q.won) this.icon(ctx, 'trophy', '#d9930d', col.name + 6 + ctx.measureText(t.name).width, ry + 6, 22);
      this.f(ctx, 13.5, 600); ctx.fillStyle = C.soft; ctx.fillText(this.fit(ctx, q.models.join(' · '), col.caps - col.name - 14), col.name, ry + 38);
      for (let k = 0; k < need; k++) { ctx.save(); if (k >= q.captures) ctx.globalAlpha *= 0.28; this.icon(ctx, 'flag', tc.main, col.caps + k * 28, ry + 12, 26); ctx.restore(); }
      this.f(ctx, 20, 800); ctx.fillStyle = C.ink; ctx.fillText(String(q.captures), col.caps + need * 28 + 6, ry + 26);
      this.f(ctx, 18, 700); ctx.fillStyle = C.ink; ctx.fillText(`${q.survivors} of ${q.size}`, col.who, ry + 26);
      if (q.collected !== null) { this.icon(ctx, 'basket', tc.dark, col.got, ry + 14, 22); ctx.fillStyle = C.ink; ctx.fillText(String(q.collected), col.got + 28, ry + 26); }
      this.icon(ctx, 'base', tc.dark, col.base, ry + 14, 22);
      if (q.standing) {
        const v = clamp(q.baseHp / (q.baseMax || 1));
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.roundRect(col.base + 30, ry + 19, 96, 12, 6); ctx.fill();
        if (v > 0) { ctx.fillStyle = tc.main; ctx.beginPath(); ctx.roundRect(col.base + 30, ry + 19, Math.max(12, 96 * v), 12, 6); ctx.fill(); }
        this.f(ctx, 18, 700); ctx.fillStyle = tc.dark; ctx.fillText(String(q.baseHp), col.base + 134, ry + 26);
      } else { this.f(ctx, 15, 800); ctx.fillStyle = C.soft; ctx.fillText('DESTROYED', col.base + 30, ry + 26); }
    });
    const fy = y + 280 + rows.length * 58 + 26;
    this.f(ctx, 17, 700); ctx.fillStyle = C.soft; ctx.textAlign = 'center';
    const foot = `${r?.ticks ?? last?.tick ?? 0} ticks · ${this.header.mock ? 'scripted bots' : fmtCost(m.usage?.costUsd ?? last?.costUsd ?? 0)}`;
    ctx.fillText(foot, W / 2, fy);
    this.icon(ctx, 'blossom', C.pink, W / 2 - 150, fy + 22, 24);
    ctx.textAlign = 'left';
    ctx.fillText(this.fit(ctx, `Sakura Arena · ${this.header.id}`, 420), W / 2 - 120, fy + 35);
    ctx.restore();
  }
}
