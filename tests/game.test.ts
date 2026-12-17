import { describe, expect, it } from 'vitest';
import { Game } from '../src/game';
import type { TankInput } from '../src/sim/types';
import { getBond } from '../src/sim/world';
import { ticks } from './helpers';

/** A Bond that stands still: leading shooters hit it within seconds. */
const still = { update: (): TankInput => ({ move: { x: 0, y: 0 }, aim: 0, fire: false }) };

function survivalGame(survival: boolean) {
  const game = new Game({ withPlayer: false, shooterDifficulty: 'dumb', survival }, 11);
  game.controllers.set(getBond(game.world)!.id, still);
  return game;
}

describe('survival mode', () => {
  it('ends the round on the first hit and freezes the sim', () => {
    const game = survivalGame(true);
    for (let i = 0; i < ticks(30) && !game.over; i++) game.stepOnce();
    expect(game.over).not.toBeNull();
    expect(game.world.stats.bondHits).toBe(1);
    expect(game.over!.time).toBeCloseTo(game.world.time, 9);
    const tick = game.world.tick;
    for (let i = 0; i < 60; i++) game.stepOnce();
    expect(game.advance(1)).toBe(0);
    expect(game.world.tick).toBe(tick); // frozen
  });

  it('reset starts a fresh round', () => {
    const game = survivalGame(true);
    for (let i = 0; i < ticks(30) && !game.over; i++) game.stepOnce();
    game.reset();
    expect(game.over).toBeNull();
    expect(game.world.time).toBe(0);
    expect(game.world.stats.bondHits).toBe(0);
  });

  it('is off by default: headless games keep playing and count every hit', () => {
    const game = survivalGame(false);
    for (let i = 0; i < ticks(30); i++) game.stepOnce();
    expect(game.over).toBeNull();
    expect(game.world.stats.bondHits).toBeGreaterThan(1);
  });
});
