// Controls that only exist while a match is being played live: the
// spectator's chat box (messages enter the match as "AUDIENCE"), the spending
// cap with the pause when it is reached, and the button that ends the match
// early. Replays and finished matches show none of it.

import { $, el, fmtCost, teamColor } from './util.js';
import { icon } from './icons.js';

const MAX_CAP = 200;           // the server's ceiling for a cap
const STEPS = [1, 5, 10];      // the quick "+$5" style buttons
const fmtCap = usd => `$${Number.isInteger(usd) ? usd : usd.toFixed(2)}`;

export class LiveControls {
  constructor(match, hud) {
    this.m = match; this.hud = hud;
    this.form = $('#say'); this.to = $('#say-to'); this.text = $('#say-text'); this.send = $('#say-send');
    this.note = $('#live-note');
    this.chip = $('#budget-chip'); this.pop = $('#budget-pop'); this.pause = $('#pause-card');
    this.stop = $('#b-stop');
    this.key = {};
    this._bind();
    this.reset();
  }

  _bind() {
    this.form.addEventListener('submit', e => { e.preventDefault(); this._say(); });
    this.to.addEventListener('change', () => this._target());
    // Escape leaves the box; every other key stays in it (the page's shortcuts ignore inputs)
    this.form.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); e.target.blur(); } });

    // while paused the card in the middle of the screen is the form, so the chip points there
    this.chip.addEventListener('click', () => { if (this.m.budget?.paused) this.capPause.input.focus(); else this._togglePop(this.pop.hidden); });
    document.addEventListener('pointerdown', e => { if (!this.pop.hidden && !this.pop.contains(e.target) && !this.chip.contains(e.target)) this._togglePop(false); });
    this.pop.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); this._togglePop(false); this.chip.focus(); } });
    this.pause.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); e.target.blur?.(); } });

    this.capPop = this._capBox(this.pop, false);
    this.capPause = this._capBox(this.pause, true);
    this._armable(this.stop, { idle: 'End match', armed: 'End it now?', busy: 'Ending', title: 'End the match after the tick being played; it is then decided as it stands' });
  }

  /** A different match (or none) is on screen. */
  reset() {
    clearTimeout(this.noteTimer);
    this.note.hidden = true;
    this.key = {};
    this.text.value = '';
    this.to.replaceChildren();
    this.forTeams = '';
    this.form.hidden = true; this.chip.hidden = true; this.pop.hidden = true; this.pause.hidden = true; this.stop.hidden = true;
    this.chip.setAttribute('aria-expanded', 'false');
    for (const b of [this.stop, this.capPause.end]) this._disarm(b);
    for (const box of [this.capPop, this.capPause]) { box.err.hidden = true; box.dirty = false; }
    $('#match').classList.remove('paused');
  }

  /** Called whenever the match's state may have changed (every tick, the budget event, the end). */
  sync(m = this.m) {
    const on = !!m.header && m.live && !m.ended;
    const b = m.budget;
    const capped = on && !!b && (b.maxCostUsd > 0 || b.paused);
    const paused = capped && b.paused;
    const spent = capped ? Math.max(b.costUsd, m.frames.at(-1)?.costUsd ?? 0) : 0;

    if (on) this._teams(m.header);
    this.form.hidden = !on;
    this.stop.hidden = !on;
    if (!on && !this.note.hidden) { clearTimeout(this.noteTimer); this.note.hidden = true; }
    if (on) this._stopState(m);

    // the cost chip: plain spend for replays and scripted matches, spend against the cap for a live paid one
    $('#cost-chip').hidden = capped;
    this.chip.hidden = !capped;
    if (!capped) { this.pop.hidden = true; this.chip.setAttribute('aria-expanded', 'false'); }
    this.pause.hidden = !paused;
    $('#match').classList.toggle('paused', paused);
    if (!capped) return;

    const key = `${spent.toFixed(4)}|${b.maxCostUsd}|${paused}`;
    if (this.key.budget === key) return;
    const wasPaused = this.key.paused;
    this.key.budget = key; this.key.paused = paused;
    this.chip.replaceChildren(icon('coin'), el('b', null, fmtCost(spent)), el('span', null, ` / ${fmtCap(b.maxCostUsd)}`));
    if (paused) this.chip.append(el('em', null, 'paused'));
    this.chip.classList.toggle('paused', paused);
    this.chip.classList.toggle('near', !paused && spent >= b.maxCostUsd * 0.8);
    this.chip.title = paused
      ? 'The match is paused at its spending cap. Click to add budget.'
      : `Model spend so far against the spending cap. The match pauses when it reaches ${fmtCap(b.maxCostUsd)}. Click to change the cap.`;
    for (const box of [this.capPop, this.capPause]) this._fillCap(box, spent, b.maxCostUsd, paused);
    // The card never takes the keyboard by itself: a key meant for the chat box must not press a button that spends money.
    if (paused && !wasPaused) { this.capPause.dirty = false; this.capPause.err.hidden = true; this._fillCap(this.capPause, spent, b.maxCostUsd, paused); this._togglePop(false); }
  }

  // ------------------------------------------------------------ spectator chat

  _teams(header) {
    const key = `${header.id}:${header.teams.map(t => t.id).join(',')}`;
    if (this.forTeams === key) return;
    this.forTeams = key;
    this.teams = Object.fromEntries(header.teams.map(t => [t.id, t]));
    this.to.replaceChildren(new Option('Everyone', ''));
    const group = document.createElement('optgroup');
    group.label = 'Whisper to one team';
    for (const t of header.teams) group.append(new Option(`${t.name} only`, t.id));
    this.to.append(group);
    this.text.maxLength = header.config.chatMaxLen ?? 200;
    this._target();
  }

  _target() {
    const t = this.teams?.[this.to.value];
    const c = t ? teamColor(t.color) : null;
    this.form.classList.toggle('whisper', !!t);
    this.form.style.setProperty('--team', c?.main ?? '');
    this.form.style.setProperty('--team-soft', c?.soft ?? '');
    this.form.style.setProperty('--team-dark', c?.dark ?? '');
    $('#say-ic').replaceChildren(icon(t ? 'lock' : 'megaphone'));
    this.text.placeholder = t ? `Whisper to ${t.name}` : 'Say something to the agents';
  }

  /** The T shortcut. Returns false when there is no box to focus (a replay). */
  focusChat() {
    if (this.form.hidden) return false;
    this.text.focus();
    return true;
  }

  async _say() {
    const text = this.text.value.trim();
    if (!text || this.sending) return;
    const team = this.to.value;
    this.sending = true; this.send.disabled = true;
    const r = await this.m.post('chat', team ? { text, team } : { text });
    this.sending = false; this.send.disabled = false;
    if (r.stale) return;
    if (r.error) return this._note(r.error, true);
    this.text.value = '';
    const whom = r.data.team ? `${this.teams[r.data.team]?.name ?? 'that team'} only` : 'everyone';
    this._note(`Sent to ${whom}. The agents read it next tick.`);
  }

  _note(text, bad = false) {
    clearTimeout(this.noteTimer);
    this.note.replaceChildren(icon(bad ? 'warn' : 'eye'), ` ${text}`);
    this.note.classList.toggle('bad', bad);
    this.note.hidden = false;
    this.noteTimer = setTimeout(() => { this.note.hidden = true; }, bad ? 5000 : 3200);
  }

  // ------------------------------------------------------------ ending the match

  /** A button that asks once more before it acts: the first click arms it, the second one within a few seconds fires. */
  _armable(btn, words) {
    btn._words = words;
    btn.title = words.title;
    btn.addEventListener('click', () => {
      if (btn.classList.contains('busy')) return;
      if (!btn.classList.contains('armed')) {
        btn.classList.add('armed');
        this._label(btn, words.armed);
        btn.title = 'Click again to end the match. This cannot be undone.';
        clearTimeout(btn._timer);
        btn._timer = setTimeout(() => this._disarm(btn), 4000);
        return;
      }
      this._end(btn);
    });
    btn.addEventListener('blur', () => { if (btn.classList.contains('armed')) this._disarm(btn); });
  }

  _label(btn, text) { const l = btn.querySelector('.lbl'); if (l.textContent !== text) l.textContent = text; }

  _disarm(btn) {
    if (!btn?._words) return;
    clearTimeout(btn._timer);
    btn.classList.remove('armed', 'busy');
    btn.disabled = false;
    btn.title = btn._words.title;
    this._label(btn, btn._words.idle);
  }

  async _end(btn) {
    clearTimeout(btn._timer);
    btn.classList.remove('armed');
    btn.classList.add('busy');
    this._label(btn, btn._words.busy);
    const r = await this.m.post('stop', {});
    if (r.stale) return;
    if (r.error) { this._disarm(btn); return this._note(r.error, true); }
    this.m.stopping = true;
    this.sync();
  }

  _stopState(m) {
    for (const btn of [this.stop, this.capPause.end]) {
      if (m.stopping) { btn.classList.remove('armed'); btn.classList.add('busy'); btn.disabled = true; this._label(btn, btn._words.busy); btn.title = 'The match is ending'; }
      else if (btn.disabled) this._disarm(btn);
    }
  }

  // ------------------------------------------------------------ the spending cap

  /** The cap form, used twice: in the popover under the cost chip, and in the card shown while paused. */
  _capBox(root, paused) {
    const head = el('div', 'cap-head');
    head.append(icon(paused ? 'timer' : 'coin'), el('b', null, paused ? 'Budget reached' : 'Spending cap'));
    const line = el('p', 'cap-line');
    const quick = el('div', 'cap-quick');
    const steps = STEPS.map(n => { const b = el('button', 'btn', `+$${n}`); b.type = 'button'; b.dataset.add = String(n); quick.append(b); return b; });
    const form = el('form', 'cap-form');
    form.autocomplete = 'off';
    form.noValidate = true; // _setCap explains what is wrong in words
    const label = el('label', null, 'New cap $');
    const input = el('input');
    input.type = 'number'; input.step = '0.01'; input.max = String(MAX_CAP); input.inputMode = 'decimal'; input.setAttribute('aria-label', 'New spending cap in US dollars');
    label.append(input);
    const set = el('button', 'btn primary', paused ? 'Set and continue' : 'Set cap'); set.type = 'submit';
    form.append(label, set);
    const err = el('p', 'cap-err'); err.hidden = true; err.setAttribute('role', 'alert');
    root.append(head, line, quick, form, err);
    const box = { root, line, steps, input, set, err, paused, dirty: false, end: null };
    if (paused) {
      const end = el('button', 'btn endbtn'); end.type = 'button';
      end.append(icon('stop'), el('span', 'lbl', 'End match now'));
      this._armable(end, { idle: 'End match now', armed: 'Click again to end it', busy: 'Ending', title: 'End the match now; it is decided as it stands' });
      const foot = el('div', 'cap-foot');
      foot.append(el('span', null, 'or'), end);
      root.append(foot);
      box.end = end;
    }
    input.addEventListener('input', () => { box.dirty = true; err.hidden = true; });
    form.addEventListener('submit', e => { e.preventDefault(); this._setCap(box, Number(input.value)); });
    for (const b of steps) b.addEventListener('click', () => this._setCap(box, Math.round((this.m.budget.maxCostUsd + Number(b.dataset.add)) * 100) / 100));
    return box;
  }

  _fillCap(box, spent, cap, paused) {
    box.line.textContent = box.paused
      ? `The match is paused: ${fmtCost(spent)} of the ${fmtCap(cap)} cap is spent. Add budget to continue.`
      : paused ? `Paused at ${fmtCost(spent)} of ${fmtCap(cap)}.` : `${fmtCost(spent)} spent of ${fmtCap(cap)}. The match pauses when it gets there.`;
    for (const b of box.steps) {
      const next = cap + Number(b.dataset.add);
      b.disabled = next > MAX_CAP;
      b.title = b.disabled ? `The cap cannot go above $${MAX_CAP}` : `Raise the cap to ${fmtCap(Math.round(next * 100) / 100)}`;
    }
    box.input.min = String(Math.round((Math.floor(spent * 100) / 100 + 0.01) * 100) / 100);
    // a number the spectator typed is never replaced under their hands
    if (!box.dirty) box.input.value = String(Math.min(MAX_CAP, Math.round((cap + 5) * 100) / 100));
  }

  async _setCap(box, cap) {
    const b = this.m.budget;
    if (!b) return;
    const spent = Math.max(b.costUsd, this.m.frames.at(-1)?.costUsd ?? 0);
    const fail = text => { box.err.textContent = text; box.err.hidden = false; };
    if (!Number.isFinite(cap) || cap <= 0) return fail('Enter an amount in dollars.');
    if (cap <= spent) return fail(`The cap must be more than the ${fmtCost(spent)} already spent.`);
    if (cap > MAX_CAP) return fail(`The cap cannot go above $${MAX_CAP}.`);
    if (box.busy) return;
    box.busy = true; box.set.disabled = true;
    const r = await this.m.post('budget', { maxCostUsd: cap });
    box.busy = false; box.set.disabled = false;
    if (r.stale) return;
    if (r.error) return fail(r.error);
    box.err.hidden = true; box.dirty = false;
    this._togglePop(false);
    this.m.setBudget(r.data); // the stream sends the same thing; this just does not wait for it
    this._note(r.data.paused ? `Cap set to ${fmtCap(r.data.maxCostUsd)}.` : `Cap set to ${fmtCap(r.data.maxCostUsd)}${b.paused ? '. The match continues.' : '.'}`);
  }

  _togglePop(open) {
    open = !!open && !this.chip.hidden && !this.m.budget?.paused;
    if (this.pop.hidden === !open) return;
    this.pop.hidden = !open;
    this.chip.setAttribute('aria-expanded', String(open));
    this.capPop.err.hidden = true;
    if (open) { this.capPop.dirty = false; this.key.budget = ''; this.sync(); this.capPop.input.focus(); this.capPop.input.select(); }
  }
}
