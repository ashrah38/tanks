// Shared building blocks for the shooter brains: steering forces, safety checks,
// a turret that turns smoothly, and a tiny private RNG.
//
// Steering style: every behaviour returns a "force" (a Vec2, roughly length 0..1+),
// they get summed, clamped to length 1, and then EASED into the actual move input.
// Easing is what removes jitter: the tank's move can only drift toward the new
// desire at a finite rate, so a desire that flips back and forth averages out.

import { BARREL_LENGTH, BULLET_RADIUS, BULLET_SPEED, TANK_RADIUS, TANK_SPEED } from '../../sim/constants';
import { bulletWallImpact, segmentRectHit } from '../../sim/physics';
import type { Rect, Tank, World } from '../../sim/types';
import {
  add, angleDiff, clamp, clampLen, closestApproach, dist, fromAngle, len, norm, perp, scale, sub, v, type Vec2,
} from '../../sim/vec';

/** Turret turn rate (rad/s). Fast enough to never be the bottleneck, slow enough to look mechanical. */
export const TURRET_TURN_RATE = 9;

// ---------------------------------------------------------------- RNG
/** mulberry32, seeded per tank: deterministic and doesn't disturb the world's RNG. */
export class Rng {
  private s: number;
  constructor(seed: number) { this.s = seed | 0; }
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(lo: number, hi: number): number { return lo + (hi - lo) * this.next(); }
}

// ---------------------------------------------------------------- smoothing
/** Frame-rate independent exponential ease: fraction to move this frame at `rate` (1/s). */
export const easeFactor = (rate: number, dt: number): number => 1 - Math.exp(-rate * dt);

export const easeVec = (cur: Vec2, target: Vec2, rate: number, dt: number): Vec2 => {
  const k = easeFactor(rate, dt);
  return { x: cur.x + (target.x - cur.x) * k, y: cur.y + (target.y - cur.y) * k };
};

/** A turret that rotates toward the desired angle at a capped rate. */
export class Turret {
  angle: number | null = null;
  /** Rotate toward `desired`; returns true if we are now pointing exactly at it. */
  update(current: number, desired: number, dt: number): boolean {
    if (this.angle === null) this.angle = current;
    const d = angleDiff(desired, this.angle);
    const maxStep = TURRET_TURN_RATE * dt;
    if (Math.abs(d) <= maxStep) {
      this.angle = desired; // snap the last bit so shots use the exact solution
      return true;
    }
    this.angle += Math.sign(d) * maxStep;
    return false;
  }
}

// ---------------------------------------------------------------- geometry
/** Distance from p to the closest point of a rect, and the unit direction away from it. */
export function rectDistance(p: Vec2, r: Rect): { d: number; away: Vec2 } {
  const cx = clamp(p.x, r.x, r.x + r.w);
  const cy = clamp(p.y, r.y, r.y + r.h);
  const off = v(p.x - cx, p.y - cy);
  const d = len(off);
  return { d, away: d > 1e-9 ? scale(off, 1 / d) : v() };
}

/** Clamp a point into the arena interior, `margin` from the border. */
export function clampToArena(world: World, p: Vec2, margin: number): Vec2 {
  const s = world.arena.size;
  return v(clamp(p.x, margin, s - margin), clamp(p.y, margin, s - margin));
}

/** Does a bullet travelling from a to b clear every wall? */
export function lineClear(world: World, a: Vec2, b: Vec2): boolean {
  for (const w of world.arena.walls) if (segmentRectHit(a, b, w, BULLET_RADIUS) >= 0) return false;
  return true;
}

// ---------------------------------------------------------------- steering forces
/** Push away from walls, growing quadratically inside `range` (edge-to-edge). */
export function wallRepulsion(world: World, p: Vec2, range: number): Vec2 {
  let f = v();
  for (const w of world.arena.walls) {
    const { d, away } = rectDistance(p, w);
    const gap = d - TANK_RADIUS;
    if (gap < range) {
      const k = (range - Math.max(0, gap)) / range;
      f = add(f, scale(away, k * k * 1.6));
    }
  }
  return f;
}

/** Push away from other live tanks closer than `range` (center to center). */
export function tankRepulsion(world: World, self: Tank, range: number): Vec2 {
  let f = v();
  for (const t of world.tanks) {
    if (!t.alive || t.id === self.id) continue;
    const off = sub(self.pos, t.pos);
    const d = len(off);
    if (d < range && d > 1e-6) f = add(f, scale(off, ((range - d) / range) / d));
  }
  return f;
}

/**
 * Sidestep bullets (not our own) that will pass close to us within `horizon` s.
 * We push perpendicular to the bullet's path, toward whichever side we're already on.
 */
export function bulletAvoidance(world: World, self: Tank, horizon: number): Vec2 {
  let f = v();
  const danger = TANK_RADIUS + BULLET_RADIUS + 14;
  for (const b of world.bullets) {
    if (!b.alive || b.owner === self.id) continue;
    // Relative frame: bullet moves relative to us (assume we hold still).
    const ca = closestApproach(b.pos, b.vel, self.pos, horizon);
    if (ca.d >= danger * 1.8 || ca.t <= 0) continue;
    const dir = norm(b.vel);
    let side = perp(dir);
    const rel = sub(self.pos, b.pos);
    if (rel.x * side.x + rel.y * side.y < 0) side = scale(side, -1);
    const urgency = (1 - ca.d / (danger * 1.8)) * (1 - ca.t / horizon);
    f = add(f, scale(side, 2.2 * urgency));
  }
  return f;
}

// ---------------------------------------------------------------- shot safety
/**
 * Would a bullet fired now along `aim` pass near any tank that `isFriend` accepts?
 * We follow the bullet all the way to the wall (a miss keeps flying!). We don't know
 * what a friend will do meanwhile, so at each moment we treat it as "somewhere between
 * where it is now and where its current velocity takes it", plus a safety margin
 * that grows with time (the further ahead, the less sure we are).
 * Returns the first friend in danger, or null if the shot is safe.
 */
const FRIEND_HORIZON = 0.75; // s
const MARGIN_GROWTH = 0.12 * TANK_SPEED; // extra clearance per second of bullet flight

export function friendInLineOfFire(
  world: World, self: Tank, aim: number, isFriend: (t: Tank) => boolean, margin = 14,
): Tank | null {
  const dir = fromAngle(aim);
  const muzzle = add(self.pos, scale(dir, BARREL_LENGTH));
  const bv = scale(dir, BULLET_SPEED);
  const tEnd = bulletWallImpact(world, { pos: muzzle, vel: bv }).t;
  const base = TANK_RADIUS + BULLET_RADIUS + margin;
  const STEP = 0.04;
  for (const t of world.tanks) {
    if (!t.alive || t.id === self.id || !isFriend(t)) continue;
    if (t.spawnProtection > tEnd) continue; // immune for the bullet's whole life
    for (let s = 0; s <= tEnd + STEP; s += STEP) {
      const time = Math.min(s, tEnd);
      const b = add(muzzle, scale(bv, time));
      // Velocities don't last: extrapolate at most FRIEND_HORIZON seconds.
      const ifKeeps = add(t.pos, scale(t.vel, Math.min(time, FRIEND_HORIZON)));
      const d = closestApproach(t.pos, sub(ifKeeps, t.pos), b, 1).d; // distance to segment now..ifKeeps
      if (d < base + MARGIN_GROWTH * Math.min(time, FRIEND_HORIZON * 2)) return t;
    }
  }
  return null;
}

/** Distance from point p to the ray starting at `from` heading `dir` (unit). Infinity if behind. */
export function distToRay(p: Vec2, from: Vec2, dir: Vec2): number {
  const rel = sub(p, from);
  const along = rel.x * dir.x + rel.y * dir.y;
  if (along < 0) return Infinity;
  return dist(p, add(from, scale(dir, along)));
}

/** Total steering, clamped to a valid move input. */
export const toMove = (f: Vec2): Vec2 => clampLen(f, 1);

// ---------------------------------------------------------------- debug drawing
export interface AimDebug {
  muzzle: Vec2;
  point: Vec2 | null;
  color: string;
}

/** Subtle aim visual: faint dashed line from muzzle to the predicted meeting point + a small ring. */
export function drawAimDebug(ctx: CanvasRenderingContext2D, d: AimDebug): void {
  if (!d.point) return;
  ctx.save();
  ctx.globalAlpha = 0.35;
  ctx.strokeStyle = d.color;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 6]);
  ctx.beginPath();
  ctx.moveTo(d.muzzle.x, d.muzzle.y);
  ctx.lineTo(d.point.x, d.point.y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(d.point.x, d.point.y, 5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}
