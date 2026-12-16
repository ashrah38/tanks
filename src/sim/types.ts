import type { Vec2 } from './vec';

export type TankKind = 'player' | 'shooter' | 'bond';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Tank {
  id: number;
  kind: TankKind;
  name: string;
  pos: Vec2;
  vel: Vec2; // actual velocity applied last tick (units/s)
  aim: number; // turret angle (radians), independent of movement
  heading: number; // hull angle (radians), eases toward movement direction — cosmetic
  cooldown: number; // seconds until this tank may fire again
  alive: boolean;
  respawnTimer: number; // seconds until respawn while dead
  spawnProtection: number; // seconds of invulnerability/no-fire after spawning
}

export interface Bullet {
  id: number;
  owner: number; // tank id
  ownerKind: TankKind;
  pos: Vec2;
  vel: Vec2;
  alive: boolean;
  bornAt: number; // world.time at spawn
  /** Smallest edge-to-edge gap to Bond seen so far (Infinity if Bond absent). */
  minBondGap: number;
}

/** What a controller asks a tank to do this tick. */
export interface TankInput {
  move: Vec2; // desired direction, length 0..1 (scaled by TANK_SPEED)
  aim: number; // desired turret angle (radians)
  fire: boolean;
}

export type GameEvent =
  | { type: 'fire'; tankId: number; pos: Vec2; dir: number }
  | { type: 'wallHit'; bulletId: number; pos: Vec2 }
  | { type: 'tankDestroyed'; victimId: number; killerId: number; pos: Vec2 }
  | { type: 'bondHit'; bulletId: number; pos: Vec2 }
  | { type: 'nearMiss'; bulletId: number; gap: number; pos: Vec2 }
  | { type: 'spawn'; tankId: number; pos: Vec2 };

export interface Stats {
  shotsByPlayer: number;
  shotsByAI: number;
  nearMisses: number;
  closestCall: number; // smallest edge-to-edge gap any bullet ever got to Bond (Infinity = none yet)
  bondHits: number; // the premise says this stays 0 — we track it honestly
  friendlyFireKills: number; // AI shooter destroyed by another AI shooter
  playerKills: number; // shooters destroyed by the player
  playerDeaths: number;
}

export interface WorldConfig {
  fireCooldown: number;
}

export interface World {
  time: number;
  tick: number;
  arena: { size: number; walls: Rect[] };
  tanks: Tank[];
  bullets: Bullet[];
  /** Events since the last drainEvents(). Renderer/UI consume these. */
  events: GameEvent[];
  stats: Stats;
  config: WorldConfig;
  rngState: number;
  nextId: number;
}
