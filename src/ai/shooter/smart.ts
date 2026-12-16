// Smart shooter: leads its shots with the intercept solution, holds a comfortable
// engagement range while circling Bond, keeps off walls and other tanks, sidesteps
// stray bullets, and holds fire when a fellow shooter is anywhere near the bullet's path.

import type { Controller } from '../../controllers/types';
import { BARREL_LENGTH, BULLET_SPEED, TANK_RADIUS, TANK_SPEED } from '../../sim/constants';
import type { Tank, TankInput, World } from '../../sim/types';
import { add, dist, dot, fromAngle, len, norm, perp, scale, sub, v, type Vec2 } from '../../sim/vec';
import { getBond } from '../../sim/world';
import {
  Rng, Turret, bulletAvoidance, clampToArena, drawAimDebug, easeVec, friendInLineOfFire, lineClear,
  tankRepulsion, toMove, wallRepulsion,
} from './common';
import { leadShot } from './intercept';

/** A firing solution: aim angle, flight time, meeting point. */
export interface ShotPlan {
  angle: number;
  t: number;
  point: Vec2;
}

// Engagement range (center to center). Too close and Bond can rush/collide and the
// shot geometry is twitchy; too far and Bond has ages to see bullets coming.
export const RANGE_MIN = 240;
export const RANGE_IDEAL = 330;
export const RANGE_MAX = 440;
/** Don't bother with shots that would fly longer than this. */
const MAX_FLIGHT = 1.8;

export class SmartShooter implements Controller {
  protected rng: Rng | null = null;
  protected move: Vec2 = v();
  protected turret = new Turret();
  protected orbitDir = 1;
  protected orbitTimer = 0;
  protected flipCooldown = 0;
  protected lastPlan: ShotPlan | null = null;
  protected debugColor = '#ffd27a';

  /** Whose safety we care about when firing. Smart: fellow shooters only. */
  protected isFriend(t: Tank): boolean {
    return t.kind === 'shooter';
  }

  update(world: World, self: Tank, dt: number): TankInput {
    this.rng ??= new Rng(self.id * 104729 + 3);
    const bond = getBond(world);
    if (!bond || !bond.alive) {
      this.move = easeVec(this.move, toMove(wallRepulsion(world, self.pos, 90)), 4, dt);
      this.lastPlan = null;
      return { move: this.move, aim: self.aim, fire: false };
    }

    // 1) Movement first: the shot leaves from where this move takes us.
    this.move = easeVec(this.move, toMove(this.steer(world, self, bond, dt)), 4, dt);

    // 2) Aim.
    const plan = this.planShot(world, self, bond, dt);
    this.lastPlan = plan;
    const desiredAim = plan ? plan.angle : Math.atan2(bond.pos.y - self.pos.y, bond.pos.x - self.pos.x);
    const onTarget = this.turret.update(self.aim, desiredAim, dt);

    // 3) Fire only with a loaded gun, a solution, and a clear, friend-free line.
    const loaded = self.cooldown <= 0 && self.spawnProtection <= 0;
    const fire = !!plan && onTarget && loaded
      && this.wantsToFire(world, self, plan, dt)
      && friendInLineOfFire(world, self, plan.angle, (t) => this.isFriend(t)) === null;
    this.afterDecision(world, self, plan, fire, dt);
    return { move: this.move, aim: this.turret.angle!, fire };
  }

  // ------------------------------------------------------------ aiming
  /** Lead the target assuming it keeps its current velocity. */
  protected planShot(world: World, self: Tank, bond: Tank, dt: number): ShotPlan | null {
    return this.solveFor(world, self, bond, bond.vel, dt);
  }

  /**
   * Intercept for a given assumed Bond velocity, then sanity-check it: Bond can't
   * leave the arena, so clamp the meeting point inside and re-aim at that; reject
   * shots that would fly too long or hit a wall first.
   */
  protected solveFor(world: World, self: Tank, bond: Tank, assumedVel: Vec2, dt: number): ShotPlan | null {
    const sol = leadShot(self, this.move, bond, assumedVel, dt);
    if (!sol) return null;
    const center = add(self.pos, scale(this.move, TANK_SPEED * dt));
    let { angle, t, point } = sol;
    const inside = clampToArena(world, point, TANK_RADIUS);
    if (inside.x !== point.x || inside.y !== point.y) {
      point = inside;
      angle = Math.atan2(point.y - center.y, point.x - center.x);
      t = Math.max(0, dist(center, point) - BARREL_LENGTH) / BULLET_SPEED;
    }
    if (t > MAX_FLIGHT) return null;
    const muzzle = add(center, fromAngle(angle, BARREL_LENGTH));
    if (!lineClear(world, muzzle, point)) return null;
    return { angle, t, point };
  }

  /** Hook for Tactical (volley timing). Smart fires whenever it has a good solution. */
  protected wantsToFire(_world: World, _self: Tank, _plan: ShotPlan, _dt: number): boolean {
    return true;
  }

  /** Hook for Tactical bookkeeping. */
  protected afterDecision(_world: World, _self: Tank, _plan: ShotPlan | null, _fired: boolean, _dt: number): void {}

  // ------------------------------------------------------------ movement
  /** Desired steering (unclamped sum of forces). */
  protected steer(world: World, self: Tank, bond: Tank, dt: number): Vec2 {
    const toBond = sub(bond.pos, self.pos);
    const d = len(toBond);
    const u = norm(toBond);

    // Range keeping: a smooth spring toward RANGE_IDEAL, stronger outside [MIN, MAX].
    let radialGain = (d - RANGE_IDEAL) / 160;
    if (d < RANGE_MIN) radialGain -= (RANGE_MIN - d) / 60;
    if (d > RANGE_MAX) radialGain += (d - RANGE_MAX) / 120;
    const radial = scale(u, Math.max(-1.2, Math.min(1.2, radialGain)));

    return add(radial, add(this.orbit(world, self, u, dt), this.avoidance(world, self)));
  }

  /**
   * Circle around Bond (moving targets are harder to hit by accident, and it looks alive).
   * Direction flips now and then, or when a wall is ahead; a cooldown stops it ping-ponging.
   */
  protected orbit(world: World, self: Tank, u: Vec2, dt: number): Vec2 {
    this.orbitTimer -= dt;
    this.flipCooldown -= dt;
    const tangent = scale(perp(u), this.orbitDir);
    const probe = add(self.pos, scale(tangent, 110));
    const wallAhead = dot(wallRepulsion(world, probe, 60), tangent) < -0.3;
    if (this.flipCooldown <= 0 && (wallAhead || this.orbitTimer <= 0)) {
      this.orbitDir = -this.orbitDir;
      this.orbitTimer = this.rng!.range(3, 7);
      this.flipCooldown = 1.2;
    }
    return scale(perp(u), this.orbitDir * 0.55);
  }

  /** Keep clear of walls, other tanks and incoming bullets. */
  protected avoidance(world: World, self: Tank): Vec2 {
    return add(
      wallRepulsion(world, self.pos, 90),
      add(scale(tankRepulsion(world, self, 120), 1.4), bulletAvoidance(world, self, 0.9)),
    );
  }

  debugDraw(ctx: CanvasRenderingContext2D, _world: World, self: Tank): void {
    drawAimDebug(ctx, {
      muzzle: add(self.pos, fromAngle(self.aim, BARREL_LENGTH)),
      point: this.lastPlan?.point ?? null,
      color: this.debugColor,
    });
  }
}
