import { describe, expect, it } from 'vitest';
import { SHOOTER_DIFFICULTIES } from '../src/ai/shooter';
import type { ShooterDifficulty } from '../src/ai/shooter/types';
import { getCoordinator } from '../src/ai/shooter/tactical';
import type { Controller } from '../src/controllers/types';
import { Game } from '../src/game';
import type { TankInput, World } from '../src/sim/types';
import { angleDiff, angleOf, len, sub, v } from '../src/sim/vec';
import { getBond } from '../src/sim/world';
import { ticks } from './helpers';

/** Scripted, non-dodging Bonds. */
const circling: Controller = {
  update: (w: World): TankInput => ({ move: v(Math.cos(w.time * 0.8), Math.sin(w.time * 0.8)), aim: 0, fire: false }),
};
const standing: Controller = { update: (): TankInput => ({ move: v(), aim: 0, fire: false }) };

// Accuracy comparisons are calibrated at a 1s cooldown: with rapid fire, raw volume starts to
// rival aim quality, which is not what these tests measure.
function play(difficulty: ShooterDifficulty, bondBrain: Controller, seconds: number, opts: { shooters?: number; seed?: number; withPlayer?: boolean; fireCooldown?: number } = {}) {
  const game = new Game({ withPlayer: opts.withPlayer ?? false, shooterDifficulty: difficulty, shooterCount: opts.shooters ?? 3, fireCooldown: opts.fireCooldown ?? 1.0 }, opts.seed ?? 42);
  const bond = getBond(game.world)!;
  game.controllers.set(bond.id, bondBrain);
  const n = ticks(seconds);
  for (let i = 0; i < n; i++) game.stepOnce();
  return game;
}

describe('shooter registry', () => {
  it('has dumb, smart and hunter with labels and descriptions', () => {
    expect(SHOOTER_DIFFICULTIES.map((d) => d.id)).toEqual(['dumb', 'smart', 'hunter']);
    for (const d of SHOOTER_DIFFICULTIES) {
      expect(d.label.length).toBeGreaterThan(0);
      expect(d.description.length).toBeGreaterThan(10);
      expect(d.create()).not.toBe(d.create()); // one brain per tank
    }
  });
});

describe.each(SHOOTER_DIFFICULTIES.map((d) => d.id))('%s shooters (smoke)', (difficulty) => {
  it('always return valid inputs and keep the world sane', () => {
    const game = new Game({ withPlayer: true, shooterDifficulty: difficulty, shooterCount: 5 }, 7);
    game.controllers.set(getBond(game.world)!.id, circling);
    let fired = 0;
    for (let i = 0; i < ticks(20); i++) {
      game.stepOnce();
      for (const [id, input] of game.lastInputs) {
        const t = game.world.tanks.find((x) => x.id === id)!;
        if (t.kind !== 'shooter') continue;
        expect(Number.isFinite(input.move.x) && Number.isFinite(input.move.y)).toBe(true);
        expect(len(input.move)).toBeLessThanOrEqual(1 + 1e-9);
        expect(Number.isFinite(input.aim)).toBe(true);
        expect(typeof input.fire).toBe('boolean');
        if (input.fire) fired++;
      }
    }
    expect(fired).toBeGreaterThan(10);
    for (const t of game.world.tanks) expect(Number.isFinite(t.pos.x) && Number.isFinite(t.pos.y)).toBe(true);
  });

  it('works with no Bond at all', () => {
    const game = new Game({ withPlayer: false, shooterDifficulty: difficulty, shooterCount: 2 }, 3);
    game.world.tanks = game.world.tanks.filter((t) => t.kind !== 'bond');
    for (let i = 0; i < 60; i++) game.stepOnce();
    expect(game.world.stats.shotsByAI).toBe(0);
  });
});

describe('accuracy against a non-dodging Bond', () => {
  for (const seed of [42, 7]) {
    it(`leading shots hit a circling Bond most of the time (seed ${seed})`, () => {
      for (const d of ['dumb', 'smart'] as const) {
        const s = play(d, circling, 60, { seed }).world.stats;
        expect(s.bondHits / s.shotsByAI).toBeGreaterThan(0.5);
      }
    });
  }

  it('everyone nails a Bond that stands still', () => {
    for (const d of ['dumb', 'smart', 'hunter'] as const) {
      const s = play(d, standing, 30).world.stats;
      expect(s.bondHits / s.shotsByAI).toBeGreaterThan(0.85);
    }
  });
});

describe('teamwork', () => {
  it('shooters rarely hit each other: under 1 in 20 shots kills a teammate', () => {
    for (const d of ['dumb', 'smart', 'hunter'] as const) {
      const s = play(d, circling, 60).world.stats;
      expect(s.friendlyFireKills).toBeLessThan(Math.max(1, s.shotsByAI / 20));
    }
  });

  it('smart shooters spread out around Bond', () => {
    const game = play('smart', standing, 15);
    const bond = getBond(game.world)!;
    const angles = game.world.tanks
      .filter((t) => t.kind === 'shooter' && t.alive)
      .map((t) => angleOf(sub(t.pos, bond.pos)));
    expect(angles.length).toBe(3);
    // Every pair is well separated (ideal is 120 degrees).
    for (let i = 0; i < angles.length; i++)
      for (let j = i + 1; j < angles.length; j++)
        expect(Math.abs(angleDiff(angles[i], angles[j]))).toBeGreaterThan((80 * Math.PI) / 180);
  });

  it('smart shooters do not shoot a stationary player', () => {
    const game = play('smart', circling, 60, { withPlayer: true });
    expect(game.world.stats.playerDeaths).toBe(0);
  });

  it('smart coordinator fires volleys and reads how predictable Bond is', () => {
    const calm = play('smart', standing, 20);
    const coordCalm = getCoordinator(calm.world);
    expect(coordCalm.volleyCount).toBeGreaterThan(5);
    expect(coordCalm.evasiveness()).toBe(0);

    // A Bond that zig-zags every 0.4s is unpredictable: the team spreads its aim.
    const jinking: Controller = {
      update: (w: World): TankInput => {
        const k = Math.floor(w.time / 0.4) % 4;
        return { move: [v(1, 0), v(0, 1), v(-1, 0), v(0, -1)][k], aim: 0, fire: false };
      },
    };
    const wild = play('smart', jinking, 20);
    expect(getCoordinator(wild.world).evasiveness()).toBeGreaterThan(0.5);
  });
});

describe('hunter', () => {
  it('always fields exactly two tanks, and gives the chosen count back afterwards', () => {
    const game = new Game({ withPlayer: false, shooterDifficulty: 'dumb', shooterCount: 6 }, 5);
    const shooters = () => game.world.tanks.filter((t) => t.kind === 'shooter').length;
    expect(shooters()).toBe(6);
    game.setShooterDifficulty('hunter');
    expect(shooters()).toBe(2);
    game.setShooterCount(8); // the slider is locked in the UI; the sim ignores it too
    expect(shooters()).toBe(2);
    game.setShooterDifficulty('smart');
    expect(shooters()).toBe(8);
    expect(new Game({ withPlayer: false, shooterDifficulty: 'hunter', shooterCount: 0 }, 5).activeShooterCount).toBe(2);
  });

  it('does not shoot a stationary player', () => {
    expect(play('hunter', circling, 60, { withPlayer: true }).world.stats.playerDeaths).toBe(0);
  });

  it('hits the real, dodging Bond', () => {
    for (const bondStrategy of ['sampling', 'vo']) {
      const game = new Game({ withPlayer: false, shooterDifficulty: 'hunter', bondStrategy }, 2000);
      for (let i = 0; i < ticks(30); i++) game.stepOnce();
      expect(game.world.stats.bondHits).toBeGreaterThan(0);
    }
  });
});
