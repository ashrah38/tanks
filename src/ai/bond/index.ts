// Registry of Bond dodge strategies + the controller that combines a strategy with the
// shared strategic layer.
//
// Each tick:  strategic layer -> preferred velocity (where Bond would LIKE to go)
//             dodge strategy  -> actual velocity (closest safe thing to that)
// Bond never fires. His turret tracks whichever gun is the most dangerous right now
// (close and nearly reloaded): purely cosmetic, but it shows what he's worried about.
import type { Controller } from '../../controllers/types';
import { DT, BOND_SPEED } from '../../sim/constants';
import type { Tank, TankInput, World } from '../../sim/types';
import { angleDiff, clampLen, scale } from '../../sim/vec';
import { SamplingStrategy } from './sampling';
import { DefaultStrategicLayer, urgency } from './strategic';
import type { DodgeStrategy, StrategicLayer } from './types';
import { VelocityObstacleStrategy } from './vo';

export interface BondStrategyInfo { id: string; label: string; description: string; create(): DodgeStrategy }

const sampling = new SamplingStrategy();
const vo = new VelocityObstacleStrategy();

export const BOND_STRATEGIES: BondStrategyInfo[] = [
  { id: sampling.id, label: sampling.label, description: sampling.description, create: () => new SamplingStrategy() },
  { id: vo.id, label: vo.label, description: vo.description, create: () => new VelocityObstacleStrategy() },
];

export function createStrategicLayer(): StrategicLayer { return new DefaultStrategicLayer(); }

/** Radians per second-ish smoothing rate for the cosmetic turret. */
const TURRET_RATE = 8;

export class BondController implements Controller {
  strategy: DodgeStrategy;
  private strategic: StrategicLayer;
  constructor(strategy: DodgeStrategy, strategic = createStrategicLayer()) {
    this.strategy = strategy;
    this.strategic = strategic;
  }

  update(world: World, self: Tank, dt: number = DT): TankInput {
    const preferred = this.strategic.preferredVelocity(world, self);
    const vel = clampLen(this.strategy.chooseVelocity(world, self, preferred), BOND_SPEED);
    return { move: scale(vel, 1 / BOND_SPEED), aim: this.turretAim(world, self, dt), fire: false };
  }

  /** Turn the turret smoothly toward the most dangerous gun (closest, soonest to reload). */
  private turretAim(world: World, self: Tank, dt: number): number {
    let best: Tank | null = null, bestThreat = 0;
    for (const t of world.tanks) {
      if (!t.alive || t.id === self.id) continue;
      const d = Math.hypot(t.pos.x - self.pos.x, t.pos.y - self.pos.y);
      const threat = urgency(Math.max(t.cooldown, t.spawnProtection)) / Math.max(d, 40);
      if (threat > bestThreat) { bestThreat = threat; best = t; }
    }
    if (!best) return self.aim;
    const target = Math.atan2(best.pos.y - self.pos.y, best.pos.x - self.pos.x);
    return self.aim + angleDiff(target, self.aim) * Math.min(1, dt * TURRET_RATE);
  }

  debugDraw(ctx: CanvasRenderingContext2D, world: World, self: Tank) {
    this.strategic.debugDraw?.(ctx, world, self);
    this.strategy.debugDraw?.(ctx, world, self);
  }
}
