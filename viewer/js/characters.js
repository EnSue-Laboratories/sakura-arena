// The voxel characters and their procedural animation.
// Thirteen come from GLB files (see assets/CREDITS.md); the two Agnes characters are
// original to this project and are built here from boxes (agnes.js), and so is the
// plain team-coloured doll that stands in for a character name we have no model for.
// A guest agent that brought its own picture is drawn as that doll with the picture
// on all four sides of its head.
// Every character has one node per movable part with pivots at the joints:
// body > armA, armB; footA; footB; head > face_open, face_happy, face_tight, hairback | tail | tailL, tailR.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { makeMallet } from './build.js';
import { buildAgnes, AGNES, UNKNOWN, PICTURE, PICTURE_HEAD } from './agnes.js';
import { clamp, avatarUrl } from './util.js';

const GLB = ['fable', 'opus', 'astra', 'sol', 'gemini', 'gemini_s', 'deepseek', 'deepseek_s', 'kimi', 'glm', 'grok', 'mimo', 'qwen'];
const KNOWN = [...GLB, ...AGNES];
const templates = new Map();
const nativeHeight = new Map();
/** Every character is drawn this tall (world units, feet to top), whatever its model's own size, role or state. */
const HEIGHT = 1.05;

function register(name, scene) {
  templates.set(name, scene);
  // Height of the solid parts only (helper objects do not count).
  const box = new THREE.Box3();
  scene.updateMatrixWorld(true);
  scene.traverse(o => { if (o.isMesh) { o.geometry.computeBoundingBox(); box.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld)); } });
  nativeHeight.set(name, Math.max(0.1, box.max.y - Math.min(0, box.min.y)));
}

export function loadCharacters() {
  for (const name of [...AGNES, UNKNOWN, PICTURE]) register(name, buildAgnes(name));
  const loader = new GLTFLoader();
  // A model file that fails to load is drawn as the stand-in; it does not stop the page.
  return Promise.all(GLB.map(name => new Promise(ok => {
    loader.load(`assets/characters/${name}.glb`, gltf => { register(name, gltf.scene); ok(); }, undefined, e => { console.warn(`character "${name}" could not be loaded; drawing the stand-in`, e); ok(); });
  })));
}

/** The model to draw for a character name. A name we do not know (or whose file failed to load) gets a
 *  plain doll tinted in its team's colour, never another team's character. */
export function characterName(name) {
  return templates.has(name) ? name : UNKNOWN;
}

/** Portrait image for a character. The Agnes portraits are drawings (SVG), the others are PNG; an unknown
 *  character has one neutral drawing for every expression. */
export function portraitUrl(character, expr = 'neutral') {
  if (!KNOWN.includes(character)) return 'assets/portraits/unknown.svg';
  return `assets/portraits/${character}/${expr}.${AGNES.includes(character) ? 'svg' : 'png'}`;
}

/** A guest's own picture as a square texture with a frame in its team's colour. The picture is untrusted:
 *  it is only ever drawn (as an image, then as this texture). Until it loads, and if it never does, the square
 *  shows a plain face on the team's pale colour. */
function pictureTexture(url, colors) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const g = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const paint = im => {
    g.fillStyle = colors.soft; g.fillRect(0, 0, 256, 256);
    if (im) { // centre crop to a square
      const side = Math.min(im.naturalWidth, im.naturalHeight);
      if (side > 0) g.drawImage(im, (im.naturalWidth - side) / 2, (im.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
    } else { // no picture (yet, or it could not be loaded): a plain face, so the doll is never blank
      g.fillStyle = colors.dark;
      g.fillRect(70, 88, 34, 50); g.fillRect(152, 88, 34, 50); g.fillRect(100, 176, 56, 14);
    }
    g.strokeStyle = colors.main; g.lineWidth = 18; g.strokeRect(0, 0, 256, 256);
    tex.needsUpdate = true;
  };
  paint(null);
  const im = new Image();
  im.onload = () => paint(im);
  im.src = url;
  return tex;
}
const PIC_GEO = new THREE.PlaneGeometry(1, 1);
const PIC_U = 0.07; // one voxel of the box-built dolls, in scene units
/** The picture on each side of the doll's head: [x, up, z, turn], in voxel units from the head's pivot. */
const PIC_SIDES = [[0, PICTURE_HEAD.up, PICTURE_HEAD.front, 0], [0, PICTURE_HEAD.up, -PICTURE_HEAD.front, Math.PI], [PICTURE_HEAD.side, PICTURE_HEAD.up, 0, Math.PI / 2], [-PICTURE_HEAD.side, PICTURE_HEAD.up, 0, -Math.PI / 2]];

const RING_GEO = new THREE.RingGeometry(0.3, 0.43, 28).rotateX(-Math.PI / 2);
const DISC_GEO = new THREE.CircleGeometry(0.3, 28).rotateX(-Math.PI / 2);
/** Which way an agent looks when it stands at home: from its base towards the middle of the map, but never
 *  with its back to the camera. `bx`, `bz` is the base's position measured from the centre. */
const MAX_TURN = 1.25;
export function homeFacing(bx, bz) {
  if (!bx && !bz) return Math.PI / 4;
  return clamp(Math.atan2(-bx, -bz), -MAX_TURN, MAX_TURN);
}

export class Character {
  constructor(info, colors) {
    this.id = info.id;
    this.info = info;
    this.runner = info.speed > 1;
    // An agent with its own picture is the plain doll in its team's colour, wearing the picture.
    const picture = avatarUrl(info);
    const name = picture ? PICTURE : characterName(info.character);
    this.S = HEIGHT / (nativeHeight.get(name) ?? 1); // normalised: every character ends up the same height
    this.phase = (info.id.charCodeAt(0) * 7 + info.id.charCodeAt(1) * 13) % 6.28;

    this.root = new THREE.Group();
    this.tilt = new THREE.Group();
    this.root.add(this.tilt);

    const template = templates.get(name);
    this.model = template.clone(true);
    this.model.scale.setScalar(this.S);
    this.tilt.add(this.model);
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.tint = name === UNKNOWN || name === PICTURE ? colors.main : '#ffffff'; // the dolls wear their team's colour
    this.mat.color.set(this.tint);
    this.n = {};
    this.model.traverse(o => {
      this.n[o.name] = o;
      if (o.isMesh) { o.material = this.mat; o.castShadow = true; }
    });
    this.faces = ['open', 'happy', 'tight'].map(k => this.n[`face_${k}`]).filter(Boolean);
    this.picMat = null;
    if (picture && this.n.head) {
      // The picture is its face, on every side so it shows whichever way the doll turns. It glows a little,
      // so it stays readable on the sides the sun does not reach.
      const tex = pictureTexture(picture, colors);
      this.picMat = new THREE.MeshLambertMaterial({ map: tex, emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: 0.4 });
      for (const [x, y, z, turn] of PIC_SIDES) {
        const side = new THREE.Mesh(PIC_GEO, this.picMat);
        side.position.set(x * PIC_U, y * PIC_U, z * PIC_U);
        side.rotation.y = turn;
        side.scale.setScalar(PICTURE_HEAD.size * PIC_U);
        this.n.head.add(side);
      }
    }
    this.height = HEIGHT;

    this.mallet = makeMallet();
    this.mallet.position.set(0, -0.12, 0.02);
    this.mallet.visible = false;
    (this.n.armA ?? this.model).add(this.mallet);

    // where a carried flag is planted: behind the left shoulder
    this.flagMount = new THREE.Group();
    this.flagMount.position.set(-0.2, 0.3, -0.16);
    this.tilt.add(this.flagMount);

    const ringMat = new THREE.MeshBasicMaterial({ color: colors.main, transparent: true, opacity: 0.95 });
    this.ring = new THREE.Mesh(RING_GEO, ringMat);
    this.ring.position.y = 0.022;
    const disc = new THREE.Mesh(DISC_GEO, new THREE.MeshBasicMaterial({ color: colors.soft, transparent: true, opacity: 0.5 }));
    disc.position.y = -0.004;
    this.ring.add(disc);
    this.root.add(this.ring);

    this.mode = 'normal';
    this.hidden = false;
    this.home = Math.PI / 4; // the world sets the real one once it knows where the team's base is (setHome)
    this.facing = this.home;
    this.root.rotation.y = this.facing;
    this.walkPhase = 0;
    this.flash = 0;
    this.cheer = false;
    this.faceBase = 'open';
    this.faceTimer = 0;
    this.resetAnim();
    this.setFace('open');
  }

  /** Where "home" is: the agent turns to face the middle of the map from there. */
  setHome(bx, bz) {
    const still = this.facing === this.home;
    this.home = homeFacing(bx, bz);
    if (still) { this.facing = this.home; this.root.rotation.y = this.home; }
  }

  /** Values the animation cues drive; everything else is derived from mode and time. */
  resetAnim() {
    this.a = { lift: 0, lean: 0, roll: 0, squash: 1, armA: 0, armB: 0, walk: 0, spin: 0, fade: 1, grow: 1 };
    this.mallet.visible = false;
  }

  /** 'normal' | 'water' (stranded in a pond) | 'ghost' (knocked out, waiting at its base) | 'gone' (out for good). */
  setMode(mode) {
    this.mode = mode;
    const ghost = mode === 'ghost';
    this.root.visible = mode !== 'gone';
    this.ring.visible = mode === 'normal';
    if (this.n.footA) this.n.footA.visible = !ghost;
    if (this.n.footB) this.n.footB.visible = !ghost;
    this.mat.color.set(ghost ? '#e4f2ff' : this.tint);
    this.picMat?.color.set(ghost ? '#e4f2ff' : '#ffffff');
    this.model.traverse(o => { if (o.isMesh) o.castShadow = !ghost; });
    this.faceBase = mode === 'water' ? 'tight' : 'open';
    if (!this.faceTimer) this.setFace(this.faceBase);
  }

  setFace(name, secs = 0) {
    for (const f of this.faces) {
      const on = f.name === `face_${name}`;
      f.visible = on;
      if (on) f.position.set(0, 0, 0);
    }
    this.faceTimer = secs;
  }

  faceTo(dx, dz) {
    if (dx || dz) this.facing = Math.atan2(dx, dz);
  }

  hit() { this.flash = 1; }

  update(dt, t) {
    const a = this.a, S = this.S, n = this.n, ph = this.phase;
    if (this.faceTimer > 0) { this.faceTimer -= dt; if (this.faceTimer <= 0) { this.faceTimer = 0; this.setFace(this.faceBase); } }

    // turn towards the facing angle the short way round
    let d = this.facing - this.root.rotation.y + a.spin;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.root.rotation.y += a.spin ? d : d * clamp(dt * 16);

    let lift = a.lift, lean = a.lean, roll = a.roll;
    let armAx = a.armA, armBx = a.armB, armZ = 0.1, footA = 0, footB = 0, hair = 0;

    if (a.walk > 0) {
      this.walkPhase += dt * (this.runner ? 21 : 16);
      const s = Math.sin(this.walkPhase) * a.walk;
      footA = s * 0.9; footB = -s * 0.9;
      armAx += -s * 0.8; armBx += s * 0.8;
      lift += Math.abs(s) * 0.07;
      lean += 0.14 * a.walk;
      hair = 0.25 * a.walk;
    }

    if (this.mode === 'normal' && this.cheer) {
      lift += Math.abs(Math.sin(t * 6.5 + ph)) * 0.2;
      armAx += -2.7; armBx += -2.7; armZ = 0.35;
      if (!this.faceTimer) this.setFace('happy', 0.5);
    } else if (this.mode === 'normal') {
      lift += Math.sin(t * 2.4 + ph) * 0.012;
      armAx += Math.sin(t * 2.4 + ph) * 0.07; armBx -= Math.sin(t * 2.4 + ph) * 0.07;
    } else if (this.mode === 'water') {
      lift += -0.5 * S + Math.sin(t * 5 + ph) * 0.035;
      armAx += -2.5 + Math.sin(t * 12 + ph) * 0.55; armBx += -2.5 + Math.sin(t * 12 + ph + 2.6) * 0.55;
      armZ = 0.55;
      roll += Math.sin(t * 4.2 + ph) * 0.1;
      lean += -0.12;
    } else if (this.mode === 'ghost') {
      lift += 0.5 + Math.sin(t * 1.7 + ph) * 0.09;
      armZ = 0.7;
      roll += Math.sin(t * 1.3 + ph) * 0.08;
      lean += 0.08;
      hair = 0.2;
    }

    this.tilt.position.y = lift;
    this.tilt.rotation.x = lean;
    this.tilt.rotation.z = roll;
    const sq = a.squash, g = a.grow;
    this.tilt.scale.set(g * (1 + (1 - sq) * 0.5), g * sq, g * (1 + (1 - sq) * 0.5));

    if (n.armA) { n.armA.rotation.x = armAx; n.armA.rotation.z = armZ; }
    if (n.armB) { n.armB.rotation.x = armBx; n.armB.rotation.z = -armZ; }
    if (n.footA) n.footA.rotation.x = footA;
    if (n.footB) n.footB.rotation.x = footB;
    if (n.head) { n.head.rotation.z = Math.sin(t * 1.3 + ph) * 0.03; n.head.rotation.x = this.mode === 'water' ? -0.25 : 0; }
    if (n.hairback) n.hairback.rotation.x = hair + Math.sin(t * 2 + ph) * 0.04;
    if (n.tail) n.tail.rotation.y = Math.sin(t * 3 + ph) * 0.3;
    if (n.tailL) n.tailL.rotation.z = Math.sin(t * 3 + ph) * 0.12 + hair;
    if (n.tailR) n.tailR.rotation.z = -Math.sin(t * 3 + ph) * 0.12 - hair;

    // opacity: ghosts and hidden agents stay visible to spectators, but faded
    const op = (this.mode === 'ghost' ? 0.45 : this.hidden ? 0.5 : 1) * a.fade;
    this.mat.opacity = op;
    this.mat.transparent = op < 0.995;
    this.ring.material.opacity = 0.95 * a.fade * (this.hidden ? 0.6 : 1);
    if (this.flash > 0) this.flash = Math.max(0, this.flash - dt * 4);
    const e = this.flash * 0.6 + (this.mode === 'ghost' ? 0.3 : 0);
    this.mat.emissive.setRGB(e, e * (this.mode === 'ghost' ? 1.05 : 0.92), e * (this.mode === 'ghost' ? 1.25 : 0.95));
    if (this.picMat) { this.picMat.opacity = op; this.picMat.transparent = op < 0.995; this.picMat.emissiveIntensity = 0.4 + this.flash * 0.5; }
  }

  /** Where the name plate goes, above the head (offset from the root). */
  plateY() {
    return this.tilt.position.y + this.height * this.a.grow + 0.2;
  }
}
