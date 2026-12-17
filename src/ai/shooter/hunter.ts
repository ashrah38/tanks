// ============================================================================
// Hunter: a challenger built for one job: hit Bond.
// ============================================================================
//
// Bond cannot be hit from range. A bullet fired from d units away needs
// (d - BARREL_LENGTH) / 400 s to arrive, and in that time Bond moves 200 units/s.
// It only has to clear HIT_RADIUS = 22 units sideways, so any shot from beyond
// ~75 units is dodgeable. A hit needs a gun at POINT-BLANK range, but Bond is
// 25% faster than us and knows it, so a plain chase never gets there.
//
// What we exploit:
//
// 1. "Lion and man". Bond kites by orbiting the arena centre. A slower tank that
//    stays on the line from the centre to Bond, on the INSIDE, needs only
//    (its radius / Bond's radius) of Bond's speed to keep up. At 0.8 speed it
//    can shadow him from 0.8·r, a gap of 0.2·r. And Bond can't turn inward
//    (that's toward the gun), so the shadow keeps pressing him toward the
//    walls, where his orbit gets tighter and the gap closes.
//    Bond's own threat model assumes chasers use pure pursuit (head straight
//    for him). A tank that cuts inside isn't in his model.
//
// 2. Fire constantly. The first idea was to hold fire until a shot was
//    undodgeable (Bond lets a reloading gun come closer). Measured, that's
//    far worse: every bullet in the air is a wall Bond has to steer around,
//    so a steady stream herds him into the walls where the shadow catches
//    up. With a 0.3s cooldown there's no reason to save ammo.
//
// 3. Stand where Bond WILL be (half a second ahead), at 0.7 of his radius.
//    This was the biggest single win in tuning (scripts/hunt.ts): aiming
//    for his current position, the hunter trails him by ~110 units forever.
//    Leading his orbit closes the gap to point-blank.
//
// 4. With 2+ hunters, the extra ones run the "cutoff": they sit ahead of Bond
//    on his orbit, so his escape route along the wall is also a gun.
//
// Movement is otherwise simple: full speed toward a target point, a little wall
// and teammate repulsion, no smoothing (smoothing costs ground, and ground is
// the only thing that matters).
// ============================================================================

import { TANK_RADIUS } from '../../sim/constants';
import type { Controller } from '../../controllers/types';
import type { Tank, TankInput, World } from '../../sim/types';
import { getBond } from '../../sim/world';
import { leadShot } from './intercept';
import { friendInLineOfFire } from './common';

/** Shared by all hunters in one game: who's who. */
export class HunterSquad {
  members: number[] = [];
  join(id: number): number {
    if (!this.members.includes(id)) this.members.push(id);
    return this.members.indexOf(id);
  }
  roleOf(world: World, id: number): { index: number; count: number } {
    const alive = this.members.filter((m) => world.tanks.some((t) => t.id === m && t.alive));
    return { index: Math.max(0, alive.indexOf(id)), count: Math.max(1, alive.length) };
  }
}

/** One squad per world. WeakMap: when a world is thrown away, so is its squad. */
const squads = new WeakMap<World, HunterSquad>();
export function getSquad(world: World): HunterSquad {
  let s = squads.get(world);
  if (!s) squads.set(world, (s = new HunterSquad()));
  return s;
}

export interface HunterOptions {
  /** Fire only when Bond is within this many units, centre to centre (default: always). */
  fireRange?: number;
  /** How far behind (inside) Bond the shadow stands. */
  shadowGap?: number;
  /** Angle ahead of Bond on his orbit for cutoff hunters (radians, per extra hunter). */
  cutoffAngle?: number;
  /** The shadow's radius as a fraction of Bond's (keep it ≤ our speed / Bond's speed). */
  radiusFrac?: number;
  /** Seconds to lead Bond's position when picking where to stand. */
  look?: number;
}

export class HunterShooter implements Controller {
  private index = 0;
  private orbitSign = 1;
  private squad: HunterSquad;
  private opts: HunterOptions;
  private fixedSquad: HunterSquad | null;
  /** Without a squad, hunters in the same world find each other through getSquad(world). */
  constructor(squad: HunterSquad | null = null, opts: HunterOptions = {}) {
    this.fixedSquad = squad;
    this.squad = squad ?? new HunterSquad();
    this.opts = opts;
  }

  update(world: World, self: Tank, dt: number): TankInput {
    const bond = getBond(world);
    if (!bond) return { move: { x: 0, y: 0 }, aim: self.aim, fire: false };
    if (!this.fixedSquad) this.squad = getSquad(world);
    this.squad.join(self.id);
    const { index } = this.squad.roleOf(world, self.id);
    this.index = index;

    const half = world.arena.size / 2;
    const fireRange = this.opts.fireRange ?? Infinity;
    const gap = this.opts.shadowGap ?? 40;

    // Bond's position relative to the arena centre, and his orbit sense.
    const rx = bond.pos.x - half, ry = bond.pos.y - half;
    const r = Math.hypot(rx, ry) || 1;
    const ux = rx / r, uy = ry / r;
    const tangential = (-uy * bond.vel.x + ux * bond.vel.y); // + = counter-clockwise (screen coords)
    if (Math.abs(tangential) > 40) this.orbitSign = Math.sign(tangential);

    // Where to stand.
    let tx: number, ty: number;
    const look = this.opts.look ?? 0.5; // aim at where Bond will be shortly, not where he is
    const bx = bond.pos.x + bond.vel.x * look, by = bond.pos.y + bond.vel.y * look;
    if (index === 0) {
      // The shadow: on the centre→Bond line, `gap` inside him.
      const fx = bx - half, fy = by - half;
      const fr = Math.hypot(fx, fy) || 1;
      // Stand no farther out than we can keep up with: at radius ρ we need ρ/r of Bond's
      // speed to hold his angle, and we have TANK_SPEED / BOND_SPEED = 0.8 of it.
      const rr = Math.max(0, Math.min(fr - gap, fr * (this.opts.radiusFrac ?? 0.7)));
      tx = half + (fx / fr) * rr;
      ty = half + (fy / fr) * rr;
    } else {
      // Cutoff: ahead of Bond along his orbit, slightly inside it.
      const ang = Math.atan2(by - half, bx - half) + this.orbitSign * (this.opts.cutoffAngle ?? 0.9) * index;
      const rr = Math.max(0, Math.hypot(bx - half, by - half) - gap * 0.5);
      tx = half + Math.cos(ang) * rr;
      ty = half + Math.sin(ang) * rr;
    }
    // Close the last stretch directly: once we're near, go for the body.
    const d = Math.hypot(bond.pos.x - self.pos.x, bond.pos.y - self.pos.y);
    if (d < 140) { tx = bx; ty = by; }

    let mx = tx - self.pos.x, my = ty - self.pos.y;
    const ml = Math.hypot(mx, my);
    if (ml > 1e-6) { mx /= ml; my /= ml; }
    // Don't bump teammates.
    for (const t of world.tanks) {
      if (t.id === self.id || !t.alive || t.kind === 'bond') continue;
      const ox = self.pos.x - t.pos.x, oy = self.pos.y - t.pos.y;
      const od = Math.hypot(ox, oy);
      if (od < TANK_RADIUS * 4 && od > 1e-6) { mx += (ox / od) * 0.6; my += (oy / od) * 0.6; }
    }
    const l = Math.hypot(mx, my);
    const move = l > 1 ? { x: mx / l, y: my / l } : { x: mx, y: my };

    // Aim: lead Bond assuming he keeps his velocity.
    const sol = leadShot(self, move, bond, bond.vel, dt);
    const aim = sol ? sol.angle : Math.atan2(bond.pos.y - self.pos.y, bond.pos.x - self.pos.x);
    const fire = d < fireRange;
    const safe = !fire || friendInLineOfFire(world, self, aim, (t) => t.kind !== 'bond') === null;
    return { move, aim, fire: fire && safe };
  }

  get role(): number { return this.index; }
}
