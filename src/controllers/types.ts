import type { Tank, TankInput, World } from '../sim/types';

/**
 * Anything that can drive a tank: a keyboard, an AI, or (later) a network peer.
 * The sim only ever sees TankInput, so it can't tell the difference.
 */
export interface Controller {
  update(world: World, self: Tank, dt: number): TankInput;
  /** Optional world-space debug visualization (ctx is already in world coordinates). */
  debugDraw?(ctx: CanvasRenderingContext2D, world: World, self: Tank): void;
}
