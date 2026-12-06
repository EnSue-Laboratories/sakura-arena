// The lobby: saved and running matches, and the new-match form.

import { $, el, fmtCost, shortModel, teamColor } from './util.js';
import { icon } from './icons.js';

const getJson = async path => {
  const res = await fetch(path, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
};

export class Lobby {
  constructor() {
    this.presets = null;
    this.timer = null;
    this.armed = false;
    this.picked = new Map(); // preset name -> Set of chosen roster keys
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

  /** The roster keys ticked for the current preset (2 to 4 may play). */
  _chosen() {
    const preset = this._preset();
    if (!preset) return [];
    const rosters = preset.teams ?? [];
    if (!this.picked.has(preset.name)) {
      const def = (preset.defaultTeams ?? []).filter(k => rosters.some(t => t.key === k));
      this.picked.set(preset.name, new Set(def.length >= 2 ? def : rosters.slice(0, 4).map(t => t.key)));
    }
    const set = this.picked.get(preset.name);
    return rosters.filter(t => set.has(t.key)).map(t => t.key); // in roster order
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
    if (preset && list.dataset.preset === preset.name) this.picked.set(preset.name, new Set([...list.querySelectorAll('input:checked')].map(b => b.value)));
    const chosen = this._chosen();
    const key = `${preset?.name}|${chosen.join(',')}|${mock}`;
    if (list.dataset.key !== key) {
      list.dataset.key = key;
      list.dataset.preset = preset?.name ?? '';
      list.replaceChildren();
      for (const t of preset?.teams ?? []) {
        const c = teamColor(t.color);
        const row = el('label', 'team-opt');
        row.style.setProperty('--team', c.main); row.style.setProperty('--team-soft', c.soft); row.style.setProperty('--team-dark', c.dark);
        const box = el('input'); box.type = 'checkbox'; box.name = 'team'; box.value = t.key; box.checked = chosen.includes(t.key);
        const text = el('span', 'team-text');
        text.append(el('b', null, t.name), el('small', null, mock ? `${t.provider} · scripted` : `${shortModel(t.flagship)} leads · small: ${shortModel(t.small)}`));
        row.append(box, el('span', 'team-tag', t.tag ?? ''), text);
        list.append(row);
      }
    }
    const n = chosen.length;
    const okTeams = n >= 2 && n <= 4;
    $('#team-count').textContent = okTeams ? `${n} playing` : n < 2 ? 'pick at least two' : 'pick at most four';
    $('#team-pick').classList.toggle('bad', !okTeams);

    $('#cost-field').classList.toggle('off', mock);
    f.maxCostUsd.disabled = mock;
    const cap = Number(f.maxCostUsd.value) || this.presets?.defaults.maxCostUsd || 0;
    const warn = $('#spend-warning');
    warn.hidden = mock;
    warn.textContent = `This match calls paid LLM APIs. It stops once it has spent $${cap.toFixed(2)}.`;
    this.armed = false;
    const btn = $('#start-btn');
    btn.textContent = mock ? 'Start match' : `Start match (spends up to $${cap.toFixed(2)})`;
    btn.classList.toggle('danger', !mock);
    btn.disabled = !okTeams || !preset;
    $('#form-error').hidden = true;
  }

  async _submit() {
    const f = this.form.elements;
    const mock = f.mock.checked;
    const btn = $('#start-btn');
    const cap = Number(f.maxCostUsd.value) || this.presets?.defaults.maxCostUsd || 0;
    const teams = this._chosen();
    if (teams.length < 2 || teams.length > 4) return;
    if (!mock && !this.armed) {
      // Two clicks before real money is spent.
      this.armed = true;
      btn.textContent = `Click again to confirm: spend up to $${cap.toFixed(2)}`;
      return;
    }
    const body = { preset: f.preset.value, mock, teams };
    if (f.seed.value !== '') body.seed = Number(f.seed.value);
    if (!mock && f.maxCostUsd.value !== '') body.maxCostUsd = Number(f.maxCostUsd.value);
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
    const key = JSON.stringify(list.map(r => [r.id, r.live, r.ticks, r.teams.length, r.result?.winner]));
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
    if (!r.teams.length) teams.append(el('span', 'dim', 'drafting…'));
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
    if (r.live) { const live = el('span', 'badge live'); live.append(icon('dot'), ' live'); res.append(live); }
    else if (r.result) {
      const w = r.result.winner === 'draw' ? 'Draw' : `${r.teams.find(t => t.id === r.result.winner)?.name ?? r.result.winner} won`;
      res.append(el('b', null, w));
    } else res.append(el('span', 'dim', 'stopped'));
    res.append(el('small', null, `${r.ticks} ticks${r.mock ? '' : ` · ${fmtCost(r.costUsd)}`}`));
    a.append(meta, teams, res);
    return a;
  }
}
