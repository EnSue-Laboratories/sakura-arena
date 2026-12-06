// One Points object for every particle in the scene: petals, splashes,
// sparks, dust. Simulated on the CPU, drawn with a tiny sprite-sheet shader.

import * as THREE from 'three';
import { particleAtlas } from './build.js';

export const SHAPE = { dot: 0, petal: 1, star: 2, ring: 3 };

const VERT = `
attribute float aSize; attribute vec4 aColor; attribute float aRot; attribute float aShape;
uniform float uScale;
varying vec4 vColor; varying float vRot; varying float vShape;
void main() {
  vColor = aColor; vRot = aRot; vShape = aShape;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uScale / max(0.1, -mv.z);
}`;
const FRAG = `
uniform sampler2D uMap;
varying vec4 vColor; varying float vRot; varying float vShape;
void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float c = cos(vRot), s = sin(vRot);
  uv = mat2(c, -s, s, c) * uv + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;
  float a = texture2D(uMap, vec2((uv.x + vShape) / 4.0, uv.y)).a * vColor.a;
  if (a < 0.02) discard;
  gl_FragColor = vec4(vColor.rgb, a);
  #include <colorspace_fragment>
}`;

const _c = new THREE.Color();

export class Particles {
  constructor(capacity = 3000) {
    this.cap = capacity;
    this.n = 0;
    const N = capacity;
    this.pos = new Float32Array(N * 3);
    this.vel = new Float32Array(N * 3);
    this.col = new Float32Array(N * 4);
    this.size = new Float32Array(N);
    this.rot = new Float32Array(N);
    this.shape = new Float32Array(N);
    // per-particle simulation data (not sent to the GPU)
    this.life = new Float32Array(N);
    this.maxLife = new Float32Array(N);
    this.size0 = new Float32Array(N);
    this.size1 = new Float32Array(N);
    this.alpha = new Float32Array(N);
    this.gravity = new Float32Array(N);
    this.drag = new Float32Array(N);
    this.spin = new Float32Array(N);
    this.sway = new Float32Array(N);
    this.floor = new Float32Array(N);

    const g = this.geo = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aRot', new THREE.BufferAttribute(this.rot, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aShape', new THREE.BufferAttribute(this.shape, 1).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG,
      uniforms: { uMap: { value: particleAtlas() }, uScale: { value: 800 } },
      transparent: true, depthWrite: false,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    this.time = 0;
  }

  /** o: { x,y,z, vx,vy,vz, life, size, sizeEnd, color, alpha, shape, gravity, drag, rot, spin, sway, floor } */
  emit(o) {
    if (this.n >= this.cap) return;
    const i = this.n++;
    this.pos[i * 3] = o.x; this.pos[i * 3 + 1] = o.y; this.pos[i * 3 + 2] = o.z;
    this.vel[i * 3] = o.vx ?? 0; this.vel[i * 3 + 1] = o.vy ?? 0; this.vel[i * 3 + 2] = o.vz ?? 0;
    _c.set(o.color ?? '#ffffff');
    this.col[i * 4] = _c.r; this.col[i * 4 + 1] = _c.g; this.col[i * 4 + 2] = _c.b; this.col[i * 4 + 3] = 0;
    this.life[i] = 0; this.maxLife[i] = o.life ?? 1;
    this.size0[i] = o.size ?? 0.1; this.size1[i] = o.sizeEnd ?? this.size0[i];
    this.alpha[i] = o.alpha ?? 1;
    this.shape[i] = o.shape ?? 0;
    this.gravity[i] = o.gravity ?? 0;
    this.drag[i] = o.drag ?? 0;
    this.rot[i] = o.rot ?? Math.random() * 6.28;
    this.spin[i] = o.spin ?? 0;
    this.sway[i] = o.sway ?? 0;
    this.floor[i] = o.floor ?? -1e9;
  }

  clear() { this.n = 0; this.geo.setDrawRange(0, 0); }

  update(dt) {
    this.time += dt;
    const { pos, vel, col, life, maxLife } = this;
    for (let i = 0; i < this.n; i++) {
      life[i] += dt;
      if (life[i] >= maxLife[i]) { this._swap(i, --this.n); i--; continue; }
      const k = life[i] / maxLife[i];
      const d = Math.max(0, 1 - this.drag[i] * dt);
      vel[i * 3] *= d; vel[i * 3 + 2] *= d;
      vel[i * 3 + 1] = vel[i * 3 + 1] * d - this.gravity[i] * dt;
      const sw = this.sway[i] ? Math.sin(this.time * 2.1 + i) * this.sway[i] : 0;
      pos[i * 3] += (vel[i * 3] + sw) * dt;
      pos[i * 3 + 1] += vel[i * 3 + 1] * dt;
      pos[i * 3 + 2] += (vel[i * 3 + 2] + sw * 0.6) * dt;
      if (pos[i * 3 + 1] < this.floor[i]) { pos[i * 3 + 1] = this.floor[i]; vel[i * 3] = vel[i * 3 + 1] = vel[i * 3 + 2] = 0; this.spin[i] = 0; this.sway[i] = 0; }
      this.rot[i] += this.spin[i] * dt;
      this.size[i] = this.size0[i] + (this.size1[i] - this.size0[i]) * k;
      // quick fade in, slow fade out
      col[i * 4 + 3] = this.alpha[i] * Math.min(1, k * 12) * Math.min(1, (1 - k) * 3.5);
    }
    const g = this.geo;
    g.setDrawRange(0, this.n);
    g.attributes.position.needsUpdate = true;
    g.attributes.aColor.needsUpdate = true;
    g.attributes.aSize.needsUpdate = true;
    g.attributes.aRot.needsUpdate = true;
    g.attributes.aShape.needsUpdate = true;
  }

  _swap(i, j) {
    if (i === j) return;
    for (const [a, s] of [[this.pos, 3], [this.vel, 3], [this.col, 4]]) for (let k = 0; k < s; k++) a[i * s + k] = a[j * s + k];
    for (const a of [this.size, this.rot, this.shape, this.life, this.maxLife, this.size0, this.size1, this.alpha, this.gravity, this.drag, this.spin, this.sway, this.floor]) a[i] = a[j];
  }
}

const rnd = (a, b) => a + Math.random() * (b - a);
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const PINKS = ['#ffb7d5', '#ff8fbb', '#ffd6e6', '#ffffff'];

/** Ready-made effects. `p` is a THREE.Vector3 (or anything with x,y,z). */
export class Fx {
  constructor(particles) { this.ps = particles; }

  petals(p, n = 14, { speed = 1.6, up = 1.6, colors = PINKS, size = 0.2 } = {}) {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, 6.28), v = rnd(0.3, 1) * speed;
      this.ps.emit({ x: p.x, y: p.y, z: p.z, vx: Math.cos(a) * v, vy: rnd(0.4, 1) * up, vz: Math.sin(a) * v, life: rnd(0.9, 1.6), size: rnd(0.7, 1.2) * size, color: pick(colors), shape: SHAPE.petal, gravity: 2.2, drag: 1.6, spin: rnd(-6, 6), sway: 0.5 });
    }
  }

  stars(p, n = 8, colors = ['#fff3a8', '#ffffff', '#ffd166']) {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, 6.28), v = rnd(1.2, 2.6);
      this.ps.emit({ x: p.x, y: p.y, z: p.z, vx: Math.cos(a) * v, vy: rnd(0.8, 2.4), vz: Math.sin(a) * v, life: rnd(0.35, 0.6), size: rnd(0.18, 0.3), sizeEnd: 0.05, color: pick(colors), shape: SHAPE.star, gravity: 3, drag: 2.5, spin: rnd(-8, 8) });
    }
  }

  dust(p, n = 6, color = '#fff4ea') {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, 6.28), v = rnd(0.3, 0.9);
      this.ps.emit({ x: p.x + Math.cos(a) * 0.1, y: p.y + 0.05, z: p.z + Math.sin(a) * 0.1, vx: Math.cos(a) * v, vy: rnd(0.2, 0.7), vz: Math.sin(a) * v, life: rnd(0.35, 0.6), size: 0.14, sizeEnd: 0.36, color, alpha: 0.75, shape: SHAPE.dot, drag: 3 });
    }
  }

  splash(p, n = 22, strength = 1) {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, 6.28), v = rnd(0.4, 1.5) * strength;
      this.ps.emit({ x: p.x + Math.cos(a) * 0.12, y: p.y, z: p.z + Math.sin(a) * 0.12, vx: Math.cos(a) * v, vy: rnd(1.8, 3.8) * strength, vz: Math.sin(a) * v, life: rnd(0.45, 0.8), size: rnd(0.07, 0.15), color: pick(['#ffffff', '#c9f1fb', '#9fe3f5']), shape: SHAPE.dot, gravity: 9, floor: p.y - 0.02 });
    }
    this.ripple(p, strength);
  }

  ripple(p, strength = 1) {
    for (let i = 0; i < 2; i++) {
      this.ps.emit({ x: p.x, y: p.y + 0.01, z: p.z, life: 0.7 + i * 0.25, size: 0.25, sizeEnd: (1.1 + i * 0.5) * strength, color: '#ffffff', alpha: 0.8, shape: SHAPE.ring, rot: 0 });
    }
  }

  sparks(p, n = 110, colors = ['#ff7fb0', '#ffd166', '#8fe3ff', '#ffffff', '#c7a6ff', '#9ff0b0']) {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, 6.28), e = rnd(0.15, 1.5), v = rnd(2.5, 5.5);
      this.ps.emit({ x: p.x, y: p.y, z: p.z, vx: Math.cos(a) * Math.cos(e) * v, vy: Math.sin(e) * v + 1, vz: Math.sin(a) * Math.cos(e) * v, life: rnd(0.55, 1.1), size: rnd(0.14, 0.26), sizeEnd: 0.03, color: pick(colors), shape: i % 3 ? SHAPE.dot : SHAPE.star, gravity: 4.5, drag: 2.2, spin: rnd(-6, 6) });
    }
  }

  debris(p, n, colors, { up = 3, spread = 1.6, size = 0.16 } = {}) {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, 6.28), v = rnd(0.4, 1) * spread;
      this.ps.emit({ x: p.x + rnd(-0.25, 0.25), y: p.y + rnd(0.1, 0.5), z: p.z + rnd(-0.25, 0.25), vx: Math.cos(a) * v, vy: rnd(0.5, 1) * up, vz: Math.sin(a) * v, life: rnd(0.6, 1), size: rnd(0.6, 1.1) * size, color: pick(colors), shape: SHAPE.dot, gravity: 9, spin: rnd(-9, 9) });
    }
  }

  sparkle(p, n = 10, colors = ['#b6f5c9', '#ffffff', '#ffd6e6']) {
    for (let i = 0; i < n; i++) {
      this.ps.emit({ x: p.x + rnd(-0.3, 0.3), y: p.y + rnd(0, 0.5), z: p.z + rnd(-0.3, 0.3), vy: rnd(0.5, 1.2), life: rnd(0.5, 0.9), size: rnd(0.12, 0.22), sizeEnd: 0.04, color: pick(colors), shape: SHAPE.star, spin: rnd(-4, 4) });
    }
  }

  /** A puff of smoke rising from something damaged. */
  smoke(p, heavy = false) {
    this.ps.emit({ x: p.x, y: p.y, z: p.z, vx: rnd(-0.15, 0.25), vy: rnd(0.5, 0.9), vz: rnd(-0.15, 0.15), life: rnd(0.9, 1.5), size: 0.16, sizeEnd: heavy ? 0.7 : 0.5, color: heavy ? '#6f6470' : '#a99fa8', alpha: 0.55, shape: SHAPE.dot, drag: 0.6 });
  }

  fuse(p) {
    this.ps.emit({ x: p.x, y: p.y, z: p.z, vx: rnd(-0.6, 0.6), vy: rnd(0.5, 1.6), vz: rnd(-0.6, 0.6), life: rnd(0.2, 0.4), size: rnd(0.08, 0.16), sizeEnd: 0.02, color: pick(['#fff3a8', '#ffb347', '#ffffff']), shape: SHAPE.star, gravity: 2, spin: 9 });
  }

  trail(p, color = '#ffb7d5') {
    this.ps.emit({ x: p.x + rnd(-0.04, 0.04), y: p.y + rnd(-0.04, 0.04), z: p.z + rnd(-0.04, 0.04), vy: rnd(-0.2, 0.2), life: rnd(0.25, 0.45), size: rnd(0.1, 0.16), sizeEnd: 0.03, color, shape: SHAPE.petal, spin: rnd(-6, 6), gravity: 0.6 });
  }

  /** A petal drifting down through the air, for ambience. */
  drift(x, y, z) {
    this.ps.emit({ x, y, z, vx: rnd(-0.25, 0.1), vy: rnd(-0.55, -0.3), vz: rnd(-0.1, 0.2), life: rnd(5, 9), size: rnd(0.12, 0.2), color: pick(PINKS), alpha: 0.9, shape: SHAPE.petal, spin: rnd(-2.5, 2.5), sway: 0.35 });
  }
}
