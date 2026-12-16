// The simulation: pure data in, pure data out. No DOM, no timers, no Math.random.
// Everything that happens is a deterministic function of (world, inputs), which is
// what lets AIs predict the future exactly and lets a server run this code later.

import {
  ARENA_SIZE, BARREL_LENGTH, BULLET_RADIUS, BULLET_SPEED, DEFAULT_FIRE_COOLDOWN,
  NEAR_MISS_GAP, RESPAWN_TIME, maxSpeed, SPAWN_PROTECTION, TANK_RADIUS, TANK_SPEED, WALL_THICKNESS,
} from './constants';
import { circleRectResolve, segmentRectHit } from './physics';
import type { Bullet, Rect, Tank, TankInput, TankKind, World } from './types';
import {
  add, angleDiff, clampLen, dist, dist2, fromAngle, len, scale, segmentCircleHit, sub, v, type Vec2,
} from './vec';

// ---------- deterministic RNG (mulberry32) ----------
export function rand(world: World): number {
  let t = (world.rngState = (world.rngState + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ---------- construction ----------
export function borderWalls(size: number, t: number): Rect[] {
  return [
    { x: -t, y: -t, w: size + 2 * t, h: t }, // top
    { x: -t, y: size, w: size + 2 * t, h: t }, // bottom
    { x: -t, y: 0, w: t, h: size }, // left
    { x: size, y: 0, w: t, h: size }, // right
  ];
}

export function createWorld(seed = 1337): World {
  return {
    time: 0,
    tick: 0,
    arena: { size: ARENA_SIZE, walls: borderWalls(ARENA_SIZE, WALL_THICKNESS) },
    tanks: [],
    bullets: [],
    events: [],
    stats: {
      shotsByPlayer: 0, shotsByAI: 0, nearMisses: 0, closestCall: Infinity,
      bondHits: 0, friendlyFireKills: 0, playerKills: 0, playerDeaths: 0,
    },
    config: { fireCooldown: DEFAULT_FIRE_COOLDOWN },
    rngState: seed | 0,
    nextId: 1,
  };
}

const NAMES: Record<TankKind, string> = { player: 'You', shooter: 'Shooter', bond: 'Bond' };

export function addTank(world: World, kind: TankKind, pos?: Vec2): Tank {
  const id = world.nextId++;
  const p = pos ?? findSpawnPoint(world);
  const tank: Tank = {
    id, kind,
    name: kind === 'shooter' ? `${NAMES.shooter} ${world.tanks.filter((t) => t.kind === 'shooter').length + 1}` : NAMES[kind],
    pos: p, vel: v(), aim: rand(world) * Math.PI * 2, heading: 0,
    cooldown: 0, alive: true, respawnTimer: 0,
    spawnProtection: kind === 'bond' ? 0 : SPAWN_PROTECTION,
  };
  tank.heading = tank.aim;
  world.tanks.push(tank);
  world.events.push({ type: 'spawn', tankId: id, pos: p });
  return tank;
}

export function removeTank(world: World, id: number): void {
  world.tanks = world.tanks.filter((t) => t.id !== id);
}

export function getBond(world: World): Tank | undefined {
  return world.tanks.find((t) => t.kind === 'bond');
}

/** Pick the candidate spot farthest from every live tank and bullet path. */
export function findSpawnPoint(world: World): Vec2 {
  const margin = TANK_RADIUS * 3;
  let best = v(world.arena.size / 2, world.arena.size / 2);
  let bestScore = -Infinity;
  for (let i = 0; i < 40; i++) {
    const p = v(margin + rand(world) * (world.arena.size - 2 * margin), margin + rand(world) * (world.arena.size - 2 * margin));
    let score = Infinity;
    for (const t of world.tanks) if (t.alive) score = Math.min(score, dist(p, t.pos) * (t.kind === 'bond' ? 0.7 : 1));
    for (const b of world.bullets) if (b.alive) score = Math.min(score, dist(p, b.pos) * 1.5);
    if (score > bestScore) { bestScore = score; best = p; }
  }
  return best;
}

// ---------- the step ----------
/** Hand events to a consumer and clear them. Events accumulate until drained. */
export function drainEvents(world: World) {
  const e = world.events;
  world.events = [];
  return e;
}

export function step(world: World, inputs: ReadonlyMap<number, TankInput>, dt: number): void {
  world.time += dt;
  world.tick++;

  // 1) timers + respawns
  for (const t of world.tanks) {
    t.cooldown = Math.max(0, t.cooldown - dt);
    t.spawnProtection = Math.max(0, t.spawnProtection - dt);
    if (!t.alive) {
      t.respawnTimer -= dt;
      if (t.respawnTimer <= 0) respawn(world, t);
    }
  }

  // 2) movement from inputs (velocity is finalized after collisions, below)
  const before = new Map<number, Vec2>();
  for (const t of world.tanks) {
    if (!t.alive) continue;
    before.set(t.id, t.pos);
    const input = inputs.get(t.id);
    const move = input ? clampLen(input.move, 1) : v();
    t.pos = add(t.pos, scale(move, maxSpeed(t.kind) * dt));
    if (input) t.aim = input.aim;
  }

  // 3) collisions: tank-tank (equal-mass push apart), then walls. Two passes settle stacks.
  for (let pass = 0; pass < 2; pass++) {
    const live = world.tanks.filter((t) => t.alive);
    for (let i = 0; i < live.length; i++) {
      for (let j = i + 1; j < live.length; j++) {
        const a = live[i], b = live[j];
        const d = dist(a.pos, b.pos), min = TANK_RADIUS * 2;
        if (d < min) {
          const n = d > 1e-6 ? scale(sub(b.pos, a.pos), 1 / d) : v(1, 0);
          const push = (min - d) / 2;
          a.pos = sub(a.pos, scale(n, push));
          b.pos = add(b.pos, scale(n, push));
        }
      }
    }
    for (const t of live) for (const w of world.arena.walls) t.pos = circleRectResolve(t.pos, TANK_RADIUS, w);
  }

  // Velocity = how far the tank ACTUALLY moved (a tank pushing into a wall reports ~0),
  // so AIs that read vel to predict motion aren't fooled by blocked movement.
  for (const t of world.tanks) {
    const p0 = before.get(t.id);
    if (!t.alive || !p0) continue;
    t.vel = scale(sub(t.pos, p0), 1 / dt);
    // Hull turns smoothly toward travel direction (purely cosmetic).
    if (len(t.vel) > 1) {
      const target = Math.atan2(t.vel.y, t.vel.x);
      t.heading += angleDiff(target, t.heading) * Math.min(1, dt * 12);
    }
  }

  // 4) firing (Bond never fires — that's the premise)
  for (const t of world.tanks) {
    const input = inputs.get(t.id);
    if (!t.alive || !input?.fire || t.kind === 'bond' || t.cooldown > 0 || t.spawnProtection > 0) continue;
    const dir = fromAngle(t.aim);
    const bullet: Bullet = {
      id: world.nextId++, owner: t.id, ownerKind: t.kind,
      pos: add(t.pos, scale(dir, BARREL_LENGTH)),
      vel: scale(dir, BULLET_SPEED),
      alive: true, bornAt: world.time, minBondGap: Infinity,
    };
    world.bullets.push(bullet);
    t.cooldown = world.config.fireCooldown;
    if (t.kind === 'player') world.stats.shotsByPlayer++;
    else world.stats.shotsByAI++;
    world.events.push({ type: 'fire', tankId: t.id, pos: bullet.pos, dir: t.aim });
  }

  // 5) bullets: swept movement, earliest contact wins
  const bond = getBond(world);
  for (const b of world.bullets) {
    if (!b.alive) continue;
    const a = b.pos;
    const end = add(a, scale(b.vel, dt));

    // near-miss bookkeeping: closest approach to Bond along this segment
    if (bond) {
      const ab = sub(end, a), ac = sub(bond.pos, a);
      const L2 = ab.x * ab.x + ab.y * ab.y;
      const s = L2 > 0 ? Math.max(0, Math.min(1, (ac.x * ab.x + ac.y * ab.y) / L2)) : 0;
      const gap = Math.sqrt(dist2(add(a, scale(ab, s)), bond.pos)) - TANK_RADIUS - BULLET_RADIUS;
      if (gap < b.minBondGap) b.minBondGap = gap;
      if (gap < world.stats.closestCall) world.stats.closestCall = Math.max(0, gap);
    }

    let hitT = 2, hitTank: Tank | null = null;
    for (const w of world.arena.walls) {
      const t = segmentRectHit(a, end, w, BULLET_RADIUS);
      if (t >= 0 && t < hitT) { hitT = t; hitTank = null; }
    }
    for (const t of world.tanks) {
      if (!t.alive || t.id === b.owner || t.spawnProtection > 0) continue;
      const s = segmentCircleHit(a, end, t.pos, TANK_RADIUS + BULLET_RADIUS);
      if (s >= 0 && s < hitT) { hitT = s; hitTank = t; }
    }

    if (hitT > 1) { b.pos = end; continue; }

    const at = add(a, scale(sub(end, a), hitT));
    b.pos = at;
    b.alive = false;
    if (!hitTank) {
      world.events.push({ type: 'wallHit', bulletId: b.id, pos: at });
    } else if (hitTank.kind === 'bond') {
      world.stats.bondHits++;
      world.events.push({ type: 'bondHit', bulletId: b.id, pos: at });
    } else {
      destroyTank(world, hitTank, b);
    }

    // Bullet's life is over: was it a near miss?
    if (bond && hitTank?.kind !== 'bond' && b.minBondGap < NEAR_MISS_GAP) {
      world.stats.nearMisses++;
      world.events.push({ type: 'nearMiss', bulletId: b.id, gap: Math.max(0, b.minBondGap), pos: at });
    }
  }
  world.bullets = world.bullets.filter((b) => b.alive);
}

function destroyTank(world: World, victim: Tank, b: Bullet): void {
  victim.alive = false;
  victim.respawnTimer = RESPAWN_TIME;
  victim.vel = v();
  if (victim.kind === 'player') world.stats.playerDeaths++;
  else if (b.ownerKind === 'player') world.stats.playerKills++;
  else world.stats.friendlyFireKills++;
  world.events.push({ type: 'tankDestroyed', victimId: victim.id, killerId: b.owner, pos: victim.pos });
}

function respawn(world: World, t: Tank): void {
  t.pos = findSpawnPoint(world);
  t.vel = v();
  t.alive = true;
  t.cooldown = 0;
  t.spawnProtection = SPAWN_PROTECTION;
  world.events.push({ type: 'spawn', tankId: t.id, pos: t.pos });
}

// Re-export for convenience
export { BULLET_SPEED, TANK_SPEED, TANK_RADIUS, BULLET_RADIUS, RESPAWN_TIME };
