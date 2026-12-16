// Dumb shooter: points straight at where Bond is RIGHT NOW (no lead), ambles
// between random spots, and pulls the trigger whenever the gun is loaded.
// Against anything that moves, this mostly hits where Bond used to be.

import type { Controller } from '../../controllers/types';
import { BARREL_LENGTH } from '../../sim/constants';
import type { Tank, TankInput, World } from '../../sim/types';
import { add, dist, fromAngle, norm, scale, sub, v, type Vec2 } from '../../sim/vec';
import { getBond } from '../../sim/world';
import { Rng, Turret, clampToArena, drawAimDebug, easeVec, toMove, wallRepulsion } from './common';

const WANDER_SPEED = 0.45; // fraction of full speed: lazy
const WANDER_MARGIN = 90;

export class DumbShooter implements Controller {
  private rng: Rng | null = null;
  private wanderTarget: Vec2 | null = null;
  private wanderTimer = 0;
  private move: Vec2 = v();
  private turret = new Turret();
  private lastTarget: Vec2 | null = null;

  update(world: World, self: Tank, dt: number): TankInput {
    this.rng ??= new Rng(self.id * 7919 + 17);

    // --- wander: pick a random spot, stroll there, idle a bit, repeat ---
    this.wanderTimer -= dt;
    if (!this.wanderTarget || this.wanderTimer <= 0 || dist(self.pos, this.wanderTarget) < 30) {
      const m = WANDER_MARGIN, s = world.arena.size;
      this.wanderTarget = clampToArena(world, v(this.rng.range(m, s - m), this.rng.range(m, s - m)), m);
      this.wanderTimer = this.rng.range(2.5, 5);
    }
    const to = sub(this.wanderTarget, self.pos);
    const arrive = Math.min(1, dist(self.pos, this.wanderTarget) / 60);
    const desired = toMove(add(scale(norm(to), WANDER_SPEED * arrive), scale(wallRepulsion(world, self.pos, 40), 0.5)));
    this.move = easeVec(this.move, desired, 3, dt);

    // --- aim: straight at Bond's current position ---
    const bond = getBond(world);
    if (!bond) return { move: this.move, aim: self.aim, fire: false };
    const desiredAim = Math.atan2(bond.pos.y - self.pos.y, bond.pos.x - self.pos.x);
    const onTarget = this.turret.update(self.aim, desiredAim, dt);
    this.lastTarget = bond.pos;
    return { move: this.move, aim: this.turret.angle!, fire: onTarget };
  }

  debugDraw(ctx: CanvasRenderingContext2D, _world: World, self: Tank): void {
    drawAimDebug(ctx, { muzzle: add(self.pos, fromAngle(self.aim, BARREL_LENGTH)), point: this.lastTarget, color: '#ff9a9a' });
  }
}
