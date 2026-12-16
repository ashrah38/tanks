// Registry of Bond dodge strategies + the controller that combines them with the
// shared strategic layer. PLACEHOLDER strategies until the real ones land.
import type { Controller } from '../../controllers/types';
import { TANK_SPEED } from '../../sim/constants';
import type { Tank, TankInput, World } from '../../sim/types';
import { clampLen, scale, type Vec2 } from '../../sim/vec';
import type { DodgeStrategy, StrategicLayer } from './types';

class PlaceholderStrategic implements StrategicLayer {
  preferredVelocity(): Vec2 { return { x: 0, y: 0 }; }
}
class PlaceholderStrategy implements DodgeStrategy {
  readonly id: string; readonly label: string; readonly description = 'placeholder';
  constructor(id: string, label: string) { this.id = id; this.label = label; }
  chooseVelocity(_w: World, _s: Tank, preferred: Vec2): Vec2 { return preferred; }
}

export interface BondStrategyInfo { id: string; label: string; description: string; create(): DodgeStrategy }

export const BOND_STRATEGIES: BondStrategyInfo[] = [
  { id: 'sampling', label: 'Sampling', description: 'placeholder', create: () => new PlaceholderStrategy('sampling', 'Sampling') },
  { id: 'vo', label: 'Velocity obstacles', description: 'placeholder', create: () => new PlaceholderStrategy('vo', 'Velocity obstacles') },
];

export function createStrategicLayer(): StrategicLayer { return new PlaceholderStrategic(); }

export class BondController implements Controller {
  strategy: DodgeStrategy;
  private strategic: StrategicLayer;
  constructor(strategy: DodgeStrategy, strategic = createStrategicLayer()) {
    this.strategy = strategy;
    this.strategic = strategic;
  }
  update(world: World, self: Tank): TankInput {
    const preferred = this.strategic.preferredVelocity(world, self);
    const vel = clampLen(this.strategy.chooseVelocity(world, self, preferred), TANK_SPEED);
    return { move: scale(vel, 1 / TANK_SPEED), aim: self.aim, fire: false };
  }
  debugDraw(ctx: CanvasRenderingContext2D, world: World, self: Tank) {
    this.strategic.debugDraw?.(ctx, world, self);
    this.strategy.debugDraw?.(ctx, world, self);
  }
}
