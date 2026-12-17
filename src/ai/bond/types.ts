import type { Tank, World } from '../../sim/types';
import type { Vec2 } from '../../sim/vec';

/**
 * A Bond dodge strategy. The shared strategic layer computes a `preferred`
 * velocity (where Bond would LIKE to go: away from danger zones, corners, crossfire).
 * The strategy's job is to handle bullets already in flight (and the next shots of guns
 * whose aim it has learned to predict): return the actual velocity (units/s, magnitude
 * <= BOND_SPEED) that keeps Bond safe while staying as close to `preferred` as possible.
 */
export interface DodgeStrategy {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  chooseVelocity(world: World, self: Tank, preferred: Vec2): Vec2;
  /** Draw this strategy's "thinking" for the last decision. ctx is in world coordinates. */
  debugDraw?(ctx: CanvasRenderingContext2D, world: World, self: Tank): void;
}

/** The strategic (positioning) layer, shared by all strategies. */
export interface StrategicLayer {
  preferredVelocity(world: World, self: Tank): Vec2;
  debugDraw?(ctx: CanvasRenderingContext2D, world: World, self: Tank): void;
}
