// Sampling strategy: "try a few dozen moves, imagine the next second, keep the best".
//
// Every tick:
//  1. Snapshot the world. Bullets are exact rays (position + velocity, ending where they
//     will hit a wall); other tanks are extrapolated at constant velocity.
//  2. Generate ~60 candidate velocities: a dense fan around the strategic layer's preferred
//     velocity (so the dodge that costs the least positioning is available), a ring of
//     24 directions at full and half speed, standing still, and last tick's choice.
//  3. For each candidate, predict Bond's path for HORIZON seconds, sliding along walls
//     the way the sim does, and compute, in closed form per bullet, the first time any
//     bullet comes within HIT_RADIUS + SAFETY_MARGIN and the smallest gap overall.
//  4. If a candidate runs into a bullet later in the horizon, that doesn't make it a bad
//     first move: Bond re-plans every tick. So we try TWO-SEGMENT plans for it: keep the
//     candidate until a switch time ts (before the predicted hit), then change to one of
//     17 velocities. The candidate is worth as much as its best continuation. This is what
//     solves multi-bullet squeezes where every straight line eventually crosses a bullet.
//     It's only done when some straight line is unsafe, and only for the ~20 most promising
//     candidates, so the common case stays cheap.
//     Two details turned out to matter a lot (each was worth dozens of hits in the bench):
//       * Switch times are whole ticks. The sim changes velocity only at tick boundaries;
//         a plan that switches mid-tick gets executed a few units off, more than our margin.
//       * The plan being followed is carried over to the next tick with its REMAINING
//         switch time. Otherwise the fixed switch-time grid slides forward by a tick each
//         frame and the safe plan found last tick is simply not among the candidates.
//  5. Score = (huge penalty if the plan still gets hit, earlier = worse)
//           + (penalty for passing bullets closer than a comfort gap)
//           + (distance from the preferred velocity) + (small smoothing term)
//           + (being near a gun at the moment it reloads) + (being rammed by a tank)
//           + PLAN COSTS, which depend on the whole plan, continuation included:
//             * phantom shots: the next shots of guns seen aiming straight at Bond (see
//               PhantomShots in common.ts), aimed at where THIS plan puts him;
//             * room: where the plan ends, near a wall or in a corner, is a bad place to
//               face the next volley from.
//     Pick the cheapest. Only the first tick of the plan is ever executed.
//
// Why sampling works well here: the sim is deterministic and bullets are straight lines,
// so "imagine the future" is exact for bullets already in flight. The unknowns are bullets
// not fired yet. Phantom shots cover the guns whose aim is predictable from Bond's own
// position; the latent-gun term and the strategic layer handle the rest (keep distance).
//
// Plan costs were added after replays against 8 direct-aim guns: each "safe" plan was
// invalidated a few ticks later by the next volley, Bond zig-zagged in place (so every gun
// converged on the same spot) and drifted into a wall, where he ran out of sidesteps.
// Scoring phantom shots on the straight-line candidate alone did not help: the plan that
// gets executed usually switches velocity after a few ticks, so the cost has to be
// computed on the plan itself, and used when choosing the continuation.

import { DT, BOND_SPEED } from '../../sim/constants';
import type { Tank, World } from '../../sim/types';
import { v, type Vec2 } from '../../sim/vec';
import {
  AimTracker, BulletTracks, COLORS, DANGER_RADIUS, GunTracks, Path, TOUCH_RADIUS, arrow, evalPath, pathEval,
  PhantomShots, pathVsMover, riskColor, wallCrowding,
} from './common';
import type { DodgeStrategy } from './types';

const HORIZON = 1.0; // seconds of lookahead (a bullet crosses 400 units in that time)
const RING_DIRS = 24;
const RING_SPEEDS = [1, 0.5];
const PREF_OFFSETS = [0, 0.12, -0.12, 0.26, -0.26, 0.5, -0.5]; // radians around preferred
// Switch times are whole ticks: the sim can only change velocity at a tick boundary, so a
// plan that "switches" mid-tick would be executed up to a few units off.
const SWITCH_TIMES = [5, 10, 16, 23, 31, 42].map((k) => k * DT);
const CONT_DIRS = 16;
const MAX_CAND = 64;
const CONT_BUDGET = 20; // candidates refined with two-segment plans when nothing is safe
const CONT_BUDGET_SAFE = 6; // ...and when some straight line is already safe
const COMFORT_GAP = 30; // we like bullets to pass at least this far (edge to edge)
const LATENT_W = 8; // being inside a gun's DANGER_RADIUS when it can fire (cost grows as k², k = depth)
const PHANTOM_W = 40; // weight of one phantom shot passed at gap 0 (cost grows as k², see common.ts)
const ROOM_MARGIN = 100; // a plan ending closer than this to a wall (edge to edge)...
const ROOM_W = 3; // ...costs up to this much per wall (a corner counts twice)

/** Cost of a plan's bullet outcome. Any hit dwarfs every other term. */
function bulletCost(tHit: number, risk: number): number {
  let c = 0;
  if (tHit < HORIZON) c += 1000 + 1000 * (1 - tHit / HORIZON);
  if (risk < COMFORT_GAP) { const k = (COMFORT_GAP - Math.max(risk, -20)) / COMFORT_GAP; c += 4 * k * k; }
  return c;
}

export class SamplingStrategy implements DodgeStrategy {
  readonly id = 'sampling';
  readonly label = 'Sampling';
  readonly description = 'Tries about 60 possible moves each tick, simulates the next second against every bullet in flight, and picks the safest one closest to where Bond wants to go.';

  private bullets = new BulletTracks();
  private guns = new GunTracks();
  private aim = new AimTracker();
  private path = new Path();
  private path2 = new Path();
  private pos = { x: 0, y: 0 };

  // candidates (struct of arrays)
  private n = 0;
  private cvx = new Float64Array(MAX_CAND);
  private cvy = new Float64Array(MAX_CAND);
  private cHit = new Float64Array(MAX_CAND);
  private cRisk = new Float64Array(MAX_CAND);
  private cSoft = new Float64Array(MAX_CAND);
  private cPlan = new Float64Array(MAX_CAND); // plan costs (phantom shots + room) of the candidate's best plan
  private phantoms = new PhantomShots();
  private cCost = new Float64Array(MAX_CAND);
  private cTs = new Float64Array(MAX_CAND); // switch time of best continuation (0 = none)
  private cV2x = new Float64Array(MAX_CAND);
  private cV2y = new Float64Array(MAX_CAND);
  private cKey = new Float64Array(MAX_CAND); // sort key for the continuation budget
  private order = new Int32Array(MAX_CAND);
  private chosen = 0;
  private lastVx = 0;
  private lastVy = 0;
  /** Did the last decision need two-segment plans? (for debug display / stats) */
  usedContinuations = false;
  // The two-segment plan we're executing: v1 until world time planSwitchAt, then v2.
  // It is re-offered next tick with the REMAINING switch time, so a plan found safe once
  // stays available (the fixed SWITCH_TIMES grid alone would shift it by a tick each time).
  private planActive = false;
  private planSwitchAt = 0;
  private planV2x = 0;
  private planV2y = 0;
  private carry = -1; // candidate index holding the carried plan's v1

  chooseVelocity(world: World, self: Tank, preferred: Vec2): Vec2 {
    const bt = this.bullets, guns = this.guns, path = this.path;
    bt.update(world, self, HORIZON);
    guns.update(world, self);
    this.aim.update(world, self);
    this.buildCandidates(world, preferred);

    const px = self.pos.x, py = self.pos.y;
    this.phantoms.build(world, guns, this.aim, HORIZON);
    let anyHit = false;
    for (let c = 0; c < this.n; c++) {
      const vx = this.cvx[c], vy = this.cvy[c];
      path.clear();
      path.extend(world, px, py, vx, vy, 0, HORIZON);
      evalPath(path, bt, 0, HORIZON);
      this.cHit[c] = pathEval.tHit;
      this.cRisk[c] = pathEval.risk;
      this.cTs[c] = 0;
      if (pathEval.tHit < HORIZON) anyHit = true;

      // ---- soft costs (independent of bullets in flight) ----
      let soft = 1.5 * Math.hypot(vx - preferred.x, vy - preferred.y) / BOND_SPEED;
      soft += 0.3 * Math.hypot(vx - this.lastVx, vy - this.lastVy) / BOND_SPEED;
      for (let i = 0; i < guns.n; i++) {
        // Latent threat: where will Bond be relative to this gun once it can fire again?
        const r = guns.ready[i];
        if (r < HORIZON) {
          const d = pathVsMover(path, guns.x[i], guns.y[i], guns.vx[i], guns.vy[i], r, Math.min(HORIZON, r + 0.4));
          if (d < DANGER_RADIUS) { const k = (DANGER_RADIUS - d) / DANGER_RADIUS; soft += LATENT_W * k * k; }
        }
        // Bodies: getting shoved changes our path in ways we don't model; avoid contact.
        const dt = pathVsMover(path, guns.x[i], guns.y[i], guns.vx[i], guns.vy[i], 0, 0.5);
        const touch = TOUCH_RADIUS + 10;
        if (dt < touch) soft += 3 * (touch - dt) / touch;
      }
      this.cSoft[c] = soft;
      this.cPlan[c] = this.planCost(world, path, HORIZON, null);
    }

    // Re-evaluate the plan we're following, with its exact remaining switch time.
    if (this.carry >= 0) {
      const rem = Math.round((this.planSwitchAt - world.time) / DT) * DT;
      this.tryPlan(world, self, this.carry, rem, this.planV2x, this.planV2y);
    }

    this.usedContinuations = false;
    if (anyHit) {
      this.usedContinuations = true;
      // Budget: two-segment search is ~100x the cost of a straight line, so only refine the
      // most promising candidates: those hit the latest (most room to change course), or,
      // if some straight line is already safe, just a few nearest the preferred velocity.
      let nSafe = 0, nHit = 0;
      for (let c = 0; c < this.n; c++) {
        if (this.cHit[c] < HORIZON) this.order[nHit++] = c;
        else nSafe++;
      }
      const budget = nSafe > 0 ? CONT_BUDGET_SAFE : CONT_BUDGET;
      // ascending soft + plan cost, or descending hit time
      const key = this.cKey;
      for (let c = 0; c < this.n; c++) key[c] = nSafe > 0 ? this.cSoft[c] + this.cPlan[c] : -this.cHit[c];
      for (let k = 0; k < nHit && k < budget; k++) {
        // partial selection sort: bring the k-th best to position k
        let bi = k;
        for (let j = k + 1; j < nHit; j++) if (key[this.order[j]] < key[this.order[bi]]) bi = j;
        const tmp = this.order[k]; this.order[k] = this.order[bi]; this.order[bi] = tmp;
        this.improveWithContinuation(world, self, this.order[k]);
      }
    }

    let best = 0, bestCost = Infinity;
    for (let c = 0; c < this.n; c++) {
      const cost = bulletCost(this.cHit[c], this.cRisk[c]) + this.cSoft[c] + this.cPlan[c];
      this.cCost[c] = cost;
      if (cost < bestCost) { bestCost = cost; best = c; }
    }
    this.chosen = best;
    this.lastVx = this.cvx[best];
    this.lastVy = this.cvy[best];
    this.planActive = this.cTs[best] > 0;
    if (this.planActive) {
      this.planSwitchAt = world.time + this.cTs[best];
      this.planV2x = this.cV2x[best]; this.planV2y = this.cV2y[best];
    }
    return v(this.lastVx, this.lastVy);
  }

  private buildCandidates(world: World, pref: Vec2): void {
    let n = 0;
    this.carry = -1;
    const pm = Math.hypot(pref.x, pref.y);
    if (pm > 1) {
      const a0 = Math.atan2(pref.y, pref.x);
      for (const off of PREF_OFFSETS) {
        this.cvx[n] = Math.cos(a0 + off) * BOND_SPEED; this.cvy[n] = Math.sin(a0 + off) * BOND_SPEED; n++;
      }
      if (pm < BOND_SPEED - 1) { this.cvx[n] = pref.x; this.cvy[n] = pref.y; n++; }
    }
    for (let k = 0; k < RING_DIRS; k++) {
      const a = (k / RING_DIRS) * Math.PI * 2 + 0.07; // small offset so the ring isn't axis-aligned
      for (const s of RING_SPEEDS) {
        this.cvx[n] = Math.cos(a) * BOND_SPEED * s; this.cvy[n] = Math.sin(a) * BOND_SPEED * s; n++;
      }
    }
    this.cvx[n] = 0; this.cvy[n] = 0; n++;
    if (this.planActive && this.planSwitchAt - world.time > DT / 2) {
      this.carry = n; // still in the first segment of our plan
    } else if (this.planActive) {
      this.planActive = false; // switch time reached: the plan's second leg is a plain candidate
      this.cvx[n] = this.planV2x; this.cvy[n] = this.planV2y; n++;
    }
    this.cvx[n] = this.lastVx; this.cvy[n] = this.lastVy; n++;
    this.n = n;
  }

  /** Candidate c is hit at cHit[c] if held; find the best "hold until ts, then switch" plan. */
  private improveWithContinuation(world: World, self: Tank, c: number): void {
    const bt = this.bullets, path = this.path, path2 = this.path2, pos = this.pos;
    const tHit0 = this.cHit[c];
    if (tHit0 <= SWITCH_TIMES[0]) return; // hit before we could even switch: hopeless
    path.clear();
    path.extend(world, self.pos.x, self.pos.y, this.cvx[c], this.cvy[c], 0, HORIZON);
    let bestCost = bulletCost(tHit0, this.cRisk[c]) + this.cPlan[c];
    let bestHit = tHit0, bestRisk = this.cRisk[c], bestPlan = this.cPlan[c];
    for (const ts of SWITCH_TIMES) {
      if (ts >= tHit0 - 0.02) break;
      evalPath(path, bt, 0, ts);
      // cHit[c] may already describe a better PLAN for this candidate (the carried one, see
      // tryPlan), so the straight first leg itself must be checked up to the switch.
      if (pathEval.tHit < ts) break;
      const risk1 = pathEval.risk;
      path.at(ts, pos);
      for (let k = 0; k <= CONT_DIRS; k++) {
        let vx = 0, vy = 0;
        if (k < CONT_DIRS) {
          const a = (k / CONT_DIRS) * Math.PI * 2;
          vx = Math.cos(a) * BOND_SPEED; vy = Math.sin(a) * BOND_SPEED;
        }
        path2.clear();
        path2.extend(world, pos.x, pos.y, vx, vy, ts, HORIZON);
        evalPath(path2, bt, ts, HORIZON);
        const hit = pathEval.tHit;
        const risk = Math.min(risk1, pathEval.risk);
        let cost = bulletCost(hit, risk);
        if (cost >= bestCost) continue;
        const ph = this.planCost(world, path, ts, path2);
        cost += ph;
        if (cost < bestCost) {
          bestCost = cost; bestHit = hit; bestRisk = risk; bestPlan = ph;
          this.cTs[c] = ts; this.cV2x[c] = vx; this.cV2y[c] = vy;
        }
      }
      if (bestHit >= HORIZON && bestRisk >= COMFORT_GAP && bestPlan < 0.05) break; // nothing left to gain
    }
    this.cHit[c] = bestHit;
    this.cRisk[c] = bestRisk;
    this.cPlan[c] = bestPlan;
  }

  /** Evaluate "candidate c until ts, then (vx,vy)"; keep it if it beats c's current outcome. */
  private tryPlan(world: World, self: Tank, c: number, ts: number, vx: number, vy: number): void {
    if (ts <= 0 || ts >= HORIZON) return;
    const bt = this.bullets, path = this.path, path2 = this.path2, pos = this.pos;
    path.clear();
    path.extend(world, self.pos.x, self.pos.y, this.cvx[c], this.cvy[c], 0, HORIZON);
    evalPath(path, bt, 0, ts);
    if (pathEval.tHit < ts) return;
    const risk1 = pathEval.risk;
    path.at(ts, pos);
    path2.clear();
    path2.extend(world, pos.x, pos.y, vx, vy, ts, HORIZON);
    evalPath(path2, bt, ts, HORIZON);
    const hit = pathEval.tHit, risk = Math.min(risk1, pathEval.risk);
    const ph = this.planCost(world, path, ts, path2);
    if (bulletCost(hit, risk) + ph < bulletCost(this.cHit[c], this.cRisk[c]) + this.cPlan[c]) {
      this.cHit[c] = hit; this.cRisk[c] = risk; this.cPlan[c] = ph;
      this.cTs[c] = ts; this.cV2x[c] = vx; this.cV2y[c] = vy;
    }
  }

  /** Costs that depend on the whole plan, not just its first move: phantom shots and room at the end. */
  private planCost(world: World, p1: Path, ts: number, p2: Path | null): number {
    let c = this.phantoms.n > 0 ? PHANTOM_W * this.phantoms.cost(this.guns, p1, ts, p2, HORIZON) : 0;
    const ex = p2 ? p2.endX : p1.endX, ey = p2 ? p2.endY : p1.endY;
    c += ROOM_W * wallCrowding(world, ex, ey, ROOM_MARGIN);
    return c;
  }

  debugDraw(ctx: CanvasRenderingContext2D, _world: World, self: Tank): void {
    const bt = this.bullets;
    const x = self.pos.x, y = self.pos.y;
    ctx.save();
    // predicted bullet paths over the horizon
    ctx.lineWidth = 1;
    ctx.strokeStyle = COLORS.dangerSoft;
    ctx.beginPath();
    for (let j = 0; j < bt.n; j++) {
      const t = Math.min(bt.tEnd[j], HORIZON);
      ctx.moveTo(bt.x[j], bt.y[j]);
      ctx.lineTo(bt.x[j] + bt.vx[j] * t, bt.y[j] + bt.vy[j] * t);
    }
    ctx.stroke();

    // candidate fan, 0.35s of motion each, coloured by cost
    let lo = Infinity, hi = -Infinity;
    for (let c = 0; c < this.n; c++) { lo = Math.min(lo, this.cCost[c]); hi = Math.max(hi, Math.min(this.cCost[c], lo + 12)); }
    const span = Math.max(1e-6, hi - lo);
    const L = 0.35;
    ctx.lineWidth = 1;
    for (let c = 0; c < this.n; c++) {
      const hit = this.cHit[c] < HORIZON;
      const t = hit ? 1 : Math.min(0.75, (this.cCost[c] - lo) / span);
      ctx.strokeStyle = riskColor(t, hit ? 0.55 : 0.45);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + this.cvx[c] * L, y + this.cvy[c] * L);
      ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.arc(x + this.cvx[c] * L, y + this.cvy[c] * L, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
    // chosen plan (with its continuation, if it needed one)
    const c = this.chosen;
    if (this.cTs[c] > 0) {
      const ts = this.cTs[c];
      const mx = x + this.cvx[c] * ts, my = y + this.cvy[c] * ts;
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = COLORS.safeSoft;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, y); ctx.lineTo(mx, my);
      ctx.lineTo(mx + this.cV2x[c] * (HORIZON - ts) * 0.5, my + this.cV2y[c] * (HORIZON - ts) * 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    arrow(ctx, x, y, this.cvx[c] * L, this.cvy[c] * L, COLORS.safe, 2);
    ctx.restore();
  }
}
