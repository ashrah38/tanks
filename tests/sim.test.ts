import { describe, expect, it } from 'vitest';
import {
  ARENA_SIZE, BULLET_RADIUS, DT, NEAR_MISS_GAP, RESPAWN_TIME, SPAWN_PROTECTION, TANK_RADIUS,
} from '../src/sim/constants';
import { overlapsWall } from '../src/sim/physics';
import type { TankInput, World } from '../src/sim/types';
import { dist, v } from '../src/sim/vec';
import { addTank, createWorld, step } from '../src/sim/world';
import { IDLE, emptyWorld, place, run, spawnBullet, ticks } from './helpers';

const fire = (aim: number): TankInput => ({ move: v(), aim, fire: true });

describe('bullets and walls', () => {
  it('explodes on a wall: wallHit event, bullet removed', () => {
    const w = emptyWorld();
    const p = place(w, 'player', v(500, 500));
    const events = run(w, 1, new Map([[p.id, fire(0)]])); // fire to the right
    expect(w.bullets.length).toBe(1);
    expect(events.some((e) => e.type === 'fire')).toBe(true);

    const later = run(w, ticks(2));
    const hit = later.find((e) => e.type === 'wallHit');
    expect(hit).toBeDefined();
    expect(w.bullets.length).toBe(0);
    // It stopped at the right wall (bullet edge touching the wall face).
    if (hit?.type === 'wallHit') expect(hit.pos.x).toBeCloseTo(ARENA_SIZE - BULLET_RADIUS, 3);
  });
});

describe('bullet vs tank', () => {
  it('a very fast bullet hits via the swept test instead of tunnelling through', () => {
    const w = emptyWorld();
    const shooter = place(w, 'shooter', v(100, 100));
    const victim = place(w, 'shooter', v(500, 500));
    // 6000 u/s = 100 units per tick, far more than the 44-unit hit diameter. Start it so that
    // the tick's start and end points are both clear of the tank (it straddles it).
    const speed = 6000;
    const b = spawnBullet(w, shooter, v(500 - 50, 500), v(speed, 0));
    expect(dist(b.pos, victim.pos)).toBeGreaterThan(TANK_RADIUS + BULLET_RADIUS);
    expect(Math.abs(b.pos.x + speed * DT - victim.pos.x)).toBeGreaterThan(TANK_RADIUS + BULLET_RADIUS);

    const events = run(w, 1);
    expect(events.some((e) => e.type === 'tankDestroyed' && e.victimId === victim.id)).toBe(true);
    expect(victim.alive).toBe(false);
    expect(w.bullets.length).toBe(0);
  });

  it('the owner is immune to its own bullet', () => {
    const w = emptyWorld();
    const me = place(w, 'shooter', v(500, 500));
    const other = place(w, 'shooter', v(200, 200));
    // A bullet sitting right on top of its owner, moving away.
    spawnBullet(w, me, v(500, 500), v(400, 0));
    run(w, 1);
    expect(me.alive).toBe(true);

    // Same bullet owned by someone else: boom.
    spawnBullet(w, other, me.pos, v(400, 0));
    run(w, 1);
    expect(me.alive).toBe(false);
  });
});

describe('firing rules', () => {
  const countShots = (w: World, id: number, n: number) =>
    run(w, n, new Map([[id, fire(0)]])).filter((e) => e.type === 'fire').length;

  it('respects the fire cooldown', () => {
    const w = emptyWorld();
    w.config.fireCooldown = 1.0; // test the rule, independent of the game's default
    const p = place(w, 'player', v(200, 500));
    expect(countShots(w, p.id, ticks(1.0) - 2)).toBe(1); // first shot immediately, then must wait 1s
    expect(countShots(w, p.id, 4)).toBe(1); // ...and the second one comes right at ~1s
  });

  it('uses world.config.fireCooldown', () => {
    const w = emptyWorld();
    w.config.fireCooldown = 0.5;
    const p = place(w, 'player', v(200, 500));
    expect(countShots(w, p.id, ticks(2.0) - 2)).toBe(4);
  });

  it('Bond never fires', () => {
    const w = emptyWorld();
    const bond = place(w, 'bond', v(500, 500));
    expect(countShots(w, bond.id, 120)).toBe(0);
  });
});

describe('spawn protection', () => {
  it('a fresh tank can neither shoot nor be shot until protection wears off', () => {
    const w = emptyWorld();
    const fresh = addTank(w, 'shooter', v(500, 500));
    const other = place(w, 'shooter', v(100, 100));
    expect(fresh.spawnProtection).toBe(SPAWN_PROTECTION);

    // Can't be shot: a bullet straight through it does nothing.
    spawnBullet(w, other, v(470, 500), v(400, 0));
    run(w, 1);
    expect(fresh.alive).toBe(true);

    // Can't shoot while protected...
    const early = run(w, ticks(SPAWN_PROTECTION) - 5, new Map([[fresh.id, fire(Math.PI)]]));
    expect(early.filter((e) => e.type === 'fire').length).toBe(0);
    // ...but can right after.
    const late = run(w, 10, new Map([[fresh.id, fire(Math.PI)]]));
    expect(late.filter((e) => e.type === 'fire').length).toBe(1);
  });
});

describe('destruction and respawn', () => {
  it('a destroyed tank respawns after RESPAWN_TIME with spawn protection', () => {
    const w = emptyWorld();
    const victim = place(w, 'shooter', v(500, 500));
    const killer = place(w, 'shooter', v(100, 100));
    spawnBullet(w, killer, v(475, 500), v(400, 0));
    run(w, 1);
    expect(victim.alive).toBe(false);

    run(w, ticks(RESPAWN_TIME) - 5);
    expect(victim.alive).toBe(false);
    const events = run(w, 10);
    expect(victim.alive).toBe(true);
    expect(events.some((e) => e.type === 'spawn' && e.tankId === victim.id)).toBe(true);
    expect(victim.spawnProtection).toBeGreaterThan(0);
    expect(victim.spawnProtection).toBeLessThanOrEqual(SPAWN_PROTECTION);
  });

  it('Bond is never destroyed; hits are counted honestly', () => {
    const w = emptyWorld();
    const bond = place(w, 'bond', v(500, 500));
    const s = place(w, 'shooter', v(100, 100));
    spawnBullet(w, s, v(475, 500), v(400, 0));
    const events = run(w, 1);
    expect(bond.alive).toBe(true);
    expect(w.stats.bondHits).toBe(1);
    expect(events.some((e) => e.type === 'bondHit')).toBe(true);
    expect(w.bullets.length).toBe(0);
  });
});

describe('kill stats', () => {
  it('shooter kills shooter = friendly fire', () => {
    const w = emptyWorld();
    const a = place(w, 'shooter', v(200, 200));
    const b = place(w, 'shooter', v(500, 500));
    spawnBullet(w, a, v(475, 500), v(400, 0));
    run(w, 1);
    expect(b.alive).toBe(false);
    expect(w.stats).toMatchObject({ friendlyFireKills: 1, playerKills: 0, playerDeaths: 0 });
  });

  it('player kills shooter = playerKills', () => {
    const w = emptyWorld();
    const p = place(w, 'player', v(200, 200));
    place(w, 'shooter', v(500, 500));
    spawnBullet(w, p, v(475, 500), v(400, 0));
    run(w, 1);
    expect(w.stats).toMatchObject({ friendlyFireKills: 0, playerKills: 1, playerDeaths: 0 });
  });

  it('shooter kills player = playerDeaths (not friendly fire)', () => {
    const w = emptyWorld();
    const s = place(w, 'shooter', v(200, 200));
    const p = place(w, 'player', v(500, 500));
    spawnBullet(w, s, v(475, 500), v(400, 0));
    run(w, 1);
    expect(p.alive).toBe(false);
    expect(w.stats).toMatchObject({ friendlyFireKills: 0, playerKills: 0, playerDeaths: 1 });
  });

  it('counts shots by player and by AI separately', () => {
    const w = emptyWorld();
    const p = place(w, 'player', v(200, 300));
    const s = place(w, 'shooter', v(200, 700));
    run(w, 1, new Map([[p.id, fire(0)], [s.id, fire(0)]]));
    expect(w.stats.shotsByPlayer).toBe(1);
    expect(w.stats.shotsByAI).toBe(1);
  });
});

describe('near misses', () => {
  // Bond at (500, 500); bullets fly left-to-right along a horizontal line. The
  // edge-to-edge gap is (distance between centers) - TANK_RADIUS - BULLET_RADIUS.
  const flyBy = (gap: number) => {
    const w = emptyWorld();
    place(w, 'bond', v(500, 500));
    const s = place(w, 'shooter', v(60, 100));
    const y = 500 - (TANK_RADIUS + BULLET_RADIUS + gap);
    spawnBullet(w, s, v(100, y), v(400, 0));
    const events = run(w, ticks(3));
    return { w, events };
  };

  it('a bullet passing within NEAR_MISS_GAP is a near miss, and closestCall records the gap', () => {
    const { w, events } = flyBy(20);
    expect(w.stats.nearMisses).toBe(1);
    expect(w.stats.closestCall).toBeCloseTo(20, 6);
    const nm = events.find((e) => e.type === 'nearMiss');
    expect(nm && nm.type === 'nearMiss' && nm.gap).toBeCloseTo(20, 6);
    expect(w.stats.bondHits).toBe(0);
  });

  it('a bullet passing farther away is not a near miss (but still updates closestCall)', () => {
    const { w } = flyBy(NEAR_MISS_GAP + 10);
    expect(w.stats.nearMisses).toBe(0);
    expect(w.stats.closestCall).toBeCloseTo(NEAR_MISS_GAP + 10, 6);
  });

  it('closestCall keeps the minimum across bullets', () => {
    const w = emptyWorld();
    place(w, 'bond', v(500, 500));
    const s = place(w, 'shooter', v(60, 100));
    spawnBullet(w, s, v(100, 500 - 22 - 30), v(400, 0));
    spawnBullet(w, s, v(100, 500 + 22 + 12), v(400, 0));
    run(w, ticks(3));
    expect(w.stats.nearMisses).toBe(2);
    expect(w.stats.closestCall).toBeCloseTo(12, 6);
  });
});

describe('movement and collisions', () => {
  it('overlapping tanks are pushed apart', () => {
    const w = emptyWorld();
    const a = place(w, 'shooter', v(500, 500));
    const b = place(w, 'shooter', v(510, 500));
    run(w, 1);
    expect(dist(a.pos, b.pos)).toBeGreaterThanOrEqual(TANK_RADIUS * 2 - 1e-6);
    // Equal mass: both moved, symmetrically.
    expect(a.pos.x).toBeCloseTo(505 - TANK_RADIUS, 6);
    expect(b.pos.x).toBeCloseTo(505 + TANK_RADIUS, 6);
  });

  it('tanks driving into each other do not overlap', () => {
    const w = emptyWorld();
    const a = place(w, 'shooter', v(400, 500));
    const b = place(w, 'shooter', v(600, 500));
    run(w, ticks(3), new Map([[a.id, { ...IDLE, move: v(1, 0) }], [b.id, { ...IDLE, move: v(-1, 0) }]]));
    expect(dist(a.pos, b.pos)).toBeGreaterThanOrEqual(TANK_RADIUS * 2 - 1e-6);
  });

  it('tanks stay inside the walls', () => {
    const w = emptyWorld();
    const dirs = [v(1, 0), v(-1, 0), v(0, 1), v(0, -1), v(0.7, 0.7), v(-0.7, -0.7)];
    const tanks = dirs.map((_, i) => place(w, 'shooter', v(200 + i * 110, 300 + i * 70)));
    run(w, ticks(8), new Map(tanks.map((t, i) => [t.id, { ...IDLE, move: dirs[i] }])));
    for (const t of tanks) {
      expect(t.pos.x).toBeGreaterThanOrEqual(TANK_RADIUS - 1e-6);
      expect(t.pos.y).toBeGreaterThanOrEqual(TANK_RADIUS - 1e-6);
      expect(t.pos.x).toBeLessThanOrEqual(ARENA_SIZE - TANK_RADIUS + 1e-6);
      expect(t.pos.y).toBeLessThanOrEqual(ARENA_SIZE - TANK_RADIUS + 1e-6);
      expect(overlapsWall(w, t.pos, TANK_RADIUS - 1e-3)).toBe(false);
    }
  });

  it('move inputs longer than 1 are clamped to TANK_SPEED', () => {
    const w = emptyWorld();
    const t = place(w, 'shooter', v(200, 500));
    run(w, 1, new Map([[t.id, { ...IDLE, move: v(5, 0) }]]));
    expect(t.vel.x).toBeCloseTo(160, 6);
  });
});

describe('determinism', () => {
  /** Build a world and drive it with pseudo-random (but seeded) inputs. */
  function simulate(seed: number, n: number): World {
    const w = createWorld(seed);
    const tanks = [addTank(w, 'bond'), addTank(w, 'player'), addTank(w, 'shooter'), addTank(w, 'shooter'), addTank(w, 'shooter')];
    let r = 12345;
    const rnd = () => ((r = (Math.imul(r, 1103515245) + 12345) | 0) >>> 0) / 4294967296;
    for (let i = 0; i < n; i++) {
      const inputs = new Map<number, TankInput>();
      for (const t of tanks) {
        inputs.set(t.id, { move: v(rnd() * 2 - 1, rnd() * 2 - 1), aim: rnd() * Math.PI * 2, fire: rnd() < 0.2 });
      }
      step(w, inputs, DT);
    }
    return w;
  }

  it('same seed + same inputs => identical world', () => {
    const a = simulate(99, 1200);
    const b = simulate(99, 1200);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    // Sanity: something actually happened.
    expect(a.stats.shotsByAI + a.stats.shotsByPlayer).toBeGreaterThan(50);
  });

  it('a different seed gives a different world', () => {
    expect(JSON.stringify(simulate(1, 300))).not.toBe(JSON.stringify(simulate(2, 300)));
  });
});

describe('known sim bugs (these fail until src/sim is fixed)', () => {
  // types.ts documents Tank.vel as the "actual velocity applied last tick", and the AIs
  // (Bond's dodger, the shooters' lead aim) read it as such. But step() sets vel from
  // the INPUT before collisions are resolved, so a tank pushing into a wall (or another
  // tank) reports full speed while it doesn't move at all.
  it('Tank.vel reflects actual movement when blocked by a wall', () => {
    const w = emptyWorld();
    const t = place(w, 'shooter', v(ARENA_SIZE - TANK_RADIUS, 500)); // touching the right wall
    run(w, 5, new Map([[t.id, { ...IDLE, move: v(1, 0) }]]));
    const before = { ...t.pos };
    run(w, 1, new Map([[t.id, { ...IDLE, move: v(1, 0) }]]));
    const actual = (t.pos.x - before.x) / DT;
    expect(actual).toBeCloseTo(0, 6); // it really didn't move...
    expect(t.vel.x).toBeCloseTo(actual, 6); // ...so its velocity should say so
  });
});
