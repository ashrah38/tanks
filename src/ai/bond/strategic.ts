// Strategic layer: WHERE would Bond like to be? (Bullets in flight are the strategies' job.)
//
// Dodging only works from far enough away (see DANGER_RADIUS in common.ts: ≈100 units
// centre-to-centre). A gun closer than that, with its cooldown about to expire, is a hit
// waiting to happen; no reflexes can save Bond. So Bond positions proactively. Every tick
// he scores 16 directions (plus standing still) and heads for the cheapest. A direction's
// cost has two parts:
//
// 1. Time-to-danger (see timeToDangerCost): roll Bond's path forward 4s, sliding along
//    walls, and let every tank that is closing in chase him by pure pursuit. How soon could
//    each gun be within DANGER_RADIUS of him once it has reloaded? Running into a corner
//    with someone on your tail scores terribly; running along open space scores well.
//
// 2. Spot costs: where would Bond be after 0.3s, 0.8s and 1.5s in that direction, and how
//    bad is that spot? A sum of simple, explainable terms:
//    * Danger rings. For every gun: a steep penalty inside DANGER_RADIUS and a smooth
//      repulsion (∝ 1/d²) outside it. Scaled by URGENCY: a gun that just fired is mostly
//      harmless for a second; one that can fire in 0.1s is not. Bond literally knows every
//      cooldown ("Bond always knows"), so he can let a reloading tank come closer.
//    * Walls and corners. Near a wall half the escape directions are gone; in a corner,
//      three quarters. A steep penalty per wall (corners get two), plus a round "bowl"
//      that gently keeps Bond in the middle: round, so fleeing turns into wide arcs.
//      Tuning showed this is the single most important term: against a coordinated
//      volley a cornered Bond has nowhere to sidestep to.
//    * Crossfire. With guns on several sides, some sidestep is always INTO someone's line.
//      Treat each gun as a unit vector from p, weighted by urgency and proximity:
//        surround = Σ wᵢ − |Σ wᵢ·ûᵢ|
//      which is 0 when every gun is on the same side and large when they cancel out
//      (Bond is sandwiched). (Kept small: "everyone on one side" is also what a corner
//      looks like, so the wall terms must win.)
//    * Pinning. Tanks shove each other; a body against Bond can trap him or push him off
//      his planned dodge. Being within two tank-widths of anyone costs extra.
//    * Open space. A faint 1/d push away from everybody.
//
// 3. Kiting (see kiteDirection). Bond is 25% faster than everyone, so he can never be
//    caught... unless he runs into a wall, which in a 1000-unit arena happens within 4s of
//    any straight-line escape. So against a tank that's closing in, Bond prefers to ORBIT
//    the arena centre, heading away from the chaser. Classic pursuit result: a slower pure-
//    pursuit chaser (speed ratio k < 1) following a target on a circle of radius R settles
//    onto an inner circle, trailing by about R·√(1−k²) — for k = 1/1.25 and R ≈ 350 that's
//    ~210 units. But the tangent is only safe once the chaser trails behind on the orbit:
//    while it is still closing from the side, running along the tangent is running ACROSS
//    its path and it gains at nearly full speed (replays: a Hunter closing from 380 to 40
//    units in 3 s, then firing point-blank). Bond's speed only opens the gap if his
//    velocity's component away from the chaser beats the chaser's speed: cos θ > 160/200,
//    θ < 37°. So the kite direction is the one closest to the orbit tangent within that
//    cone around "straight away" (KITE_CONE). Kiting starts early (KITE_RANGE).
//
// The winning direction is low-pass filtered (with a little hysteresis) so Bond doesn't
// twitch between near-equal options.

import { BOND_SPEED, TANK_RADIUS, TANK_SPEED } from '../../sim/constants';
import type { Tank, World } from '../../sim/types';
import { v, type Vec2 } from '../../sim/vec';
import { COLORS, DANGER_RADIUS, GunTracks, Path, TOUCH_RADIUS, arrow } from './common';
import type { StrategicLayer } from './types';

const DIRS = 16;
const LOOKAHEADS = [0.3, 0.8, 1.5]; // seconds: where would Bond be after moving this long?
const LOOKAHEAD_W = [1, 1, 0.8];
/** Constant-velocity extrapolation of non-chasers is only trusted this long... */
const EXTRAP_MAX = 0.8;
/** ...beyond it, assume they drift toward Bond at this fraction of top speed. */
const DRIFT_FRAC = 0.5;
// time-to-danger rollout
const TTD_HORIZON = 4; // seconds
const TTD_STEP = 0.1;
const TTD_TAU = 1.5; // cost = TTD_W * exp(-t / TTD_TAU)
const TTD_W = 6;
// spot-cost weights (tuned with the old stress test; now guarded by scripts/gauntlet)
const REP_W = 2; // gun repulsion
const CROSS_W = 0.5; // crossfire
const WALL_W = 25; // per wall, within WALL_MARGIN
const WALL_MARGIN = 150;
const BOWL_W = 15; // round "stay central" bowl
const CENTER_FREE = 0.7; // fraction of the half-size where the bowl is flat
const HYST = 0.6; // cost of reversing direction (hysteresis)
// kiting
const KITE_W = 30; // cost of moving opposite to the kite direction, at full weight
const KITE_RANGE = 800; // chasers farther than this are ignored
const KITE_CONE = 0.65; // radians (≈ 37°, cos ≈ TANK_SPEED / BOND_SPEED): widest angle off "away" that still gains distance

/** 0..1: how soon a gun can fire. 1 = now (or within 0.15s), fading to a floor at 1.2s+. */
export function urgency(readySec: number): number {
  if (readySec <= 0.15) return 1;
  const u = 1 - (readySec - 0.15) / 1.05;
  return u < 0.12 ? 0.12 : u;
}

export class DefaultStrategicLayer implements StrategicLayer {
  private guns = new GunTracks();
  private dirX = 0;
  private dirY = 0;
  private lastPreferred: Vec2 = v();
  private costs = new Float64Array(DIRS + 1);
  private path = new Path();
  private pos = { x: 0, y: 0 };
  private ttd = new Float64Array(16);
  private cx = new Float64Array(16);
  private cy = new Float64Array(16);
  private cs = new Float64Array(16);
  private selfX = 0;
  private selfY = 0;
  private orbitSign = 1;
  private kiteX = 0;
  private kiteY = 0;
  private kiteW = 0;

  /**
   * Which way to run from tanks that are closing in, and how urgently (0..1).
   * Returns weight 0 when nobody is chasing.
   */
  private kiteDirection(world: World, self: Tank): void {
    const g = this.guns;
    let ax = 0, ay = 0, wSum = 0, wMax = 0;
    for (let i = 0; i < g.n; i++) {
      const ex = self.pos.x - g.x[i], ey = self.pos.y - g.y[i];
      const d = Math.hypot(ex, ey) || 1e-6;
      if (d > KITE_RANGE) continue;
      // Closing speed toward Bond. Anyone very close counts regardless (they could start).
      const closing = (g.vx[i] * ex + g.vy[i] * ey) / d;
      if (closing < 0.35 * TANK_SPEED && d > DANGER_RADIUS * 1.8) continue;
      const w = Math.min(1, (KITE_RANGE - d) / (KITE_RANGE - DANGER_RADIUS));
      ax += (ex / d) * w; ay += (ey / d) * w; wSum += w;
      if (w > wMax) wMax = w;
    }
    this.kiteW = wMax;
    if (wSum === 0) { this.kiteX = this.kiteY = 0; return; }
    const al = Math.hypot(ax, ay) || 1e-6;
    ax /= al; ay /= al;
    // Tangent around the arena centre; pick the orbit sense that agrees with "away",
    // with hysteresis so Bond doesn't flip direction every time the chaser wobbles.
    const half = world.arena.size / 2;
    const rx = self.pos.x - half, ry = self.pos.y - half;
    const rl = Math.hypot(rx, ry);
    let tx = rl > 1 ? -ry / rl : -ay, ty = rl > 1 ? rx / rl : ax;
    const agree = tx * ax + ty * ay;
    if (agree * this.orbitSign < -0.35) this.orbitSign = -this.orbitSign;
    tx *= this.orbitSign; ty *= this.orbitSign;
    // Head as close to the orbit tangent as we can while still opening the gap: at most
    // KITE_CONE away from "straight away" (beyond it the chaser gains on us).
    let phi = Math.atan2(ax * ty - ay * tx, ax * tx + ay * ty);
    phi = phi > KITE_CONE ? KITE_CONE : phi < -KITE_CONE ? -KITE_CONE : phi;
    const c = Math.cos(phi), s = Math.sin(phi);
    this.kiteX = ax * c - ay * s; this.kiteY = ax * s + ay * c;
  }

  preferredVelocity(world: World, self: Tank): Vec2 {
    const g = this.guns;
    g.update(world, self);
    if (this.ttd.length < g.n) { this.ttd = new Float64Array(g.n * 2); this.cx = new Float64Array(g.n * 2); this.cy = new Float64Array(g.n * 2); this.cs = new Float64Array(g.n * 2); }
    this.selfX = self.pos.x; this.selfY = self.pos.y;
    const size = world.arena.size;
    const lo = TANK_RADIUS + 1, hi = size - TANK_RADIUS - 1;
    this.kiteDirection(world, self);

    let bestK = DIRS, bestCost = Infinity, stayCost = 0;
    for (let k = 0; k <= DIRS; k++) {
      // k === DIRS is "stand still"
      const a = (k / DIRS) * Math.PI * 2;
      const dx = k === DIRS ? 0 : Math.cos(a), dy = k === DIRS ? 0 : Math.sin(a);
      let c = this.timeToDangerCost(world, self, dx * BOND_SPEED, dy * BOND_SPEED);
      for (let li = 0; li < LOOKAHEADS.length; li++) {
        const la = LOOKAHEADS[li];
        let px = self.pos.x + dx * BOND_SPEED * la, py = self.pos.y + dy * BOND_SPEED * la;
        px = px < lo ? lo : px > hi ? hi : px;
        py = py < lo ? lo : py > hi ? hi : py;
        c += LOOKAHEAD_W[li] * this.spotCost(world, px, py, la);
      }
      // kiting: against a chaser, prefer running around the arena, away from it
      if (this.kiteW > 0) c += KITE_W * this.kiteW * (1 - (dx * this.kiteX + dy * this.kiteY)) * 0.5;
      // hysteresis: changing direction costs a little
      if (k < DIRS && (this.dirX !== 0 || this.dirY !== 0)) c += HYST * (1 - (dx * this.dirX + dy * this.dirY)) * 0.5;
      this.costs[k] = c;
      if (k === DIRS) stayCost = c;
      if (c < bestCost) { bestCost = c; bestK = k; }
    }

    if (bestK === DIRS || stayCost - bestCost < 0.02) {
      // Nothing is meaningfully better than standing still: idle drift.
      this.dirX *= 0.8; this.dirY *= 0.8;
    } else {
      const a = (bestK / DIRS) * Math.PI * 2;
      // low-pass filter the direction
      this.dirX = this.dirX * 0.6 + Math.cos(a) * 0.4;
      this.dirY = this.dirY * 0.6 + Math.sin(a) * 0.4;
    }
    const m = Math.hypot(this.dirX, this.dirY);
    if (m < 0.05) { this.lastPreferred = v(); return this.lastPreferred; }
    // Full speed when the improvement is clear; slower when it's marginal.
    const gain = stayCost - bestCost;
    const speed = BOND_SPEED * Math.min(1, 0.35 + gain * 2);
    this.lastPreferred = v((this.dirX / m) * speed, (this.dirY / m) * speed);
    return this.lastPreferred;
  }

  /**
   * Time-to-danger. Suppose Bond holds this velocity (sliding along walls) while every tank
   * that is currently closing in keeps chasing him by pure pursuit at its observed speed
   * (others are treated as standing still: running past them is what's dangerous).
   * The first time a gun is within DANGER_RADIUS of Bond is its time-to-danger; it can't
   * shoot before it reloads, so the threat time is max(t, ready). Running straight away
   * from an equal-speed chaser never lets it close in; running sideways does, a little;
   * running into a wall or corner does, a lot. That's the geometry of the classic
   * "lion and man" pursuit game. Cost: Σ W·exp(−tᵢ/τ), dominated by the most imminent threat.
   */
  private timeToDangerCost(world: World, self: Tank, vx: number, vy: number): number {
    const g = this.guns, path = this.path, pos = this.pos;
    path.clear();
    path.extend(world, self.pos.x, self.pos.y, vx, vy, 0, TTD_HORIZON);
    const tt = this.ttd, cx = this.cx, cy = this.cy, cs = this.cs;
    for (let i = 0; i < g.n; i++) {
      tt[i] = TTD_HORIZON; cx[i] = g.x[i]; cy[i] = g.y[i];
      // Only tanks that are actually closing in are modelled as chasers (at their observed
      // speed); the rest are treated as standing still: we just mustn't run past them.
      const ex = self.pos.x - g.x[i], ey = self.pos.y - g.y[i];
      const closing = (g.vx[i] * ex + g.vy[i] * ey) / (Math.hypot(ex, ey) || 1);
      cs[i] = closing > 0.6 * TANK_SPEED ? Math.hypot(g.vx[i], g.vy[i]) * TTD_STEP : 0;
    }
    for (let t = 0; t <= TTD_HORIZON + 1e-9; t += TTD_STEP) {
      path.at(t, pos);
      let open = false;
      for (let i = 0; i < g.n; i++) {
        if (tt[i] < TTD_HORIZON) continue;
        open = true;
        const ex = pos.x - cx[i], ey = pos.y - cy[i];
        const d = Math.hypot(ex, ey);
        if (d <= DANGER_RADIUS) { tt[i] = t; continue; }
        // chasers: pure pursuit, head for where Bond is now
        cx[i] += (ex / d) * cs[i]; cy[i] += (ey / d) * cs[i];
      }
      if (!open) break;
    }
    let c = 0;
    for (let i = 0; i < g.n; i++) {
      const t = Math.max(tt[i], g.ready[i]);
      c += TTD_W * Math.exp(-t / TTD_TAU);
    }
    return c;
  }

  /** Cost of Bond standing at (px,py) `dt` seconds from now. */
  private spotCost(world: World, px: number, py: number, dt: number): number {
    const g = this.guns;
    let c = 0;
    let sumW = 0, sx = 0, sy = 0;
    for (let i = 0; i < g.n; i++) {
      // Where will this tank be? A chaser (moving mostly toward Bond) is modelled as
      // pursuing the spot at full speed. Anybody else keeps its velocity for a short while
      // and is then assumed to drift toward the spot (anyone may decide to chase).
      let gx = g.x[i], gy = g.y[i];
      const sp = Math.hypot(g.vx[i], g.vy[i]);
      const towardNow = sp > 1 ? (g.vx[i] * (this.selfX - gx) + g.vy[i] * (this.selfY - gy)) / (sp * (Math.hypot(this.selfX - gx, this.selfY - gy) || 1)) : 0;
      let chase: number;
      if (towardNow > 0.7) {
        chase = TANK_SPEED * dt;
      } else {
        const te = dt < EXTRAP_MAX ? dt : EXTRAP_MAX;
        gx += g.vx[i] * te; gy += g.vy[i] * te;
        chase = dt > EXTRAP_MAX ? TANK_SPEED * DRIFT_FRAC * (dt - EXTRAP_MAX) : 0;
      }
      if (chase > 0) {
        const tx = px - gx, ty = py - gy, tl = Math.hypot(tx, ty) || 1e-6;
        const step = Math.min(chase, Math.max(0, tl - TOUCH_RADIUS));
        gx += (tx / tl) * step; gy += (ty / tl) * step;
      }
      const ex = gx - px, ey = gy - py;
      const d = Math.hypot(ex, ey) || 1e-6;
      const u = urgency(g.ready[i] - dt);
      // danger ring: even a reloading gun inside it is bad (it'll be ready before we're out)
      if (d < DANGER_RADIUS) { const k = (DANGER_RADIUS - d) / DANGER_RADIUS; c += 30 * Math.max(u, 0.35) * k * k + 3; }
      // smooth repulsion from loaded guns: REP_W at the danger ring, a quarter of that at twice it
      const q = DANGER_RADIUS / Math.max(d, 55);
      c += REP_W * u * q * q;
      // pinning / ramming
      if (d < TOUCH_RADIUS * 2) { const k = (TOUCH_RADIUS * 2 - d) / (TOUCH_RADIUS * 2); c += 6 * k * k; }
      // open space
      c += 12 / (d + 60);
      // crossfire bookkeeping
      const w = u * Math.max(0, 1 - d / 600);
      sumW += w; sx += (w * ex) / d; sy += (w * ey) / d;
    }
    c += CROSS_W * (sumW - Math.hypot(sx, sy));
    // walls (generic: distance to each wall rectangle)
    for (const w of world.arena.walls) {
      const cx = px < w.x ? w.x : px > w.x + w.w ? w.x + w.w : px;
      const cy = py < w.y ? w.y : py > w.y + w.h ? w.y + w.h : py;
      const d = Math.hypot(px - cx, py - cy) - TANK_RADIUS;
      if (d < WALL_MARGIN) { const k = (WALL_MARGIN - Math.max(0, d)) / WALL_MARGIN; c += WALL_W * k * k; }
    }
    // Round arena preference: a soft bowl beyond CENTER_FREE from the centre. Round, so a
    // fleeing Bond curves into big circles instead of running into a wall then a corner
    // (corners are where an equal-speed chaser finally catches up).
    const half = world.arena.size / 2;
    const rc = Math.hypot(px - half, py - half);
    const free = half * CENTER_FREE;
    if (rc > free) { const k = (rc - free) / (half - free); c += BOWL_W * k * k; }
    return c;
  }

  debugDraw(ctx: CanvasRenderingContext2D, _world: World, self: Tank): void {
    const g = this.guns;
    ctx.save();
    ctx.lineWidth = 1.5;
    for (let i = 0; i < g.n; i++) {
      const u = urgency(g.ready[i]);
      // danger zone: filled disk, more opaque as the gun's cooldown runs out
      ctx.beginPath();
      ctx.arc(g.x[i], g.y[i], DANGER_RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(239, 83, 80, ${(0.04 + 0.12 * u).toFixed(3)})`;
      ctx.fill();
      ctx.strokeStyle = `rgba(239, 83, 80, ${(0.25 + 0.5 * u).toFixed(3)})`;
      ctx.stroke();
      // reload arc: how much of the cooldown is left
      if (g.ready[i] > 0) {
        ctx.beginPath();
        ctx.arc(g.x[i], g.y[i], TANK_RADIUS + 6, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, g.ready[i]));
        ctx.strokeStyle = COLORS.warn;
        ctx.stroke();
      }
      // where the repulsion has faded to a quarter: faint dashed ring
      ctx.setLineDash([6, 8]);
      ctx.beginPath();
      ctx.arc(g.x[i], g.y[i], DANGER_RADIUS * 2, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(239, 83, 80, ${(0.08 + 0.15 * u).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineWidth = 1.5;
    }
    // kite direction (only while someone is chasing)
    if (this.kiteW > 0) arrow(ctx, self.pos.x, self.pos.y, this.kiteX * 60 * this.kiteW, this.kiteY * 60 * this.kiteW, COLORS.warn, 1.5);
    // preferred velocity (where Bond WANTS to go), 0.5s worth
    const p = this.lastPreferred;
    ctx.setLineDash([4, 4]);
    arrow(ctx, self.pos.x, self.pos.y, p.x * 0.5, p.y * 0.5, COLORS.safeSoft, 2);
    ctx.setLineDash([]);
    ctx.restore();
  }
}
