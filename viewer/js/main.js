// Entry point: routing between the lobby and a match, and global keys.

import { World } from './world.js';
import { loadCharacters } from './characters.js';
import { Hud } from './hud.js';
import { MatchView } from './match.js';
import { Lobby } from './lobby.js';
import { Exporter, ExportDialog } from './export.js';
import { LiveControls } from './live.js';
import { $ } from './util.js';
import { hydrateIcons } from './icons.js';

hydrateIcons();

const canvas = $('#stage');
const world = new World(canvas, $('#overlay'));
let match = null;
const hud = new Hud({
  goto: i => match?.goto(i),
  refreshHistory: () => { if (match?.header) hud.renderHistory(match, match.cur); },
  live: m => m.controls?.sync(m),
});
match = new MatchView(world, hud);
match.controls = new LiveControls(match, hud);
const lobby = new Lobby();
const exporter = new Exporter(world, match, hud);
const exportDialog = new ExportDialog(exporter, match, hud);
match.onExport = () => exportDialog.open();
match.onCancelExport = () => exporter.cancel();
$('#b-export').addEventListener('click', () => exportDialog.open());
const ready = loadCharacters();

/** The HUD covers the edges of the screen (a team panel in each corner, the top bar, the dock); tell the camera what is left. */
function layout() {
  if ($('#match').hidden) return;
  const rect = sel => $(sel).getBoundingClientRect();
  const w = window.innerWidth, h = window.innerHeight;
  const top = rect('#topbar'), dock = rect('#dock');
  world.setInsets({ top: top.bottom + 6, bottom: h - dock.top + 6, left: dock.left - 6, right: w - dock.right - 6 });
  hud.fitPanels();
}

async function route() {
  const m = location.hash.match(/^#\/match\/(.+)$/);
  const id = m ? decodeURIComponent(m[1]) : null;
  if (id) {
    lobby.hide();
    $('#match').hidden = false;
    document.body.dataset.view = 'match';
    world.start();
    layout();
    try { await ready; } catch (e) {
      hud.showMessage('The characters could not be loaded', String(e?.message ?? e), { back: true });
      return;
    }
    if (match.id !== id) await match.open(id);
    layout();
  } else {
    match.close();
    world.stop();
    $('#match').hidden = true;
    document.body.dataset.view = 'lobby';
    lobby.show();
  }
}

window.addEventListener('hashchange', route);
window.addEventListener('resize', () => { layout(); });
new ResizeObserver(layout).observe($('#dock'));

window.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = e.target?.tagName;
  if (tag === 'INPUT' && e.target.type !== 'range' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (!$('#credits').hidden) { if (e.key === 'Escape') $('#credits').hidden = true; return; }
  if ($('#match').hidden) return;
  if (e.key === ' ' && tag === 'BUTTON') return; // let Space press the focused button
  if (match.key(e)) { e.preventDefault(); return; }
  if (e.key === 'Escape') location.hash = '#/';
});

for (const b of document.querySelectorAll('[data-credits]')) b.addEventListener('click', () => { $('#credits').hidden = false; });
$('#credits').addEventListener('click', e => { if (e.target === e.currentTarget || e.target.matches('[data-close-credits]')) $('#credits').hidden = true; });

// For debugging from the console.
window.sakura = { world, match, hud, exporter };

route();
