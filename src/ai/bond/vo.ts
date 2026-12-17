// Velocity-obstacle strategy: "which velocities are forbidden? take the allowed one nearest
// to where I want to go."
//
// The geometry. Bond at p, a bullet at b with velocity u. If Bond holds velocity v, their
// relative position is r(t) = (p − b) + (v − u)·t, and they collide when |r(t)| < R
// (R = HIT_RADIUS + SAFETY_MARGIN). So collision depends only on w = v − u:
//   * w must point at the bullet: inside the CONE with apex at the origin, axis c = b − p,
//     and half-angle asin(R / |c|).
//   * Shift that cone by u and you have the VELOCITY OBSTACLE: the set of Bond velocities
//     that eventually collide. Its apex sits at the bullet's velocity (400 units/s away:
//     far outside Bond's speed disk), so only a slice of it cuts through the 200-disk.
//
// Why TRUNCATED? An untruncated VO forbids velocities that would collide in a minute, but
// a bullet dies at the wall, and Bond re-plans 60 times a second. Collisions that happen
// after time τ need w·t to reach the disk around c only for t > τ: those w are inside the
// disk of centre c/τ and radius R/τ ("the cap"), or closer to the apex. Cutting that off
// gives the truncated cone. τ = min(bullet's remaining life, horizon).
//
// Choosing a velocity: sample the speed disk (rings × directions, plus a fan around the
// preferred velocity) and keep the admissible sample nearest the preferred one (that is the
// classic VO selection rule). Each sample is tested exactly with the time-to-collision
// equation (the closed-form root of |r + w·t| = R), which is the same as "is w inside the
// truncated cone" but also tells us HOW SOON a collision would be.
//
// When bullets are dense the admissible set can be empty. Then we shrink the horizon
// (1.0s → 0.5s → 0.25s): near-term collisions are what truly matter, later ones can be
// dodged later. If even that fails, pick the velocity that maximises time-to-collision.
//
// Tanks get "soft" obstacles: bodies (don't get rammed or pinned) and, for guns about to
// reload, a big DANGER_RADIUS disk (don't be within point-blank range when they can fire).
// Soft obstacles are honoured when possible and dropped before any bullet constraint is.
// Bullets not fired yet: guns that Bond has seen aiming straight at his current spot (see
// AimTracker / PhantomShots in common.ts) will fire their next shots at wherever the chosen
// velocity takes him. Every candidate here is a straight line, so those phantom shots can be
// scored exactly for it; the cost is added to the "distance from preferred" score (it is a
// preference, not a constraint: the shots may never come). Without it, 8 direct-aim guns
// converge on a Bond who hovers near his preferred spot.
//
// Walls: cones assume Bond moves in a straight line, but a velocity that runs into a wall
// becomes a slide along it. For those velocities (only) we test the true bent path, using
// the same closed-form closest-approach math piece by piece. Velocities that reach a wall
// within 0.3s also get a small penalty, and every velocity is charged for how cramped its
// end point is (wallCrowding in common.ts): otherwise each dodge picks "nearest to
// preferred" and a run of them can walk Bond into a corner, where the next volley has no gap.

import { BOND_SPEED, TANK_RADIUS, TANK_SPEED } from '../../sim/constants';
import type { Tank, World } from '../../sim/types';
import { v, type Vec2 } from '../../sim/vec';
import {
  AimTracker, BulletTracks, COLORS, DANGER_RADIUS, GunTracks, HIT_RADIUS, Path, PhantomShots, SAFETY_MARGIN,
  TOUCH_RADIUS, arrow, evalPath, pathEval, wallCrowding,
} from './common';
import type { DodgeStrategy } from './types';

const HORIZONS = [1.0, 0.5, 0.25];
const RING_SPEEDS = [1, 0.75, 0.5, 0.25];
const RING_DIRS = 32;
const PREF_OFFSETS = [0.06, -0.06, 0.12, -0.12, 0.2, -0.2, 0.3, -0.3];
const MAX_CAND = 160;
const PHANTOM_W = 1; // phantom-shot cost, in the same units as cDist (|v − preferred| / BOND_SPEED)
const ROOM_W = 0.5; // cost of ending the horizon against a wall (a corner counts twice)...
const ROOM_MARGIN = 100; // ...fading out this far (edge to edge) from it
const DRAW_SCALE = 0.45; // velocity -> world units for the debug drawing (0.45s of motion)

export class VelocityObstacleStrategy implements DodgeStrategy {
  readonly id = 'vo';
  readonly label = 'Velocity obstacles';
  readonly description = 'Every bullet forbids a cone of velocities that would collide with it before it dies, and Bond picks the allowed velocity closest to where he wants to go.';

  private bullets = new BulletTracks();
  private guns = new GunTracks();
  private path = new Path();
  private n = 0;
  private cvx = new Float64Array(MAX_CAND);
  private cvy = new Float64Array(MAX_CAND);
  private cTtc = new Float64Array(MAX_CAND); // time to first bullet collision (Infinity = none in 1s)
  private cSoft = new Float64Array(MAX_CAND); // soft-obstacle penalty
  private cDist = new Float64Array(MAX_CAND); // distance to preferred velocity
  private cPh = new Float64Array(MAX_CAND); // preference costs: phantom shots + room at the end
  private aim = new AimTracker();
  private phantoms = new PhantomShots();
  private chosen = 0;
  private usedHorizon = HORIZONS[0];
  // wall-contact normals (Bond touching a wall slides along it)
  private nWalls = 0;
  private wnx = new Float64Array(8);
  private wny = new Float64Array(8);

  chooseVelocity(world: World, self: Tank, preferred: Vec2): Vec2 {
    const bt = this.bullets, guns = this.guns;
    bt.update(world, self, HORIZONS[0]);
    guns.update(world, self);
    this.aim.update(world, self);
    this.phantoms.build(world, guns, this.aim, HORIZONS[0]);
    this.findWallContacts(world, self);
    this.buildCandidates(preferred);

    const px = self.pos.x, py = self.pos.y;
    const R = HIT_RADIUS + SAFETY_MARGIN, R2 = R * R;
    for (let c = 0; c < this.n; c++) {
      let vx = this.cvx[c], vy = this.cvy[c];
      // slide along any wall we're touching
      for (let k = 0; k < this.nWalls; k++) {
        const d = vx * this.wnx[k] + vy * this.wny[k];
        if (d < 0) { vx -= d * this.wnx[k]; vy -= d * this.wny[k]; }
      }

      // ---- bullets: time to collision (hard obstacles) ----
      let ttc = Infinity;
      const path = this.path;
      path.clear();
      path.extend(world, px, py, vx, vy, 0, HORIZONS[0]);
      if (path.n === 1) {
        // Straight line for the whole horizon: the pure velocity-obstacle test.
        for (let j = 0; j < bt.n; j++) {
          const rx = px - bt.x[j], ry = py - bt.y[j];
          const wx = vx - bt.vx[j], wy = vy - bt.vy[j];
          const t = timeToCollision(rx, ry, wx, wy, R2);
          if (t < ttc && t <= bt.tEnd[j]) ttc = t; // truncated: bullet dies at tEnd
        }
      } else {
        // This velocity runs into a wall within the horizon and Bond would slide along it,
        // so the straight-line cones don't apply: test the actual (bent) path instead.
        evalPath(path, bt, 0, HORIZONS[0]);
        ttc = pathEval.tHit;
      }
      this.cTtc[c] = ttc;
      this.cPh[c] = this.phantoms.n > 0 ? PHANTOM_W * this.phantoms.cost(guns, path, HORIZONS[0], null, HORIZONS[0]) : 0;
      // room: where this velocity leaves Bond after the horizon (cramped = fewer sidesteps)
      this.cPh[c] += ROOM_W * wallCrowding(world, path.endX, path.endY, ROOM_MARGIN);

      // ---- tanks & guns (soft obstacles) ----
      let soft = 0;
      for (let i = 0; i < guns.n; i++) {
        const rx = px - guns.x[i], ry = py - guns.y[i];
        const wx = vx - guns.vx[i], wy = vy - guns.vy[i];
        // body VO, 0.4s horizon
        const body = TOUCH_RADIUS + 8;
        if (timeToCollision(rx, ry, wx, wy, body * body) < 0.4) soft += 2;
        // danger VO: within DANGER_RADIUS while the gun is ready (in [ready, ready+0.4])
        const r = guns.ready[i];
        if (r < 0.8) {
          const d2 = rx * rx + ry * ry;
          if (d2 < DANGER_RADIUS * DANGER_RADIUS) {
            // Already inside: every velocity "collides" at t = 0, so the cone degenerates into
            // a half-plane. Forbid closing in, and prefer leaving fast and from shallow depth.
            const dd = Math.sqrt(d2);
            const recede = (rx * wx + ry * wy) / dd; // > 0: moving apart
            if (recede < 0) soft += 3;
            soft += 2 * (1 - dd / DANGER_RADIUS) * (1 - recede / (TANK_SPEED + BOND_SPEED));
          } else {
            const tE = timeToCollision(rx, ry, wx, wy, DANGER_RADIUS * DANGER_RADIUS);
            if (tE < r + 0.4) soft += 3;
          }
        }
      }
      // walls: running into one within 0.3s is mildly bad (fewer escape directions there)
      if (path.n > 1 && path.t1[0] < 0.3) soft += 0.5;
      this.cSoft[c] = soft;
      this.cDist[c] = Math.hypot(this.cvx[c] - preferred.x, this.cvy[c] - preferred.y) / BOND_SPEED;
    }

    // ---- selection: nearest admissible, relaxing constraints step by step ----
    // 1) clear of every bullet for 1s AND of every soft obstacle
    let best = this.pick(this.cTtc, HORIZONS[0], true);
    this.usedHorizon = HORIZONS[0];
    // 2..) bullets only, shrinking horizon
    for (let h = 0; best < 0 && h < HORIZONS.length; h++) {
      best = this.pick(this.cTtc, HORIZONS[h], false);
      this.usedHorizon = HORIZONS[h];
    }
    // last resort: maximise time to collision
    if (best < 0) {
      let bestT = -1;
      for (let c = 0; c < this.n; c++) {
        const s = this.cTtc[c] - 0.01 * this.cDist[c];
        if (s > bestT) { bestT = s; best = c; }
      }
      this.usedHorizon = 0;
    }
    this.chosen = best;
    return v(this.cvx[best], this.cvy[best]);
  }

  /** Nearest-to-preferred candidate whose bullet TTC >= horizon (and soft-clean if strict). */
  private pick(ttc: Float64Array, horizon: number, strict: boolean): number {
    let best = -1, bestScore = Infinity;
    for (let c = 0; c < this.n; c++) {
      if (ttc[c] < horizon) continue;
      if (strict && this.cSoft[c] > 0) continue;
      const score = this.cDist[c] + this.cPh[c] + (strict ? 0 : 0.5 * this.cSoft[c]);
      if (score < bestScore) { bestScore = score; best = c; }
    }
    return best;
  }

  private buildCandidates(pref: Vec2): void {
    let n = 0;
    const pm = Math.hypot(pref.x, pref.y);
    this.cvx[n] = pref.x; this.cvy[n] = pref.y; n++;
    if (pm > 1) {
      const a0 = Math.atan2(pref.y, pref.x);
      for (const off of PREF_OFFSETS) {
        this.cvx[n] = Math.cos(a0 + off) * pm; this.cvy[n] = Math.sin(a0 + off) * pm; n++;
      }
    }
    for (let k = 0; k < RING_DIRS; k++) {
      const a = (k / RING_DIRS) * Math.PI * 2;
      for (const s of RING_SPEEDS) {
        this.cvx[n] = Math.cos(a) * BOND_SPEED * s; this.cvy[n] = Math.sin(a) * BOND_SPEED * s; n++;
      }
    }
    this.cvx[n] = 0; this.cvy[n] = 0; n++;
    this.n = n;
  }

  private findWallContacts(world: World, self: Tank): void {
    this.nWalls = 0;
    for (const w of world.arena.walls) {
      const cx = Math.max(w.x, Math.min(self.pos.x, w.x + w.w));
      const cy = Math.max(w.y, Math.min(self.pos.y, w.y + w.h));
      const dx = self.pos.x - cx, dy = self.pos.y - cy;
      const d = Math.hypot(dx, dy);
      if (d < TANK_RADIUS + 0.5 && d > 1e-9 && this.nWalls < this.wnx.length) {
        this.wnx[this.nWalls] = dx / d; this.wny[this.nWalls] = dy / d; this.nWalls++;
      }
    }
  }

  debugDraw(ctx: CanvasRenderingContext2D, _world: World, self: Tank): void {
    const bt = this.bullets;
    const x = self.pos.x, y = self.pos.y, K = DRAW_SCALE;
    const R = HIT_RADIUS + SAFETY_MARGIN;
    const diskR = BOND_SPEED * K;
    ctx.save();
    // the speed disk: every velocity Bond can choose
    ctx.lineWidth = 1;
    ctx.strokeStyle = COLORS.neutral;
    ctx.beginPath();
    ctx.arc(x, y, diskR, 0, Math.PI * 2);
    ctx.stroke();

    // truncated cones, clipped to a bit beyond the speed disk
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, diskR * 1.5, 0, Math.PI * 2);
    ctx.clip();
    for (let j = 0; j < bt.n; j++) {
      const tau = Math.min(bt.tEnd[j], this.usedHorizon || HORIZONS[HORIZONS.length - 1]);
      const cx = bt.x[j] - x, cy = bt.y[j] - y; // obstacle direction c = b - p
      const cl = Math.hypot(cx, cy);
      if (cl <= R || tau <= 0) continue;
      // cap disk (in relative-velocity space): centre c/τ, radius R/τ
      const Cx = cx / tau, Cy = cy / tau, rho = R / tau, Cl = cl / tau;
      const alpha = Math.asin(R / cl);
      const axis = Math.atan2(cy, cx);
      const tl = Math.sqrt(Math.max(0, Cl * Cl - rho * rho)); // apex -> tangent point
      const ux = bt.vx[j], uy = bt.vy[j]; // apex = bullet velocity
      const far = 2000;
      const aL = axis + alpha, aR = axis - alpha;
      const toW = (vx: number, vy: number): [number, number] => [x + vx * K, y + vy * K];
      const [lx, ly] = toW(ux + Math.cos(aL) * tl, uy + Math.sin(aL) * tl);
      const [rx, ry] = toW(ux + Math.cos(aR) * tl, uy + Math.sin(aR) * tl);
      const [lfx, lfy] = toW(ux + Math.cos(aL) * far, uy + Math.sin(aL) * far);
      const [rfx, rfy] = toW(ux + Math.cos(aR) * far, uy + Math.sin(aR) * far);
      const [ccx, ccy] = toW(ux + Cx, uy + Cy);
      // arc on the near (apex-facing) side of the cap, from right tangent point to left
      const angR = Math.atan2(ry - ccy, rx - ccx), angL = Math.atan2(ly - ccy, lx - ccx);
      const near = Math.atan2(-Cy, -Cx);
      const TAU = Math.PI * 2;
      const m = (a: number) => ((a % TAU) + TAU) % TAU;
      const ccw = !(m(near - angR) < m(angL - angR));
      const hot = tau < 0.5;
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lfx, lfy);
      ctx.lineTo(rfx, rfy);
      ctx.lineTo(rx, ry);
      ctx.arc(ccx, ccy, rho * K, angR, angL, ccw);
      ctx.closePath();
      ctx.fillStyle = hot ? 'rgba(239, 83, 80, 0.16)' : COLORS.dangerFill;
      ctx.fill();
      ctx.strokeStyle = hot ? COLORS.danger : COLORS.dangerSoft;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();

    // samples: allowed (teal) vs blocked by a bullet (coral)
    for (let c = 0; c < this.n; c++) {
      const blocked = this.cTtc[c] < HORIZONS[0];
      ctx.fillStyle = blocked ? COLORS.dangerSoft : this.cSoft[c] > 0 ? 'rgba(245, 158, 11, 0.35)' : COLORS.safeSoft;
      ctx.beginPath();
      ctx.arc(x + this.cvx[c] * K, y + this.cvy[c] * K, 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
    const c = this.chosen;
    arrow(ctx, x, y, this.cvx[c] * K, this.cvy[c] * K, COLORS.safe, 2);
    ctx.restore();
  }
}

/**
 * Earliest t >= 0 with |r + w·t| < sqrt(R2), or Infinity. (r = our position minus the
 * obstacle's, w = our velocity minus its velocity.) Already overlapping -> 0.
 */
export function timeToCollision(rx: number, ry: number, wx: number, wy: number, R2: number): number {
  const c = rx * rx + ry * ry - R2;
  if (c <= 0) return 0;
  const b = rx * wx + ry * wy;
  if (b >= 0) return Infinity; // moving apart
  const a = wx * wx + wy * wy;
  const disc = b * b - a * c;
  if (disc <= 0) return Infinity; // passes wide
  return (-b - Math.sqrt(disc)) / a;
}
