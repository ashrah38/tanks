// Small helpers shared by the test files.
import { DT } from '../src/sim/constants';
import type { Bullet, GameEvent, Tank, TankInput, TankKind, World } from '../src/sim/types';
import { v, type Vec2 } from '../src/sim/vec';
import { addTank, createWorld, drainEvents, step } from '../src/sim/world';

export const IDLE: TankInput = { move: v(), aim: 0, fire: false };

/** A world with no tanks and no pending events. */
export function emptyWorld(seed = 1): World {
  const w = createWorld(seed);
  drainEvents(w);
  return w;
}

/** Add a tank at an exact spot, with spawn protection off unless asked. */
export function place(world: World, kind: TankKind, pos: Vec2, opts: { protected?: boolean; aim?: number } = {}): Tank {
  const t = addTank(world, kind, pos);
  if (!opts.protected) t.spawnProtection = 0;
  if (opts.aim !== undefined) t.aim = opts.aim;
  drainEvents(world);
  return t;
}

/** Put a bullet directly into the world. */
export function spawnBullet(world: World, owner: Tank, pos: Vec2, vel: Vec2): Bullet {
  const b: Bullet = {
    id: world.nextId++, owner: owner.id, ownerKind: owner.kind, pos, vel,
    alive: true, bornAt: world.time, minBondGap: Infinity,
  };
  world.bullets.push(b);
  return b;
}

/**
 * Step `n` times. `inputs` may be a fixed map or a function called each tick.
 * Returns every event emitted along the way.
 */
export function run(
  world: World,
  n: number,
  inputs: Map<number, TankInput> | ((w: World) => Map<number, TankInput>) = new Map(),
): GameEvent[] {
  const events: GameEvent[] = [];
  for (let i = 0; i < n; i++) {
    step(world, typeof inputs === 'function' ? inputs(world) : inputs, DT);
    events.push(...drainEvents(world));
  }
  return events;
}

export const ticks = (seconds: number) => Math.round(seconds / DT);
