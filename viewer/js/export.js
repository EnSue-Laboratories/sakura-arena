// Video export: renders a finished match frame by frame (3D scene + a
// canvas-drawn HUD) and saves it as a video file, entirely in the browser.
//
// Preferred path: WebCodecs. Each frame is drawn, encoded and timestamped by
// frame number, so the result does not depend on the wall clock and the tab
// may be in the background. H.264 goes into MP4, otherwise VP9 / VP8 into WebM
// (both written by mux.js). Fallback when WebCodecs is missing: MediaRecorder
// on the canvas stream, which records in real time and needs the tab visible.

import { playTick } from './director.js';
import { ExportHud } from './exporthud.js';
import { muxMp4, muxWebm } from './mux.js';
import { $, el } from './util.js';
import { icon } from './icons.js';

export const FPS = 30;
export const SIZES = [{ w: 1920, h: 1080, label: '1920 x 1080 (Full HD)' }, { w: 1280, h: 720, label: '1280 x 720' }];
export const SPEEDS = [1, 2];
const INTRO_S = 1.0, OUTRO_S = 1.6, RESULT_S = 3.5, KEY_EVERY = 60;

/** A turn of the event loop that is not throttled in background tabs (unlike setTimeout). */
const breathe = (() => {
  const ch = new MessageChannel();
  let wake = null;
  ch.port1.onmessage = () => { const w = wake; wake = null; w?.(); };
  return () => new Promise(ok => { wake = ok; ch.port2.postMessage(0); });
})();

const bitrateFor = (w, h) => Math.round(w * h * FPS * 0.13);

/** Works out what this browser can produce. `prefer` ('mp4' | 'webm' | 'recorder') is for testing. */
export async function pickFormat(w, h, prefer = '') {
  const bitrate = bitrateFor(w, h);
  if ('VideoEncoder' in window && typeof VideoFrame === 'function' && prefer !== 'recorder') {
    const base = { width: w, height: h, bitrate, framerate: FPS, latencyMode: 'quality' };
    const tries = [];
    if (prefer !== 'webm') for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028']) tries.push({ container: 'mp4', codec, cfg: { ...base, codec, avc: { format: 'avc' } }, label: 'MP4 video (H.264)', ext: 'mp4' });
    if (prefer !== 'mp4') {
      tries.push({ container: 'webm', codec: 'vp9', cfg: { ...base, codec: 'vp09.00.40.08' }, label: 'WebM video (VP9)', ext: 'webm' });
      tries.push({ container: 'webm', codec: 'vp8', cfg: { ...base, codec: 'vp8' }, label: 'WebM video (VP8)', ext: 'webm' });
    }
    for (const t of tries) {
      try { if ((await VideoEncoder.isConfigSupported(t.cfg)).supported) return { kind: 'webcodecs', ...t }; } catch { /* try the next one */ }
    }
  }
  if ('MediaRecorder' in window && HTMLCanvasElement.prototype.captureStream && prefer !== 'mp4' && prefer !== 'webm') {
    for (const [mime, label, ext] of [['video/mp4;codecs=avc1.640028', 'MP4 video (H.264)', 'mp4'], ['video/mp4', 'MP4 video', 'mp4'], ['video/webm;codecs=vp9', 'WebM video (VP9)', 'webm'], ['video/webm', 'WebM video', 'webm']]) {
      if (MediaRecorder.isTypeSupported(mime)) return { kind: 'recorder', mime, label, ext, bitrate };
    }
  }
  return null;
}

class Cancelled extends Error { constructor() { super('cancelled'); this.name = 'Cancelled'; } }

export class Exporter {
  constructor(world, match, hud) {
    this.world = world; this.match = match; this.hud = hud;
    this.busy = false; this.abort = false; this.last = null;
    window.addEventListener('hashchange', () => this.cancel());
  }

  cancel() { if (this.busy) this.abort = true; }

  /** Renders the whole match. Returns { blob, name, format, frames, seconds }. */
  async run({ width = 1920, height = 1080, speed = 1, prefer = '', onProgress = () => {} } = {}) {
    const m = this.match, w = this.world;
    if (this.busy) throw new Error('An export is already running.');
    if (!m.header || !m.frames.length) throw new Error('There is no match to export.');
    if (m.live) throw new Error('This match is still being played.');
    const format = await pickFormat(width, height, prefer);
    if (!format) throw new Error('This browser cannot encode video.');

    this.busy = true; this.abort = false;
    m.pause();
    m.exporting = true;
    const savedCur = m.cur;
    w.stop();
    const scale = width / 1920;
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    this.canvas = canvas; // kept so the last frame drawn can be inspected when debugging
    const xhud = new ExportHud({ header: m.header, match: m, world: w, hud: this.hud, width });
    const hooks = i => ({
      hp: (id, v) => xhud.hp(id, v), expr: (id, name, secs) => xhud.expr(id, name, secs), banner: b => xhud.banner(b),
      baseHp: (team, v) => xhud.baseHp(team, v), score: (team, n) => xhud.score(team, n), flag: partial => xhud.setFlag(partial),
      out: (id, back) => xhud.out(id, back), overtime: () => xhud.overtime(true), firstKo: i === m.firstKo,
    });
    let sink = null;
    try {
      await xhud.preload();
      w.beginExport(width, height, ExportHud.insets(scale));
      sink = format.kind === 'webcodecs' ? await this._encoderSink(format, canvas, width, height) : await this._recorderSink(format, canvas);

      let n = 0;
      const emit = async () => {
        if (this.abort) throw new Cancelled();
        w.update(1 / FPS);                         // advances the scene and renders the 3D view
        xhud.drawSky(ctx, width, height);
        ctx.drawImage(w.canvas, 0, 0, width, height);
        xhud.draw(ctx);
        await sink.frame(n++);
      };
      const hold = async secs => { for (let i = 0, k = Math.round(secs * FPS); i < k; i++) await emit(); };

      const frames = m.frames, last = frames.length - 1;
      w.clearTexts();
      w.snap(frames[0]);
      xhud.frameStart(0); xhud.commit(frames[0], 0);
      xhud.banner({ icon: 'blossom', title: m.header.teams.map(t => t.name).join(' vs '), sub: `${m.header.preset} preset, seed ${m.header.seed}${m.header.mock ? ', scripted bots' : ''}` });
      onProgress(0, last);
      await hold(INTRO_S);
      for (let i = 1; i <= last; i++) {
        xhud.frameStart(i);
        playTick(w, frames[i - 1], frames[i], hooks(i));
        w.timeScale = speed;
        while (w.timeline.active) await emit();
        w.snap(frames[i]);
        xhud.commit(frames[i], i);
        onProgress(i, last);
      }
      await hold(OUTRO_S);
      if (m.result || m.error) { xhud.showResult(); await hold(RESULT_S); }
      const blob = await sink.finish();
      const out = { blob, name: `${m.id}.${format.ext}`, format, frames: n, seconds: n / FPS, width, height, speed };
      this.last = out;
      return out;
    } catch (e) {
      sink?.close();
      throw e;
    } finally {
      w.endExport();
      m.exporting = false;
      this.busy = false;
      m._show(Math.min(savedCur, m.frames.length - 1));
      w.start();
    }
  }

  /** WebCodecs: frames are stamped by number, so nothing here depends on real time. */
  async _encoderSink(format, canvas, width, height) {
    const chunks = [];
    let description = null, failure = null;
    const enc = new VideoEncoder({
      output: (chunk, meta) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        chunks.push({ data, key: chunk.type === 'key', ts: chunk.timestamp });
        const d = meta?.decoderConfig?.description;
        if (d && !description) description = new Uint8Array(d instanceof ArrayBuffer ? d : d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
      },
      error: e => { failure = e; },
    });
    enc.configure(format.cfg);
    const usPerFrame = 1e6 / FPS;
    return {
      frame: async n => {
        if (failure) throw failure;
        const vf = new VideoFrame(canvas, { timestamp: Math.round(n * usPerFrame), duration: Math.round(usPerFrame) });
        enc.encode(vf, { keyFrame: n % KEY_EVERY === 0 });
        vf.close();
        while (enc.encodeQueueSize > 4) await breathe();
        if (n % 2 === 0) await breathe();           // keep the page (and the cancel button) responsive
      },
      finish: async () => {
        await enc.flush();
        enc.close();
        if (failure) throw failure;
        for (let i = 1; i < chunks.length; i++) if (chunks[i].ts < chunks[i - 1].ts) throw new Error('The encoder returned frames out of order.');
        if (format.container === 'mp4') {
          if (!description) throw new Error('The encoder did not describe its H.264 stream.');
          return muxMp4({ chunks, description, width, height, fps: FPS });
        }
        return muxWebm({ chunks, codec: format.codec, width, height, fps: FPS });
      },
      close: () => { try { if (enc.state !== 'closed') enc.close(); } catch { /* already closed */ } },
    };
  }

  /** MediaRecorder: real-time capture, paced to the frame rate. Stalls if the tab is hidden. */
  async _recorderSink(format, canvas) {
    const stream = canvas.captureStream(0);
    const track = stream.getVideoTracks()[0];
    const rec = new MediaRecorder(stream, { mimeType: format.mime, videoBitsPerSecond: format.bitrate });
    const parts = [];
    rec.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
    const stopped = new Promise(ok => { rec.onstop = ok; });
    rec.start(1000);
    const t0 = performance.now();
    return {
      frame: async n => {
        track.requestFrame();
        const due = t0 + ((n + 1) * 1000) / FPS;
        const wait = due - performance.now();
        if (wait > 1) await new Promise(ok => setTimeout(ok, wait)); else await breathe();
      },
      finish: async () => { rec.stop(); await stopped; track.stop(); return new Blob(parts, { type: format.mime.split(';')[0] }); },
      close: () => { try { if (rec.state !== 'inactive') rec.stop(); track.stop(); } catch { /* already stopped */ } },
    };
  }
}

function save(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

const mmss = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/** The export card: options, progress with cancel, and the finished file. */
export class ExportDialog {
  constructor(exporter, match, hud) {
    this.x = exporter; this.m = match; this.hud = hud;
    this.size = SIZES[0]; this.speed = 1;
  }

  open() {
    const m = this.m;
    if (!m.header) return;
    if (this.x.busy) return;
    const card = el('div', 'vcard export');
    const head = el('h2');
    head.append(icon('video'), ' Export video');
    card.append(head);
    if (m.live) {
      card.append(el('p', 'dim', 'This match is still being played. A video can be exported once it has finished.'));
      card.append(this._foot([['Close', () => this.hud.hideVeil(), 'primary']]));
      this.hud._veil('export', card);
      return;
    }
    card.append(el('p', 'dim', 'Renders the whole match from the first tick to the result, with the team panels, flag and fuse, chat and callouts, at 30 frames a second.'));
    const form = el('div', 'xform');
    const pick = (label, options, current, onPick) => {
      const row = el('div', 'xrow');
      row.append(el('span', 'xlabel', label));
      const group = el('div', 'seg');
      for (const o of options) {
        const b = el('button', `segbtn${o.value === current ? ' on' : ''}`, o.label);
        b.type = 'button';
        b.addEventListener('click', () => { onPick(o.value); for (const s of group.children) s.classList.toggle('on', s === b); refresh(); });
        group.append(b);
      }
      row.append(group);
      return row;
    };
    form.append(pick('Size', SIZES.map(s => ({ value: s, label: s.label })), this.size, v => { this.size = v; }));
    form.append(pick('Speed', SPEEDS.map(s => ({ value: s, label: `${s}x` })), this.speed, v => { this.speed = v; }));
    const fmt = el('p', 'xformat', 'Checking what this browser can encode…');
    form.append(fmt);
    card.append(form);
    const start = el('button', 'btn primary', 'Export video');
    start.type = 'button'; start.disabled = true;
    const close = el('button', 'btn', 'Close');
    close.type = 'button';
    close.addEventListener('click', () => this.hud.hideVeil());
    const foot = el('div', 'vfoot');
    foot.append(close, start);
    card.append(foot);
    let token = 0;
    const refresh = async () => {
      const mine = ++token;
      start.disabled = true;
      const f = await pickFormat(this.size.w, this.size.h);
      if (mine !== token) return;
      fmt.replaceChildren();
      if (!f) { fmt.textContent = 'This browser cannot encode video, so export is not available here.'; fmt.classList.add('bad'); return; }
      fmt.append(el('b', null, `${m.id}.${f.ext}`), ` · ${f.label}, ${this.size.w} x ${this.size.h}`);
      const note = el('small', null, f.kind === 'webcodecs'
        ? 'Every frame is rendered and encoded in turn, so you can leave this tab in the background while it works.'
        : 'This browser records in real time: keep this tab visible until the export finishes, or the video will stall.');
      if (f.kind !== 'webcodecs') note.classList.add('warnnote');
      fmt.append(note);
      start.disabled = false;
    };
    start.addEventListener('click', () => this._run());
    this.hud._veil('export', card);
    refresh();
  }

  _foot(buttons) {
    const foot = el('div', 'vfoot');
    for (const [label, fn, cls] of buttons) { const b = el('button', `btn ${cls ?? ''}`, label); b.type = 'button'; b.addEventListener('click', fn); foot.append(b); }
    return foot;
  }

  async _run() {
    const card = el('div', 'vcard export');
    const head = el('h2');
    head.append(icon('video'), ' Exporting video');
    const status = el('p', 'xstatus', 'Getting ready…');
    const bar = el('div', 'xbar'); const fill = el('i'); bar.append(fill);
    const note = el('p', 'dim', 'Playback controls are locked until the export finishes.');
    const cancel = el('button', 'btn', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', () => { cancel.disabled = true; status.textContent = 'Cancelling…'; this.x.cancel(); });
    const foot = el('div', 'vfoot'); foot.append(cancel);
    card.append(head, status, bar, note, foot);
    this.hud._veil('export', card);
    try {
      const out = await this.x.run({
        width: this.size.w, height: this.size.h, speed: this.speed,
        onProgress: (i, n) => { status.textContent = i >= n ? 'Finishing the file…' : `Tick ${i} of ${n}`; fill.style.width = `${n ? (i / n) * 100 : 0}%`; },
      });
      save(out.blob, out.name);
      const done = el('div', 'vcard export');
      const h = el('h2'); h.append(icon('video'), ' Video saved');
      done.append(h);
      const p = el('p');
      p.append(el('b', null, out.name), ` · ${out.format.label}, ${out.width} x ${out.height}, ${mmss(out.seconds)} long, ${(out.blob.size / 1048576).toFixed(1)} MB`);
      done.append(p, el('p', 'dim', 'The file went to your downloads. The viewer is back where you left it.'));
      done.append(this._foot([['Download again', () => save(out.blob, out.name)], ['Close', () => this.hud.hideVeil(), 'primary']]));
      this.hud._veil('export', done);
    } catch (e) {
      const fail = el('div', 'vcard export');
      const h = el('h2'); h.append(icon('video'), e?.name === 'Cancelled' ? ' Export cancelled' : ' Export failed');
      fail.append(h, el('p', 'dim', e?.name === 'Cancelled' ? 'No file was saved. The viewer is back where you left it.' : String(e?.message ?? e)));
      fail.append(this._foot([['Close', () => this.hud.hideVeil(), 'primary']]));
      this.hud._veil('export', fail);
    }
  }
}
