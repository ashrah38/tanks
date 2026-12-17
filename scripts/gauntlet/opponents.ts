// The gauntlet's opponents: every kind of shooter Bond must survive, from hopeless to deadly.
//
// Rule for this file: DON'T TUNE THESE. They are the measuring stick. If an opponent changes,
// every baseline number measured against it is stale (the gauntlet fingerprints this file and
// warns). To add a harder opponent, add a NEW one.
//
// Each opponent is a plain Controller. They take their own seeded RNG, so a match is fully
// deterministic: same seed, same Bond code => the exact same match, hit for hit.

import { SmartShooter, TacticalShooter } from '../../src/ai/shooter';
import { Rng, Turret, clampToArena, easeVec, toMove, wallRepulsion } from '../../src/ai/shooter/common';
import { HunterShooter } from '../../src/ai/shooter/hunter';
import type { Controller } from '../../src/controllers/types';
import { BARREL_LENGTH, BULLET_SPEED, DT, TANK_SPEED } from '../../src/sim/constants';
import type { Tank, TankInput, World } from '../../src/sim/types';
import { add, dist, norm, scale, sub, v, type Vec2 } from '../../src/sim/vec';
import { getBond } from '../../src/sim/world';

const IDLE: TankInput = { move: { x: 0, y: 0 }, aim: 0, fire: false };
const gauss = (rng: Rng) => Math.sqrt(-2 * Math.log(1 - rng.next())) * Math.cos(2 * Math.PI * rng.next());

/**
 * Aim that intercepts a target moving at constant velocity, accounting for the muzzle offset
 * and the bullet's first-tick move: solve |D + V t| = c0 + s t for the smallest t > 0.
 */
export function interceptAim(from: Vec2, targetPos: Vec2, targetVel: Vec2): number {
  const Dx = targetPos.x - from.x, Dy = targetPos.y - from.y;
  const s = BULLET_SPEED, c0 = BARREL_LENGTH - BULLET_SPEED * DT;
  const a = targetVel.x ** 2 + targetVel.y ** 2 - s * s;
  const b = 2 * (Dx * targetVel.x + Dy * targetVel.y) - 2 * s * c0;
  const c = Dx * Dx + Dy * Dy - c0 * c0;
  let t = 0;
  const disc = b * b - 4 * a * c;
  if (disc >= 0) {
    const r = [(-b - Math.sqrt(disc)) / (2 * a), (-b + Math.sqrt(disc)) / (2 * a)].filter((x) => x > 0);
    if (r.length) t = Math.min(...r);
  }
  return Math.atan2(Dy + targetVel.y * t, Dx + targetVel.x * t);
}

function avoidWalls(world: World, p: Vec2, mx: number, my: number, margin = 70): Vec2 {
  const S = world.arena.size;
  if (p.x < margin) mx += (margin - p.x) / margin;
  if (p.x > S - margin) mx -= (p.x - (S - margin)) / margin;
  if (p.y < margin) my += (margin - p.y) / margin;
  if (p.y > S - margin) my -= (p.y - (S - margin)) / margin;
  const l = Math.hypot(mx, my);
  return l > 1 ? v(mx / l, my / l) : v(mx, my);
}

/** Snap a direction to the 8 directions WASD can produce. */
function eightWay(m: Vec2): Vec2 {
  if (Math.hypot(m.x, m.y) < 0.2) return v();
  const a = Math.round(Math.atan2(m.y, m.x) / (Math.PI / 4)) * (Math.PI / 4);
  return v(Math.cos(a), Math.sin(a));
}

/** Points straight at where Bond is NOW (no lead), wanders, fires when on target. The old "Dumb". */
export class DirectAim implements Controller {
  private target: Vec2 | null = null;
  private timer = 0;
  private move: Vec2 = v();
  private turret = new Turret();
  private rng: Rng;
  constructor(rng: Rng) { this.rng = rng; }
  update(world: World, self: Tank, dt: number): TankInput {
    this.timer -= dt;
    if (!this.target || this.timer <= 0 || dist(self.pos, this.target) < 30) {
      const m = 90, s = world.arena.size;
      this.target = clampToArena(world, v(this.rng.range(m, s - m), this.rng.range(m, s - m)), m);
      this.timer = this.rng.range(2.5, 5);
    }
    const arrive = Math.min(1, dist(self.pos, this.target) / 60);
    const desired = toMove(add(scale(norm(sub(this.target, self.pos)), 0.45 * arrive), scale(wallRepulsion(world, self.pos, 40), 0.5)));
    this.move = easeVec(this.move, desired, 3, dt);
    const bond = getBond(world);
    if (!bond) return { ...IDLE, move: this.move, aim: self.aim };
    const onTarget = this.turret.update(self.aim, Math.atan2(bond.pos.y - self.pos.y, bond.pos.x - self.pos.x), dt);
    return { move: this.move, aim: this.turret.angle!, fire: onTarget };
  }
}

/** Direct aim with a wide random spread, firing nonstop: chaotic bullets everywhere. */
export class Spray implements Controller {
  private inner: DirectAim;
  private rng: Rng;
  constructor(rng: Rng) { this.rng = rng; this.inner = new DirectAim(rng); }
  update(world: World, self: Tank, dt: number): TankInput {
    const out = this.inner.update(world, self, dt);
    return { move: out.move, aim: out.aim + gauss(this.rng) * 0.2, fire: true };
  }
}

/** Orbits Bond at medium range, leads every shot, small random spread. */
export class Leader implements Controller {
  private radius: number;
  private dir: number;
  private flip: number;
  private rng: Rng;
  private spread: number;
  constructor(rng: Rng, spread = 0.03) {
    this.rng = rng;
    this.spread = spread;
    this.radius = 180 + rng.next() * 170;
    this.dir = rng.next() < 0.5 ? 1 : -1;
    this.flip = 2 + rng.next() * 4;
  }
  update(world: World, self: Tank): TankInput {
    const bond = getBond(world);
    if (!bond) return IDLE;
    this.flip -= DT;
    if (this.flip <= 0) { this.dir = -this.dir; this.flip = 2 + this.rng.next() * 4; this.radius = 180 + this.rng.next() * 170; }
    const dx = bond.pos.x - self.pos.x, dy = bond.pos.y - self.pos.y;
    const d = Math.hypot(dx, dy) || 1;
    const ux = dx / d, uy = dy / d;
    const radial = Math.max(-1, Math.min(1, (d - this.radius) / 80));
    const move = avoidWalls(world, self.pos, -uy * this.dir * 0.8 + ux * radial, ux * this.dir * 0.8 + uy * radial);
    const from = add(self.pos, scale(move, TANK_SPEED * DT));
    return { move, aim: interceptAim(from, bond.pos, bond.vel) + gauss(this.rng) * this.spread, fire: true };
  }
}

/**
 * Charges Bond and fires from point-blank range. `perfect` = any-angle pursuit; otherwise it
 * drives like a keyboard player (8 directions only).
 */
export class Rusher implements Controller {
  private rng: Rng;
  private perfect: boolean;
  private range: number;
  constructor(rng: Rng, perfect = false, range = 150) { this.rng = rng; this.perfect = perfect; this.range = range; }
  update(world: World, self: Tank): TankInput {
    const bond = getBond(world);
    if (!bond) return IDLE;
    const dx = bond.pos.x - self.pos.x, dy = bond.pos.y - self.pos.y;
    const d = Math.hypot(dx, dy) || 1;
    const lead = Math.min(0.6, d / (2 * TANK_SPEED));
    let move = norm(v(dx + bond.vel.x * lead, dy + bond.vel.y * lead));
    if (!this.perfect) move = eightWay(move);
    const from = add(self.pos, scale(move, TANK_SPEED * DT));
    return { move, aim: interceptAim(from, bond.pos, bond.vel) + gauss(this.rng) * 0.01, fire: d < this.range };
  }
}

/**
 * A stand-in for a decent human player: sees Bond 200ms late (reaction time), drives with
 * 8-way WASD, strafes at a preferred range and changes direction now and then, leads shots by
 * eye (from the stale picture, with aim noise) and clicks a beat after the gun is ready.
 */
export class HumanLike implements Controller {
  private seen: { pos: Vec2; vel: Vec2 }[] = [];
  private strafe = 1;
  private strafeTimer = 0;
  private clickDelay = 0;
  private rng: Rng;
  private range: number;
  private reactionTicks: number;
  private aimNoise: number;
  constructor(rng: Rng, range = 230, reactionTicks = 12, aimNoise = 0.05) {
    this.rng = rng; this.range = range; this.reactionTicks = reactionTicks; this.aimNoise = aimNoise;
  }
  update(world: World, self: Tank, dt: number): TankInput {
    const bond = getBond(world);
    if (!bond) return IDLE;
    this.seen.push({ pos: { ...bond.pos }, vel: { ...bond.vel } });
    if (this.seen.length > this.reactionTicks + 1) this.seen.shift();
    const b = this.seen[0];
    // Extrapolate the stale picture to "now" (people do this, roughly).
    const lag = (this.seen.length - 1) * DT;
    const est = add(b.pos, scale(b.vel, lag));

    this.strafeTimer -= dt;
    if (this.strafeTimer <= 0) { this.strafe = this.rng.next() < 0.5 ? 1 : -1; this.strafeTimer = this.rng.range(0.6, 1.5); }
    const off = sub(est, self.pos);
    const d = Math.hypot(off.x, off.y) || 1;
    const u = scale(off, 1 / d);
    const radial = Math.max(-1, Math.min(1, (d - this.range) / 60));
    const move = eightWay(avoidWalls(world, self.pos, u.x * radial - u.y * this.strafe * 0.7, u.y * radial + u.x * this.strafe * 0.7));

    const from = add(self.pos, scale(move, TANK_SPEED * dt));
    const aim = interceptAim(from, est, b.vel) + gauss(this.rng) * this.aimNoise;
    // Click a random beat (0-150ms) after the gun is ready.
    let fire = false;
    if (self.cooldown <= 0) {
      if (this.clickDelay <= 0) this.clickDelay = this.rng.range(0, 0.15);
      this.clickDelay -= dt;
      fire = this.clickDelay <= 0;
    }
    return { move, aim, fire };
  }
}

// ───────────── registry ─────────────
/** Every opponent kind a scenario can field. `make` gets a per-tank seeded RNG. */
export const OPPONENTS = {
  direct: { about: 'Aims at where Bond is now, no lead', make: (rng: Rng) => new DirectAim(rng) },
  spray: { about: 'Direct aim with wide random spread, nonstop fire', make: (rng: Rng) => new Spray(rng) },
  lead: { about: 'Orbits at medium range, leads every shot', make: (rng: Rng) => new Leader(rng) },
  rush: { about: 'Charges with 8-way movement, fires within 150 units', make: (rng: Rng) => new Rusher(rng) },
  chase: { about: 'Perfect any-angle pursuit, fires within 150 units', make: (rng: Rng) => new Rusher(rng, true) },
  human: { about: 'Human-like: 200ms reactions, 8-way, aim noise, holds ~230 units', make: (rng: Rng) => new HumanLike(rng) },
  humanAggro: { about: 'Human-like, but pushes in to ~90 units', make: (rng: Rng) => new HumanLike(rng, 90) },
  dumb: { about: 'The game\'s "Dumb" difficulty (SmartShooter)', make: (_rng: Rng) => new SmartShooter() },
  smart: { about: 'The game\'s "Smart" difficulty (TacticalShooter)', make: (_rng: Rng) => new TacticalShooter() },
  hunter: { about: 'The game\'s "Hunter" difficulty', make: (_rng: Rng) => new HunterShooter() },
} satisfies Record<string, { about: string; make: (rng: Rng) => Controller }>;

export type OpponentKind = keyof typeof OPPONENTS;
