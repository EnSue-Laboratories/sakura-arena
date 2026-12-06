// The viewer's icon set: inline SVG, one style (24px grid, round 2px strokes,
// soft tinted fills), coloured with currentColor so icons follow team and
// text colours. No emoji anywhere in the UI.

const SOFT = 'fill="currentColor" fill-opacity=".2"';
const SOLID = 'fill="currentColor" stroke="none"';

const PATHS = {
  // --- theme
  blossom: `<g stroke-width="1.5" ${SOFT}><ellipse cx="12" cy="6.300" rx="2.900" ry="4"/><ellipse cx="12" cy="6.300" rx="2.900" ry="4" transform="rotate(72 12 12)"/><ellipse cx="12" cy="6.300" rx="2.900" ry="4" transform="rotate(144 12 12)"/><ellipse cx="12" cy="6.300" rx="2.900" ry="4" transform="rotate(216 12 12)"/><ellipse cx="12" cy="6.300" rx="2.900" ry="4" transform="rotate(288 12 12)"/></g><circle cx="12" cy="12" r="1.700" ${SOLID}/>`,
  petal: `<path d="M12 21C6.200 17.200 5 10.300 8.400 4.400L12 7.200l3.600-2.800C19 10.300 17.800 17.200 12 21z" ${SOFT}/>`,
  mochi: `<path d="M3.500 14.500C3.500 9.500 7.200 6 12 6s8.500 3.500 8.500 8.500c0 2.300-3.800 4-8.500 4s-8.500-1.700-8.500-4z" ${SOFT}/><path d="M4.200 13.500c5 2.300 10.600 2.300 15.600 0"/>`,
  leaf: `<path d="M5 19C5 10 10 5 20 4c-.5 10-5.500 15-15 15z" ${SOFT}/><path d="M5 19c2.800-4.800 6.300-8 10.500-10.500"/>`,
  // --- actions
  move: `<ellipse cx="8" cy="15.500" rx="2.600" ry="4" transform="rotate(-14 8 15.500)" ${SOFT}/><ellipse cx="16" cy="8.500" rx="2.600" ry="4" transform="rotate(14 16 8.500)" ${SOFT}/>`,
  wait: `<path d="M7 3h10M7 21h10"/><path d="M8 3c0 5.200 8 5.300 8 9s-8 3.800-8 9h8c0-5.200-8-5.300-8-9s8-3.800 8-9H8z" ${SOFT}/>`,
  bonk: `<rect x="3.200" y="3.800" width="11.500" height="7.400" rx="2.200" transform="rotate(-38 9 7.500)" ${SOFT}/><path d="M11.800 11.600l8 8.600"/>`,
  shoot: `<path d="M21.500 12c-2.500-3.600-6.300-5.100-10-4.300l1.700 4.300-1.700 4.300c3.700.8 7.500-.7 10-4.300z" ${SOFT}/><path d="M3.500 8.500h4M2.500 12h5.500M3.500 15.500h4"/>`,
  firework: `<path d="M12 2.500V7M12 17v4.500M2.500 12H7M17 12h4.500M5.300 5.300l3.200 3.200M15.500 15.500l3.200 3.200M18.700 5.300l-3.200 3.200M8.500 15.500l-3.200 3.200"/><circle cx="12" cy="12" r="1.700" ${SOLID}/>`,
  fence: `<path d="M6 4v17M12 3v18M18 4v17M3 9h18M3 15.500h18"/>`,
  bridge: `<path d="M2.500 17.500c3.200-8.600 15.800-8.600 19 0z" ${SOFT}/><path d="M2 17.500h20M7.500 12.300v5.200M12 11v6.500M16.500 12.300v5.200"/>`,
  rescue: `<circle cx="12" cy="12" r="9" ${SOFT}/><circle cx="12" cy="12" r="3.600"/><path d="M5.600 5.600l3.900 3.900M14.500 14.500l3.900 3.900M18.400 5.600l-3.900 3.900M9.500 14.500l-3.900 3.900"/>`,
  runner: `<path d="M4.500 6l6 6-6 6M12.500 6l6 6-6 6"/>`,
  // --- states
  ghost: `<path d="M5 21V11a7 7 0 0114 0v10l-2.300-2.100-2.400 2.100-2.300-2.100-2.300 2.100-2.400-2.100L5 21z" ${SOFT}/><circle cx="9.500" cy="11" r="1.100" ${SOLID}/><circle cx="14.500" cy="11" r="1.100" ${SOLID}/>`,
  drop: `<path d="M12 3c3.500 4.600 6.200 7.600 6.200 11.200a6.200 6.200 0 01-12.400 0C5.800 10.600 8.500 7.600 12 3z" ${SOFT}/>`,
  drops: `<path d="M8.200 3.500c2.300 3 4.200 5 4.200 7.600a4.200 4.200 0 01-8.400 0c0-2.600 1.900-4.600 4.200-7.600z" ${SOFT}/><path d="M16.800 11.500c1.700 2.300 3.200 3.800 3.200 5.700a3.200 3.200 0 01-6.400 0c0-1.900 1.500-3.400 3.200-5.700z" ${SOFT}/>`,
  warn: `<path d="M12 3.500l9.500 16.500h-19L12 3.500z" ${SOFT}/><path d="M12 10v4.600"/><circle cx="12" cy="17.300" r=".9" ${SOLID}/>`,
  // --- capture the flag
  flag: `<path d="M6 21.500V3"/><path d="M6 4.200h12l-3.200 4 3.200 4H6z" ${SOFT}/>`,
  fuse: `<path d="M12 21.500c-3.500 0-6-2.400-6-5.700 0-3 2.200-4.700 3.300-7.300.5 1.700 1.300 2.500 2.200 2.900-.2-3 .5-6.200 3-8.400.2 3.200 3.500 5.900 3.500 10.300 0 4.400-2.600 8.200-6 8.200z" ${SOFT}/>`,
  base: `<path d="M5.500 10.800V20h13v-9.200" ${SOFT}/><path d="M2.800 11.500L12 4.500l9.200 7M10 20v-5h4v5"/>`,
  gate: `<path d="M3 5.200c6 1.600 12 1.600 18 0M5 9.800h14M7.500 6.300V21M16.500 6.300V21"/>`,
  timer: `<circle cx="12" cy="13.500" r="7.500" ${SOFT}/><path d="M12 13.500V9.300M9.500 3h5"/>`,
  respawn: `<path d="M19.500 12a7.500 7.500 0 11-2.700-5.800"/><path d="M19.800 3.800v4.700h-4.700"/>`,
  pass: `<path d="M3.500 17.500c2.500-9.500 13-11.500 17-3.500"/><path d="M20.900 9.300l-.4 4.800-4.600-1.100"/>`,
  ladder: `<path d="M8 3v18M16 3v18M8 7.500h8M8 12h8M8 16.500h8"/>`,
  basket: `<path d="M4 10.500h16l-1.800 9H5.800L4 10.500z" ${SOFT}/><path d="M8 10.500l4-6.500 4 6.500"/>`,
  coin: `<circle cx="12" cy="12" r="8.500" ${SOFT}/><path d="M14.800 9.400c-.5-1-1.500-1.600-2.800-1.600-1.700 0-2.900.8-2.900 2.100 0 3 5.900 1.300 5.900 4.300 0 1.300-1.300 2.100-3 2.100-1.400 0-2.500-.6-3-1.600M12 6v1.800M12 16.300V18"/>`,
  stop: `<rect x="6" y="6" width="12" height="12" rx="2.600" fill="currentColor"/>`,
  // --- talk
  lock: `<rect x="5" y="11" width="14" height="10" rx="2.600" ${SOFT}/><path d="M8.200 11V8a3.800 3.800 0 017.600 0v3"/>`,
  megaphone: `<path d="M4 10v4a1.500 1.500 0 001.500 1.500H8l8 4.500V4L8 8.500H5.500A1.500 1.500 0 004 10z" ${SOFT}/><path d="M19.300 9.300a4.200 4.200 0 010 5.400M8.200 15.500l1.400 5"/>`,
  chat: `<path d="M4 6.500A2.500 2.500 0 016.500 4h11A2.500 2.500 0 0120 6.500v7a2.500 2.500 0 01-2.500 2.500h-6.300l-5 4v-4.100A2.500 2.500 0 014 13.500v-7z" ${SOFT}/>`,
  eye: `<path d="M2.500 12C5 7.600 8.300 5.500 12 5.500s7 2.100 9.500 6.500c-2.500 4.400-5.800 6.500-9.500 6.500S5 16.400 2.500 12z" ${SOFT}/><circle cx="12" cy="12" r="2.800"/>`,
  send: `<path d="M20.500 3.500l-6.300 17-3.700-7.200-7-3.800 17-6z" ${SOFT}/><path d="M20.500 3.500l-10 9.800"/>`,
  thought: `<path d="M7.600 15.500a4 4 0 01-.7-7.900 5 5 0 019.600-.9 4.200 4.200 0 01.6 8.300c-1 .5-8.200.5-9.500.5z" ${SOFT}/><circle cx="7" cy="19" r="1.300"/><circle cx="4" cy="21.300" r=".8" ${SOLID}/>`,
  // --- who plays a seat, and the waiting room
  guest: `<circle cx="12" cy="8" r="3.700" ${SOFT}/><path d="M4.800 20.500c.7-4.300 3.500-6.500 7.200-6.500s6.500 2.200 7.200 6.500z" ${SOFT}/>`,
  bot: `<rect x="4.500" y="8.500" width="15" height="11" rx="3.200" ${SOFT}/><path d="M12 8.500V5M2.500 12.800v2.800M21.500 12.800v2.800"/><circle cx="12" cy="4" r="1.300" ${SOLID}/><circle cx="9.300" cy="13.300" r="1.300" ${SOLID}/><circle cx="14.700" cy="13.300" r="1.300" ${SOLID}/>`,
  seat: `<path d="M7 12V6.500a2.500 2.500 0 012.500-2.500h5A2.500 2.500 0 0117 6.500V12" ${SOFT}/><rect x="4.500" y="12" width="15" height="4.500" rx="2" ${SOFT}/><path d="M6.500 16.500V20M17.500 16.500V20"/>`,
  copy: `<rect x="8.500" y="8.500" width="11.500" height="11.500" rx="2.500" ${SOFT}/><path d="M15.500 5.500V5A2 2 0 0013.500 3H6a2 2 0 00-2 2v7.500a2 2 0 002 2h.500"/>`,
  tick: `<path d="M4.500 12.800l4.800 4.700L19.500 7"/>`,
  // --- results
  trophy: `<path d="M8 4h8v5.200a4 4 0 01-8 0V4z" ${SOFT}/><path d="M8 5.500H5a3.200 3.200 0 003.400 4.100M16 5.500h3a3.200 3.200 0 01-3.400 4.100M12 13.200V17M8.500 20.500h7M9.800 17h4.400v3.500H9.800z"/>`,
  draw: `<path d="M5 9h14M5 15h14"/>`,
  star: `<path d="M12 3.500l2.600 5.400 5.900.8-4.300 4.100 1.100 5.800L12 16.800l-5.300 2.800 1.100-5.800-4.300-4.100 5.900-.8L12 3.500z" fill="currentColor"/>`,
  // --- controls
  play: `<path d="M8 5.500v13l11-6.500L8 5.500z" fill="currentColor"/>`,
  pause: `<path d="M8.500 5.500v13M15.500 5.500v13" stroke-width="3.400"/>`,
  first: `<path d="M6 5v14"/><path d="M19 5.800v12.400L9.500 12 19 5.800z" fill="currentColor"/>`,
  prev: `<path d="M14.500 5.500L8 12l6.500 6.500"/>`,
  next: `<path d="M9.500 5.500L16 12l-6.500 6.500"/>`,
  close: `<path d="M6 6l12 12M18 6L6 18"/>`,
  info: `<circle cx="12" cy="12" r="9"/><path d="M12 11v5.500"/><circle cx="12" cy="7.700" r=".9" ${SOLID}/>`,
  video: `<rect x="2.500" y="6" width="13" height="12" rx="2.600" ${SOFT}/><path d="M15.500 10.700l6-3.200v9l-6-3.200z" ${SOFT}/>`,
  dot: `<circle cx="12" cy="12" r="5.500" ${SOLID}/>`,
  up: `<path d="M12 19.500V5M5.800 11L12 4.800l6.200 6.200"/>`,
  down: `<path d="M12 4.500V19M5.800 13l6.200 6.200 6.200-6.200"/>`,
  left: `<path d="M19.500 12H5M11 5.800L4.800 12l6.200 6.200"/>`,
  right: `<path d="M4.500 12H19M13 5.800l6.200 6.200-6.200 6.200"/>`,
};

export const ICON_NAMES = Object.keys(PATHS);

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Icon markup. With a label the icon is announced and shows a tooltip; without one it is decorative. */
export function svg(name, label = '', cls = '') {
  const body = PATHS[name] ?? PATHS.blossom;
  const a11y = label ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true"';
  return `<svg class="ic ic-${name}${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${a11y}>${label ? `<title>${esc(label)}</title>` : ''}${body}</svg>`;
}

const tpl = document.createElement('template');

/** Icon as a DOM node. */
export function icon(name, label = '', cls = '') {
  tpl.innerHTML = svg(name, label, cls);
  return tpl.content.firstChild;
}

/** Fills every `<span data-ic="name" data-ic-label="...">` placeholder in the static HTML. */
export function hydrateIcons(root = document) {
  for (const n of root.querySelectorAll('[data-ic]')) {
    if (n.firstChild) continue;
    n.append(icon(n.dataset.ic, n.dataset.icLabel ?? ''));
  }
}
