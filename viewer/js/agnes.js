// Two original voxel characters for the Agnes team, made for Sakura Arena:
// "agnes" (the leader: long violet hair, a star hairpin) and "agnes_s" (the
// partner: a lavender bob with two buns and a little cape). They follow the
// proportions and node layout of the other characters (big head, small body,
// one node per movable part) so the same animation code drives them, but the
// designs, colours and shapes are our own and carry no logo or trademark.
//
// Boxes are given in voxel units as [x0, x1, y0, y1, z0, z1, colour]:
// x is left-right, y is front(-) to back(+), z is up.

import * as THREE from 'three';
import { piece, merge } from './build.js';

export const AGNES = ['agnes', 'agnes_s'];
/** The stand-in drawn for a character name this viewer has no model for. */
export const UNKNOWN = 'unknown';
/** The same doll with a large plain head: a guest agent's own picture goes on its four sides (characters.js). */
export const PICTURE = 'picture';
/** Where those pictures sit, in voxel units from the head's pivot: their size, height, and how far out front/back and sideways. */
export const PICTURE_HEAD = { size: 7.6, up: 4.25, front: 3.96, side: 4.26 };
const U = 0.07;
const BOX = new THREE.BoxGeometry(1, 1, 1);

const SKIN = '#ffe3d3', BLUSH = '#ffb3c7', MOUTH = '#c7686c', WHITE = '#f6f1ff', GOLD = '#ffd166';

/** Eyes and mouth for the three faces, as thin slabs on the front of the head. `z0` is the chin height. */
function faces(z0, eye) {
  const f = -3.12, b = -2.98;
  const pair = fn => [...fn(1), ...fn(-1)];
  const cheeks = pair(s => [[s * 2.3, s * 3.1, f, b, z0 + 1.0, z0 + 1.5, BLUSH]]);
  return {
    face_open: [
      ...pair(s => [[s * 1.0, s * 2.2, f, b, z0 + 1.7, z0 + 3.7, eye], [s * 1.25, s * 1.65, f - 0.03, b, z0 + 3.0, z0 + 3.4, '#ffffff'], [s * 1.0, s * 2.2, f - 0.01, b, z0 + 1.7, z0 + 2.2, '#b79cf5']]),
      [-0.45, 0.45, f, b, z0 + 0.9, z0 + 1.2, MOUTH], ...cheeks,
    ],
    face_tight: [
      ...pair(s => [[s * 0.9, s * 2.3, f, b, z0 + 2.3, z0 + 2.9, eye]]),
      [-0.6, 0.6, f, b, z0 + 0.9, z0 + 1.15, MOUTH], ...cheeks,
    ],
    face_happy: [
      ...pair(s => [[s * 0.9, s * 2.3, f, b, z0 + 2.9, z0 + 3.5, eye], [s * 0.9, s * 1.35, f, b, z0 + 2.3, z0 + 2.9, eye], [s * 1.85, s * 2.3, f, b, z0 + 2.3, z0 + 2.9, eye]]),
      [-0.6, 0.6, f, b, z0 + 0.65, z0 + 1.4, '#d9535f'], ...cheeks,
    ],
  };
}

const SPECS = {
  // The leader: long violet hair with a pale streak, lilac dress, star hairpin.
  agnes: (() => {
    const HAIR = '#7a4fd6', HAIR_D = '#5f39b8', PALE = '#cdb8ff', DRESS = '#8e6be0', DRESS_D = '#6a48c4', BOOT = '#4b2a7a';
    return {
      body: { pivot: [0, 0, 0], boxes: [
        [-3, 3, -2, 2, 2.4, 6.5, DRESS],
        [-3.6, 3.6, -2.6, 2.6, 2, 3.3, DRESS_D], [-3.7, 3.7, -2.7, 2.7, 2, 2.3, WHITE],
        [-3.1, 3.1, -2.1, 2.1, 3.5, 3.9, WHITE],
        [-2.2, 2.2, -2.25, -1.9, 5.5, 6.5, WHITE], [-0.7, 0.7, -2.5, -2.1, 4.8, 5.6, GOLD],
      ] },
      armA: { parent: 'body', pivot: [3.5, 0, 6.2], boxes: [[3, 4, -0.6, 0.6, 4.4, 6.3, '#a98bf0'], [3, 4, -0.6, 0.6, 3.6, 4.4, SKIN], [2.95, 4.05, -0.65, 0.65, 4.4, 4.7, WHITE]] },
      armB: { parent: 'body', pivot: [-3.5, 0, 6.2], boxes: [[-4, -3, -0.6, 0.6, 4.4, 6.3, '#a98bf0'], [-4, -3, -0.6, 0.6, 3.6, 4.4, SKIN], [-4.05, -2.95, -0.65, 0.65, 4.4, 4.7, WHITE]] },
      footA: { pivot: [1.4, 0, 2], boxes: [[0.6, 2.2, -1.5, 0.9, 0, 1.2, BOOT], [0.8, 2, -0.9, 0.7, 1.2, 2.2, WHITE]] },
      footB: { pivot: [-1.4, 0, 2], boxes: [[-2.2, -0.6, -1.5, 0.9, 0, 1.2, BOOT], [-2, -0.8, -0.9, 0.7, 1.2, 2.2, WHITE]] },
      head: { pivot: [0, 0, 6.5], boxes: [
        [-3.5, 3.5, -3, 3, 6.5, 12.6, SKIN],
        [-4, 4, -3.6, 3.7, 11.7, 13.4, HAIR], [-3, 3, -2.6, 2.8, 13.4, 13.9, HAIR_D],
        [-4.2, -3.3, -2.6, 3.7, 7.2, 12, HAIR], [3.3, 4.2, -2.6, 3.7, 7.2, 12, HAIR],
        [-4, 4, 2.8, 3.9, 6.8, 12, HAIR_D],
        [-3.6, -0.9, -3.65, -2.9, 10.6, 11.9, HAIR], [0.3, 3.6, -3.65, -2.9, 11, 11.9, HAIR], [-0.9, 0.3, -3.7, -2.9, 11.1, 11.9, PALE],
        [-4.25, -3.4, -3.3, -2.5, 8.4, 11.2, HAIR_D], [3.4, 4.25, -3.3, -2.5, 8.4, 11.2, HAIR_D],
        [-0.35, 0.35, -0.6, 0.3, 13.9, 14.8, HAIR], [0.1, 0.9, -0.6, 0.3, 14.5, 15, HAIR],
        // star hairpin: two crossed bars and a centre
        [1.7, 3.3, -3.9, -3.6, 11.0, 11.45, GOLD], [2.28, 2.72, -3.9, -3.6, 10.4, 12.05, GOLD], [2.1, 2.9, -3.95, -3.6, 10.82, 11.62, '#fff3c4'],
      ] },
      hairback: { parent: 'head', pivot: [0, 3.6, 11], boxes: [[-3.2, 3.2, 3.3, 4.5, 4.6, 11, HAIR], [-2.6, 2.6, 3.4, 4.6, 3.4, 4.6, PALE], [-1.2, 1.2, 4.4, 4.8, 6, 10, HAIR_D]] },
      ...Object.fromEntries(Object.entries(faces(6.5, '#3b1f6e')).map(([k, boxes]) => [k, { parent: 'head', pivot: [0, 0, 6.5], boxes }])),
    };
  })(),

  // The partner: a lavender bob with two buns, a white dress and a short cape.
  agnes_s: (() => {
    const HAIR = '#b79cf5', HAIR_D = '#9a7de6', TIE = '#6a48c4', CAPE = '#8e6be0', SHOE = '#7a4fd6';
    return {
      body: { pivot: [0, 0, 0], boxes: [
        [-2.6, 2.6, -2, 2, 2.2, 5.5, WHITE],
        [-3.2, 3.2, -2.5, 2.5, 2, 3.1, WHITE], [-3.3, 3.3, -2.6, 2.6, 2, 2.35, CAPE],
        [-3.1, 3.1, -2.3, 2.4, 4.2, 5.5, CAPE], [-3.2, 3.2, -2.4, 2.5, 4.2, 4.5, TIE],
        [-0.6, 0.6, -2.6, -2.2, 4.5, 5.2, GOLD],
      ] },
      armA: { parent: 'body', pivot: [3.1, 0, 5.2], boxes: [[2.6, 3.6, -0.6, 0.6, 3.8, 5.3, WHITE], [2.6, 3.6, -0.6, 0.6, 3.1, 3.8, SKIN]] },
      armB: { parent: 'body', pivot: [-3.1, 0, 5.2], boxes: [[-3.6, -2.6, -0.6, 0.6, 3.8, 5.3, WHITE], [-3.6, -2.6, -0.6, 0.6, 3.1, 3.8, SKIN]] },
      footA: { pivot: [1.3, 0, 2], boxes: [[0.5, 2.1, -1.5, 0.9, 0, 1.1, SHOE], [0.75, 1.85, -0.8, 0.7, 1.1, 2.1, SKIN]] },
      footB: { pivot: [-1.3, 0, 2], boxes: [[-2.1, -0.5, -1.5, 0.9, 0, 1.1, SHOE], [-1.85, -0.75, -0.8, 0.7, 1.1, 2.1, SKIN]] },
      head: { pivot: [0, 0, 5.5], boxes: [
        [-3.5, 3.5, -3, 3, 5.5, 11.6, SKIN],
        [-4, 4, -3.6, 3.7, 10.7, 12.4, HAIR], [-3, 3, -2.6, 2.8, 12.4, 12.9, HAIR_D],
        [-4.2, -3.3, -2.8, 3.7, 6.6, 11, HAIR], [3.3, 4.2, -2.8, 3.7, 6.6, 11, HAIR],
        [-4, 4, 2.8, 3.9, 6.2, 11, HAIR_D],
        [-3.6, 3.6, -3.65, -2.9, 9.7, 10.9, HAIR], [-1.6, -0.8, -3.7, -2.9, 9.4, 10.9, HAIR_D], [1.2, 2, -3.7, -2.9, 9.4, 10.9, HAIR_D],
        [-2.9, -2.2, -3.75, -3.6, 10.1, 10.6, GOLD],
      ] },
      tailL: { parent: 'head', pivot: [3.6, 0.4, 11.4], boxes: [[3.5, 5.5, -0.7, 1.5, 10.5, 12.6, HAIR], [3.9, 5.1, -0.4, 1.2, 12.6, 13, HAIR_D], [3.3, 3.8, -0.5, 1.3, 10.9, 12.2, TIE]] },
      tailR: { parent: 'head', pivot: [-3.6, 0.4, 11.4], boxes: [[-5.5, -3.5, -0.7, 1.5, 10.5, 12.6, HAIR], [-5.1, -3.9, -0.4, 1.2, 12.6, 13, HAIR_D], [-3.8, -3.3, -0.5, 1.3, 10.9, 12.2, TIE]] },
      ...Object.fromEntries(Object.entries(faces(5.5, '#5b36a8')).map(([k, boxes]) => [k, { parent: 'head', pivot: [0, 0, 5.5], boxes }])),
    };
  })(),
};

// The stand-in for an unknown character: a plain doll in whites and pale greys with no hair, clothes or
// markings of any team. The viewer tints it with its team's colour, so it cannot be taken for another team.
SPECS[UNKNOWN] = (() => {
  const A = '#ffffff', B = '#e6e6ea', C = '#cfcfd6', INK = '#3a3a44';
  const f = -3.12, b = -2.98, z0 = 6;
  const pair = fn => [...fn(1), ...fn(-1)];
  const face = boxes => ({ parent: 'head', pivot: [0, 0, z0], boxes });
  return {
    body: { pivot: [0, 0, 0], boxes: [[-2.8, 2.8, -2, 2, 2.2, 6, B], [-3.2, 3.2, -2.4, 2.4, 2, 3, C], [-1, 1, -2.2, -1.9, 3.6, 5.2, A]] },
    armA: { parent: 'body', pivot: [3.3, 0, 5.7], boxes: [[2.8, 3.8, -0.6, 0.6, 3.3, 5.8, C]] },
    armB: { parent: 'body', pivot: [-3.3, 0, 5.7], boxes: [[-3.8, -2.8, -0.6, 0.6, 3.3, 5.8, C]] },
    footA: { pivot: [1.4, 0, 2], boxes: [[0.6, 2.2, -1.5, 0.9, 0, 1.2, C], [0.8, 2, -0.9, 0.7, 1.2, 2.2, B]] },
    footB: { pivot: [-1.4, 0, 2], boxes: [[-2.2, -0.6, -1.5, 0.9, 0, 1.2, C], [-2, -0.8, -0.9, 0.7, 1.2, 2.2, B]] },
    head: { pivot: [0, 0, z0], boxes: [[-3.5, 3.5, -3, 3, z0, z0 + 6.2, A], [-3.8, 3.8, -3.3, 3.3, z0 + 5.4, z0 + 6.8, C], [-0.5, 0.5, -0.5, 0.5, z0 + 6.8, z0 + 8, C], [-0.9, 0.9, -0.9, 0.9, z0 + 8, z0 + 9.4, B]] },
    face_open: face([...pair(s => [[s * 1.1, s * 2.1, f, b, z0 + 2.2, z0 + 3.8, INK]]), [-0.5, 0.5, f, b, z0 + 1, z0 + 1.3, INK]]),
    face_tight: face([...pair(s => [[s * 0.9, s * 2.3, f, b, z0 + 2.7, z0 + 3.2, INK]]), [-0.6, 0.6, f, b, z0 + 1, z0 + 1.25, INK]]),
    face_happy: face([...pair(s => [[s * 0.9, s * 2.3, f, b, z0 + 3.1, z0 + 3.6, INK], [s * 0.9, s * 1.35, f, b, z0 + 2.5, z0 + 3.1, INK], [s * 1.85, s * 2.3, f, b, z0 + 2.5, z0 + 3.1, INK]]), [-0.6, 0.6, f, b, z0 + 0.8, z0 + 1.5, INK]]),
  };
})();

// The picture-headed doll: the same body, with a big plain box for a head and no face of its own.
SPECS[PICTURE] = (() => {
  const { body, armA, armB, footA, footB } = SPECS[UNKNOWN];
  const A = '#ffffff', C = '#cfcfd6', z0 = 6;
  return {
    body, armA, armB, footA, footB,
    head: { pivot: [0, 0, z0], boxes: [[-4.2, 4.2, -3.9, 3.9, z0 + 0.2, z0 + 8.3, A], [-4.4, 4.4, -4.1, 4.1, z0 + 8.3, z0 + 8.9, C], [-1.2, 1.2, -1.2, 1.2, z0 - 0.4, z0 + 0.2, C]] },
  };
})();

/** Voxel coordinates to scene coordinates (y up, the face towards +z). */
const at = (x, y, z) => new THREE.Vector3(x * U, z * U, -y * U);

export function buildAgnes(name) {
  const spec = SPECS[name];
  const root = new THREE.Group();
  root.name = name;
  const nodes = {};
  for (const [key, part] of Object.entries(spec)) {
    const pivot = at(...part.pivot);
    const pieces = part.boxes.map(([x0, x1, y0, y1, z0, z1, color]) => {
      const c = at((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2).sub(pivot);
      return piece(BOX, color, { p: [c.x, c.y, c.z], s: [Math.abs(x1 - x0) * U, Math.abs(z1 - z0) * U, Math.abs(y1 - y0) * U] });
    });
    const mesh = new THREE.Mesh(merge(pieces), new THREE.MeshLambertMaterial({ vertexColors: true }));
    mesh.name = key;
    nodes[key] = { mesh, pivot, parent: part.parent };
  }
  for (const n of Object.values(nodes)) {
    const parent = n.parent ? nodes[n.parent] : null;
    n.mesh.position.copy(n.pivot);
    if (parent) { n.mesh.position.sub(parent.pivot); parent.mesh.add(n.mesh); } else root.add(n.mesh);
  }
  return root;
}
