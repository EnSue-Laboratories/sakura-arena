// Draws the portraits of the two Agnes characters (original to Sakura Arena)
// as small SVG files: seven expressions and a round-crop avatar each.
// Run: node viewer/assets/portraits/make-agnes.mjs

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SKIN = '#ffe3d3', SKIN_D = '#f6c9b8', BLUSH = '#ffb3c7', GOLD = '#ffd166', WHITE = '#f6f1ff', LINE = '#4a2a6b';

const LOOKS = {
  agnes: { hair: '#7a4fd6', hairD: '#5f39b8', pale: '#cdb8ff', eye: '#3b1f6e', iris: '#8e6be0', dress: '#8e6be0', dressD: '#6a48c4' },
  agnes_s: { hair: '#b79cf5', hairD: '#9a7de6', pale: '#e6dbff', eye: '#5b36a8', iris: '#a98bf0', dress: '#f6f1ff', dressD: '#8e6be0' },
};

function eyes(expr, L) {
  const one = (cx, flip) => {
    const s = flip ? -1 : 1;
    const brow = (y1, y2) => `<path d="M${cx - 15 * s} ${y1} L${cx + 15 * s} ${y2}" stroke="${L.hairD}" stroke-width="4.5" stroke-linecap="round" fill="none"/>`;
    const open = (ry = 15, look = [0, 0]) => `<ellipse cx="${cx}" cy="124" rx="11.5" ry="${ry}" fill="#fff"/><ellipse cx="${cx + look[0]}" cy="${125 + look[1]}" rx="9.5" ry="${Math.min(ry - 1, 12.5)}" fill="${L.eye}"/><ellipse cx="${cx + look[0]}" cy="${128 + look[1]}" rx="6" ry="6.5" fill="${L.iris}"/><circle cx="${cx + look[0] - 3.5}" cy="${119 + look[1]}" r="3.4" fill="#fff"/><path d="M${cx - 13} ${124 - ry + 3} Q${cx} ${124 - ry - 5} ${cx + 13} ${124 - ry + 3}" stroke="${LINE}" stroke-width="3.5" stroke-linecap="round" fill="none"/>`;
    switch (expr) {
      case 'happy': return `<path d="M${cx - 13} 128 Q${cx} 110 ${cx + 13} 128" stroke="${LINE}" stroke-width="5" stroke-linecap="round" fill="none"/>`;
      case 'angry': return open(11) + brow(100, 110);
      case 'shocked': return `<ellipse cx="${cx}" cy="123" rx="13" ry="16" fill="#fff" stroke="${LINE}" stroke-width="3"/><circle cx="${cx}" cy="124" r="5" fill="${L.eye}"/>` + brow(96, 93);
      case 'sad': return open(12, [0, 2]) + brow(107, 99) + (flip ? '' : `<path d="M${cx + 10} 138 q5 9 0 13 q-5 -4 0 -13z" fill="#8fd3f4"/>`);
      case 'smug': return `<path d="M${cx - 12} 124 h24 a12 11 0 0 1 -24 0z" fill="${L.eye}"/><path d="M${cx - 14} 123 h28" stroke="${LINE}" stroke-width="4" stroke-linecap="round"/><circle cx="${cx - 3}" cy="128" r="2.6" fill="#fff"/>` + brow(105, 102);
      case 'thinking': return open(14, [4 * (flip ? 1 : 1), -4]) + brow(flip ? 99 : 104, flip ? 96 : 104);
      default: return open();
    }
  };
  return one(104, false) + one(152, true);
}

function mouth(expr) {
  switch (expr) {
    case 'happy': return '<path d="M116 148 Q128 166 140 148z" fill="#d9535f" stroke="#4a2a6b" stroke-width="2.5" stroke-linejoin="round"/>';
    case 'angry': return '<path d="M118 156 Q128 147 138 156" stroke="#4a2a6b" stroke-width="3.5" stroke-linecap="round" fill="none"/>';
    case 'shocked': return '<ellipse cx="128" cy="155" rx="7" ry="9" fill="#d9535f" stroke="#4a2a6b" stroke-width="2.5"/>';
    case 'sad': return '<path d="M119 157 Q128 150 137 157" stroke="#4a2a6b" stroke-width="3.5" stroke-linecap="round" fill="none"/>';
    case 'smug': return '<path d="M117 151 Q130 160 142 147" stroke="#4a2a6b" stroke-width="3.5" stroke-linecap="round" fill="none"/>';
    case 'thinking': return '<path d="M122 153 h11" stroke="#4a2a6b" stroke-width="3.5" stroke-linecap="round"/>';
    default: return '<path d="M119 150 Q128 158 137 150" stroke="#4a2a6b" stroke-width="3.5" stroke-linecap="round" fill="none"/>';
  }
}

function bust(name, expr) {
  const L = LOOKS[name], leader = name === 'agnes';
  const backHair = leader
    ? `<path d="M58 120 C52 40 204 40 198 120 C204 190 214 230 206 256 H50 C42 230 52 190 58 120z" fill="${L.hairD}"/>`
    : `<path d="M60 122 C54 46 202 46 196 122 C200 160 196 182 186 190 H70 C60 182 56 160 60 122z" fill="${L.hairD}"/>
       <circle cx="58" cy="62" r="24" fill="${L.hair}"/><circle cx="198" cy="62" r="24" fill="${L.hair}"/>
       <path d="M70 76 l12 -10 M186 76 l-12 -10" stroke="#6a48c4" stroke-width="7" stroke-linecap="round"/>`;
  const body = leader
    ? `<path d="M72 256 C74 214 100 198 128 198 C156 198 182 214 184 256z" fill="${L.dress}"/>
       <path d="M104 202 L128 226 L152 202 L140 196 H116z" fill="${WHITE}"/>
       <path d="M128 222 l-13 -8 v16z M128 222 l13 -8 v16z" fill="${GOLD}"/><circle cx="128" cy="222" r="4" fill="#fff3c4"/>`
    : `<path d="M76 256 C78 216 102 200 128 200 C154 200 178 216 180 256z" fill="${L.dress}"/>
       <path d="M70 256 C70 218 96 198 128 198 C160 198 186 218 186 256 H170 C168 230 150 214 128 214 C106 214 88 230 86 256z" fill="${L.dressD}"/>
       <circle cx="128" cy="216" r="6" fill="${GOLD}"/>`;
  const fringe = leader
    ? `<path d="M68 112 C66 62 104 50 128 50 C152 50 190 62 188 112 C180 96 168 86 156 84 L150 104 L140 82 C132 80 124 80 116 82 L106 108 L98 86 C84 90 74 98 68 112z" fill="${L.hair}"/>
       <path d="M116 82 L124 52 C130 51 134 51 138 52 L140 82 C132 80 124 80 116 82z" fill="${L.pale}"/>
       <path d="M124 50 C122 34 134 28 142 34 C134 34 132 42 134 50z" fill="${L.hair}"/>
       <g transform="translate(176 84)"><path d="M0 -15 L4 -4 L15 0 L4 4 L0 15 L-4 4 L-15 0 L-4 -4z" fill="${GOLD}" stroke="#e0a92e" stroke-width="2" stroke-linejoin="round"/></g>`
    : `<path d="M66 116 C62 64 102 52 128 52 C154 52 194 64 190 116 C186 104 180 96 174 92 L170 106 L160 88 L152 104 L142 86 L132 104 L122 86 L112 104 L102 88 L92 106 L84 92 C76 98 70 106 66 116z" fill="${L.hair}"/>
       <path d="M84 92 L92 106 L102 88 C96 86 90 88 84 92z M152 104 L160 88 L170 106 L174 92 C166 86 158 86 152 88z" fill="${L.hairD}" opacity=".6"/>
       <rect x="80" y="72" width="16" height="7" rx="3.500" fill="${GOLD}" transform="rotate(-20 88 75)"/>`;
  const sides = leader
    ? `<path d="M64 116 C60 150 66 176 76 190 C72 160 76 136 78 116z M192 116 C196 150 190 176 180 190 C184 160 180 136 178 116z" fill="${L.hair}"/>`
    : `<path d="M64 118 C60 146 64 166 74 178 C72 154 76 136 78 118z M192 118 C196 146 192 166 182 178 C184 154 180 136 178 118z" fill="${L.hair}"/>`;
  return `${backHair}${body}
    <rect x="116" y="170" width="24" height="34" rx="10" fill="${SKIN_D}"/>
    <ellipse cx="128" cy="124" rx="60" ry="57" fill="${SKIN}"/>
    <ellipse cx="88" cy="145" rx="10" ry="6" fill="${BLUSH}" opacity=".75"/><ellipse cx="168" cy="145" rx="10" ry="6" fill="${BLUSH}" opacity=".75"/>
    ${eyes(expr, L)}${mouth(expr)}${sides}${fringe}`;
}

const svg = (inner, viewBox = '0 0 256 256', extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="256" height="256">${extra}${inner}</svg>\n`;

for (const name of Object.keys(LOOKS)) {
  mkdirSync(join(here, name), { recursive: true });
  for (const expr of ['neutral', 'happy', 'angry', 'shocked', 'sad', 'smug', 'thinking']) writeFileSync(join(here, name, `${expr}.svg`), svg(bust(name, expr)));
  // the avatar: the neutral face, cropped square for a round frame
  writeFileSync(join(here, name, 'avatar.svg'), svg(bust(name, 'neutral'), '38 32 180 180', '<rect x="38" y="32" width="180" height="180" fill="#f1e9ff"/>'));
}
console.log('wrote', Object.keys(LOOKS).join(', '));
