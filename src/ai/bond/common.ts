// Shared geometry + world snapshots for Bond's brain.
//
// ─── The one number that matters: how close can a gun be before a shot is undodgeable? ───
//
// Look at a bullet from the BULLET's point of view (its rest frame). Bond then moves with
// velocity (v_bond - u), where u is the bullet velocity (|u| = 400, |v_bond| <= 200,
// Bond's 1.25x speed). The reachable relative velocities form a disk of radius 200 at -u. The
// steepest angle Bond can make with the bullet's line is where a ray from the origin is
// tangent to that disk:   sin(theta_max) = BOND_SPEED / BULLET_SPEED = 200 / 400 = 0.5.
// Starting on the bullet's line at distance D, Bond's closest approach is D * sin(theta),
// so to keep the gap >= HIT_RADIUS (tank 18 + bullet 4 = 22) Bond needs
//
//      D  >=  HIT_RADIUS * BULLET_SPEED / BOND_SPEED  =  22 * 400 / 200  =  44 units
//
// ...measured from where the bullet IS when Bond starts reacting. Two more effects:
//  * Latency: controllers run BEFORE step(), so a bullet fired this tick is first seen
//    next tick, already one tick of flight (400/60 ≈ 6.7 units) closer.
//  * The muzzle: bullets spawn BARREL_LENGTH (26) in front of the shooter's centre.
// Add a safety margin and you get DANGER_RADIUS: the centre-to-centre distance inside
// which a READY gun can hit Bond no matter how well he dodges. Everything strategic is
// about never being inside one of those circles when the gun's cooldown runs out.
//
// The rest of this file is small, allocation-free helpers used by both strategies:
//   * BulletTracks: every live bullet as a ray that ends at a wall (exact future).
//   * GunTracks: every other tank: position, velocity and "can fire in N seconds".
//   * Path: Bond's own future as piecewise-linear motion that slides along walls,
//     exactly like the sim's circle-vs-rect resolution does.
//   * evalPath(): closest approach between a Path and every bullet, in closed form.

import {
  BARREL_LENGTH, BULLET_RADIUS, BOND_SPEED, BULLET_SPEED, DT, TANK_RADIUS, TANK_SPEED,
} from '../../sim/constants';
import { bulletWallImpact } from '../../sim/physics';
import type { Tank, World } from '../../sim/types';

export const HIT_RADIUS = TANK_RADIUS + BULLET_RADIUS; // 22: centre distance at which a bullet hits
/**
 * Extra clearance we demand from every bullet. The sim checks Bond's END-of-tick position
 * against the bullet's swept segment, while we model Bond continuously: that's up to one
 * tick of Bond motion (200/60 ≈ 3.3) of error, plus float noise.
 */
export const SAFETY_MARGIN = 4;
/** Distance a bullet must be (at reaction time) for a perfect sidestep to work. See header. */
export const DODGE_DISTANCE = ((HIT_RADIUS + SAFETY_MARGIN) * BULLET_SPEED) / BOND_SPEED; // 52
/** Centre-to-centre radius inside which a ready gun is (nearly) a guaranteed hit. ≈ 99 at 1.25x Bond speed. */
export const DANGER_RADIUS = DODGE_DISTANCE + BULLET_SPEED * DT + BARREL_LENGTH + (TANK_SPEED + BOND_SPEED) * DT + 8;
/** Tanks touch at this centre distance. */
export const TOUCH_RADIUS = TANK_RADIUS * 2;

/** When can this tank next fire? (cooldown and spawn protection both block firing.) */
export function readyIn(t: Tank): number {
  return Math.max(t.cooldown, t.spawnProtection);
}

// ─────────────────────────── bullets ───────────────────────────

/** Struct-of-arrays snapshot of the bullets that could matter to Bond this tick. */
export class BulletTracks {
  n = 0;
  x = new Float64Array(64);
  y = new Float64Array(64);
  vx = new Float64Array(64);
  vy = new Float64Array(64);
  /** Seconds until this bullet hits a wall and dies (the ray's end). */
  tEnd = new Float64Array(64);
  id = new Float64Array(64);

  /**
   * Snapshot bullets, dropping any whose whole remaining path stays farther from Bond
   * than he could possibly travel within `horizon` seconds (cheap culling).
   * We ignore that a bullet may die early by hitting ANOTHER tank: conservative.
   */
  update(world: World, bond: Tank, horizon: number): void {
    this.n = 0;
    const reach = HIT_RADIUS + SAFETY_MARGIN + BOND_SPEED * horizon + 4;
    for (const b of world.bullets) {
      if (!b.alive || b.owner === bond.id) continue;
      const tEnd = bulletWallImpact(world, b).t;
      const tMax = Math.min(tEnd, horizon);
      // closest approach of the bullet's segment [0, tMax] to Bond's current position
      const rx = bond.pos.x - b.pos.x, ry = bond.pos.y - b.pos.y;
      const vv = b.vel.x * b.vel.x + b.vel.y * b.vel.y;
      let s = vv > 0 ? (rx * b.vel.x + ry * b.vel.y) / vv : 0;
      s = s < 0 ? 0 : s > tMax ? tMax : s;
      const dx = rx - b.vel.x * s, dy = ry - b.vel.y * s;
      if (dx * dx + dy * dy > reach * reach) continue;
      if (this.n === this.x.length) this.grow();
      const i = this.n++;
      this.x[i] = b.pos.x; this.y[i] = b.pos.y;
      this.vx[i] = b.vel.x; this.vy[i] = b.vel.y;
      this.tEnd[i] = tEnd; this.id[i] = b.id;
    }
  }

  private grow(): void {
    const g = (a: Float64Array) => { const b = new Float64Array(a.length * 2); b.set(a); return b; };
    this.x = g(this.x); this.y = g(this.y); this.vx = g(this.vx); this.vy = g(this.vy);
    this.tEnd = g(this.tEnd); this.id = g(this.id);
  }
}

// ─────────────────────────── other tanks ───────────────────────────

/** Snapshot of every other live tank (they're all guns, and all bodies that can shove Bond). */
export class GunTracks {
  n = 0;
  x = new Float64Array(16);
  y = new Float64Array(16);
  vx = new Float64Array(16);
  vy = new Float64Array(16);
  ready = new Float64Array(16); // seconds until it can fire
  id = new Float64Array(16);

  update(world: World, bond: Tank): void {
    this.n = 0;
    for (const t of world.tanks) {
      if (!t.alive || t.id === bond.id) continue;
      if (this.n === this.x.length) this.grow();
      const i = this.n++;
      this.x[i] = t.pos.x; this.y[i] = t.pos.y;
      this.vx[i] = t.vel.x; this.vy[i] = t.vel.y;
      this.ready[i] = readyIn(t);
      this.id[i] = t.id;
    }
  }

  private grow(): void {
    const g = (a: Float64Array) => { const b = new Float64Array(a.length * 2); b.set(a); return b; };
    this.x = g(this.x); this.y = g(this.y); this.vx = g(this.vx); this.vy = g(this.vy);
    this.ready = g(this.ready); this.id = g(this.id);
  }
}

// ─────────────────────────── Bond's own future ───────────────────────────

const MAX_PIECES = 12;

/**
 * Bond's predicted motion as up to MAX_PIECES linear pieces. Piece i covers time
 * [t0[i], t1[i]] starting at (x[i], y[i]) with velocity (vx[i], vy[i]).
 * Walls are handled like the sim does: the velocity component into the wall is removed
 * and Bond slides along it. (Axis-aligned walls, Minkowski-expanded by the tank radius.)
 */
export class Path {
  n = 0;
  t0 = new Float64Array(MAX_PIECES);
  t1 = new Float64Array(MAX_PIECES);
  x = new Float64Array(MAX_PIECES);
  y = new Float64Array(MAX_PIECES);
  vx = new Float64Array(MAX_PIECES);
  vy = new Float64Array(MAX_PIECES);
  /** Position at the end of the last extend() call. */
  endX = 0;
  endY = 0;

  clear(): void { this.n = 0; }

  /** Copy pieces of `src` up to time tCut (truncating the piece that straddles it). */
  copyUntil(src: Path, tCut: number): void {
    this.n = 0;
    for (let i = 0; i < src.n && src.t0[i] < tCut; i++) {
      const k = this.n++;
      this.t0[k] = src.t0[i]; this.t1[k] = Math.min(src.t1[i], tCut);
      this.x[k] = src.x[i]; this.y[k] = src.y[i];
      this.vx[k] = src.vx[i]; this.vy[k] = src.vy[i];
    }
  }

  /** Position at time t (clamped to the path's span) written into `out`. */
  at(t: number, out: { x: number; y: number }): void {
    let i = 0;
    while (i < this.n - 1 && t > this.t1[i]) i++;
    const s = Math.max(0, Math.min(t, this.t1[i]) - this.t0[i]);
    out.x = this.x[i] + this.vx[i] * s;
    out.y = this.y[i] + this.vy[i] * s;
  }

  /** Append motion from (px,py) at tStart with velocity (qx,qy) until tEnd, sliding on walls. */
  extend(world: World, px: number, py: number, qx: number, qy: number, tStart: number, tEnd: number): void {
    let t = tStart;
    const R = TANK_RADIUS;
    for (let iter = 0; iter < 4 && t < tEnd - 1e-9 && this.n < MAX_PIECES; iter++) {
      const L = tEnd - t;
      let best = L, axis = -1;
      if (qx !== 0 || qy !== 0) {
        for (const w of world.arena.walls) {
          // Slab method on the rect grown by R; remember which axis we enter through.
          const minX = w.x - R, maxX = w.x + w.w + R, minY = w.y - R, maxY = w.y + w.h + R;
          let enter = -Infinity, exit = Infinity, eAxis = -1;
          if (qx === 0) {
            if (px <= minX + 1e-6 || px >= maxX - 1e-6) continue;
          } else {
            let a = (minX - px) / qx, b = (maxX - px) / qx;
            if (a > b) { const tmp = a; a = b; b = tmp; }
            if (a > enter) { enter = a; eAxis = 0; }
            if (b < exit) exit = b;
          }
          if (qy === 0) {
            if (py <= minY + 1e-6 || py >= maxY - 1e-6) continue;
          } else {
            let a = (minY - py) / qy, b = (maxY - py) / qy;
            if (a > b) { const tmp = a; a = b; b = tmp; }
            if (a > enter) { enter = a; eAxis = 1; }
            if (b < exit) exit = b;
          }
          if (enter >= exit || exit <= 1e-7) continue;
          const tc = enter < 0 ? 0 : enter;
          if (tc < best) { best = tc; axis = eAxis; }
        }
      }
      if (best > 1e-9) {
        const k = this.n++;
        this.t0[k] = t; this.t1[k] = t + best;
        this.x[k] = px; this.y[k] = py; this.vx[k] = qx; this.vy[k] = qy;
        px += qx * best; py += qy * best; t += best;
      }
      if (axis === 0) qx = 0;
      else if (axis === 1) qy = 0;
      else break;
    }
    if (t < tEnd - 1e-9 && this.n < MAX_PIECES) {
      // stuck (e.g. in a corner): stand still for the rest
      const k = this.n++;
      this.t0[k] = t; this.t1[k] = tEnd;
      this.x[k] = px; this.y[k] = py; this.vx[k] = 0; this.vy[k] = 0;
    }
    this.endX = px; this.endY = py;
  }
}

// ─────────────────────────── path vs bullets ───────────────────────────

/** Result of evalPath (a reused object: no allocation per call). */
export const pathEval = {
  /** First time a bullet gets within HIT_RADIUS + SAFETY_MARGIN (Infinity = never). */
  tHit: Infinity,
  /** Smallest edge-to-edge gap to any bullet within the window. */
  minGap: Infinity,
  /** min over bullets of (gap + RISK_SLOPE * time): near passes soon count more than later ones. */
  risk: Infinity,
};
/** How many units of gap one second of "later" is worth when ranking near passes. */
export const RISK_SLOPE = 40;

/**
 * Closest approach between Bond's path (restricted to [tFrom, tTo]) and every bullet.
 * Both move linearly within a piece, so relative position r(t) = r0 + w·t is linear too:
 * the closest approach is at t* = -(r0·w)/|w|² (clamped), and the first contact with a
 * circle of radius R is the smaller root of |r0 + w·t|² = R². Pure closed form, no stepping.
 */
export function evalPath(path: Path, bt: BulletTracks, tFrom: number, tTo: number): void {
  let tHit = Infinity, minGap = Infinity, risk = Infinity;
  const hitR = HIT_RADIUS + SAFETY_MARGIN, hitR2 = hitR * hitR;
  for (let i = 0; i < path.n; i++) {
    const p0 = path.t0[i], p1 = path.t1[i];
    const lo = p0 > tFrom ? p0 : tFrom;
    const hiP = p1 < tTo ? p1 : tTo;
    if (hiP <= lo) continue;
    const pvx = path.vx[i], pvy = path.vy[i];
    const pxa = path.x[i] + pvx * (lo - p0), pya = path.y[i] + pvy * (lo - p0);
    for (let j = 0; j < bt.n; j++) {
      const hi = hiP < bt.tEnd[j] ? hiP : bt.tEnd[j];
      if (hi <= lo) continue;
      const bvx = bt.vx[j], bvy = bt.vy[j];
      const rx = pxa - (bt.x[j] + bvx * lo), ry = pya - (bt.y[j] + bvy * lo);
      const wx = pvx - bvx, wy = pvy - bvy;
      const ww = wx * wx + wy * wy;
      const L = hi - lo;
      const rw = rx * wx + ry * wy;
      let s = ww > 1e-12 ? -rw / ww : 0;
      s = s < 0 ? 0 : s > L ? L : s;
      const dx = rx + wx * s, dy = ry + wy * s;
      const d2 = dx * dx + dy * dy;
      const gap = Math.sqrt(d2) - HIT_RADIUS;
      if (gap < minGap) minGap = gap;
      const rk = gap + RISK_SLOPE * (lo + s);
      if (rk < risk) risk = rk;
      if (d2 < hitR2) {
        const c = rx * rx + ry * ry - hitR2;
        let sh = 0;
        if (c > 0) {
          const disc = rw * rw - ww * c;
          sh = disc > 0 ? (-rw - Math.sqrt(disc)) / ww : s;
        }
        const th = lo + sh;
        if (th < tHit) tHit = th;
      }
    }
  }
  pathEval.tHit = tHit;
  pathEval.minGap = minGap;
  pathEval.risk = risk;
}

/**
 * Smallest distance between Bond's path and a tank moving at constant velocity, over the
 * window [tFrom, tTo]. Used for "don't get rammed/pinned" and "don't be near a gun when it
 * reloads" costs.
 */
export function pathVsMover(path: Path, mx: number, my: number, mvx: number, mvy: number, tFrom: number, tTo: number): number {
  let best = Infinity;
  for (let i = 0; i < path.n; i++) {
    const p0 = path.t0[i];
    const lo = p0 > tFrom ? p0 : tFrom;
    const hi = path.t1[i] < tTo ? path.t1[i] : tTo;
    if (hi < lo) continue;
    const pvx = path.vx[i], pvy = path.vy[i];
    const rx = path.x[i] + pvx * (lo - p0) - (mx + mvx * lo);
    const ry = path.y[i] + pvy * (lo - p0) - (my + mvy * lo);
    const wx = pvx - mvx, wy = pvy - mvy;
    const ww = wx * wx + wy * wy;
    let s = ww > 1e-12 ? -(rx * wx + ry * wy) / ww : 0;
    const L = hi - lo;
    s = s < 0 ? 0 : s > L ? L : s;
    const dx = rx + wx * s, dy = ry + wy * s;
    const d2 = dx * dx + dy * dy;
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

// ─────────────────────────── bullets not fired yet ───────────────────────────
//
// Bullets in flight are an exact future, but over a 1 s lookahead each gun fires about
// three MORE times, and those shots don't exist yet. A plan that threads today's bullets
// can be doomed by tomorrow's. So we imagine them: "phantom" bullets.
//
// When does a gun fire? Watching the guns shows they fire about as soon as they can, so a
// gun with `ready` seconds to go fires in step n = max(1, ceil(ready/DT)) (the sim lowers
// the cooldown at the start of a step and fires if it reached 0), aiming with the world it
// SAW, one tick earlier. Where does it aim? That differs per gun, and Bond learns it by
// watching (AimTracker below). Guns that lead their shots aim at an intercept that any
// straight-line plan runs into, so imagining their shots can't rank plans; Bond's answer to
// them is distance (DANGER_RADIUS) and re-planning once the bullet is visible. Guns that aim
// straight at Bond's CURRENT spot are different: the plan decides where that spot is when
// they pull the trigger, so some plans dodge their next shots in advance and others walk
// right into them. Standing still or zig-zagging in place is the worst: every gun converges
// on one point. Moving steadily across their lines of fire leaves all their shots behind.
//
// PhantomShots lists those future shots for one tick: per direct-aiming gun, its next shots
// within the horizon, spaced by the fire cooldown. A plan's phantom cost aims each one at
// where the plan puts Bond at its aim time, and charges for passing close to it.

/**
 * Learns, by watching, HOW each gun aims. Every bullet that appeared in the last step was
 * aimed one tick earlier, using the world as it was then; we remember that world (Bond's
 * position and velocity, every gun's position), so we can ask: did this shot point at where
 * Bond WAS ("direct"), or at where he was GOING ("lead": the intercept for his velocity then)?
 * A running average of each error, per gun, tells them apart within a few shots. A spectator
 * could do the same; it doesn't look inside anyone's code.
 */
export class AimTracker {
  private errDirect = new Map<number, number>(); // running mean of |angle error|, radians
  private errLead = new Map<number, number>();
  private gunX = new Map<number, number>();
  private gunY = new Map<number, number>();
  private bx = 0; private by = 0; private bvx = 0; private bvy = 0;
  private lastTick = -2;

  update(world: World, bond: Tank): void {
    if (world.tick === this.lastTick + 1) {
      for (const b of world.bullets) {
        if (b.owner === bond.id || Math.abs(b.bornAt - world.time) > 1e-9) continue; // only brand-new bullets
        const gx = this.gunX.get(b.owner), gy = this.gunY.get(b.owner);
        if (gx === undefined || gy === undefined) continue;
        const ang = Math.atan2(b.vel.y, b.vel.x);
        const rx = this.bx - gx, ry = this.by - gy;
        const aD = Math.atan2(ry, rx);
        // Intercept: smallest t > 0 with |r + v·t| = BULLET_SPEED·t.
        const vx = this.bvx, vy = this.bvy;
        const a = vx * vx + vy * vy - BULLET_SPEED * BULLET_SPEED; // < 0: bullets are faster
        const bq = 2 * (rx * vx + ry * vy), c = rx * rx + ry * ry;
        const disc = bq * bq - 4 * a * c;
        const t = disc >= 0 ? (-bq - Math.sqrt(disc)) / (2 * a) : 0;
        const aL = Math.atan2(ry + vy * t, rx + vx * t);
        // A shot only tells the two apart if they disagree (not when Bond stood still or
        // moved straight toward/away from the gun): skip it otherwise.
        if (Math.abs(angleBetween(aD, aL)) < AIM_MIN_SPLIT) continue;
        const eD = Math.abs(angleBetween(ang, aD)), eL = Math.abs(angleBetween(ang, aL));
        const k = AIM_LEARN;
        const pd = this.errDirect.get(b.owner), pl = this.errLead.get(b.owner);
        this.errDirect.set(b.owner, pd === undefined ? eD : pd + (eD - pd) * k);
        this.errLead.set(b.owner, pl === undefined ? eL : pl + (eL - pl) * k);
      }
    }
    this.lastTick = world.tick;
    this.bx = bond.pos.x; this.by = bond.pos.y; this.bvx = bond.vel.x; this.bvy = bond.vel.y;
    for (const t of world.tanks) { this.gunX.set(t.id, t.pos.x); this.gunY.set(t.id, t.pos.y); }
  }

  /**
   * 0..1: how well "aims straight at Bond's current spot" explains this gun's shots.
   * Two conditions. Clearly better than leading: the direct error must be well under the
   * lead error (a gun that leads, or follows some other plan, scores ~0 even if its shots
   * land near Bond's spot now and then). And precise: 1 for a perfect direct aimer, about
   * 1/3 for one with ~8° of scatter. Until a gun has shown how it aims, assume it might aim
   * at Bond (AIM_PRIOR): the opening volleys of a match are when it matters most.
   */
  directness(id: number): number {
    const d = this.errDirect.get(id), l = this.errLead.get(id);
    if (d === undefined || l === undefined) return AIM_PRIOR;
    const ratio = d / Math.max(l, 1e-6);
    const clear = (AIM_RATIO_MAX - ratio) / (AIM_RATIO_MAX - AIM_RATIO_FULL);
    if (clear <= 0) return 0;
    const q = d / AIM_SCATTER;
    return (clear < 1 ? clear : 1) / (1 + q * q);
  }
}
/** Weight of the newest shot in the running aim-error averages. */
const AIM_LEARN = 0.1;
/** Shots where direct and lead aim differ by less than this (radians, ≈ 3°) teach nothing. */
const AIM_MIN_SPLIT = 0.05;
/** Directness of a gun not yet seen firing an informative shot. */
const AIM_PRIOR = 0.3;
/** direct error / lead error: below FULL the gun is a direct aimer, above MAX it isn't. */
const AIM_RATIO_FULL = 0.55;
const AIM_RATIO_MAX = 0.7;
/** Mean aim error (radians, ≈ 6°) at which a direct aimer counts half. */
const AIM_SCATTER = 0.1;

function angleBetween(a: number, b: number): number {
  const d = a - b;
  return Math.atan2(Math.sin(d), Math.cos(d));
}

/** Comfort gap (edge to edge) we'd like between Bond and every phantom shot. */
const PHANTOM_GAP = 35;
/** Later shots are less certain (the gun may move, wait, or retarget): weight e^(−t/τ). */
const PHANTOM_TAU = 0.6;
const MAX_PHANTOMS = 64;

/** The next shots of every direct-aiming gun (see the section header). */
export class PhantomShots {
  n = 0;
  private gun = new Int32Array(MAX_PHANTOMS); // index into the GunTracks
  private tAim = new Float64Array(MAX_PHANTOMS);
  private w = new Float64Array(MAX_PHANTOMS); // directness · time decay
  private p = { x: 0, y: 0 };

  build(world: World, guns: GunTracks, aim: AimTracker, horizon: number): void {
    const cooldown = Math.max(world.config.fireCooldown, DT);
    let n = 0;
    for (let i = 0; i < guns.n; i++) {
      const d = aim.directness(guns.id[i]);
      if (d < 0.01) continue;
      // fires in step max(1, ceil(ready/DT)), aiming with what it saw one tick earlier
      const first = Math.max(1, Math.ceil(guns.ready[i] / DT - 1e-6));
      for (let t = (first - 1) * DT; t < horizon - 0.1 && n < MAX_PHANTOMS; t += cooldown) {
        this.gun[n] = i; this.tAim[n] = t; this.w[n] = d * Math.exp(-t / PHANTOM_TAU); n++;
      }
    }
    this.n = n;
  }

  /**
   * Phantom cost of a plan: `p1` until ts, then `p2` (null: `p1` all the way to tTo).
   * Each shot is aimed at where THIS plan puts Bond when the gun pulls the trigger; passing
   * it closer than PHANTOM_GAP costs w·k², k = shortfall / PHANTOM_GAP (k > 1 means a hit).
   */
  cost(guns: GunTracks, p1: Path, ts: number, p2: Path | null, tTo: number): number {
    let cost = 0;
    const p = this.p;
    for (let s = 0; s < this.n; s++) {
      const i = this.gun[s], tA = this.tAim[s];
      (p2 && tA >= ts ? p2 : p1).at(tA, p);
      // The shot: from where the gun is when it fires (one tick after aiming), toward p.
      const sx = guns.x[i] + guns.vx[i] * (tA + DT), sy = guns.y[i] + guns.vy[i] * (tA + DT);
      let dx = p.x - sx, dy = p.y - sy;
      const L = Math.hypot(dx, dy);
      if (L < 1e-6) { cost += this.w[s]; continue; }
      dx /= L; dy /= L;
      const ux = dx * BULLET_SPEED, uy = dy * BULLET_SPEED;
      // bullet(t) = muzzle + u·(t − tA) = (muzzle − u·tA) + u·t: a constant-velocity mover
      const mx = sx + dx * BARREL_LENGTH - ux * tA, my = sy + dy * BARREL_LENGTH - uy * tA;
      let d = tA < ts ? pathVsMover(p1, mx, my, ux, uy, tA, p2 ? ts : tTo) : Infinity;
      if (p2) { const d2 = pathVsMover(p2, mx, my, ux, uy, Math.max(tA, ts), tTo); if (d2 < d) d = d2; }
      const gap = d - HIT_RADIUS;
      if (gap < PHANTOM_GAP) { const k = (PHANTOM_GAP - Math.max(gap, -10)) / PHANTOM_GAP; cost += this.w[s] * k * k; }
    }
    return cost;
  }
}

// ─────────────────────────── room to move ───────────────────────────

/**
 * How cramped is the spot (x, y)? Σ over walls of k², k = how far inside `margin` (edge to
 * edge) Bond would be: 0 in the open, up to 1 against a wall, up to 2 in a corner. Against a
 * wall half the sidesteps are gone, in a corner three quarters; a dodge that ends there
 * leaves Bond nothing for the next volley. (Replays: dodge after dodge pushed away from the
 * guns, until Bond was pinned in a corner and the next volley was undodgeable.)
 */
export function wallCrowding(world: World, x: number, y: number, margin: number): number {
  let c = 0;
  for (const w of world.arena.walls) {
    const cx = x < w.x ? w.x : x > w.x + w.w ? w.x + w.w : x;
    const cy = y < w.y ? w.y : y > w.y + w.h ? w.y + w.h : y;
    const d = Math.hypot(x - cx, y - cy) - TANK_RADIUS;
    if (d < margin) { const k = (margin - (d > 0 ? d : 0)) / margin; c += k * k; }
  }
  return c;
}

// ─────────────────────────── drawing helpers ───────────────────────────

export const COLORS = {
  safe: 'rgba(20, 184, 166, 0.85)', // teal
  safeSoft: 'rgba(20, 184, 166, 0.35)',
  safeFill: 'rgba(20, 184, 166, 0.10)',
  danger: 'rgba(239, 83, 80, 0.85)', // coral red
  dangerSoft: 'rgba(239, 83, 80, 0.35)',
  dangerFill: 'rgba(239, 83, 80, 0.10)',
  warn: 'rgba(245, 158, 11, 0.8)', // amber
  neutral: 'rgba(128, 128, 140, 0.45)',
};

/** Colour for a 0 (safe) .. 1 (danger) value, blending teal -> amber -> coral. */
export function riskColor(x: number, alpha: number): string {
  const t = x < 0 ? 0 : x > 1 ? 1 : x;
  // teal (20,184,166) -> amber (245,158,11) -> coral (239,83,80)
  let r: number, g: number, b: number;
  if (t < 0.5) {
    const k = t / 0.5;
    r = 20 + (245 - 20) * k; g = 184 + (158 - 184) * k; b = 166 + (11 - 166) * k;
  } else {
    const k = (t - 0.5) / 0.5;
    r = 245 + (239 - 245) * k; g = 158 + (83 - 158) * k; b = 11 + (80 - 11) * k;
  }
  return `rgba(${r | 0}, ${g | 0}, ${b | 0}, ${alpha})`;
}

export function arrow(ctx: CanvasRenderingContext2D, x: number, y: number, dx: number, dy: number, color: string, width: number): void {
  const L = Math.hypot(dx, dy);
  if (L < 1) return;
  const ux = dx / L, uy = dy / L, h = Math.min(8, L * 0.4);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + dx, y + dy);
  ctx.moveTo(x + dx - ux * h - uy * h * 0.5, y + dy - uy * h + ux * h * 0.5);
  ctx.lineTo(x + dx, y + dy);
  ctx.lineTo(x + dx - ux * h + uy * h * 0.5, y + dy - uy * h - ux * h * 0.5);
  ctx.stroke();
}
