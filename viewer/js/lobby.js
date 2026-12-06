// The lobby: saved and running matches, and the new-match form.

import { $, el, fmtCost, shortModel, teamColor } from './util.js';
import { icon } from './icons.js';

const getJson = async path => {
  const res = await fetch(path, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
};

/** A match has 2 to 8 teams in all; from five teams up it is played on the larger ring map. */
const MAX_TEAMS = 8, RING_FROM = 5;

export class Lobby {
  constructor() {
    this.presets = null;
    this.timer = null;
    this.armed = false;
    this.picked = new Map(); // preset name -> Set of chosen roster keys
    this.partners = new Map(); // preset name -> Set of roster keys whose partner seat is open to a guest agent
    this.form = $('#new-match');
    this.form.addEventListener('submit', e => { e.preventDefault(); this._submit(); });
    this.form.addEventListener('input', () => this._syncForm());
    this.form.addEventListener('change', () => this._syncForm());
  }

  async show() {
    $('#lobby').hidden = false;
    if (!this.presets) {
      try {
        this.presets = await getJson('/api/presets');
        const sel = this.form.elements.preset;
        sel.replaceChildren();
        for (const p of this.presets.presets) { const o = el('option', null, p.name); o.value = p.name; sel.append(o); }
        sel.value = this.presets.defaultPreset;
        this.form.elements.maxCostUsd.value = this.presets.defaults.maxCostUsd;
      } catch {
        $('#lobby-status').textContent = 'The server is not answering.';
      }
    }
    this._syncForm();
    await this.refresh();
    clearInterval(this.timer);
    this.timer = setInterval(() => this.refresh(), 4000);
  }

  hide() {
    $('#lobby').hidden = true;
    clearInterval(this.timer);
    this.timer = null;
  }

  _preset() { return this.presets?.presets.find(p => p.name === this.form.elements.preset.value) ?? null; }

  /** How many guest teams (two open seats each) the match will have, and how long each guest has per move. */
  _guests() {
    const f = this.form.elements;
    const n = Math.max(0, Math.min(MAX_TEAMS, Math.floor(Number(f.guestTeams.value) || 0)));
    const sec = Math.floor(Number(f.seatDeadlineSec.value));
    return { n, deadline: Number.isFinite(sec) && f.seatDeadlineSec.value !== '' ? Math.max(5, Math.min(180, sec)) : 30 };
  }

  /** The roster keys ticked for the current preset. Model teams and guest teams together must come to 2 to 8. */
  _chosen() {
    const preset = this._preset();
    if (!preset) return [];
    const rosters = preset.teams ?? [];
    if (!this.picked.has(preset.name)) {
      const def = (preset.defaultTeams ?? []).filter(k => rosters.some(t => t.key === k));
      this.picked.set(preset.name, new Set(def.length >= 2 ? def : rosters.slice(0, 4).map(t => t.key))); // the default match stays four teams on the corner map
    }
    const set = this.picked.get(preset.name);
    return rosters.filter(t => set.has(t.key)).map(t => t.key); // in roster order
  }

  /** The chosen model teams whose partner seat is open to a guest agent (a "mixed" team: the model leads, a guest partners it). */
  _partners() {
    const preset = this._preset();
    if (!preset) return [];
    const set = this.partners.get(preset.name) ?? new Set(), chosen = this._chosen();
    return chosen.filter(k => set.has(k));
  }

  _syncForm() {
    const f = this.form.elements;
    const mock = f.mock.checked;
    const preset = this._preset();
    const info = $('#preset-info');
    info.replaceChildren();
    if (preset) info.append(el('p', 'dim', mock ? 'With scripted bots the preset only decides which teams and names appear.' : preset.description));

    // team picker: the ticked boxes are the truth once the list shows this preset
    const list = $('#team-list');
    if (preset && list.dataset.preset === preset.name) {
      this.picked.set(preset.name, new Set([...list.querySelectorAll('input[name="team"]:checked')].map(b => b.value)));
      this.partners.set(preset.name, new Set([...list.querySelectorAll('input[name="partner"]:checked')].map(b => b.value)));
    }
    const chosen = this._chosen(), partners = this._partners();
    const key = `${preset?.name}|${chosen.join(',')}|${partners.join(',')}|${mock}`;
    if (list.dataset.key !== key) {
      list.dataset.key = key;
      list.dataset.preset = preset?.name ?? '';
      list.replaceChildren();
      for (const t of preset?.teams ?? []) {
        const c = teamColor(t.color);
        const on = chosen.includes(t.key), open = partners.includes(t.key);
        const row = el('div', `team-opt${on ? ' on' : ''}`);
        row.style.setProperty('--team', c.main); row.style.setProperty('--team-soft', c.soft); row.style.setProperty('--team-dark', c.dark);
        const main = el('label', 'team-main');
        const box = el('input'); box.type = 'checkbox'; box.name = 'team'; box.value = t.key; box.checked = on;
        const text = el('span', 'team-text');
        text.append(el('b', null, t.name), el('small', null, open ? `${mock ? 'scripted' : shortModel(t.flagship)} leads · a guest partners it` : mock ? `${t.provider} · scripted` : `${shortModel(t.flagship)} leads · small: ${shortModel(t.small)}`));
        main.append(box, el('span', 'team-tag', t.tag ?? ''), text);
        // its partner seat can be opened to an outside agent: the model leads, the guest plays the second seat
        const side = el('label', `partner-opt${open ? ' on' : ''}`);
        side.title = `Open ${t.name}'s partner seat to a guest agent: the model leads and an outside agent plays ${t.tag ?? ''}2. If nobody takes the seat, the team plays as usual.`;
        const pbox = el('input'); pbox.type = 'checkbox'; pbox.name = 'partner'; pbox.value = t.key; pbox.checked = open; pbox.disabled = !on;
        side.append(pbox, icon('seat'), el('span', null, 'guest partner'));
        row.append(main, side);
        list.append(row);
      }
    }
    // guest teams sit beside the model teams; with guests the model-team list may be empty
    const guests = this._guests();
    const n = chosen.length, total = n + guests.n;
    const okTeams = total >= 2 && total <= MAX_TEAMS;
    const parts = guests.n ? `${n} model + ${guests.n} guest` : `${n}`;
    $('#team-count').textContent = okTeams ? `${parts} playing${total >= RING_FROM ? ' · ring map' : ''}` : total < 2 ? (guests.n ? `${parts}: at least two teams in all` : 'pick at least two') : guests.n ? `${parts}: at most eight teams in all` : 'pick at most eight';
    $('#team-count').title = total >= RING_FROM && okTeams ? 'Five or more teams play on the larger ring map: 21 by 21 tiles, bases around the edge, four ladders up to the pavilion.' : '';
    $('#team-pick').classList.toggle('bad', !okTeams);
    // open seats: two per guest team, one per model team whose partner seat is open
    const seats = guests.n * 2 + partners.length;
    $('#deadline-field').hidden = !seats;
    const gi = $('#guest-info');
    gi.hidden = !seats;
    const leftover = guests.n && partners.length ? "Bots play a guest team's empty seats; an open partner seat nobody took stays with its model team."
      : guests.n ? 'Bots play the seats nobody took.' : 'A partner seat nobody took stays with its model team.';
    gi.textContent = seats ? `The match opens with ${seats} free seat${seats === 1 ? '' : 's'} and waits for outside agents to take ${seats === 1 ? 'it' : 'them'}; you can start it early. ${leftover}` : '';

    // Only model teams played by real models cost money: scripted bots and guest agents are free.
    const paid = !mock && n > 0;
    $('#cost-field').classList.toggle('off', !paid);
    f.maxCostUsd.disabled = !paid;
    const cap = Number(f.maxCostUsd.value) || this.presets?.defaults.maxCostUsd || 0;
    const warn = $('#spend-warning');
    warn.hidden = !paid;
    warn.textContent = seats
      ? `The model teams call paid LLM APIs once the match starts. It stops once it has spent $${cap.toFixed(2)}.`
      : `This match calls paid LLM APIs. It stops once it has spent $${cap.toFixed(2)}.`;
    this.armed = false;
    const btn = $('#start-btn');
    const verb = seats ? 'Open match' : 'Start match';
    btn.textContent = paid ? `${verb} (spends up to $${cap.toFixed(2)})` : verb;
    btn.classList.toggle('danger', paid);
    btn.disabled = !okTeams || !preset;
    $('#form-error').hidden = true;
  }

  async _submit() {
    const f = this.form.elements;
    const mock = f.mock.checked;
    const btn = $('#start-btn');
    const cap = Number(f.maxCostUsd.value) || this.presets?.defaults.maxCostUsd || 0;
    const teams = this._chosen();
    const guests = this._guests();
    if (teams.length + guests.n < 2 || teams.length + guests.n > MAX_TEAMS) return;
    const paid = !mock && teams.length > 0;
    if (paid && !this.armed) {
      // Two clicks before real money is spent.
      this.armed = true;
      btn.textContent = `Click again to confirm: spend up to $${cap.toFixed(2)}`;
      return;
    }
    const body = { preset: f.preset.value, mock, teams };
    if (f.seed.value !== '') body.seed = Number(f.seed.value);
    if (paid && f.maxCostUsd.value !== '') body.maxCostUsd = Number(f.maxCostUsd.value);
    const partners = this._partners();
    if (guests.n) body.guestTeams = guests.n;
    if (partners.length) body.guestPartners = partners; // model teams whose partner seat is open to a guest
    if (guests.n || partners.length) body.seatDeadlineSec = guests.deadline;
    btn.disabled = true;
    try {
      const res = await fetch('/api/matches', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
      location.hash = `#/match/${encodeURIComponent(data.id)}`;
    } catch (e) {
      this._syncForm();
      const err = $('#form-error');
      err.textContent = `Could not start the match: ${e.message}`;
      err.hidden = false;
      return;
    } finally {
      btn.disabled = false;
    }
    this._syncForm();
  }

  async refresh() {
    let list;
    try { list = await getJson('/api/replays'); } catch { $('#lobby-status').textContent = 'The server is not answering.'; return; }
    const key = JSON.stringify(list.map(r => [r.id, r.live, r.ticks, r.teams.length, r.result?.winner, r.lobby?.waiting, r.lobby?.teams.map(t => t.seats.map(x => x.name))]));
    if (key === this.listKey) return;
    this.listKey = key;
    const box = $('#match-list');
    box.replaceChildren();
    $('#lobby-empty').hidden = list.length > 0;
    const running = list.filter(r => r.live).length;
    $('#lobby-status').textContent = `${list.length} match${list.length === 1 ? '' : 'es'}${running ? ` · ${running} running` : ''}`;
    for (const r of list) box.append(this._row(r));
  }

  _row(r) {
    const a = el('a', `mrow${r.live ? ' live' : ''}`);
    a.href = `#/match/${encodeURIComponent(r.id)}`;
    const when = new Date(r.startedAt);
    const meta = el('div', 'm-meta');
    meta.append(
      el('b', null, isNaN(when) ? r.startedAt : when.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })),
      el('small', null, `${r.preset} · seed ${r.seed}${r.mock ? ' · bots' : ''}`),
    );
    const teams = el('div', 'm-teams');
    // A match with open seats that has not started: its guest teams, and how many seats are taken.
    const open = r.lobby?.waiting ? r.lobby : null;
    const seats = open ? open.teams.flatMap(t => t.seats) : [];
    if (open) {
      for (const t of open.teams) {
        const c = teamColor(t.color);
        const side = el('span', 'm-team');
        side.style.setProperty('--team', c.main); side.style.setProperty('--team-dark', c.dark);
        const got = t.seats.filter(x => x.taken);
        side.title = got.length ? `${t.name}: ${got.map(x => x.name).join(', ')}` : `${t.name}: nobody has joined yet`;
        side.append(el('b', null, t.name), el('em', null, `${got.length}/${t.seats.length}`));
        teams.append(side);
      }
    } else if (!r.teams.length) teams.append(el('span', 'dim', 'drafting…'));
    for (const t of r.teams) {
      const won = r.result?.winner === t.id;
      const c = teamColor(t.color);
      const side = el('span', `m-team${won ? ' won' : ''}`);
      side.style.setProperty('--team', c.main); side.style.setProperty('--team-dark', c.dark);
      side.title = `${t.name}: ${shortModel(t.leaderModel)} + ${t.pick}`;
      const name = el('b', null, t.name);
      if (won) name.append(' ', icon('trophy', 'winner'));
      side.append(name);
      if (t.score !== null && t.score !== undefined) side.append(el('em', null, String(t.score)));
      teams.append(side);
    }
    const res = el('div', 'm-result');
    if (open) { const wait = el('span', 'badge live'); wait.append(icon('seat'), ' open seats'); res.append(wait); }
    else if (r.live) { const live = el('span', 'badge live'); live.append(icon('dot'), ' live'); res.append(live); }
    else if (r.result) {
      const w = r.result.winner === 'draw' ? 'Draw' : `${r.teams.find(t => t.id === r.result.winner)?.name ?? r.result.winner} won`;
      res.append(el('b', null, w));
    } else res.append(el('span', 'dim', 'stopped'));
    res.append(el('small', null, open ? `${seats.filter(x => x.taken).length} of ${seats.length} seats taken` : `${r.ticks} ticks${r.mock ? '' : ` · ${fmtCost(r.costUsd)}`}`));
    a.append(meta, teams, res);
    return a;
  }
}
