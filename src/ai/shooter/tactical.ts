// Tactical shooter: Smart, plus teamwork through a shared per-world Coordinator.
//
//  * Formation: shooters take evenly spaced slots on a ring around Bond, so shots
//    arrive from different directions (crossfire). With an even number of shooters
//    we space them as if there were one more, so no two slots sit directly opposite
//    each other: a bullet that misses Bond would fly straight into the teammate.
//  * Aim hypotheses: Bond dodges, so each shooter in a volley assumes a DIFFERENT
//    escape: keeps going, keeps its average drift, sidesteps left/right of the shot,
//    stops, or reverses. Whatever Bond does, some bullet was aimed at it. The team
//    measures how predictable Bond has been: against a target that just cruises,
//    everyone leads it; the more it jinks, the wider the volley spreads.
//  * Volleys: the coordinator picks an arrival time and each shooter fires when its
//    own flight time says so, so the bullets converge at (about) the same moment.
//  * Safety: never fire near teammates or the player, and get out of other
//    shooters' (and the player's) lines of fire.

import { BOND_SPEED } from '../../sim/constants';
import type { Tank, World } from '../../sim/types';
import { add, angleDiff, angleOf, fromAngle, len, norm, perp, scale, sub, v, type Vec2 } from '../../sim/vec';
import { getBond } from '../../sim/world';
import { clampToArena, distToRay, easeFactor, easeVec } from './common';
import { SmartShooter, RANGE_IDEAL, type ShotPlan } from './smart';

/** What each shooter assumes Bond will do while the bullet flies, most likely first. */
//   keep     its current velocity
//   drift    its AVERAGE velocity over the last half second (sees through jinking)
//   left/right  a full-speed sidestep across our line of fire (the classic dodge)
//   stop     stands still
//   reverse  turns back the way it came
export type Hypothesis = 'keep' | 'drift' | 'left' | 'right' | 'stop' | 'reverse';
const HYPOTHESES: Hypothesis[] = ['keep', 'drift', 'left', 'right', 'stop', 'reverse'];

const FORMATION_DRIFT = 0.12; // rad/s: the ring slowly rotates so the formation looks alive
const FORMATION_PULL = 0.4; // 1/s: how fast the ring's rotation follows where the tanks really are
const VOLLEY_QUORUM = 0.6; // fraction of the team that must be loaded to call a volley
const VOLLEY_MAX_WAIT = 0.3; // s: don't hold loaded guns longer than this waiting for the team
const SLOT_MARGIN = 70; // slots must be at least this far from the border
const LANE_WIDTH = 70; // stay this far from teammates' lines of fire

interface Member {
  lastTick: number;
  ready: boolean;
  flight: number;
}

interface Volley {
  id: number;
  arrival: number; // world.time at which the bullets should arrive
  participants: number[]; // who was loaded when the volley was called
  shortestFlight: number;
  fired: Set<number>;
}

interface BondSample {
  time: number;
  pos: Vec2;
  vel: Vec2;
}

/** How far back we check "did Bond go where its velocity said it would?" */
const PREDICT_WINDOW = 0.5;
/** Prediction error (units) below which Bond counts as predictable / above which fully evasive. */
const ERR_CALM = 12;
const ERR_EVASIVE = 45;

/** Shared brain for all tactical shooters in one world. */
export class Coordinator {
  members = new Map<number, Member>();
  /** Persistent ring order (tank ids). Only re-sorted when membership changes: hysteresis. */
  order: number[] = [];
  baseAngle: number | null = null;
  /** This tick's slot angle (around Bond) for each member. */
  slots = new Map<number, number>();
  volley: Volley | null = null;
  volleyCount = 0;
  /**
   * Smoothed error of the "Bond keeps its velocity" prediction over PREDICT_WINDOW.
   * Small: Bond moves predictably, so everyone should just lead it. Large: Bond
   * jinks, so spread the volley over several escape hypotheses.
   */
  predictionError = 0;
  /** Bond's average velocity over the tracking window. */
  bondDrift: Vec2 = v();
  private history: BondSample[] = [];
  private lastTick = -1;
  private readySince: number | null = null;

  /** Called by every member every tick; only the first call per tick does the team update. */
  sync(world: World, self: Tank, dt: number): void {
    const m = this.members.get(self.id);
    if (m) m.lastTick = world.tick;
    else this.members.set(self.id, { lastTick: world.tick, ready: false, flight: 0 });
    if (world.tick === this.lastTick) return;
    this.lastTick = world.tick;
    this.updateTeam(world, dt);
  }

  private updateTeam(world: World, dt: number): void {
    // Forget members that left (controller swapped, tank removed or dead).
    for (const [id, m] of this.members) {
      const t = world.tanks.find((x) => x.id === id);
      if (!t || !t.alive || m.lastTick < world.tick - 2) this.members.delete(id);
    }
    const bond = getBond(world);
    if (!bond) return;
    this.trackBond(world, bond, dt);
    const ids = [...this.members.keys()];
    const tank = (id: number) => world.tanks.find((x) => x.id === id)!;
    const angleTo = (id: number) => angleOf(sub(tank(id).pos, bond.pos));

    // Ring order: re-sort by current angle around Bond only when the team changes.
    const same = ids.length === this.order.length && ids.every((id) => this.order.includes(id));
    if (!same) this.order = ids.sort((a, b) => angleTo(a) - angleTo(b));

    // Ring rotation: the angle of slot 0 that best matches where everyone is now
    // (circular mean of each tank's angle minus its slot offset), followed gently.
    const n = this.order.length;
    if (n > 0) {
      const spacing = this.spacing();
      let sx = 0, sy = 0;
      this.order.forEach((id, i) => {
        const a = angleTo(id) - i * spacing;
        sx += Math.cos(a); sy += Math.sin(a);
      });
      const fit = Math.atan2(sy, sx);
      if (this.baseAngle === null || !same) this.baseAngle = fit;
      this.baseAngle += FORMATION_DRIFT * dt + angleDiff(fit, this.baseAngle) * easeFactor(FORMATION_PULL, dt);
      this.layoutSlots(world, bond.pos, angleTo);
    }

    // Volleys. A volley is over once every participant has fired, or once even the
    // shooter with the shortest flight has missed its moment (it was blocked).
    const now = world.time;
    const v0 = this.volley;
    if (v0 && (v0.participants.every((id) => v0.fired.has(id)) || now > v0.arrival - v0.shortestFlight + 0.15)) {
      this.volley = null;
    }
    if (!this.volley) {
      const ready = this.order.filter((id) => this.members.get(id)!.ready);
      if (ready.length === 0) { this.readySince = null; return; }
      this.readySince ??= now;
      if (ready.length >= Math.ceil(n * VOLLEY_QUORUM) || now - this.readySince >= VOLLEY_MAX_WAIT) {
        const flights = ready.map((id) => this.members.get(id)!.flight);
        this.volley = {
          id: ++this.volleyCount,
          arrival: now + Math.max(...flights) + 2 * dt,
          participants: ready,
          shortestFlight: Math.min(...flights),
          fired: new Set(),
        };
        this.readySince = null;
      }
    }
  }

  /**
   * Turn the ring into concrete slot angles. If the whole ring fits in the arena we use
   * it as is. When Bond is near a wall or corner, part of the ring is outside, so we
   * find the biggest open arc and spread the team evenly along it instead (squashing
   * slots against the wall would put teammates in each other's lines of fire).
   */
  private layoutSlots(world: World, center: Vec2, angleTo: (id: number) => number): void {
    const n = this.order.length;
    const SAMPLES = 72;
    const step = (Math.PI * 2) / SAMPLES;
    const margin = SLOT_MARGIN, size = world.arena.size;
    const open: boolean[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const p = add(center, fromAngle(i * step, RANGE_IDEAL));
      open.push(p.x >= margin && p.x <= size - margin && p.y >= margin && p.y <= size - margin);
    }
    this.slots.clear();
    if (open.every(Boolean)) {
      this.order.forEach((id, i) => this.slots.set(id, this.baseAngle! + i * this.spacing()));
      return;
    }
    // Longest run of open samples (wrapping around).
    let bestStart = 0, bestLen = 0;
    for (let i = 0; i < SAMPLES; i++) {
      if (!open[i] || open[(i - 1 + SAMPLES) % SAMPLES]) continue; // only start at the beginning of a run
      let l = 0;
      while (l < SAMPLES && open[(i + l) % SAMPLES]) l++;
      if (l > bestLen) { bestLen = l; bestStart = i; }
    }
    if (bestLen === 0) {
      // Nowhere fits at full range (tiny arena?): fall back to the plain ring, clamped later.
      this.order.forEach((id, i) => this.slots.set(id, this.baseAngle! + i * this.spacing()));
      return;
    }
    const a0 = bestStart * step, arc = (bestLen - 1) * step;
    const slotAt = (k: number) => a0 + ((k + 0.5) / n) * arc;
    // Keep the ring's cyclic order; pick the rotation that moves everyone the least.
    let bestRot = 0, bestCost = Infinity;
    for (let r = 0; r < n; r++) {
      let cost = 0;
      for (let k = 0; k < n; k++) cost += Math.abs(angleDiff(slotAt(k), angleTo(this.order[(k + r) % n])));
      if (cost < bestCost) { bestCost = cost; bestRot = r; }
    }
    for (let k = 0; k < n; k++) this.slots.set(this.order[(k + bestRot) % n], slotAt(k));
  }

  /** Measure how well "constant velocity" predicted Bond over the last PREDICT_WINDOW. */
  private trackBond(world: World, bond: Tank, dt: number): void {
    const now = world.time;
    this.history.push({ time: now, pos: bond.pos, vel: bond.vel });
    while (this.history.length > 2 && this.history[1].time <= now - PREDICT_WINDOW) this.history.shift();
    const old = this.history[0];
    if (now - old.time < PREDICT_WINDOW * 0.9) return;
    this.bondDrift = scale(sub(bond.pos, old.pos), 1 / (now - old.time));
    const predicted = clampToArena(world, add(old.pos, scale(old.vel, now - old.time)), 18);
    const err = len(sub(predicted, bond.pos));
    this.predictionError += (err - this.predictionError) * easeFactor(1.5, dt);
  }

  /** 0 = Bond is predictable (everyone leads), 1 = Bond is evasive (spread every option). */
  evasiveness(): number {
    return Math.max(0, Math.min(1, (this.predictionError - ERR_CALM) / (ERR_EVASIVE - ERR_CALM)));
  }

  /** Angular gap between slots. Even teams use n+1 slots so nobody faces a teammate across Bond. */
  spacing(): number {
    const n = this.order.length;
    const m = n % 2 === 0 ? n + 1 : n;
    return (Math.PI * 2) / Math.max(1, m);
  }

  slotIndex(id: number): number {
    return Math.max(0, this.order.indexOf(id));
  }

  slotAngle(id: number): number {
    return this.slots.get(id) ?? (this.baseAngle ?? 0) + this.slotIndex(id) * this.spacing();
  }

  /** Which escape this shooter covers in the current volley. Rotates every volley. */
  hypothesis(id: number): Hypothesis {
    // A volley of n shots covers up to the n most likely escapes (HYPOTHESES is ordered
    // by likelihood). How many we spread over depends on how evasive Bond has been:
    // against a predictable target every shot simply leads it. Which shooter covers
    // which escape rotates every volley.
    const maxSpread = Math.min(this.order.length, HYPOTHESES.length);
    const used = Math.max(1, Math.round(1 + this.evasiveness() * (maxSpread - 1)));
    const k = this.slotIndex(id) + (this.volley?.id ?? this.volleyCount);
    return HYPOTHESES[k % used];
  }

  report(id: number, ready: boolean, flight: number): void {
    const m = this.members.get(id);
    if (m) { m.ready = ready; m.flight = flight; }
  }
}

/** One coordinator per world. WeakMap: when a world is thrown away, so is its coordinator. */
const coordinators = new WeakMap<World, Coordinator>();
export function getCoordinator(world: World): Coordinator {
  let c = coordinators.get(world);
  if (!c) coordinators.set(world, (c = new Coordinator()));
  return c;
}

export class TacticalShooter extends SmartShooter {
  private slotTarget: Vec2 | null = null;
  private coord: Coordinator | null = null;
  private hyp: Hypothesis = 'keep';
  protected debugColor = '#9ad0ff';

  /** Tactical also protects the human player. */
  protected isFriend(t: Tank): boolean {
    return t.kind === 'shooter' || t.kind === 'player';
  }

  protected steer(world: World, self: Tank, bond: Tank, dt: number): Vec2 {
    const coord = (this.coord = getCoordinator(world));
    coord.sync(world, self, dt);

    // Slot on the ring, kept inside the arena, eased so Bond's jinks don't make us twitch.
    const angle = coord.slotAngle(self.id);
    const raw = clampToArena(world, add(bond.pos, fromAngle(angle, RANGE_IDEAL)), SLOT_MARGIN);
    this.slotTarget = this.slotTarget ? easeVec(this.slotTarget, raw, 2.5, dt) : raw;

    // Arrive: full speed when far, slowing to a stop inside ~90 units.
    const to = sub(this.slotTarget, self.pos);
    const arrive = scale(norm(to), Math.min(1, len(to) / 90));

    // A little orbit sway keeps us from being a sitting duck once in the slot.
    const sway = scale(this.orbit(world, self, norm(sub(bond.pos, self.pos)), dt), 0.35);

    return add(add(arrive, sway), add(this.avoidance(world, self), this.laneAvoidance(world, self, bond)));
  }

  /** Step out of other shooters' (and the player's) lines of fire. */
  private laneAvoidance(world: World, self: Tank, bond: Tank): Vec2 {
    let f = v();
    for (const t of world.tanks) {
      if (!t.alive || t.id === self.id || (t.kind !== 'shooter' && t.kind !== 'player')) continue;
      // Shooters fire toward Bond; the player fires wherever the turret points.
      const dir = t.kind === 'shooter' ? norm(sub(bond.pos, t.pos)) : fromAngle(t.aim);
      const d = distToRay(self.pos, t.pos, dir);
      if (d >= LANE_WIDTH) continue;
      let side = perp(dir);
      const rel = sub(self.pos, t.pos);
      if (rel.x * side.x + rel.y * side.y < 0) side = scale(side, -1);
      f = add(f, scale(side, 1.2 * (1 - d / LANE_WIDTH)));
    }
    return f;
  }

  /** Lead according to this volley's hypothesis about Bond's escape. */
  protected planShot(world: World, self: Tank, bond: Tank, dt: number): ShotPlan | null {
    const coord = this.coord!;
    this.hyp = coord.hypothesis(self.id);
    const assumed = assumedVelocity(this.hyp, bond, self, coord.bondDrift);
    // If the hypothesis has no solution (e.g. it runs Bond into a wall), fall back to "keep".
    return this.solveFor(world, self, bond, assumed, dt) ?? this.solveFor(world, self, bond, bond.vel, dt);
  }

  /** Fire when our bullet's flight time lands it at the volley's arrival time. */
  protected wantsToFire(world: World, self: Tank, plan: ShotPlan, dt: number): boolean {
    const volley = this.coord?.volley;
    if (!volley || volley.fired.has(self.id)) return false;
    return world.time + plan.t >= volley.arrival - dt * 0.5;
  }

  protected afterDecision(_world: World, self: Tank, plan: ShotPlan | null, fired: boolean): void {
    const coord = this.coord;
    if (!coord) return;
    if (fired) coord.volley?.fired.add(self.id);
    const ready = !!plan && self.cooldown <= 0.05 && self.spawnProtection <= 0 && !coord.volley?.fired.has(self.id);
    coord.report(self.id, ready, plan?.t ?? 0);
  }

  debugDraw(ctx: CanvasRenderingContext2D, world: World, self: Tank): void {
    super.debugDraw(ctx, world, self);
    if (!this.slotTarget) return;
    const p = this.slotTarget;
    ctx.save();
    ctx.globalAlpha = 0.3;
    ctx.strokeStyle = this.debugColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(p.x - 5, p.y - 5); ctx.lineTo(p.x + 5, p.y + 5);
    ctx.moveTo(p.x + 5, p.y - 5); ctx.lineTo(p.x - 5, p.y + 5);
    ctx.stroke();
    if (this.lastPlan) {
      ctx.fillStyle = this.debugColor;
      ctx.font = '9px monospace';
      ctx.fillText(this.hyp, this.lastPlan.point.x + 7, this.lastPlan.point.y - 7);
    }
    ctx.restore();
  }
}

/**
 * Bond's velocity under each hypothesis. Sidesteps are perpendicular to the line of
 * fire (the natural way to dodge a bullet) at full speed.
 */
export function assumedVelocity(h: Hypothesis, bond: Tank, shooter: Tank, drift: Vec2): Vec2 {
  switch (h) {
    case 'keep': return bond.vel;
    case 'drift': return drift;
    case 'stop': return v();
    case 'reverse': return scale(bond.vel, -1);
    case 'left':
    case 'right': {
      const side = perp(norm(sub(bond.pos, shooter.pos)));
      return scale(side, (h === 'left' ? 1 : -1) * BOND_SPEED);
    }
  }
}
