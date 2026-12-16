// All tunable numbers live here. Units: world units (≈ pixels at 1x zoom) and seconds.

export const TICK_RATE = 60; // fixed simulation rate (Hz)
export const DT = 1 / TICK_RATE;

export const ARENA_SIZE = 1000; // interior is [0, ARENA_SIZE] on both axes
export const WALL_THICKNESS = 28; // walls sit just outside the interior

export const TANK_RADIUS = 18; // circle hitbox
export const TANK_SPEED = 160; // units / second
/**
 * Bond is a touch faster than everyone else. With equal speeds a pure-pursuit chaser can
 * always close the gap in a bounded arena (every turn Bond makes costs him distance), then
 * fire point-blank: undodgeable. 25% extra speed lets him keep his distance (see the kiting notes in ai/bond/strategic.ts).
 */
export const BOND_SPEED_MULT = 1.25;
export const BOND_SPEED = TANK_SPEED * BOND_SPEED_MULT;
export const BULLET_SPEED_MULT = 2.5; // bullets move 2.5x tank speed
export const BULLET_SPEED = TANK_SPEED * BULLET_SPEED_MULT;
export const BULLET_RADIUS = 4;
export const BARREL_LENGTH = 26; // bullet spawns at center + aimDir * BARREL_LENGTH

export const DEFAULT_FIRE_COOLDOWN = 0.3; // seconds between shots, per tank (bench: Bond holds at 8 shooters)
export const RESPAWN_TIME = 3.0; // seconds a destroyed (non-Bond) tank stays dead
export const SPAWN_PROTECTION = 0.75; // seconds a freshly spawned tank can't shoot or be shot

export const MAX_SHOOTERS = 8;

/** A bullet passing within this gap (edge to edge) of Bond counts as a near miss: one tank-width. */
export const NEAR_MISS_GAP = TANK_RADIUS * 2;

/** Top speed for a tank of a given kind. */
export const maxSpeed = (kind: 'player' | 'shooter' | 'bond'): number => (kind === 'bond' ? BOND_SPEED : TANK_SPEED);
