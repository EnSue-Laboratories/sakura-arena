// Turns one frame's ordered event list into animation cues on the world's
// timeline. Scheduling rule: an event starts as soon as every agent it
// involves has finished what it was doing; a few global events (a capture,
// a base falling, overtime, game over) wait for everything and hold back
// what follows.
//
// hooks: { hp(id, hp), expr(id, name, secs), banner({icon,title,sub,team,kind,big,minor}),
//          baseHp(team, hp), score(team, n), flag(partial), out(id, respawnIn), overtime(), firstKo }
// (icon = a name from icons.js; a `minor` banner is skipped when another one is already up)

import * as THREE from 'three';
import * as B from './build.js';
import { clamp, lerp, ease, teamColor, agentLabel } from './util.js';

const V = () => new THREE.Vector3();
const chest = ch => V().set(ch.root.position.x, ch.root.position.y + ch.tilt.position.y + ch.height * 0.5, ch.root.position.z);
const crown = ch => V().set(ch.root.position.x, ch.root.position.y + ch.tilt.position.y + ch.height + 0.12, ch.root.position.z);
const arcTo = (obj, a, b, k, h) => { obj.position.lerpVectors(a, b, k); obj.position.y += Math.sin(Math.PI * k) * h; };
const list = ids => (ids.length > 1 ? `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)}` : ids[0] ?? '');

export function playTick(w, prev, frame, hooks) {
  w.snap(prev);
  const tl = w.timeline;
  const cfg = w.header.config;
  const teams = Object.fromEntries(w.header.teams.map(t => [t.id, t]));
  const teamOf = Object.fromEntries(w.header.agents.map(a => [a.id, a.team]));
  const tname = id => teams[id]?.name ?? String(id ?? '');
  // An agent in a callout: "Rex (X1)" when it has a name of its own, otherwise its id.
  const infoOf = Object.fromEntries(w.header.agents.map(a => [a.id, a]));
  const nm = id => (infoOf[id] ? agentLabel(infoOf[id]) : String(id ?? ''));
  const tcolors = id => { const c = teamColor(teams[id]?.color); return [c.main, c.soft, '#ffffff', c.dark]; };
  const free = {}, hp = {}, prevPos = {}, bhp = {}, baseT = {};
  for (const a of prev.agents) { free[a.id] = 0; hp[a.id] = a.hp; prevPos[a.id] = [a.x, a.y]; }
  for (const b of prev.bases ?? []) { bhp[b.team] = b.hp; baseT[b.team] = 0; }
  let barrier = 0, flagT = 0, lastBoom = 0, overtimeN = 0, strands = 0, kos = 0;
  const T = ids => Math.max(barrier, ...ids.map(id => free[id] ?? 0));
  const everyone = () => Math.max(barrier, tl.duration, ...Object.values(free));
  const alarmed = new Set((prev.events ?? []).filter(e => e.type === 'base_hit' && e.data?.how !== 'overtime').map(e => e.data?.team));

  const hurt = (id, amount, cls = 'dmg') => {
    const v = hp[id] = Math.max(0, (hp[id] ?? 0) - amount);
    return () => {
      const ch = w.char(id);
      if (!ch) return;
      w.setHp(id, v); hooks.hp(id, v);
      if (amount) w.text(crown(ch), `-${amount}`, cls);
      ch.hit(); ch.setFace('tight', 1.1);
      hooks.expr(id, 'shocked', 1.8);
    };
  };
  const heal = (id, amount) => {
    const v = hp[id] = Math.min(cfg.maxHp, (hp[id] ?? 0) + amount);
    return () => {
      const ch = w.char(id);
      if (!ch) return;
      w.setHp(id, v); hooks.hp(id, v);
      if (amount) w.text(crown(ch), `+${amount}`, 'heal');
      w.fx.sparkle(chest(ch), 12);
      ch.setFace('happy', 1.4);
      hooks.expr(id, 'happy', 1.8);
    };
  };

  /** A swing of the toy mallet from `ch` towards a point; returns the time of impact. */
  const swing = (ch, t0, aim, onHit) => {
    let home, dir;
    tl.add(t0, 0.26, {
      start() {
        home = ch.root.position.clone();
        dir = aim().sub(home); dir.y = 0;
        if (dir.lengthSq() < 1e-4) dir.set(Math.sin(ch.facing), 0, Math.cos(ch.facing));
        dir.normalize();
        ch.faceTo(dir.x, dir.z);
        ch.mallet.visible = true;
      },
      update(k) {
        const wind = clamp(k / 0.55), slam = clamp((k - 0.55) / 0.45);
        ch.a.armA = -3.0 * ease.out(wind) + 2.1 * ease.in(slam);
        ch.a.lean = -0.2 * ease.out(wind) + 0.45 * ease.in(slam);
        ch.a.lift = Math.sin(Math.PI * k) * 0.14;
        ch.root.position.copy(home).addScaledVector(dir, 0.3 * ease.in(slam));
      },
    });
    tl.add(t0 + 0.26, 0.32, {
      start() { onHit(home.clone().addScaledVector(dir, 0.75)); },
      update(k) {
        ch.a.armA = lerp(-0.9, 0, k); ch.a.lean = lerp(0.25, 0, k);
        ch.root.position.copy(home).addScaledVector(dir, 0.3 * (1 - ease.out(k)));
      },
      end() { ch.mallet.visible = false; ch.a.armA = 0; ch.a.lean = 0; ch.a.lift = 0; ch.root.position.copy(home); },
    });
    return t0 + 0.26;
  };

  /** Arm-forward shooting pose. */
  const aimPose = (ch, t0, target) => tl.add(t0, 0.42, {
    start() { const p = target(); ch.faceTo(p.x - ch.root.position.x, p.z - ch.root.position.z); },
    update(k) { const s = Math.sin(Math.PI * Math.min(1, k * 1.3)); ch.a.armA = -1.6 * s; ch.a.lean = -0.14 * s; },
    end() { ch.a.armA = 0; ch.a.lean = 0; },
  });

  /** Overhand or underhand throw pose. */
  const throwPose = (ch, t0, target) => tl.add(t0, 0.46, {
    start() { const p = target(); ch.faceTo(p.x - ch.root.position.x, p.z - ch.root.position.z); },
    update(k) {
      ch.a.armA = k < 0.4 ? lerp(0, -3.1, ease.out(k / 0.4)) : lerp(-3.1, -0.5, ease.out((k - 0.4) / 0.6)) * (1 - clamp((k - 0.8) / 0.2));
      ch.a.lean = k < 0.4 ? -0.22 * (k / 0.4) : lerp(-0.22, 0.3, ease.out((k - 0.4) / 0.3)) * (1 - clamp((k - 0.7) / 0.3));
    },
    end() { ch.a.armA = 0; ch.a.lean = 0; },
  });

  const flinch = (ch, t0) => tl.add(t0, 0.28, {
    update(k) { ch.a.roll = Math.sin(k * Math.PI * 3) * 0.22 * (1 - k); },
    end() { ch.a.roll = 0; },
  });

  for (const ev of frame.events) {
    const d = ev.data ?? {};
    const ids = ev.agents ?? [];
    const at = ev.at ?? [];
    switch (ev.type) {
      case 'move': {
        const id = ids[0], ch = w.char(id), to = at[1] ?? d.to;
        if (!ch || !to) break;
        const dur = ch.runner ? 0.3 : 0.4, t0 = T([id]);
        let a, b;
        tl.add(t0, dur, {
          start() {
            a = ch.root.position.clone(); b = w.tilePos(to[0], to[1]);
            ch.faceTo(b.x - a.x, b.z - a.z); ch.a.walk = 1;
            if (ch.runner) w.fx.dust(a, 3);
          },
          update(k) { ch.root.position.lerpVectors(a, b, ch.runner ? k : ease.inOut(k)); },
          end() { ch.a.walk = 0; ch.gx = to[0]; ch.gy = to[1]; ch.hidden = w.tileType(to[0], to[1]) === 'b'; },
        });
        free[id] = t0 + dur;
        break;
      }
      case 'teleport': {
        const id = ids[0], ch = w.char(id), from = at[0] ?? d.from, to = at[1] ?? d.to;
        if (!ch || !to) break;
        const t0 = T([id]), gate = from ? w.gateAt(from[0], from[1]) : null, color = gate?.color ?? '#22cfe0';
        const burst = p => { w.fx.sparkle(V().set(p.x, p.y + 0.3, p.z), 14, [color, '#ffffff']); w.particles.emit({ x: p.x, y: p.y + 0.06, z: p.z, life: 0.5, size: 0.4, sizeEnd: 2.2, color, alpha: 0.9, shape: 3, rot: 0 }); };
        tl.add(t0, 0.26, {
          start() { burst(ch.root.position); },
          update(k) { ch.a.spin = k * Math.PI * 3; ch.a.grow = 1 - 0.9 * ease.in(k); ch.a.lift = 0.3 * k; },
        });
        tl.add(t0 + 0.26, 0.3, {
          start() {
            w.tilePos(to[0], to[1], ch.root.position); ch.gx = to[0]; ch.gy = to[1]; ch.hidden = false;
            burst(ch.root.position);
            w.text(crown(ch), 'warp!', 'gate');
            for (const g of [from, to]) if (g) w.setGateCooldown(g[0], g[1], cfg.gateCooldown ?? 0);
            hooks.banner({ kind: 'gate', minor: true, icon: 'gate', title: `${nm(id)} takes gate ${gate?.name ?? ''}`.trim(), sub: 'In one gate, out of its partner', team: teamOf[id] });
          },
          update(k) { ch.a.spin = (1 - k) * Math.PI * 2; ch.a.grow = 0.1 + 0.9 * ease.outBack(k); ch.a.lift = 0.3 * (1 - k); },
          end() { ch.a.spin = 0; ch.a.grow = 1; ch.a.lift = 0; },
        });
        free[id] = t0 + 0.56;
        break;
      }
      case 'pickup': {
        const id = ids[0], ch = w.char(id), [x, y] = at[0] ?? [];
        if (!ch) break;
        const t0 = T([id]);
        let obj, from;
        tl.add(t0, 0.28, {
          start() {
            obj = w.takePile(d.kind, x, y); from = obj?.position.clone();
            w.text(crown(ch), `+${d.amount ?? 1}`, 'gain', d.kind === 'mochi' ? 'mochi' : 'petal');
          },
          update(k) { if (obj) { obj.position.lerpVectors(from, chest(ch), ease.in(k)); obj.scale.setScalar(1 - k * 0.75); } },
          end() { if (obj) w.despawn(obj); w.fx.sparkle(chest(ch), 5, ['#ffd6e6', '#ffffff', '#ff9ec7']); },
        });
        free[id] = t0 + 0.12;
        break;
      }
      case 'fence_built':
      case 'bridge_built': {
        const id = ids[0], ch = w.char(id), [x, y] = at[0] ?? [];
        if (!ch || x === undefined) break;
        const t0 = T([id]), bridge = ev.type === 'bridge_built';
        const alongX = prevPos[id] ? prevPos[id][0] !== x : null;
        tl.add(t0, 0.5, {
          start() { const p = w.tilePos(x, y); ch.faceTo(p.x - ch.root.position.x, p.z - ch.root.position.z); },
          update(k) { ch.a.armA = -1.5 - Math.sin(k * Math.PI * 5) * 0.8; ch.a.lean = 0.2 * Math.sin(Math.PI * k); },
          end() { ch.a.armA = 0; ch.a.lean = 0; },
        });
        tl.add(t0 + 0.2, 0.05, {
          start() {
            w.setTile(x, y, bridge ? '=' : '#', { pop: true, alongX });
            const p = w.tilePos(x, y); p.y = bridge ? -0.1 : 0.05;
            if (bridge) w.fx.ripple(p, 1.2); else w.fx.dust(p, 9, '#eaf6d8');
            w.fx.stars(V().set(p.x, 0.5, p.z), 4);
            if (bridge && d.ladder) { p.y = 1.3; w.text(p, 'ladder up!', 'gain', 'ladder'); }
          },
        });
        free[id] = t0 + 0.5;
        break;
      }
      case 'bonk': {
        const [aid, tid] = ids, A = w.char(aid), G = w.char(tid);
        if (!A || !G) break;
        const t0 = T([aid, tid]);
        const apply = hurt(tid, d.damage ?? cfg.bonkDamage);
        const hitT = swing(A, t0, () => G.root.position.clone(), () => {
          apply();
          const c = crown(G);
          w.fx.stars(c, 10); w.text(c, 'BONK!', 'pow'); w.shake(0.14);
          A.setFace('happy', 1.2); hooks.expr(aid, 'smug', 1.6);
        });
        tl.add(hitT, 0.3, { update(k) { G.a.squash = lerp(0.55, 1, ease.outBack(k)); }, end() { G.a.squash = 1; } });
        free[aid] = hitT + 0.32; free[tid] = hitT + 0.05;
        break;
      }
      case 'bonk_miss': {
        const aid = ids[0], A = w.char(aid), tile = at[1];
        if (!A) break;
        const t0 = T([aid]);
        const hitT = swing(A, t0, () => (tile ? w.tilePos(tile[0], tile[1]) : A.root.position.clone()), p => {
          w.fx.dust(p, 6); p.y += 0.7; w.text(p, 'miss', 'miss');
        });
        free[aid] = hitT + 0.32;
        break;
      }
      case 'shoot': {
        const [aid, tid] = ids, A = w.char(aid), G = w.char(tid);
        if (!A || !G) break;
        const t0 = T([aid, tid]);
        const dist = at.length > 1 ? Math.hypot(at[0][0] - at[1][0], at[0][1] - at[1][1]) : 3;
        const fly = 0.1 + 0.045 * dist, launch = t0 + 0.14;
        aimPose(A, t0, () => G.root.position);
        const apply = hurt(tid, d.damage ?? cfg.shootDamage);
        let shot, from, to;
        tl.add(launch, fly, {
          start() {
            from = chest(A); to = chest(G);
            shot = w.spawn(B.makePetalShot()); shot.position.copy(from); shot.lookAt(to);
            if (typeof d.chance === 'number' && d.chance < 100) w.text(crown(A), `${Math.round(d.chance)}%`, 'tag');
          },
          update(k) { arcTo(shot, from, to, k, 0.22); shot.rotation.z += 0.6; w.fx.trail(shot.position); },
          end() { w.despawn(shot); w.fx.petals(to, 14); apply(); hooks.expr(aid, 'smug', 1.4); },
        });
        flinch(G, launch + fly);
        free[aid] = t0 + 0.42; free[tid] = launch + fly + 0.05;
        break;
      }
      case 'shoot_miss': {
        const aid = ids[0], A = w.char(aid), tile = at[1];
        if (!A || !tile) break;
        const t0 = T([aid]);
        const src = at[0] ?? prevPos[aid];
        const aimAt = () => { const p = w.tilePos(tile[0], tile[1]); p.y += 0.45; return p; };
        aimPose(A, t0, aimAt);
        let shot, from, to, label = 'miss', puff = null;
        const dist = Math.hypot(src[0] - tile[0], src[1] - tile[1]) || 1;
        let reach = dist + 1.6;
        if (d.reason === 'out_of_range') reach = Math.min(dist, cfg.shootRange);
        if (d.reason === 'blocked') {
          reach = dist * 0.6;
          for (let s = 0.5; s < dist; s += 0.2) {
            const x = Math.round(lerp(src[0], tile[0], s / dist)), y = Math.round(lerp(src[1], tile[1], s / dist));
            const tt = w.tileType(x, y);
            if (tt === 't' || tt === '#' || tt === 'B') { reach = Math.max(0.4, s - 0.25); puff = tt; break; }
          }
        }
        const fly = 0.1 + 0.045 * reach;
        tl.add(t0 + 0.14, fly, {
          start() {
            from = chest(A);
            const aim = aimAt(), dir = aim.clone().sub(from); dir.y = 0; dir.normalize();
            to = from.clone().addScaledVector(dir, reach);
            if (d.reason === 'out_of_range') { to.y = 0.08; label = 'too far'; }
            else if (d.reason === 'blocked') { to.y = 0.5; label = 'blocked'; }
            else { const side = (tile[0] * 7 + tile[1] * 3 + frame.tick) % 2 ? 1 : -1; to.x += -dir.z * 0.5 * side; to.z += dir.x * 0.5 * side; to.y = aim.y + 0.25; }
            shot = w.spawn(B.makePetalShot()); shot.position.copy(from); shot.lookAt(to);
            if (typeof d.chance === 'number' && d.reason !== 'blocked' && d.reason !== 'out_of_range') w.text(crown(A), `${Math.round(d.chance)}%`, 'tag');
          },
          update(k) { arcTo(shot, from, to, k, 0.15); shot.rotation.z += 0.6; shot.scale.setScalar(d.reason === 'missed' || !d.reason ? 1 - 0.5 * clamp((k - 0.7) / 0.3) : 1); w.fx.trail(shot.position); },
          end() {
            w.despawn(shot);
            if (puff === 't') w.fx.petals(to, 10); else if (puff === '#') w.fx.debris(to, 6, ['#9fd16b', '#ecd994']); else w.fx.dust(to, 5, '#ffe3ee');
            const p = d.reason === 'missed' || !d.reason ? aimAt() : to.clone();
            p.y += 0.5; w.text(p, label, 'miss');
          },
        });
        free[aid] = t0 + 0.42;
        break;
      }
      case 'firework_thrown': {
        const aid = ids[0], A = w.char(aid);
        const x = d.x ?? at[1]?.[0], y = d.y ?? at[1]?.[1];
        if (x === undefined) break;
        const t0 = A ? T([aid]) : barrier;
        if (A) throwPose(A, t0, () => w.tilePos(x, y));
        let rocket, from, to;
        tl.add(t0 + 0.18, 0.46, {
          start() { from = A ? crown(A) : w.tilePos(x, y); to = w.tilePos(x, y); rocket = w.spawn(B.makeRocket()); rocket.position.copy(from); },
          update(k) { arcTo(rocket, from, to, k, 1.9); rocket.rotation.x = k * 12; if (Math.random() < 0.5) w.fx.fuse(rocket.position); },
          end() {
            w.despawn(rocket);
            w.addFirework({ x, y, owner: aid, explodeTick: d.explodeTick ?? frame.tick + 1 }, { pop: true });
            w.fx.dust(to, 6);
          },
        });
        if (A) free[aid] = t0 + 0.5;
        break;
      }
      case 'firework_exploded': {
        const x = d.x ?? at[0]?.[0], y = d.y ?? at[0]?.[1];
        if (x === undefined) break;
        const hit = (d.hit ?? ids).filter(id => w.char(id));
        const t0 = T(hit);
        const hurts = hit.map(id => hurt(id, d.damage ?? cfg.fireworkDamage));
        lastBoom = t0;
        let flash;
        tl.add(t0, 0.5, {
          start() {
            w.removeFireworkAt(x, y);
            const c = w.tilePos(x, y); c.y += 0.5;
            flash = w.spawn(new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 2), new THREE.MeshBasicMaterial({ color: '#fff1c9', transparent: true, opacity: 0.9, depthWrite: false })));
            flash.position.copy(c);
            w.fx.sparks(c);
            w.particles.emit({ x: c.x, y: c.y - 0.44, z: c.z, life: 0.5, size: 0.6, sizeEnd: 4.6, color: '#ffffff', alpha: 0.9, shape: 3, rot: 0 });
            w.shake(0.5);
            w.text(V().set(c.x, c.y + 0.7, c.z), 'BOOM!', 'pow big');
            for (const [fx, fy] of d.fences ?? []) { w.setTile(fx, fy, '.'); w.fx.debris(w.tilePos(fx, fy), 14, ['#9fd16b', '#8cc25d', '#ecd994']); }
            for (const [bx, by] of d.bridges ?? []) { w.setTile(bx, by, '~'); const p = w.tilePos(bx, by); w.fx.debris(p, 12, ['#e6b98a', '#e5544c']); p.y = -0.1; w.fx.splash(p, 14, 0.8); }
            for (const [bx, by] of d.bushes ?? []) { w.setTile(bx, by, '.'); w.fx.debris(w.tilePos(bx, by), 12, ['#7fcb7a', '#92d688', '#ff9ec7']); }
            for (const f of hurts) f();
            for (const id of hit) { const ch = w.char(id); if (w.tileType(ch.gx, ch.gy) !== 'b') ch.hidden = false; }
            if (hit.length >= 2) hooks.banner({ kind: 'blast', icon: 'firework', title: 'Hanabi!', sub: `${list(hit.map(nm))} caught in the blast`, team: teamOf[d.owner] });
          },
          update(k) { flash.scale.setScalar(lerp(0.5, 3.6, ease.out(k))); flash.material.opacity = 0.9 * (1 - k); },
          end() { w.despawn(flash); flash.geometry.dispose(); flash.material.dispose(); },
        });
        tl.add(t0 + 0.16, 0.05, { start() { const c = w.tilePos(x, y); c.y += 1.5; w.fx.sparks(c, 60); } });
        for (const id of hit) {
          const ch = w.char(id);
          tl.add(t0, 0.14, { update(k) { ch.a.squash = lerp(0.6, 1, k); }, end() { ch.a.squash = 1; } });
          free[id] = t0 + 0.14;
        }
        break;
      }
      case 'knockback': {
        const id = ids[0], ch = w.char(id), to = at[1] ?? d.to;
        if (!ch || !to) break;
        const t0 = T([id]), dur = 0.28;
        let a, b, sign = 1;
        tl.add(t0, dur, {
          start() {
            a = ch.root.position.clone(); b = V().set(to[0] - w.half, w.groundY(to[0], to[1]), to[1] - w.half);
            sign = b.x - a.x + (b.z - a.z) >= 0 ? 1 : -1;
            w.fx.dust(a, 5);
          },
          update(k) {
            ch.root.position.lerpVectors(a, b, ease.out(k));
            ch.a.lift = Math.sin(Math.PI * k) * 0.24; ch.a.spin = ease.out(k) * Math.PI * 2 * sign; ch.a.lean = -0.3 * Math.sin(Math.PI * k);
          },
          end() {
            ch.a.spin = 0; ch.a.lift = 0; ch.a.lean = 0; ch.gx = to[0]; ch.gy = to[1];
            ch.hidden = w.tileType(to[0], to[1]) === 'b';
            if (w.tileType(to[0], to[1]) !== '~') w.fx.dust(b, 4);
          },
        });
        free[id] = t0 + dur;
        break;
      }
      case 'stranded': {
        const id = ids[0], ch = w.char(id), [x, y] = at[0] ?? prevPos[id];
        if (!ch) break;
        const t0 = T([id]);
        strands++;
        if (strands === 2) tl.add(t0, 0.01, { start() { hooks.banner({ kind: 'double', minor: true, icon: 'drops', title: 'Double trouble!', sub: 'Two agents in the water in one tick' }); } });
        let from, centre;
        tl.add(t0, 0.5, {
          start() { from = ch.root.position.clone(); centre = V().set(x - w.half, 0, y - w.half); ch.setFace('tight', 2.5); hooks.expr(id, 'shocked', 2.5); ch.hidden = false; },
          update(k) {
            ch.root.position.lerpVectors(from, centre, Math.min(1, k * 2.5));
            if (k < 0.4) { const u = k / 0.4; ch.a.lift = Math.sin(u * Math.PI) * 0.3; ch.a.armA = ch.a.armB = -2.7 * ease.out(u); return; }
            if (ch.mode !== 'water') {
              ch.setMode('water'); ch.a.armA = ch.a.armB = 0;
              const p = V().set(centre.x, -0.1, centre.z);
              w.fx.splash(p, 28); w.text(V().set(centre.x, 0.9, centre.z), 'SPLASH!', 'water');
            }
            const u = (k - 0.4) / 0.6;
            ch.a.lift = 0.5 * ch.S * (1 - ease.out(u)) - Math.sin(u * Math.PI) * 0.12;
          },
          end() { ch.a.lift = 0; ch.gx = x; ch.gy = y; },
        });
        free[id] = t0 + 0.5;
        break;
      }
      case 'soak': {
        const id = ids[0], ch = w.char(id);
        if (!ch) break;
        const t0 = T([id]);
        const apply = hurt(id, d.damage ?? cfg.strandedDamage, 'dmg water');
        tl.add(t0, 0.3, {
          start() { apply(); const p = ch.root.position.clone(); p.y = -0.1; w.fx.splash(p, 9, 0.55); },
          update(k) { ch.a.roll = Math.sin(k * Math.PI * 3) * 0.16 * (1 - k); },
          end() { ch.a.roll = 0; },
        });
        free[id] = t0 + 0.3;
        break;
      }
      case 'rescue': {
        const [rid, vid] = ids, R = w.char(rid), G = w.char(vid), to = at[1] ?? d.to;
        if (!G || !to) break;
        const t0 = T([rid, vid].filter(Boolean));
        let a, b, drop = 0, wet = false;
        tl.add(t0, 0.62, {
          start() {
            a = G.root.position.clone(); b = w.tilePos(to[0], to[1]);
            if (R) R.faceTo(a.x - R.root.position.x, a.z - R.root.position.z);
          },
          update(k) {
            if (R) { const s = Math.sin(Math.PI * Math.min(1, k * 1.4)); R.a.lean = 0.5 * s; R.a.armA = R.a.armB = -1.5 * s; }
            if (k < 0.25) return;
            if (G.mode !== 'normal') {
              wet = G.mode === 'water';
              drop = wet ? -0.5 * G.S : 0;
              G.setMode('normal'); G.setFace('happy', 1.6);
              if (wet) w.fx.splash(V().set(a.x, -0.1, a.z), 12, 0.7);
            }
            const u = (k - 0.25) / 0.75;
            G.root.position.lerpVectors(a, b, ease.inOut(u));
            G.a.lift = Math.sin(Math.PI * u) * 0.75 + drop * (1 - ease.out(u));
            if (wet && Math.random() < 0.6) w.particles.emit({ x: G.root.position.x, y: G.a.lift + 0.3, z: G.root.position.z, vy: -0.5, life: 0.4, size: 0.08, color: '#c9f1fb', gravity: 6 });
          },
          end() {
            if (R) { R.a.lean = 0; R.a.armA = R.a.armB = 0; }
            G.a.lift = 0; G.root.position.copy(b); G.gx = to[0]; G.gy = to[1];
            G.hidden = w.tileType(to[0], to[1]) === 'b';
            if (R) G.faceTo(R.root.position.x - b.x, R.root.position.z - b.z);
            w.fx.sparkle(V().set(b.x, 0.3, b.z), 14, ['#ffd6e6', '#ffffff', '#ff9ec7']);
            w.text(crown(G), 'rescued!', 'heal');
            hooks.expr(vid, 'happy', 2); if (rid) hooks.expr(rid, 'happy', 2);
            hooks.banner({ kind: 'rescue', icon: 'rescue', title: 'Rescue!', sub: `${nm(rid)} pulls ${nm(vid)} to safety`, team: teamOf[rid] });
          },
        });
        tl.add(t0 + 0.62, 0.2, { update(k) { G.a.squash = lerp(0.7, 1, ease.outBack(k)); }, end() { G.a.squash = 1; } });
        if (rid) free[rid] = t0 + 0.62;
        free[vid] = t0 + 0.7;
        break;
      }
      case 'mochi_eaten': {
        const id = ids[0], ch = w.char(id);
        if (!ch) break;
        const t0 = T([id]);
        const apply = heal(id, d.healed ?? cfg.mochiHeal);
        let m;
        tl.add(t0, 0.5, {
          start() { m = w.spawn(B.makeMochi()); w.pop(m, 0.15); ch.setFace('happy', 1.4); },
          update(k) {
            const c = crown(ch), u = clamp((k - 0.25) / 0.5);
            m.position.set(c.x, c.y + lerp(0.3, -ch.height * 0.45, ease.in(u)), c.z);
            if (u > 0) m.scale.setScalar(Math.max(0.05, 1 - u));
            ch.a.squash = 1 + Math.sin(k * Math.PI * 5) * 0.06 * (k > 0.4 ? 1 : 0);
            ch.a.armA = ch.a.armB = -2.2 * Math.sin(Math.PI * Math.min(1, k * 1.6));
          },
          end() { w.despawn(m); ch.a.squash = 1; ch.a.armA = ch.a.armB = 0; apply(); },
        });
        free[id] = t0 + 0.5;
        break;
      }
      case 'mochi_thrown': {
        const [aid, tid] = ids, A = w.char(aid), G = w.char(tid);
        if (!A || !G) break;
        const t0 = T([aid, tid]);
        throwPose(A, t0, () => G.root.position);
        const apply = heal(tid, d.healed ?? cfg.mochiHeal);
        let m, from, to;
        tl.add(t0 + 0.18, 0.42, {
          start() {
            from = crown(A); to = chest(G); m = w.spawn(B.makeMochi()); m.position.copy(from);
            if (typeof d.chance === 'number' && d.chance < 100) w.text(crown(A), `${Math.round(d.chance)}%`, 'tag');
          },
          update(k) { arcTo(m, from, to, k, 1.3); m.rotation.x = k * 9; },
          end() { w.despawn(m); apply(); },
        });
        tl.add(t0 + 0.6, 0.25, { update(k) { G.a.lift = Math.sin(Math.PI * k) * 0.18; }, end() { G.a.lift = 0; } });
        free[aid] = t0 + 0.46; free[tid] = t0 + 0.85;
        break;
      }
      case 'mochi_missed': {
        const aid = ids[0], A = w.char(aid), tile = at[1];
        if (!A || !tile) break;
        const t0 = T([aid]);
        const landed = d.landed ?? null;
        throwPose(A, t0, () => w.tilePos(tile[0], tile[1]));
        let m, from, to, aim;
        tl.add(t0 + 0.18, 0.44, {
          start() {
            from = crown(A); aim = w.tilePos(tile[0], tile[1]);
            to = landed ? w.tilePos(landed[0], landed[1]) : aim.clone();
            if (!landed) { const dir = aim.clone().sub(from); dir.y = 0; dir.normalize(); to.addScaledVector(dir, 0.7); to.y = -0.1; } else to.y += 0.05;
            m = w.spawn(B.makeMochi()); m.position.copy(from);
            if (typeof d.chance === 'number' && d.chance < 100) w.text(crown(A), `${Math.round(d.chance)}%`, 'tag');
          },
          update(k) { arcTo(m, from, to, k, 1.3); m.rotation.x = k * 9; },
          end() {
            const p = aim.clone(); p.y += 1; w.text(p, 'miss', 'miss');
            if (landed) return;
            const lx = Math.round(to.x + w.half), ly = Math.round(to.z + w.half), tt = w.tileType(lx, ly);
            if (tt === '~') w.fx.splash(to, 12, 0.7); else if (tt) w.fx.dust(to, 5);
          },
        });
        // it either bounces to rest on a tile, or is lost for good
        tl.add(t0 + 0.62, 0.3, {
          update(k) {
            if (landed) { m.position.y = to.y + Math.abs(Math.sin(k * Math.PI * 2)) * 0.22 * (1 - k); m.rotation.x = 0; }
            else { m.position.y = to.y - k * 2.2; m.scale.setScalar(1 - k * 0.6); }
          },
          end() {
            w.despawn(m);
            if (landed) w.addPile('mochi', landed[0], landed[1], frame.mochi.find(p => p.x === landed[0] && p.y === landed[1])?.amount ?? 1);
          },
        });
        free[aid] = t0 + 0.46;
        break;
      }
      case 'mochi_spawn': {
        at.forEach(([x, y], i) => {
          const amount = frame.mochi.find(p => p.x === x && p.y === y)?.amount ?? 1;
          tl.add(Math.max(barrier, 0.1) + i * 0.07, 0.05, {
            start() {
              w.addPile('mochi', x, y, amount, { pop: true });
              const p = w.tilePos(x, y); p.y += 0.4;
              w.fx.sparkle(p, 12, ['#ffffff', '#ffd6e6', '#fff3a8']);
              p.y += 0.6; w.text(p, 'mochi', 'gain', 'mochi');
            },
          });
        });
        break;
      }
      case 'petal_spawn': {
        at.forEach(([x, y], i) => {
          const amount = frame.petals.find(p => p.x === x && p.y === y)?.amount ?? 1;
          tl.add(Math.max(barrier, 0.1) + i * 0.07, 0.05, {
            start() {
              w.addPile('petals', x, y, amount, { pop: true });
              const p = w.tilePos(x, y); p.y += 1.1;
              w.fx.petals(p, 7, { speed: 0.5, up: 0.2 });
            },
          });
        });
        break;
      }

      // ---------------------------------------------------------- bases
      case 'base_hit': {
        const team = d.team, b = w.base(team) ?? w.base(d.base);
        if (!b) break;
        const how = d.how, by = d.by && w.char(d.by) ? d.by : ids[0], A = by ? w.char(by) : null;
        const damage = d.damage ?? 0;
        const after = bhp[b.team] = typeof d.hp === 'number' ? d.hp : Math.max(0, (bhp[b.team] ?? 0) - damage);
        const first = how !== 'overtime' && !alarmed.has(b.team);
        if (how !== 'overtime') alarmed.add(b.team);
        const apply = () => {
          w.setBaseHp(b.team, after); hooks.baseHp(b.team, after);
          w.hitBase(b.team);
          const p = w.basePos(b, 0.7);
          w.text(V().set(p.x, 1.55, p.z), `-${damage}`, how === 'overtime' ? 'dmg ember' : 'dmg');
          if (how === 'overtime') { w.fx.debris(p, 5, ['#ff8a3d', '#ffd166', '#6f6470'], { up: 1.6, spread: 0.8, size: 0.12 }); return; }
          w.fx.debris(p, 9, [b.colors.main, b.colors.dark, '#fff6e6'], { up: 2.4, spread: 1.2 });
          w.fx.dust(p, 5);
          if (first) hooks.banner({ kind: 'alarm', icon: 'base', title: `${tname(b.team)} base under attack`, sub: `${by ? `${nm(by)} hits it` : 'Caught in a blast'} · ${after} of ${b.maxHp} HP left`, team: b.team });
        };
        let done;
        if (how === 'bonk' && A) {
          const t0 = T([by]);
          const hitT = swing(A, t0, () => w.basePos(b, 0), () => { apply(); w.fx.stars(w.basePos(b, 1.2), 8); w.shake(0.12); });
          free[by] = hitT + 0.32; done = hitT;
        } else if (how === 'shoot' && A) {
          const t0 = T([by]);
          const dist = at.length > 1 ? Math.hypot(at[0][0] - at[1][0], at[0][1] - at[1][1]) : 3;
          const fly = 0.1 + 0.045 * dist, launch = t0 + 0.14;
          aimPose(A, t0, () => w.basePos(b, 0));
          let shot, from, to;
          tl.add(launch, fly, {
            start() { from = chest(A); to = w.basePos(b, 0.6); shot = w.spawn(B.makePetalShot()); shot.position.copy(from); shot.lookAt(to); },
            update(k) { arcTo(shot, from, to, k, 0.22); shot.rotation.z += 0.6; w.fx.trail(shot.position); },
            end() { w.despawn(shot); w.fx.petals(to, 12); apply(); },
          });
          free[by] = t0 + 0.42; done = launch + fly;
        } else if (how === 'overtime') {
          const t0 = Math.max(barrier, 0.2) + (overtimeN++) * 0.1;
          tl.add(t0, 0.25, { start: apply });
          done = t0;
        } else {
          const t0 = Math.max(barrier, lastBoom + 0.06, baseT[b.team] ?? 0);
          tl.add(t0, 0.25, { start: apply });
          done = t0;
        }
        baseT[b.team] = done + 0.3;
        break;
      }
      case 'base_destroyed': {
        const b = w.base(d.team) ?? w.base(d.base);
        if (!b) break;
        const t0 = Math.max(barrier, baseT[b.team] ?? 0);
        tl.add(t0, 0.95, {
          start() {
            const p = w.basePos(b, 0.6);
            w.shake(0.6);
            w.fx.debris(p, 34, [b.colors.main, b.colors.dark, '#fff6e6', '#e8483f', '#c9bcab'], { up: 4.2, spread: 2.4, size: 0.2 });
            w.fx.sparks(V().set(p.x, 1, p.z), 50, [b.colors.main, '#ffd166', '#ffffff']);
            for (let i = 0; i < 8; i++) w.fx.smoke(V().set(p.x + (Math.random() - 0.5) * 0.8, 0.4 + Math.random() * 0.6, p.z + (Math.random() - 0.5) * 0.8), true);
            w.destroyBase(b.team);
            hooks.baseHp(b.team, 0);
            w.text(V().set(p.x, 1.5, p.z), 'CRASH!', 'pow big');
            hooks.banner({ kind: 'fall', icon: 'base', title: `${tname(b.team)} base destroyed`, sub: 'No more respawns or captures for that team', team: b.team });
            for (const [id, tm] of Object.entries(teamOf)) if (tm === b.team) hooks.expr(id, 'shocked', 2.2);
          },
          update(k) { if (k < 0.4) w.shake(0.12); },
        });
        barrier = Math.max(barrier, t0 + 0.55);
        break;
      }

      // ---------------------------------------------------------- the flag
      case 'flag_pickup': {
        const id = ids[0], ch = w.char(id);
        if (!ch) break;
        const t0 = Math.max(T([id]), flagT);
        let obj, from;
        tl.add(t0, 0.34, {
          start() { obj = w.flagFree(); from = obj.position.clone(); w.flagVisible(true); },
          update(k) { const to = ch.flagMount.getWorldPosition(V()); arcTo(obj, from, to, ease.inOut(k), 0.5); obj.rotation.y = k * 6.28; },
          end() {
            w.flagAttach(id);
            w.fx.sparkle(crown(ch), 14, ['#ffd166', '#ffffff', '#ff9ec7']);
            w.text(crown(ch), 'FLAG!', 'pow');
            ch.setFace('happy', 1.4); hooks.expr(id, 'smug', 1.8);
            hooks.flag({ carrier: id, home: false });
            hooks.banner({ kind: 'flag', icon: 'flag', title: `${nm(id)} takes the flag`, sub: `${tname(teamOf[id])} must carry it into its own base`, team: teamOf[id] });
          },
        });
        free[id] = t0 + 0.34; flagT = t0 + 0.34;
        break;
      }
      case 'flag_drop': {
        const id = ids[0], landed = d.landed ?? at[1] ?? at[0];
        if (!landed) break;
        const t0 = Math.max(T(id ? [id] : []), flagT);
        let obj, from, to;
        tl.add(t0, 0.42, {
          start() { obj = w.flagFree(); from = obj.position.clone(); to = w.tilePos(landed[0], landed[1]); w.flagVisible(true); },
          update(k) { arcTo(obj, from, to, ease.out(k), 0.7); obj.rotation.z = -k * 5; },
          end() {
            w.flagRest(landed[0], landed[1]);
            w.fx.dust(to, 6);
            w.text(V().set(to.x, to.y + 1, to.z), 'dropped!', 'miss');
            hooks.flag({ carrier: null, home: false });
            const why = { bonked: 'was bonked', knocked_out: 'was knocked out', stranded: 'fell in the water' }[d.reason] ?? 'let go';
            hooks.banner({ kind: 'drop', icon: 'flag', title: 'Flag dropped', sub: `${id ? nm(id) : 'The carrier'} ${why}; anyone can grab it`, team: teamOf[id] });
          },
        });
        flagT = t0 + 0.42;
        break;
      }
      case 'flag_pass': {
        const [aid, tid] = ids, A = w.char(aid), G = w.char(tid);
        if (!A || !G) break;
        const t0 = Math.max(T([aid, tid]), flagT);
        throwPose(A, t0, () => G.root.position);
        let obj, from;
        tl.add(t0 + 0.18, 0.46, {
          start() {
            obj = w.flagFree(); from = obj.position.clone();
            if (typeof d.chance === 'number' && d.chance < 100) w.text(crown(A), `${Math.round(d.chance)}%`, 'tag');
          },
          update(k) { arcTo(obj, from, G.flagMount.getWorldPosition(V()), k, 1.5); obj.rotation.z = -k * 6.28; },
          end() {
            w.flagAttach(tid);
            w.fx.sparkle(crown(G), 10, ['#ffd166', '#ffffff']);
            w.text(crown(G), 'caught!', 'heal');
            hooks.expr(tid, 'happy', 1.6);
            hooks.flag({ carrier: tid, home: false });
            hooks.banner({ kind: 'pass', icon: 'pass', title: 'Pass!', sub: `${nm(aid)} throws the flag to ${nm(tid)}`, team: teamOf[aid] });
          },
        });
        tl.add(t0 + 0.64, 0.25, { update(k) { G.a.lift = Math.sin(Math.PI * k) * 0.18; }, end() { G.a.lift = 0; } });
        free[aid] = t0 + 0.46; free[tid] = t0 + 0.89; flagT = t0 + 0.64;
        break;
      }
      case 'flag_pass_missed': {
        const aid = ids[0], A = w.char(aid), tile = at[1], landed = d.landed ?? tile;
        if (!A || !landed) break;
        const t0 = Math.max(T([aid]), flagT);
        throwPose(A, t0, () => w.tilePos(landed[0], landed[1]));
        let obj, from, to;
        tl.add(t0 + 0.18, 0.46, {
          start() {
            obj = w.flagFree(); from = obj.position.clone(); to = w.tilePos(landed[0], landed[1]);
            if (typeof d.chance === 'number' && d.chance < 100) w.text(crown(A), `${Math.round(d.chance)}%`, 'tag');
          },
          update(k) { arcTo(obj, from, to, k, 1.5); obj.rotation.z = -k * 6.28; },
          end() {
            w.flagRest(landed[0], landed[1]);
            w.fx.dust(to, 6);
            w.text(V().set(to.x, to.y + 1, to.z), 'miss', 'miss');
            hooks.flag({ carrier: null, home: false });
            hooks.banner({ kind: 'drop', minor: true, icon: 'pass', title: 'Pass missed', sub: `${nm(aid)}'s throw${d.target ? ` to ${nm(d.target)}` : ''} falls short`, team: teamOf[aid] });
          },
        });
        free[aid] = t0 + 0.46; flagT = t0 + 0.64;
        break;
      }
      case 'flag_exploded': {
        const hit = (d.hit ?? ids).filter(id => w.char(id));
        const involved = [...new Set([...hit, ...(d.carrier && w.char(d.carrier) ? [d.carrier] : [])])];
        const t0 = Math.max(T(involved), flagT);
        const hurts = hit.map(id => hurt(id, d.damage ?? cfg.fireworkDamage));
        lastBoom = t0;
        let flash;
        tl.add(t0, 0.6, {
          start() {
            const c = w.flagPos(V()); c.y += 0.6;
            w.flagFree(); w.flagVisible(false); w.setFuse(0, null, 0);
            flash = w.spawn(new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 2), new THREE.MeshBasicMaterial({ color: '#ffd9a8', transparent: true, opacity: 0.95, depthWrite: false })));
            flash.position.copy(c);
            w.fx.sparks(c, 140, ['#ff5f3d', '#ffd166', '#ffffff', '#ff9ec7']);
            w.particles.emit({ x: c.x, y: c.y - 0.5, z: c.z, life: 0.55, size: 0.6, sizeEnd: 5, color: '#fff1c9', alpha: 0.9, shape: 3, rot: 0 });
            w.shake(0.7);
            w.text(V().set(c.x, c.y + 0.8, c.z), 'KABOOM!', 'pow big');
            for (const f of hurts) f();
            hooks.flag({ carrier: null, home: false, gone: true, why: 'exploded', heat: 0, heatTeam: null });
            hooks.banner({ kind: 'boom', icon: 'fuse', title: 'The flag blows up!', sub: `${tname(d.team)} held it too long${hit.length ? ` · ${list(hit.map(nm))} hit` : ''}`, team: d.team });
          },
          update(k) { flash.scale.setScalar(lerp(0.5, 4.2, ease.out(k))); flash.material.opacity = 0.95 * (1 - k); },
          end() { w.despawn(flash); flash.geometry.dispose(); flash.material.dispose(); },
        });
        tl.add(t0 + 0.18, 0.05, { start() { const c = w.flagPos(V()); c.y += 1.8; w.fx.sparks(c, 70); } });
        for (const id of hit) {
          const ch = w.char(id);
          tl.add(t0, 0.14, { update(k) { ch.a.squash = lerp(0.6, 1, k); }, end() { ch.a.squash = 1; } });
          free[id] = t0 + 0.14;
        }
        flagT = t0 + 0.6;
        break;
      }
      case 'flag_returned':
      case 'flag_spawn': {
        const spawn = ev.type === 'flag_spawn' ? at[0] : at[1] ?? at[0];
        if (!spawn) break;
        const t0 = Math.max(barrier, flagT);
        const returned = ev.type === 'flag_returned';
        tl.add(t0, 0.3, {
          start() {
            if (returned) { const p = w.flagPos(V()); w.fx.sparkle(p, 12, ['#ffd166', '#ffffff']); }
            w.flagRest(spawn[0], spawn[1]); w.flagVisible(true); w.setFuse(0, null, 0);
            w.pop(w.flag.obj, 0.3);
            const p = w.flagPos(V());
            w.fx.sparkle(V().set(p.x, p.y + 0.5, p.z), 16, ['#ffd166', '#ffffff', '#ff9ec7']);
            hooks.flag({ carrier: null, home: true, gone: false, why: '', heat: 0, heatTeam: null });
            if (returned) hooks.banner({ kind: 'return', minor: true, icon: 'flag', title: 'Flag back at the pavilion', sub: d.reason === 'idle' ? 'Nobody picked it up in time' : 'It was lost, so it returns' });
          },
        });
        flagT = t0 + 0.3;
        break;
      }
      case 'capture': {
        const id = ids[0], ch = w.char(id), team = d.team ?? teamOf[id], b = w.base(team);
        const t0 = Math.max(T(id ? [id] : []), flagT);
        let obj, from, to;
        tl.add(t0, 1.0, {
          start() {
            obj = w.flagFree(); from = obj.position.clone();
            to = b ? w.basePos(b, 1.25) : from.clone();
            hooks.score(team, d.score);
            hooks.flag({ carrier: null, home: false, gone: true, why: 'captured', whyTeam: team, heat: 0, heatTeam: null });
            hooks.banner({ kind: 'capture', big: true, icon: 'flag', title: `${tname(team)} captures the flag!`, sub: `${d.score ?? '?'} of ${d.needed ?? cfg.capturesToWin} captures`, team });
            w.shake(0.2);
            for (const [aid, tm] of Object.entries(teamOf)) if (tm === team) { hooks.expr(aid, 'happy', 2.4); w.char(aid)?.setFace('happy', 2); }
            if (ch) w.text(crown(ch), 'CAPTURE!', 'pow big');
          },
          update(k) {
            const u = clamp(k / 0.45);
            arcTo(obj, from, to, ease.inOut(u), 0.8); obj.rotation.y = u * 9;
            if (ch) { ch.a.lift = Math.abs(Math.sin(k * Math.PI * 3)) * 0.22; ch.a.armA = ch.a.armB = -2.7; }
            if (Math.random() < 0.8) { const p = to.clone(); p.x += (Math.random() - 0.5) * 2.4; p.z += (Math.random() - 0.5) * 2.4; p.y += 0.6 + Math.random(); w.fx.petals(p, 2, { speed: 1.2, up: 1.4, colors: tcolors(team), size: 0.24 }); }
          },
          end() {
            if (ch) { ch.a.lift = 0; ch.a.armA = ch.a.armB = 0; }
            w.fx.sparks(to, 60, tcolors(team));
            w.flagVisible(false); w.setFuse(0, null, 0);
          },
        });
        if (id) free[id] = t0 + 1.0;
        flagT = t0 + 1.0;
        barrier = Math.max(barrier, t0 + 0.8);
        break;
      }

      // ---------------------------------------------------------- healing, knock-outs, respawns
      case 'base_heal': {
        const id = ids[0], ch = w.char(id);
        if (!ch) break;
        const t0 = T([id]), amount = d.healed ?? cfg.baseHeal ?? 0;
        const v = hp[id] = Math.min(cfg.maxHp, (hp[id] ?? 0) + amount);
        tl.add(t0, 0.2, {
          start() {
            w.setHp(id, v); hooks.hp(id, v);
            if (amount) w.text(crown(ch), `+${amount}`, 'heal');
            w.fx.sparkle(chest(ch), 5);
          },
        });
        free[id] = t0 + 0.2;
        break;
      }
      case 'knocked_out': {
        const id = ids[0], ch = w.char(id), [x, y] = at[0] ?? prevPos[id];
        if (!ch) break;
        const t0 = T([id]);
        const back = typeof d.respawnTick === 'number' ? Math.max(0, d.respawnTick - frame.tick) : null;
        const first = !!hooks.firstKo && !kos;
        kos++;
        let mode0, spot, from;
        tl.add(t0, 1.0, {
          start() {
            mode0 = ch.mode;
            ch.setFace('tight', 9);
            w.text(crown(ch), 'KO', 'ko');
            hooks.expr(id, 'sad', 0);
            hooks.hp(id, 0); w.setHp(id, 0);
            hooks.out(id, back);
            const cause = String(d.cause ?? '').trim();
            const when = back === null ? 'out for good' : `back in ${back} tick${back === 1 ? '' : 's'}`;
            hooks.banner(first
              ? { kind: 'first', icon: 'blossom', title: 'First knock-out', sub: `${nm(id)}${cause ? `: ${cause}` : ''} · ${when}`, team: teamOf[id] }
              : { kind: 'ko', icon: 'ghost', title: `${nm(id)} knocked out`, sub: `${cause ? `${cause} · ` : ''}${when}`, team: teamOf[id] });
          },
          update(k) {
            if (k < 0.4) {
              const u = k / 0.4;
              if (mode0 === 'water') { ch.a.lift = -0.6 * ease.in(u); if (Math.random() < 0.3) w.particles.emit({ x: ch.root.position.x + (Math.random() - 0.5) * 0.3, y: -0.1, z: ch.root.position.z + (Math.random() - 0.5) * 0.3, vy: 0.5, life: 0.5, size: 0.1, color: '#ffffff', shape: 3 }); }
              else { ch.a.spin = u * Math.PI * 4; ch.a.squash = 1 - 0.5 * u; ch.a.grow = 1 - 0.45 * u; }
              return;
            }
            if (ch.mode !== 'ghost') {
              const p = ch.root.position.clone(); p.y += 0.4;
              if (mode0 === 'normal') w.fx.petals(p, 30, { speed: 2.2, up: 2.4 });
              ch.resetAnim(); ch.setMode('ghost'); ch.hidden = false; ch.respawnIn = back;
              ch.root.position.set(x - w.half, w.groundY(x, y), y - w.half);
              from = ch.root.position.clone();
              spot = back === null ? null : w.ghostSpot(ch);
              w.fx.sparkle(V().set(from.x, from.y + 0.6, from.z), 10, ['#e4f2ff', '#ffffff']);
            }
            const u = (k - 0.4) / 0.6;
            if (spot) { ch.a.fade = Math.min(1, u * 3); ch.root.position.lerpVectors(from, spot, ease.inOut(u)); ch.root.position.y += Math.sin(Math.PI * u) * 0.9; }
            else { ch.a.fade = 1 - u; ch.a.lift = u * 1.4; } // no base to go back to: it drifts away
          },
          end() { ch.resetAnim(); if (!spot) ch.setMode('gone'); else ch.facing = ch.home; },
        });
        free[id] = t0 + 1.0;
        break;
      }
      case 'respawn': {
        const id = ids[0], ch = w.char(id), [x, y] = at[0] ?? [];
        if (!ch || x === undefined) break;
        const t0 = T([id]);
        const full = frame.agents.find(a => a.id === id)?.hp ?? cfg.maxHp;
        hp[id] = full;
        let from, to;
        tl.add(t0, 0.55, {
          start() {
            if (ch.mode === 'gone') { ch.setMode('ghost'); const s = w.ghostSpot(ch); if (s) ch.root.position.copy(s); }
            from = ch.root.position.clone(); to = w.tilePos(x, y);
            ch.faceTo(to.x - from.x, to.z - from.z);
          },
          update(k) {
            ch.root.position.lerpVectors(from, to, ease.inOut(Math.min(1, k / 0.6)));
            if (k < 0.6) return;
            if (ch.mode !== 'normal') {
              ch.setMode('normal'); ch.respawnIn = null; ch.gx = x; ch.gy = y; ch.hidden = false;
              w.setHp(id, full); hooks.hp(id, full); hooks.out(id, undefined);
              w.fx.sparkle(V().set(to.x, to.y + 0.4, to.z), 18, tcolors(teamOf[id]));
              w.particles.emit({ x: to.x, y: to.y + 0.05, z: to.z, life: 0.5, size: 0.3, sizeEnd: 1.8, color: tcolors(teamOf[id])[0], alpha: 0.9, shape: 3, rot: 0 });
              w.text(crown(ch), 'back!', 'heal');
              ch.setFace('happy', 1.5); hooks.expr(id, 'happy', 1.8);
              hooks.banner({ kind: 'respawn', minor: true, icon: 'respawn', title: `${nm(id)} is back`, sub: `Respawned at the ${tname(teamOf[id])} base`, team: teamOf[id] });
            }
            ch.a.squash = lerp(0.6, 1, ease.outBack((k - 0.6) / 0.4));
          },
          end() { ch.a.squash = 1; ch.root.position.copy(to); ch.facing = ch.home; },
        });
        free[id] = t0 + 0.55;
        break;
      }
      case 'team_out': {
        const t0 = everyone();
        tl.add(t0, 0.4, { start() { hooks.banner({ kind: 'out', icon: 'ghost', title: `${tname(d.team)} is out`, sub: 'Base destroyed and nobody left standing', team: d.team }); } });
        barrier = Math.max(barrier, t0 + 0.3);
        break;
      }
      case 'overtime': {
        const t0 = Math.max(barrier, 0.05);
        tl.add(t0, 0.6, {
          start() {
            w.setOvertime(true); hooks.overtime();
            w.shake(0.3);
            hooks.banner({ kind: 'overtime', big: true, icon: 'timer', title: 'Overtime!', sub: `Every base now loses ${d.damage ?? cfg.overtimeBaseDamage} HP each tick` });
          },
        });
        barrier = Math.max(barrier, t0 + 0.35);
        break;
      }
      case 'game_over': {
        const t0 = everyone();
        const winner = d.winner;
        tl.add(t0, 1.4, {
          start() {
            const team = teams[winner];
            hooks.banner({ kind: 'win', icon: winner === 'draw' || !team ? 'draw' : 'trophy', title: team ? `${team.name} wins!` : 'Draw', sub: frame.tick ? `after ${frame.tick} ticks` : '', team: team?.id, big: true });
            w.setCheer(winner);
            for (const [id, tm] of Object.entries(teamOf)) if (team && tm === winner) hooks.expr(id, 'happy', 0);
          },
          update() {
            if (Math.random() < 0.7) {
              const h = w.half;
              w.fx.petals(V().set((Math.random() * 2 - 1) * h, 4 + Math.random() * 2, (Math.random() * 2 - 1) * h), 3, { speed: 1, up: 0.2, size: 0.26 });
            }
          },
        });
        barrier = t0 + 1.4;
        break;
      }
      default:
        break;
    }
  }

  // who spoke this tick: a little mark on the name plate; a spectator's message gets a callout instead
  for (const m of frame.chat ?? []) {
    if (m.from !== 'AUDIENCE') { w.say(m.from, m.channel); continue; }
    const whisper = m.channel === 'team' && m.team;
    hooks.banner({ kind: 'audience', icon: 'eye', title: whisper ? `The audience whispers to ${tname(m.team)}` : 'The audience speaks', sub: m.text, team: whisper ? m.team : null });
  }

  tl.add(0, 0.75, {});
  tl.add(tl.duration, 0.12, {});
  tl.active = true;
  return tl.duration;
}
